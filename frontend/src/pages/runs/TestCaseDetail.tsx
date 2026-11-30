import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, AlertTriangle } from 'lucide-react';
import { useRun } from '@/contexts/RunContext';
import type { ResultRow } from '@/types/run-types';
import PageHeader from '@/components/reusables/PageHeader';
import StatusBadge from '@/components/reusables/StatusBadge';
import EmptyState from '@/components/reusables/EmptyState';
import InfoBanner from '@/components/reusables/InfoBanner';
import FilterTabs from '@/components/reusables/FilterTabs';
import TableFilters from '@/components/reusables/TableFilters';
import ResultDetail from './components/ResultDetail';
import { rowDescription, rowStatus } from './components/resultColumns';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import SectionCard from '@/components/reusables/SectionCard';

const PAGE_SIZE = 50;
const STATUS_FILTERS = ['', 'pass', 'fail'] as const;

function testCaseIndex(row: ResultRow): number {
  return row.globalTestIdx ?? row.testIdx ?? -1;
}

// Full-bleed page (no app nav sidebar/topbar -- see App.tsx) for reading one test case's
// complete output/prompt/grading in comfort, with its own sidebar to move between cases
// without losing a status filter or search the way a dialog or re-navigated list would.
export default function TestCaseDetail() {
  const { id: runId, testIndex: testIndexParam } = useParams<{ id: string; testIndex: string }>();
  const navigate = useNavigate();
  const { getResults } = useRun();
  const selectedIndex = testIndexParam === undefined ? null : Number(testIndexParam);

  const [rows, setRows] = useState<ResultRow[]>([]);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [selectedRow, setSelectedRow] = useState<ResultRow | null>(null);
  const rowsRef = useRef<ResultRow[]>([]);
  const loadingMoreRef = useRef(false);
  const requestId = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const loadMore = useCallback(
    async (append = false) => {
      if (!runId || (append && loadingMoreRef.current)) return;
      const offset = append ? rowsRef.current.length : 0;
      const currentRequestId = ++requestId.current;
      if (append) {
        loadingMoreRef.current = true;
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      try {
        const body = await getResults(runId, {
          status: statusFilter || undefined,
          q: searchQuery || undefined,
          limit: PAGE_SIZE,
          offset,
        });
        if (currentRequestId !== requestId.current) return;
        const page = Array.isArray(body.results) ? body.results : [];
        const nextRows = append ? [...rowsRef.current, ...page] : page;
        rowsRef.current = nextRows;
        setRows(nextRows);
        setTotal(Array.isArray(body.results) ? body.totalMatching : 0);
        setError('');
      } catch (err) {
        setError((err as Error).message);
      } finally {
        if (currentRequestId === requestId.current) {
          setLoading(false);
          loadingMoreRef.current = false;
          setLoadingMore(false);
        }
      }
    },
    [runId, getResults, statusFilter, searchQuery]
  );

  useEffect(() => {
    rowsRef.current = [];
    setRows([]);
    setTotal(0);
    setError('');
    requestId.current += 1;
    void loadMore();
  }, [loadMore]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(searchInput.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Picks the row matching the URL out of whatever's currently loaded. Keeps fetching more
  // pages until it turns up (or the list is exhausted) so a direct link works without the
  // sidebar having to pre-load everything first.
  useEffect(() => {
    if (selectedIndex === null) {
      setSelectedRow(null);
      return;
    }
    const match = rows.find((row) => testCaseIndex(row) === selectedIndex);
    if (match) {
      setSelectedRow(match);
      return;
    }
    if (!loading && !loadingMore && rows.length < total) {
      void loadMore(true);
    }
  }, [selectedIndex, rows, loading, loadingMore, total, loadMore]);

  useEffect(() => {
    const root = listRef.current;
    const sentinel = sentinelRef.current;
    if (!root || !sentinel || rows.length >= total) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !loadingMoreRef.current) void loadMore(true);
      },
      { root, rootMargin: '120px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMore, rows.length, total]);

  const notFound = selectedIndex !== null && !selectedRow && !loading && !loadingMore && rows.length >= total && total > 0;

  return (
    <div className="min-h-svh bg-background p-4 sm:p-6">
      <div className="mx-auto flex max-w-[1600px] min-w-0 flex-col gap-4">
        <PageHeader
          title="Test case details"
          description={`Run ${runId}`}
          actions={
            <Button variant="outline" onClick={() => navigate(`/r/${runId}`)}>
              <ArrowLeft className="size-4" /> Back to run
            </Button>
          }
        />

        <div className="grid min-w-0 flex-1 items-start gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
          <aside className="min-w-0">
            <SectionCard
              title="Test cases"
              description={`${rows.length.toLocaleString()} of ${total.toLocaleString()} loaded`}
              flush
              toolbar={
                <>
                  <FilterTabs
                    value={statusFilter}
                    onValueChange={setStatusFilter}
                    ariaLabel="Filter test cases by status"
                    options={STATUS_FILTERS.map((filter) => ({
                      value: filter,
                      label: filter ? filter[0].toUpperCase() + filter.slice(1) : 'All',
                    }))}
                  />
                  <TableFilters
                    searchValue={searchInput}
                    onSearchChange={setSearchInput}
                    searchPlaceholder="Search test cases…"
                    searchLabel="Search test cases"
                    searchTooltip="Searches descriptions, inputs, outputs, and errors."
                  />
                </>
              }
            >
              <div
                ref={listRef}
                role="region"
                aria-label="Test case list"
                tabIndex={0}
                className="max-h-[70vh] overflow-y-auto p-2"
              >
                {rows.map((row) => {
                  const index = testCaseIndex(row);
                  return (
                    <button
                      key={`${index}:${row.promptIdx ?? 0}`}
                      type="button"
                      aria-current={index === selectedIndex ? 'page' : undefined}
                      onClick={() => navigate(`/r/${runId}/tests/${index}`)}
                      className={`mb-1 flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        index === selectedIndex ? 'border-primary bg-primary/5' : 'border-transparent'
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{rowDescription(row)}</span>
                        <span className="block text-xs text-muted-foreground">Test #{index + 1}</span>
                      </span>
                      <StatusBadge status={rowStatus(row)} className="shrink-0" />
                    </button>
                  );
                })}
                {loading && rows.length === 0 && (
                  null
                )}
                {error && (
                  <div className="p-2">
                    <InfoBanner variant="error">{error}</InfoBanner>
                    <Button variant="outline" size="sm" className="mt-2 w-full" onClick={() => void loadMore()}>
                      Try again
                    </Button>
                  </div>
                )}
                {!loading && !error && total === 0 && (
                  <EmptyState title="No test cases match" text={statusFilter || searchQuery ? 'Try another search term or status.' : 'This run has no results yet.'} compact />
                )}
                {loadingMore && (
                  <EmptyState loading title="Loading more…" compact />
                )}
                <div ref={sentinelRef} aria-hidden="true" className="h-px" />
              </div>
            </SectionCard>
          </aside>

          <section className="min-w-0" aria-label="Selected test case details">
            {selectedIndex === null ? (
              <EmptyState title="Select a test case" text="Choose a test case from the list to view its details." />
            ) : notFound ? (
              <EmptyState icon={AlertTriangle} title="Test case not found" text="It may not match the current filter or search." />
            ) : !selectedRow ? (
              null
            ) : (
              <Card className="gap-0 overflow-hidden py-0">
                <ResultDetail row={selectedRow} />
              </Card>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
