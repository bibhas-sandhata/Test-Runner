import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, AlertTriangle, FileText, Terminal } from 'lucide-react';
import { useRun } from '@/contexts/RunContext';
import type { ResultRow, RunActivityResponse, ShardActivity } from '@/types/run-types';
import PageHeader from '@/components/reusables/PageHeader';
import StatusBadge from '@/components/reusables/StatusBadge';
import DataTable from '@/components/reusables/DataTable';
import EmptyState from '@/components/reusables/EmptyState';
import FilterTabs from '@/components/reusables/FilterTabs';
import { RESULT_COLUMNS, resultRowKey } from './components/resultColumns';
import { Button } from '@/components/ui/button';
import SectionCard from '@/components/reusables/SectionCard';
import MetaList, { MetaItem } from '@/components/reusables/MetaList';
import InfoBanner from '@/components/reusables/InfoBanner';
import TableFilters from '@/components/reusables/TableFilters';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from '@/components/ui/code-block';

const LIMIT = 50;
const SHARD_PAGE_SIZE = 25;
const LIVE_REFRESH_INTERVAL_MS = 5000;
const IN_PROGRESS_STATUSES = new Set(['generating', 'running', 'pending', 'aggregating']);
const STATUS_FILTERS = ['', 'pass', 'fail'] as const;

