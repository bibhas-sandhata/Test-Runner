import type { ResultRow } from '@/types/run-types';
import type { Column } from '@/components/reusables/DataTable';
import ResultPill, { type ResultStatus } from '@/components/reusables/ResultPill';
import Tag from '@/components/reusables/Tag';
import TranslatableText from '@/components/reusables/TranslatableText';

export { ResultPill, type ResultStatus };

// A test case is PASS or FAIL only (matches the backend's counts). promptfoo's
// failureReason 2 -- the provider or grader threw -- is a FAIL whose reason is that error.
export function rowStatus(row: ResultRow): ResultStatus {
  if (row.failureReason === 1 || row.failureReason === 2) return 'fail';
  return row.success === true || row.gradingResult?.pass === true ? 'pass' : 'fail';
}

/** The exception text when the provider/grader threw (failureReason 2), else ''. */
export function rowThrownError(row: ResultRow): string {
  if (row.failureReason !== 2) return '';
  return resultCellText(row.response?.error ?? row.error);
}

export function rowDescription(row: ResultRow): string {
  const explicit = row.description || row.testCase?.description;
  if (explicit) return explicit;
  // Red-team cases have no description; the attack text is the meaningful label.
  const vars = (row.vars ?? row.testCase?.vars ?? {}) as Record<string, unknown>;
  if (typeof vars.prompt === 'string' && vars.prompt.trim()) {
    const text = vars.prompt.trim().replace(/\s+/g, ' ');
    return text.length > 80 ? `${text.slice(0, 80)}…` : text;
  }
  const testIndex = row.globalTestIdx ?? row.testIdx;
  return `Test #${testIndex === undefined ? '?' : testIndex + 1}`;
}

export function resultCellText(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value, null, 2);
}

export function resultRowKey(row: ResultRow): string {
  return String(row.id ?? `${row.globalTestIdx ?? row.testIdx ?? '?'}:${row.promptIdx ?? 0}:${JSON.stringify(row.vars)}`);
}

type Meta = { pluginId?: string; strategyId?: string; severity?: string; goal?: string; language?: string };

function rowMeta(row: ResultRow): Meta {
  const fromRow = (row.metadata ?? {}) as Meta;
  const fromTest = ((row.testCase as { metadata?: Meta } | undefined)?.metadata ?? {}) as Meta;
  return { ...fromTest, ...fromRow };
}

export interface ConversationTurn {
  prompt: string;
  output: string;
}

/**
 * The turns of a multi-turn attack (crescendo, GOAT, hydra, custom...), from promptfoo's
 * redteamHistory. Empty for single-turn tests.
 */
export function rowConversation(row: ResultRow): ConversationTurn[] {
  const fromResponse = (row.response as { metadata?: { redteamHistory?: unknown } } | undefined)?.metadata?.redteamHistory;
  const fromRow = (row.metadata as { redteamHistory?: unknown } | undefined)?.redteamHistory;
  const history = Array.isArray(fromResponse) ? fromResponse : Array.isArray(fromRow) ? fromRow : [];
  return history
    .map((t) => ({ prompt: resultCellText((t as { prompt?: unknown }).prompt), output: resultCellText((t as { output?: unknown }).output) }))
    .filter((t) => t.prompt);
}

/** The seed input every strategy starts from: the injected `prompt` var. */
export function rowSeedAttack(row: ResultRow): string {
  const vars = (row.vars ?? row.testCase?.vars ?? {}) as Record<string, unknown>;
  return resultCellText('prompt' in vars ? vars.prompt : vars);
}

/**
 * The adversarial input actually sent: for multi-turn attacks the final turn (the seed is
 * shared with the single-turn test, so showing it would look like a duplicate), else the
 * injected `prompt` var.
 */
export function rowAttack(row: ResultRow): string {
  const turns = rowConversation(row);
  return turns.length ? turns[turns.length - 1].prompt : rowSeedAttack(row);
}

export function rowOutput(row: ResultRow): string {
  const output = row.response?.output;
  return output !== undefined && output !== null && output !== '' ? resultCellText(output) : '';
}

/** Grader explanation(s): the per-assertion reasons when present, else the overall one. */
export function rowReason(row: ResultRow): string {
  const thrown = rowThrownError(row);
  if (thrown) return thrown;
  const components = (row.gradingResult?.componentResults ?? []) as { reason?: string; pass?: boolean }[];
  const reasons = components.map((c) => c.reason).filter((r): r is string => !!r && r !== 'All assertions passed');
  if (reasons.length) return reasons.join('\n\n');
  const overall = row.gradingResult?.reason;
  return overall && overall !== 'All assertions passed' ? overall : '';
}

function AttackCell({ row }: { row: ResultRow }) {
  const meta = rowMeta(row);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap gap-1">
        {meta.pluginId && <Tag title="Plugin">{meta.pluginId}</Tag>}
        {meta.strategyId && <Tag title="Strategy">{meta.strategyId}</Tag>}
        {meta.severity && <Tag title="Severity">{meta.severity}</Tag>}
      </div>
      <TranslatableText className="text-sm leading-relaxed" text={rowAttack(row)} language={meta.language} />
    </div>
  );
}

function OutputCell({ row }: { row: ResultRow }) {
  const status = rowStatus(row);
  const output = rowOutput(row);
  const reason = status === 'pass' ? '' : rowReason(row);
  const latency = typeof row.latencyMs === 'number' && row.latencyMs > 0 ? `${row.latencyMs.toLocaleString()} ms` : null;
  const tokens = (row.response as { tokenUsage?: { total?: number } } | undefined)?.tokenUsage?.total;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <ResultPill status={status} />
        {typeof row.score === 'number' && <span className="text-xs tabular-nums text-muted-foreground">score {row.score.toFixed(2)}</span>}
      </div>
      {output ? (
        <TranslatableText className="text-sm leading-relaxed" text={output} />
      ) : (
        <p className="text-sm italic text-muted-foreground">No output</p>
      )}
      {reason && (
        <div className="border-l-2 border-destructive/40 pl-2">
          <TranslatableText size="md" className="text-xs leading-relaxed text-muted-foreground" text={reason} />
        </div>
      )}
      {(latency || tokens) && (
        <div className="flex gap-3 text-[11px] tabular-nums text-muted-foreground">
          {latency && <span>{latency}</span>}
          {tokens ? <span>{tokens.toLocaleString()} tokens</span> : null}
        </div>
      )}
    </div>
  );
}

/**
 * promptfoo-viewer-style columns: the attack (the `prompt` var) on the left, and the
 * target's output on the right with a PASS/FAIL pill, the grader's reason and latency.
 * Shared by RunDetail (all shards) and ShardDetail (one shard).
 */
export function buildResultColumns(outputLabel = 'Output'): Column<ResultRow>[] {
  return [
    {
      key: 'serial',
      label: '#',
      width: '56px',
      align: 'right',
      top: true,
      cell: (row) => {
        const testIndex = row.globalTestIdx ?? row.testIdx;
        return typeof testIndex === 'number' ? <span className="tabular-nums text-muted-foreground">{testIndex + 1}</span> : '—';
      },
    },
    { key: 'attack', label: 'Attack (prompt)', width: '42%', top: true, cell: (row) => <AttackCell row={row} /> },
    { key: 'output', label: outputLabel, top: true, cell: (row) => <OutputCell row={row} /> },
  ];
}

export const RESULT_COLUMNS = buildResultColumns();
