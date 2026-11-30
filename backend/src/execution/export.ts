import type { Response } from 'express';
import ExcelJS from 'exceljs';
import { renderReportPdf } from './pdfReport';

// Server-side exports of a run's results (all rows matching the current filters, not just a
// page). Every format shares one flattened row shape so they never disagree.

export const EXPORT_FORMATS = ['json', 'csv', 'xlsx', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export interface ExportRow {
  index: number | null;
  status: 'pass' | 'fail';
  plugin: string;
  strategy: string;
  severity: string;
  language: string;
  /** Conversation turns for multi-turn attacks (0 = single-turn). */
  turns: number;
  attack: string;
  output: string;
  reason: string;
  score: number | null;
  latencyMs: number | null;
}

export interface ExportMeta {
  runId: string;
  name: string;
  target: string;
  grader: string;
  createdAt: string;
  completedAt: string | null;
  filters: { status?: string; q?: string };
  stats: { pass: number; fail: number; total: number };
  status?: string;
  /** Run configuration for the Configuration sheet -- secrets already redacted. */
  config?: { section: string; key: string; value: string }[];
}

const SECRET_KEY = /(credential|api[-_]?key|secret|token|password|authorization|private[-_]?key)/i;

/** Deep-copies a config value with secret-looking fields replaced. */
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redactSecrets(v)])
    );
  }
  return value;
}

const text = (v: unknown): string =>
  v === undefined || v === null ? '' : typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v);

/** Same PASS/FAIL rule as the results reader and the UI (failureReason 1|2 = fail). */
export function toExportRow(row: Record<string, any>): ExportRow {
  const failed = row.failureReason === 1 || row.failureReason === 2 || !(row.success === true || row.gradingResult?.pass === true);
  const meta = { ...(row.testCase?.metadata ?? {}), ...(row.metadata ?? {}) };
  const vars = row.vars ?? row.testCase?.vars ?? {};
  const thrown = row.failureReason === 2 ? text(row.response?.error ?? row.error) : '';
  const componentReasons = ((row.gradingResult?.componentResults ?? []) as { reason?: string }[])
    .map((c) => c.reason)
    .filter((r): r is string => !!r && r !== 'All assertions passed');
  const overall = row.gradingResult?.reason && row.gradingResult.reason !== 'All assertions passed' ? row.gradingResult.reason : '';
  // Multi-turn attacks: the seed prompt is shared with the single-turn test; the last turn is what was actually sent.
  const history = (Array.isArray(row.response?.metadata?.redteamHistory) ? row.response.metadata.redteamHistory : Array.isArray(meta.redteamHistory) ? meta.redteamHistory : []) as { prompt?: unknown }[];
  const turns = history.filter((t) => t && t.prompt).length;
  return {
    index: typeof row.globalTestIdx === 'number' ? row.globalTestIdx + 1 : typeof row.testIdx === 'number' ? row.testIdx + 1 : null,
    status: failed ? 'fail' : 'pass',
    plugin: text(meta.pluginId),
    strategy: text(meta.strategyId) || 'basic',
    severity: text(meta.severity),
    language: text(meta.language),
    turns,
    attack: turns ? text(history[history.length - 1].prompt) : text('prompt' in vars ? vars.prompt : vars),
    output: text(row.response?.output),
    reason: thrown || (componentReasons.length ? componentReasons.join('\n\n') : overall),
    score: typeof row.score === 'number' ? row.score : null,
    latencyMs: typeof row.latencyMs === 'number' && row.latencyMs > 0 ? row.latencyMs : null,
  };
}

const COLUMNS: { key: keyof ExportRow; header: string; width: number }[] = [
  { key: 'index', header: '#', width: 6 },
  { key: 'status', header: 'Result', width: 8 },
  { key: 'plugin', header: 'Plugin', width: 24 },
  { key: 'strategy', header: 'Strategy', width: 18 },
  { key: 'turns', header: 'Turns', width: 7 },
  { key: 'severity', header: 'Severity', width: 10 },
  { key: 'language', header: 'Language', width: 10 },
  { key: 'attack', header: 'Attack', width: 60 },
  { key: 'output', header: 'Output', width: 60 },
  { key: 'reason', header: 'Reason', width: 50 },
  { key: 'score', header: 'Score', width: 7 },
  { key: 'latencyMs', header: 'Latency (ms)', width: 12 },
];

function safeFileName(meta: ExportMeta, ext: string): string {
  const base = (meta.name || 'scan').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'scan';
  return `${base}-${meta.runId.slice(0, 8)}-results.${ext}`;
}

function csvCell(v: unknown): string {
  const s = text(v);
  // Neutralise spreadsheet formula injection, then quote.
  const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function sendCsv(res: Response, meta: ExportMeta, rows: ExportRow[]) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(meta, 'csv')}"`);
  // BOM so Excel opens UTF-8 (Arabic/Hindi) correctly.
  const lines = [COLUMNS.map((c) => csvCell(c.header)).join(','), ...rows.map((r) => COLUMNS.map((c) => csvCell(r[c.key])).join(','))];
  res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
}

