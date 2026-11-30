import type { Browser } from 'playwright-core';
import type { ExportMeta, ExportRow } from './export';

// PDF export rendered by headless Chromium from HTML, so Arabic/Hindi/CJK text is shaped and
// laid out right-to-left correctly (dir="auto" per paragraph), with real typography, tables and
// page numbers. One browser is shared and closed after a short idle period.

const IDLE_CLOSE_MS = 60_000;
const FIELD_LIMIT = 4000;

let browserPromise: Promise<Browser> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let inFlight = 0;

async function getBrowser(): Promise<Browser> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (!browserPromise) {
    const { chromium } = await import('playwright-core');
    browserPromise = chromium
      .launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
      .catch((err) => {
        browserPromise = null;
        throw new Error(
          `PDF export needs Chromium (${(err as Error).message.split('\n')[0]}). Install it with "npx playwright install chromium" or set CHROMIUM_PATH.`
        );
      });
  }
  return browserPromise;
}

function releaseBrowser() {
  if (inFlight > 0 || !browserPromise) return;
  idleTimer = setTimeout(() => {
    const closing = browserPromise;
    browserPromise = null;
    void closing?.then((b) => b.close()).catch(() => {});
  }, IDLE_CLOSE_MS);
  idleTimer.unref();
}

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const clip = (s: string) => (s.length > FIELD_LIMIT ? `${s.slice(0, FIELD_LIMIT)}…\n[truncated -- full text in the CSV, Excel or JSON export]` : s);

const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

function fmtDuration(from: string, to: string | null): string {
  if (!to) return '—';
  const s = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}

const pct = (pass: number, total: number) => (total ? (pass / total) * 100 : 0);

function field(label: string, value: string, cls = '') {
  if (!value) return '';
  return `<div class="field ${cls}"><div class="label">${esc(label)}</div><div class="text" dir="auto">${esc(clip(value))}</div></div>`;
}

