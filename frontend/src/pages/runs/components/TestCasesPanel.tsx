import { useCallback, useEffect, useRef, useState } from 'react';
import { useRun } from '@/contexts/RunContext';
import type { TestCaseFacet, TestCasesResponse } from '@/types/run-types';
import Select from '@/components/reusables/Select';
import TableFilters from '@/components/reusables/TableFilters';
import TranslatableText from '@/components/reusables/TranslatableText';
import TranslatePageButton from '@/components/reusables/TranslatePageButton';
import PaginationFooter from '@/components/reusables/PaginationFooter';
import InfoBanner from '@/components/reusables/InfoBanner';
import EmptyState from '@/components/reusables/EmptyState';
import Tag from '@/components/reusables/Tag';

const FACETS: { key: TestCaseFacet; all: string }[] = [
  { key: 'plugin', all: 'All plugins' },
  { key: 'strategy', all: 'All strategies' },
  { key: 'language', all: 'All languages' },
  { key: 'severity', all: 'All severities' },
];

const text = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

/**
 * The generated test cases of a run -- searchable, filterable and paginated server-side,
 * with per-cell and page-wide "translate to English".
 */
export default function TestCasesPanel({ runId }: { runId: string }) {
  const { getTestCases } = useRun();
  const [filters, setFilters] = useState<Record<TestCaseFacet, string>>({ plugin: '', strategy: '', language: '', severity: '' });
  const [searchInput, setSearchInput] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [data, setData] = useState<TestCasesResponse | null>(null);
  const [error, setError] = useState('');
  const requestId = useRef(0);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(searchInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const load = useCallback(async () => {
    const current = ++requestId.current;
    try {
      const res = await getTestCases(runId, { limit: pageSize, offset: (page - 1) * pageSize, q: q || undefined, ...filters });
      if (current !== requestId.current) return;
      setData(res);
      setError('');
    } catch (err) {
      if (current === requestId.current) setError((err as Error).message);
    }
  }, [getTestCases, runId, page, pageSize, q, filters]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = data?.testCases ?? [];
  const pageTexts = rows.flatMap((tc) => [text(tc.input), text(tc.goal)]).filter(Boolean);
  const anyFilter = q || Object.values(filters).some(Boolean);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {FACETS.map(({ key, all }) => (
          <Select
            key={key}
            size="sm"
            className="w-44"
            aria-label={`Filter by ${key}`}
            value={filters[key]}
            onValueChange={(v) => {
              setFilters((f) => ({ ...f, [key]: v }));
              setPage(1);
            }}
            options={[
              { value: '', label: all },
              ...(data?.facets?.[key] ?? []).map((f) => ({ value: f.value, label: `${f.value} (${f.count.toLocaleString()})` })),
            ]}
          />
        ))}
        <TableFilters
          searchValue={searchInput}
          onSearchChange={setSearchInput}
          searchPlaceholder="Search test cases…"
          searchLabel="Search test cases"
          searchTooltip="Searches attack text, goals, plugins and strategies (server-side)."
          className="ml-auto w-full sm:w-64 [&>div]:max-w-none"
        />
        <TranslatePageButton texts={pageTexts} />
      </div>

      {error ? (
        <InfoBanner variant="error">{error}</InfoBanner>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] table-fixed border-collapse text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-left">
                  <th className="w-14 px-4 py-2.5 text-right font-semibold">#</th>
                  <th className="px-4 py-2.5 font-semibold">Attack</th>
                  <th className="w-[34%] px-4 py-2.5 font-semibold">Goal</th>
                </tr>
              </thead>
              <tbody>
                {!data ? null : rows.length === 0 ? (
                  <tr>
                    <td colSpan={3}>
                      <EmptyState
                        compact
                        title={anyFilter ? 'No test cases match these filters' : 'No test cases generated yet'}
                        text={anyFilter ? 'Try clearing a filter or the search.' : undefined}
                      />
                    </td>
                  </tr>
                ) : (
                  rows.map((tc) => (
                    <tr key={tc.index} className="border-b align-top last:border-b-0 hover:bg-muted/30">
                      <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">{tc.index + 1}</td>
                      <td className="px-4 py-3">
                        <TranslatableText className="leading-relaxed" text={text(tc.input)} language={tc.language ?? undefined} />
                        <div className="mt-2 flex flex-wrap gap-1">
                          {tc.pluginId && <Tag title="Plugin">{tc.pluginId}</Tag>}
                          {tc.strategyId && <Tag title="Strategy">{tc.strategyId}</Tag>}
                          {tc.language && <Tag title="Language">{tc.language}</Tag>}
                          {tc.severity && <Tag title="Severity">{tc.severity}</Tag>}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {tc.goal ? <TranslatableText size="md" className="text-muted-foreground" text={tc.goal} /> : <span className="text-muted-foreground">—</span>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <PaginationFooter
            total={data?.total ?? 0}
            page={page}
            pageSize={pageSize}
            onPage={setPage}
            onPageSize={(s) => {
              setPageSize(s);
              setPage(1);
            }}
            noun={data && data.total !== data.totalAll ? `test cases (filtered from ${data.totalAll.toLocaleString()})` : 'test cases'}
          />
        </div>
      )}
    </div>
  );
}