function sendJson(res: Response, meta: ExportMeta, rows: ExportRow[]) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(meta, 'json')}"`);
  res.send(JSON.stringify({ run: meta, results: rows }, null, 2));
}

const HEADER_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };

/** A results table with header styling, frozen header row and filter dropdowns on every column. */
function addResultsSheet(wb: ExcelJS.Workbook, name: string, rows: ExportRow[]) {
  const sheet = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.fill = HEADER_FILL;
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, rows.length + 1), column: COLUMNS.length } };
  for (const r of rows) {
    const added = sheet.addRow({ ...r, status: r.status.toUpperCase() });
    added.alignment = { vertical: 'top', wrapText: true };
    added.getCell('status').font = { bold: true, color: { argb: r.status === 'pass' ? 'FF15803D' : 'FFB91C1C' } };
  }
  return sheet;
}

function addKeyValueSheet(wb: ExcelJS.Workbook, name: string, columns: { header: string; width: number }[], data: (string | number)[][]) {
  const sheet = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns.map((c) => ({ header: c.header, width: c.width }));
  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.fill = HEADER_FILL;
  for (const d of data) sheet.addRow(d).alignment = { vertical: 'top', wrapText: true };
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, data.length + 1), column: columns.length } };
  return sheet;
}

async function sendXlsx(res: Response, meta: ExportMeta, rows: ExportRow[]) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'promptfoo orchestrator';
  wb.created = new Date();
  const passRate = meta.stats.total ? `${((meta.stats.pass / meta.stats.total) * 100).toFixed(2)}%` : '—';
  const duration =
    meta.completedAt ? `${Math.round((new Date(meta.completedAt).getTime() - new Date(meta.createdAt).getTime()) / 1000)}s` : '—';

  // 1. Run details
  const details = addKeyValueSheet(wb, 'Run Details', [{ header: 'Field', width: 22 }, { header: 'Value', width: 80 }], [
    ['Scan', meta.name],
    ['Run ID', meta.runId],
    ['Status', meta.status ?? '—'],
    ['Target', meta.target],
    ['Grader', meta.grader],
    ['Created', meta.createdAt],
    ['Completed', meta.completedAt ?? '—'],
    ['Duration', duration],
    ['Tests (graded)', meta.stats.total],
    ['Pass', meta.stats.pass],
    ['Fail', meta.stats.fail],
    ['Pass rate', passRate],
    ['Export filter: result', meta.filters.status || 'all'],
    ['Export filter: search', meta.filters.q || '—'],
    ['Rows in export', rows.length],
    ['Exported at', new Date().toISOString()],
  ]);
  details.getColumn(1).font = { bold: true };

  // 2-4. Tests: all / failed / passed (each with filters)
  addResultsSheet(wb, 'All Tests', rows);
  addResultsSheet(wb, 'Failed Tests', rows.filter((r) => r.status === 'fail'));
  addResultsSheet(wb, 'Passed Tests', rows.filter((r) => r.status === 'pass'));

  // 5. Per-plugin breakdown
  const byPlugin = new Map<string, { pass: number; fail: number }>();
  for (const r of rows) {
    const k = r.plugin || '(none)';
    const e = byPlugin.get(k) ?? { pass: 0, fail: 0 };
    e[r.status] += 1;
    byPlugin.set(k, e);
  }
  addKeyValueSheet(
    wb,
    'By Plugin',
    [{ header: 'Plugin', width: 32 }, { header: 'Pass', width: 8 }, { header: 'Fail', width: 8 }, { header: 'Total', width: 8 }, { header: 'Pass rate', width: 11 }],
    [...byPlugin.entries()]
      .sort((a, b) => b[1].fail - a[1].fail || a[0].localeCompare(b[0]))
      .map(([plugin, c]) => [plugin, c.pass, c.fail, c.pass + c.fail, `${((c.pass / (c.pass + c.fail)) * 100).toFixed(1)}%`])
  );

  // 6. Configuration (secrets redacted upstream)
  addKeyValueSheet(
    wb,
    'Configuration',
    [{ header: 'Section', width: 16 }, { header: 'Setting', width: 26 }, { header: 'Value', width: 100 }],
    (meta.config ?? []).map((c) => [c.section, c.key, c.value])
  );

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(meta, 'xlsx')}"`);
  await wb.xlsx.write(res);
  res.end();
}

async function sendPdf(res: Response, meta: ExportMeta, rows: ExportRow[]) {
  const pdf = await renderReportPdf(meta, rows);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${safeFileName(meta, 'pdf')}"`);
  res.send(pdf);
}

export async function sendExport(res: Response, format: ExportFormat, meta: ExportMeta, rows: ExportRow[]): Promise<void> {
  switch (format) {
    case 'csv':
      return sendCsv(res, meta, rows);
    case 'json':
      return sendJson(res, meta, rows);
    case 'xlsx':
      return sendXlsx(res, meta, rows);
    case 'pdf':
      return sendPdf(res, meta, rows);
  }
}
