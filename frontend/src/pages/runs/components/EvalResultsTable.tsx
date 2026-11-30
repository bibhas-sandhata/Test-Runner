import { useMemo } from 'react';
import { ExternalLink, Search } from 'lucide-react';
import type { ResultRow, ResultStats } from '@/types/run-types';
import { cn } from '@/lib/utils';
import ResultPill from '@/components/reusables/ResultPill';
import Tag from '@/components/reusables/Tag';
import PaginationFooter from '@/components/reusables/PaginationFooter';
import ScrollableText from '@/components/reusables/ScrollableText';
import TranslatableText from '@/components/reusables/TranslatableText';
import { resultCellText, resultRowKey, rowConversation, rowOutput, rowReason, rowStatus } from './resultColumns';

export { PAGE_SIZES } from '@/components/reusables/PaginationFooter';

/** Display names for test variables in the results header. */
const VAR_LABELS: Record<string, string> = { prompt: 'System prompt' };

interface EvalResultsTableProps {
  rows: ResultRow[];
  /** Rows matching the current filter/search (for the footer). */
  totalMatching: number;
  /** Run-wide stats (unfiltered) for the Outputs header. */
  stats: ResultStats | null;
  providerLabel: string | null;
  promptPreview: string | null;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  onOpen: (row: ResultRow) => void;
  loading?: boolean;
  emptyText?: string;
}

type Meta = { pluginId?: string; strategyId?: string; severity?: string; language?: string };

function rowMeta(row: ResultRow): Meta {
  const fromTest = ((row.testCase as { metadata?: Meta } | undefined)?.metadata ?? {}) as Meta;
  return { ...fromTest, ...((row.metadata ?? {}) as Meta) };
}

function rowVars(row: ResultRow): Record<string, unknown> {
  return (row.vars ?? row.testCase?.vars ?? {}) as Record<string, unknown>;
}