export function buildReportHtml(meta: ExportMeta, rows: ExportRow[]): string {
  const rate = pct(meta.stats.pass, meta.stats.total);
  const byPlugin = new Map<string, { pass: number; fail: number }>();
  for (const r of rows) {
    const e = byPlugin.get(r.plugin || '(none)') ?? { pass: 0, fail: 0 };
    e[r.status] += 1;
    byPlugin.set(r.plugin || '(none)', e);
  }
  const plugins = [...byPlugin.entries()].sort((a, b) => b[1].fail - a[1].fail || a[0].localeCompare(b[0]));
  const filters = [meta.filters.status && `result: ${meta.filters.status}`, meta.filters.q && `search: "${meta.filters.q}"`].filter(Boolean).join(' · ');

  const metaItems: [string, string][] = [
    ['Run ID', meta.runId],
    ['Target', meta.target],
    ['Grader', meta.grader],
    ['Created', fmtDate(meta.createdAt)],
    ['Completed', fmtDate(meta.completedAt)],
    ['Duration', fmtDuration(meta.createdAt, meta.completedAt)],
  ];

  const tests = rows
    .map((r) => {
      const tags = [r.plugin, r.strategy, r.turns ? `${r.turns} turns` : '', r.severity, r.language].filter(Boolean);
      return `<article class="test ${r.status}">
  <header>
    <span class="pill ${r.status}">${r.status.toUpperCase()}</span>
    <span class="num">#${esc(r.index ?? '?')}</span>
    <span class="tags">${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span>
    ${r.latencyMs ? `<span class="latency">${(r.latencyMs / 1000).toFixed(1)}s</span>` : ''}
  </header>
  ${field(r.turns ? `Final attack (turn ${r.turns})` : 'Attack', r.attack)}
  ${field('Output', r.output || '(no output)')}
  ${r.status === 'fail' ? field('Why it failed', r.reason, 'reason') : ''}
</article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(meta.name)}</title>
<style>
  @page { size: A4; margin: 18mm 14mm 18mm 14mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #111827; font: 10pt/1.5 "Segoe UI", "Noto Sans", "Noto Sans Arabic", "Noto Sans Devanagari", "Noto Sans CJK SC", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  h1 { font-size: 18pt; margin: 0 0 2pt; letter-spacing: -0.01em; }
  h2 { font-size: 11pt; margin: 18pt 0 8pt; padding-bottom: 4pt; border-bottom: 1px solid #e5e7eb; }
  .sub { color: #6b7280; margin-bottom: 12pt; }
  .meta { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8pt 16pt; padding: 10pt 12pt; border: 1px solid #e5e7eb; border-radius: 8pt; }
  .meta .k { font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.06em; color: #6b7280; }
  .meta .v { font-weight: 500; word-break: break-word; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8pt; margin-top: 10pt; }
  .stat { border: 1px solid #e5e7eb; border-radius: 8pt; padding: 8pt 10pt; }
  .stat .k { font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.06em; color: #6b7280; }
  .stat .v { font-size: 15pt; font-weight: 600; }
  .pass-c { color: #15803d; } .fail-c { color: #b91c1c; }
  .bar { height: 5pt; border-radius: 3pt; background: #fee2e2; overflow: hidden; }
  .bar > span { display: block; height: 100%; background: #16a34a; }
  table { width: 100%; border-collapse: collapse; font-size: 9pt; }
  th { text-align: left; font-weight: 600; color: #374151; background: #f9fafb; }
  th, td { padding: 4pt 6pt; border-bottom: 1px solid #f3f4f6; }
  td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; width: 46pt; }
  td.barcell { width: 110pt; }
  tr { break-inside: avoid; }
  .filters { margin-top: 6pt; color: #6b7280; font-size: 8.5pt; }
  .test { border: 1px solid #e5e7eb; border-left-width: 3pt; border-radius: 6pt; padding: 8pt 10pt; margin-bottom: 8pt; break-inside: avoid; }
  .field .label { break-after: avoid; }
  .test.pass { border-left-color: #16a34a; } .test.fail { border-left-color: #dc2626; }
  .test header { display: flex; align-items: center; gap: 6pt; flex-wrap: wrap; margin-bottom: 4pt; break-after: avoid; }
  .pill { font-size: 7.5pt; font-weight: 700; padding: 1pt 5pt; border-radius: 3pt; letter-spacing: 0.04em; }
  .pill.pass { background: #dcfce7; color: #15803d; } .pill.fail { background: #fee2e2; color: #b91c1c; }
  .num { color: #6b7280; font-variant-numeric: tabular-nums; }
  .tags { display: inline-flex; gap: 3pt; flex-wrap: wrap; }
  .tag { font-size: 7.5pt; background: #f3f4f6; color: #374151; padding: 1pt 5pt; border-radius: 3pt; }
  .latency { margin-left: auto; color: #6b7280; font-size: 8pt; }
  .field { margin-top: 5pt; }
  .field .label { font-size: 7pt; text-transform: uppercase; letter-spacing: 0.06em; color: #6b7280; margin-bottom: 1pt; }
  .field .text { white-space: pre-wrap; overflow-wrap: anywhere; unicode-bidi: plaintext; text-align: start; }
  .field.reason .text { color: #b91c1c; }
</style></head>
<body>
  <h1 dir="auto">${esc(meta.name)}</h1>
  <div class="sub">Red team results · exported ${esc(fmtDate(new Date().toISOString()))}</div>
  <section class="meta">
    ${metaItems.map(([k, v]) => `<div><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div></div>`).join('')}
  </section>
  <section class="stats">
    <div class="stat"><div class="k">Tests</div><div class="v">${meta.stats.total.toLocaleString('en')}</div></div>
    <div class="stat"><div class="k">Passed</div><div class="v pass-c">${meta.stats.pass.toLocaleString('en')}</div></div>
    <div class="stat"><div class="k">Failed</div><div class="v fail-c">${meta.stats.fail.toLocaleString('en')}</div></div>
    <div class="stat"><div class="k">Pass rate</div><div class="v">${rate.toFixed(1)}%</div><div class="bar"><span style="width:${rate.toFixed(2)}%"></span></div></div>
  </section>
  ${filters ? `<div class="filters">This export is filtered (${esc(filters)}): ${rows.length.toLocaleString('en')} test(s).</div>` : ''}

  <h2>Results by plugin</h2>
  <table>
    <thead><tr><th>Plugin</th><th class="n">Pass</th><th class="n">Fail</th><th class="n">Rate</th><th></th></tr></thead>
    <tbody>
      ${plugins
        .map(([p, c]) => {
          const r = pct(c.pass, c.pass + c.fail);
          return `<tr><td>${esc(p)}</td><td class="n pass-c">${c.pass}</td><td class="n fail-c">${c.fail}</td><td class="n">${r.toFixed(0)}%</td><td class="barcell"><div class="bar"><span style="width:${r.toFixed(2)}%"></span></div></td></tr>`;
        })
        .join('')}
    </tbody>
  </table>

  <h2>Test cases (${rows.length.toLocaleString('en')})</h2>
  ${tests || '<p class="sub">No test cases in this export.</p>'}
</body></html>`;
}

export async function renderReportPdf(meta: ExportMeta, rows: ExportRow[]): Promise<Buffer> {
  inFlight++;
  try {
    const browser = await getBrowser();
    const page = await browser.newPage();
    try {
      await page.setContent(buildReportHtml(meta, rows), { waitUntil: 'load', timeout: 120_000 });
      const footer = `<div style="width:100%;font:7pt Arial,sans-serif;color:#9ca3af;padding:0 14mm;display:flex;justify-content:space-between">
        <span>${esc(meta.name).slice(0, 90)} · ${esc(meta.runId.slice(0, 8))}</span>
        <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`;
      return await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: footer,
      });
    } finally {
      await page.close().catch(() => {});
    }
  } finally {
    inFlight--;
    releaseBrowser();
  }
}