export default function ShardDetail() {
  const { id: runId, shardIndex: shardIndexParam } = useParams<{ id: string; shardIndex?: string }>();
  const navigate = useNavigate();
  const { getActivity, getShards } = useRun();
  const selectedShardIndex = shardIndexParam === undefined ? null : Number(shardIndexParam);
  const shardIndex = selectedShardIndex ?? Number.NaN;
  const [shards, setShards] = useState<ShardActivity[]>([]);
  const [totalShards, setTotalShards] = useState(0);
  const [loadingShards, setLoadingShards] = useState(true);
  const [loadingMoreShards, setLoadingMoreShards] = useState(false);
  const [shardListError, setShardListError] = useState('');
  const [activity, setActivity] = useState<RunActivityResponse | null>(null);
  const [results, setResults] = useState<{ rows: ResultRow[]; total: number } | null>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const resultsRef = useRef<{ rows: ResultRow[]; total: number } | null>(null);
  const loadingMoreRef = useRef(false);
  const requestId = useRef(0);
  const logRef = useRef<HTMLPreElement>(null);
  const shardListRef = useRef<HTMLDivElement>(null);
  const shardSentinelRef = useRef<HTMLDivElement>(null);
  const shardsRef = useRef<ShardActivity[]>([]);
  const shardListRequestId = useRef(0);
  const loadingMoreShardsRef = useRef(false);

  const loadShards = useCallback(async (append = false) => {
    if (!runId || (append && loadingMoreShardsRef.current)) return;
    const offset = append ? shardsRef.current.length : 0;
    const currentRequestId = ++shardListRequestId.current;
    if (append) {
      loadingMoreShardsRef.current = true;
      setLoadingMoreShards(true);
    } else {
      setLoadingShards(true);
    }

    try {
      const response = await getShards(runId, { limit: SHARD_PAGE_SIZE, offset });
      if (currentRequestId !== shardListRequestId.current) return;
      const nextShards = append
        ? [...shardsRef.current, ...response.shards]
        : response.shards;
      shardsRef.current = nextShards;
      setShards(nextShards);
      setTotalShards(response.total);
      setShardListError('');
    } catch (err) {
      if (currentRequestId === shardListRequestId.current) {
        setShardListError((err as Error).message);
      }
    } finally {
      if (currentRequestId === shardListRequestId.current) {
        setLoadingShards(false);
        loadingMoreShardsRef.current = false;
        setLoadingMoreShards(false);
      }
    }
  }, [getShards, runId]);

  useEffect(() => {
    shardsRef.current = [];
    setShards([]);
    setTotalShards(0);
    setShardListError('');
    loadingMoreShardsRef.current = false;
    shardListRequestId.current += 1;
    void loadShards();
    return () => {
      shardListRequestId.current += 1;
    };
  }, [loadShards, runId]);

  useEffect(() => {
    if (shardIndexParam !== undefined || shards.length === 0 || !runId) return;
    const initialShard = shards.find((item) => item.status === 'active') ?? shards[0];
    navigate(`/r/${runId}/shards/${initialShard.shardIndex}`, { replace: true });
  }, [navigate, runId, shardIndexParam, shards]);

  useEffect(() => {
    const root = shardListRef.current;
    const sentinel = shardSentinelRef.current;
    if (!root || !sentinel || shards.length >= totalShards) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !loadingMoreShardsRef.current) {
          void loadShards(true);
        }
      },
      { root, rootMargin: '120px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadShards, shards.length, totalShards]);

  const loadActivity = useCallback(async (appendResults = false) => {
    if (!runId || !Number.isInteger(shardIndex) || shardIndex < 0) return;
    if (appendResults && loadingMoreRef.current) return;

    const offset = appendResults ? resultsRef.current?.rows.length ?? 0 : 0;
    const currentRequestId = ++requestId.current;
    loadingMoreRef.current = appendResults;
    setLoadingMore(appendResults);

    try {
      const body = await getActivity(runId, {
        shardIndex,
        status: statusFilter || undefined,
        q: searchQuery || undefined,
        limit: LIMIT,
        offset,
      });
      if (currentRequestId !== requestId.current) return;

      setActivity(body);
      setError('');
      const nextResults = appendResults
        ? { rows: [...(resultsRef.current?.rows ?? []), ...body.results], total: body.totalMatching }
        : { rows: body.results, total: body.totalMatching };
      resultsRef.current = nextResults;
      setResults(nextResults);
    } catch (err) {
      if (currentRequestId === requestId.current) {
        setError((err as Error).message);
      }
    } finally {
      if (currentRequestId === requestId.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [getActivity, runId, shardIndex, statusFilter, searchQuery]);

  useEffect(() => {
    setActivity(null);
    setResults(null);
    setError('');
    setStatusFilter('');
    setSearchInput('');
    setSearchQuery('');
    resultsRef.current = null;
    loadingMoreRef.current = false;
    requestId.current += 1;
  }, [runId, shardIndex]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearchQuery(searchInput.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    resultsRef.current = null;
    setResults(null);
  }, [statusFilter, searchQuery]);

  useEffect(() => {
    void loadActivity();
  }, [loadActivity]);

  useEffect(() => {
    if (!activity || !IN_PROGRESS_STATUSES.has(activity.run.status)) return;
    const timer = window.setInterval(() => void loadActivity(true), LIVE_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [activity?.run.status, loadActivity]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [activity?.log]);

  const shard = activity?.shards.find((item) => item.shardIndex === shardIndex);
  const shardTestCount = shard ? Math.max(0, shard.rangeEnd - shard.rangeStart) : 0;
  const progress = shard && shardTestCount ? Math.min((shard.total / shardTestCount) * 100, 100) : 0;
  const casesCompleted = shard ? shard.pass + shard.fail + shard.errorCount : 0;

  return (
    <div className="min-h-svh bg-background p-4 sm:p-6">
    <div className="mx-auto flex max-w-[1600px] min-w-0 flex-col gap-4">
      <PageHeader
        title="Shard details"
        description={`Run ${runId}`}
        actions={
          <Button variant="outline" onClick={() => navigate(`/r/${runId}`)}>
            <ArrowLeft className="size-4" /> Back to run
          </Button>
        }
      />

      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="min-w-0">
          <SectionCard
            title="Shards"
            description={`${shards.length.toLocaleString()} of ${totalShards.toLocaleString()} loaded`}
            flush
          >
            <div
              ref={shardListRef}
              role="region"
              aria-label="Shard list"
              tabIndex={0}
              className="max-h-[70vh] overflow-y-auto p-2"
            >
              {shards.map((item) => (
                <button
                  key={item.shardIndex}
                  type="button"
                  aria-current={item.shardIndex === selectedShardIndex ? 'page' : undefined}
                  onClick={() => navigate(`/r/${runId}/shards/${item.shardIndex}`)}
                  className={`mb-1 flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors hover:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    item.shardIndex === selectedShardIndex ? 'border-primary bg-primary/5' : 'border-transparent'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">Shard {item.shardIndex + 1}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      Tests {item.rangeStart + 1}–{item.rangeEnd}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <StatusBadge status={item.status} />
                    <span className="mt-1 block text-[11px] tabular-nums text-muted-foreground">
                      {item.total}/{Math.max(0, item.rangeEnd - item.rangeStart)}
                    </span>
                  </span>
                </button>
              ))}
              {loadingShards && shards.length === 0 && (
                null
              )}
              {shardListError && (
                <div className="p-2">
                  <InfoBanner variant="error">{shardListError}</InfoBanner>
                  <Button variant="outline" size="sm" className="mt-2 w-full" onClick={() => void loadShards()}>
                    Try again
                  </Button>
                </div>
              )}
              {!loadingShards && !shardListError && totalShards === 0 && (
                <EmptyState title="No shards" text="This run has no shard jobs." compact />
              )}
              {loadingMoreShards && (
                <EmptyState loading title="Loading more shards…" compact />
              )}
              <div ref={shardSentinelRef} aria-hidden="true" className="h-px" />
            </div>
          </SectionCard>
        </aside>

        <section className="flex min-w-0 flex-col gap-4" aria-label="Selected shard details">
          {selectedShardIndex === null ? (
            <EmptyState loading={loadingShards} title={loadingShards ? 'Loading shards…' : 'Select a shard'} text="Choose a shard from the list to view its details." />
          ) : error && !activity ? (
            <EmptyState icon={AlertTriangle} title="Failed to load shard" text={error} />
          ) : !activity ? (
            null
          ) : !shard ? (
            <EmptyState title="Shard not found" />
          ) : (
            <>
      <SectionCard
        title={
          <span className="flex items-center gap-2">
            Shard status <StatusBadge status={shard.status} />
          </span>
        }
        actions={<span className="text-sm text-muted-foreground">Attempt {shard.attempts}</span>}
      >
        <MetaList>
          <MetaItem label="Progress" className="w-56">
            <div className="flex w-full flex-col gap-2">
              <span className="tabular-nums">{shard.total} / {shardTestCount} tests</span>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${progress}%` }} />
              </div>
            </div>
          </MetaItem>
          <MetaItem label="Passed">
            <span className="tabular-nums text-[var(--success)]">{shard.pass}</span>
          </MetaItem>
          <MetaItem label="Failed">
            <span className="tabular-nums text-destructive">{shard.fail}</span>
          </MetaItem>
          {shard.startedAt && (
            <MetaItem label="Started">{new Date(shard.startedAt).toLocaleString()}</MetaItem>
          )}
          {shard.finishedAt && (
            <MetaItem label="Finished">{new Date(shard.finishedAt).toLocaleString()}</MetaItem>
          )}
        </MetaList>
        {shard.error && <InfoBanner variant="error">{shard.error}</InfoBanner>}
      </SectionCard>

      <SectionCard title="Shard logs" icon={Terminal}>
        <CodeBlock variant={shard.status === 'dead' ? 'destructive' : 'default'} size="sm">
          <CodeBlockHeader>
            <CodeBlockTitle>Process output</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={activity.log} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent ref={logRef} wrap className="max-h-80">
            {activity.log || 'Waiting for process output…'}
          </CodeBlockContent>
        </CodeBlock>
      </SectionCard>

      <SectionCard
        title="Test case results"
        icon={FileText}
        description={
          <>
            {casesCompleted.toLocaleString()} of {shardTestCount.toLocaleString()} tests completed.
            {results && ` Showing ${results.rows.length.toLocaleString()} of ${results.total.toLocaleString()} matching cases.`}
            {' '}Loaded in batches of {LIMIT}.
          </>
        }
        toolbar={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <FilterTabs
              value={statusFilter}
              onValueChange={setStatusFilter}
              ariaLabel="Filter shard results by status"
              options={STATUS_FILTERS.map((filter) => ({
                value: filter,
                label: filter ? filter[0].toUpperCase() + filter.slice(1) : 'All',
              }))}
            />
            <TableFilters
              searchValue={searchInput}
              onSearchChange={setSearchInput}
              searchPlaceholder="Search testcase results…"
              searchLabel="Search shard testcase results"
              searchTooltip="Searches testcase descriptions, inputs, outputs, and errors."
              className="w-full sm:max-w-72"
            />
          </div>
        }
        flush
      >
        {error ? (
          <div className="p-4"><InfoBanner variant="error">{error}</InfoBanner></div>
        ) : !results ? (
          null
        ) : (
          <DataTable
            label={`Shard ${shardIndex + 1} test case results`}
            columns={RESULT_COLUMNS}
            rows={results.rows}
            rowKey={resultRowKey}
            empty={{
              title: statusFilter || searchQuery ? 'No results match these filters' : 'No results for this shard yet',
              text: statusFilter || searchQuery ? 'Try another search term or status.' : undefined,
            }}
            onLoadMore={() => void loadActivity(true)}
            hasMore={results.rows.length < results.total}
            loadingMore={loadingMore}
            onRowClick={(row) => navigate(`/r/${runId}/tests/${row.globalTestIdx ?? row.testIdx}`)}
          />
        )}
      </SectionCard>
            </>
          )}
        </section>
      </div>
    </div>
    </div>
  );
}