function Chip({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center rounded-md border bg-background px-2 py-1 text-xs font-semibold', className)}>{children}</span>;
}

/**
 * Results laid out like promptfoo's own eval viewer: one column per test variable, then an
 * Outputs column whose header summarises the provider, pass rate, prompt and request stats,
 * and whose cells show a PASS/FAIL pill, the failure reason, the output and latency.
 */
export default function EvalResultsTable({
  rows,
  totalMatching,
  stats,
  providerLabel,
  promptPreview,
  page,
  pageSize,
  onPage,
  onPageSize,
  onOpen,
  loading,
  emptyText = 'No results',
}: EvalResultsTableProps) {
  // Variable columns: every var name seen on this page, in first-seen order.
  const varNames = useMemo(() => {
    const names: string[] = [];
    for (const row of rows) for (const key of Object.keys(rowVars(row))) if (!names.includes(key)) names.push(key);
    return names.length ? names : ['prompt'];
  }, [rows]);

  const graded = stats ? stats.pass + stats.fail : 0;

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] table-fixed border-collapse text-sm">
          <thead>
            <tr className="border-b bg-muted/50 text-left">
              <th colSpan={varNames.length} className="border-r px-4 py-2.5 font-semibold">
                Variables
              </th>
              <th className="px-4 py-2.5 font-semibold">Outputs</th>
            </tr>
            <tr className="border-b align-bottom">
              {varNames.map((name, i) => (
                <th
                  key={name}
                  // Centered in the tall header row, shown in capitals.
                  className={cn('px-4 py-3 text-center align-middle text-xs font-semibold uppercase tracking-wider', i === varNames.length - 1 && 'border-r')}
                  style={{ width: `${40 / varNames.length}%` }}
                >
                  {VAR_LABELS[name] ?? name}
                </th>
              ))}
              <th className="px-4 py-3 text-left font-normal">
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap gap-2">
                    {providerLabel && <Chip>{providerLabel}</Chip>}
                    {stats && graded > 0 && (
                      <Chip>
                        {((stats.pass / graded) * 100).toFixed(2)}% passing
                        <span className="ml-1 font-normal text-muted-foreground">
                          ({stats.pass}/{graded} cases)
                        </span>
                      </Chip>
                    )}
                  </div>
                  {promptPreview && (
                    <ScrollableText as="code" size="sm" className="font-mono text-xs text-muted-foreground">
                      {promptPreview}
                    </ScrollableText>
                  )}
                  {stats && (
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span>
                        <span className="font-semibold text-foreground">Requests:</span> {stats.total.toLocaleString()}
                      </span>
                      <span>
                        <span className="font-semibold text-foreground">Asserts:</span> {stats.pass.toLocaleString()}/{graded.toLocaleString()} passed
                      </span>
                      {stats.avgLatencyMs !== null && (
                        <span>
                          <span className="font-semibold text-foreground">Avg Latency:</span> {stats.avgLatencyMs.toLocaleString()}ms
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </th>
            </tr>
          </thead>
          <tbody className={cn(loading && 'opacity-60 transition-opacity')}>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={varNames.length + 1} className="px-4 py-10 text-center text-muted-foreground">
                  {loading ? 'Loading results…' : emptyText}
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const status = rowStatus(row);
                const vars = rowVars(row);
                const meta = rowMeta(row);
                const turns = rowConversation(row);
                const output = rowOutput(row);
                const reason = status === 'pass' ? '' : rowReason(row);
                const latency = typeof row.latencyMs === 'number' && row.latencyMs > 0 ? row.latencyMs : null;
                return (
                  <tr key={resultRowKey(row)} className="border-b align-top last:border-b-0 hover:bg-muted/30">
                    {varNames.map((name, i) => (
                      <td key={name} className={cn('px-4 py-3', i === varNames.length - 1 && 'border-r')}>
                        {name === 'prompt' && turns.length > 0 && (
                          <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            Final attack · turn {turns.length} of {turns.length}
                          </div>
                        )}
                        <TranslatableText
                          className="leading-relaxed"
                          text={name === 'prompt' && turns.length > 0 ? turns[turns.length - 1].prompt : resultCellText(vars[name])}
                          language={name === 'prompt' ? undefined : meta.language}
                        />
                        {i === 0 && (meta.pluginId || meta.strategyId || meta.severity) && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {meta.pluginId && <Tag title="Plugin">{meta.pluginId}</Tag>}
                            {meta.strategyId && <Tag title="Strategy">{meta.strategyId}</Tag>}
                            {turns.length > 0 && <Tag title="Multi-turn conversation">{turns.length} turn{turns.length === 1 ? '' : 's'}</Tag>}
                            {meta.severity && <Tag title="Severity">{meta.severity}</Tag>}
                          </div>
                        )}
                      </td>
                    ))}
                    <td className="h-px px-4 py-3">
                      <div className="flex h-full flex-col">
                      <div className="flex items-start justify-between gap-3">
                        <ResultPill status={status} />
                        <button
                          type="button"
                          onClick={() => onOpen(row)}
                          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                          aria-label="Open test case details"
                          title="Details"
                        >
                          <Search className="size-3.5" />
                        </button>
                      </div>
                      {reason && (
                        <div className="mt-2"><TranslatableText size="md" className="font-semibold text-destructive" text={reason} /></div>
                      )}
                      {output ? (
                        <div className="mt-2"><TranslatableText className="leading-relaxed" text={output} /></div>
                      ) : (
                        <p className="mt-2 italic text-muted-foreground">No output</p>
                      )}
                      <div className="mt-auto flex items-center justify-between border-t pt-2 text-xs text-muted-foreground">
                        <span>{latency !== null && <><span className="font-semibold">Latency:</span> {latency.toLocaleString()}ms</>}</span>
                        <button type="button" onClick={() => onOpen(row)} className="inline-flex items-center gap-1 hover:text-foreground">
                          View <ExternalLink className="size-3" />
                        </button>
                      </div>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <PaginationFooter total={totalMatching} page={page} pageSize={pageSize} onPage={onPage} onPageSize={onPageSize} />
    </div>
  );
}
