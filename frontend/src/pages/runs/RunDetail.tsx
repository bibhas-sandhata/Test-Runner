import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, Layers3, Play, RefreshCw } from 'lucide-react';
import { useRun } from '@/contexts/RunContext';
import type { ResultRow, ResultStats, RunStatusResponse, ScanTarget } from '@/types/run-types';
import StatusBadge from '@/components/reusables/StatusBadge';
import CopyButton from '@/components/reusables/CopyButton';
import EmptyState from '@/components/reusables/EmptyState';
import InfoBanner from '@/components/reusables/InfoBanner';
import FilterTabs from '@/components/reusables/FilterTabs';
import TableFilters from '@/components/reusables/TableFilters';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import PageHeader from '@/components/reusables/PageHeader';
import MetaList, { MetaItem } from '@/components/reusables/MetaList';
import ConfirmDialog from '@/components/reusables/ConfirmDialog';
import DialogTitleHeader from '@/components/reusables/DialogTitleHeader';
import EvalResultsTable from './components/EvalResultsTable';
import RunProgress from './components/RunProgress';
import TestCasesPanel from './components/TestCasesPanel';
import RunConfigPanel from './components/RunConfigPanel';
import TranslatePageButton from '@/components/reusables/TranslatePageButton';
import { rowAttack, rowOutput, rowReason } from './components/resultColumns';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import ExportMenu, { type ExportFormat } from '@/components/reusables/ExportMenu';
import { getBaseUrl } from '@/api/client';

const LIVE_REFRESH_INTERVAL_MS = 5000;
const IN_PROGRESS_STATUSES = new Set(['generating', 'running', 'pending', 'aggregating']);
const CANCELLABLE_STATUSES = new Set(['generating', 'generated', 'running']);
// promptfoo's own filter names.
const STATUS_FILTERS = [
  { value: '', label: 'All' },
  { value: 'fail', label: 'Failures' },
  { value: 'pass', label: 'Passes' },
];

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function targetLabel(target: ScanTarget | null): string {
  if (!target || (target.type === 'provider' && target.providerId === 'default')) return 'Org Azure';
  switch (target.type) {
    case 'provider':
      return target.providerId;
    case 'http':
      return `HTTP · ${target.url.replace(/^https?:\/\//, '')}`;
    case 'websocket':
      return `WebSocket · ${target.url.replace(/^wss?:\/\//, '')}`;
    case 'custom':
      return `Script · ${target.script}`;
  }
}

function targetTitle(target: ScanTarget | null): string {
  if (!target) return 'Org Azure deployment';
  if (target.type === 'http') return `${target.method} ${target.url}`;
  if (target.type === 'websocket') return target.url;
  return targetLabel(target);
}

function ListLink({ items, noun, plural, onOpen }: { items: string[] | null; noun: string; plural?: string; onOpen: () => void }) {
  if (!items?.length) return <span className="text-muted-foreground">—</span>;
  return (
    <button type="button" onClick={onOpen} className="text-primary underline decoration-primary/30 decoration-1 underline-offset-2 hover:decoration-primary">
      {items.length} {items.length === 1 ? noun : plural ?? `${noun}s`}
    </button>
  );
}

export default function RunDetail() {
  const { t } = useTranslation();
  const { id: runId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { getRun, retryFailed, getResults, startRun, cancelRun, resendCallback } = useRun();
  const [status, setStatus] = useState<RunStatusResponse | null>(null);
  const [error, setError] = useState('');
  const [acting, setActing] = useState(false);
  const [tab, setTab] = useState<'results' | 'testcases' | 'config' | null>(null);
  const [listDialog, setListDialog] = useState<'plugins' | 'strategies' | null>(null);

  const [statusFilter, setStatusFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [results, setResults] = useState<{ rows: ResultRow[]; total: number; stats: ResultStats | null } | null>(null);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [resultsError, setResultsError] = useState('');
  const requestId = useRef(0);

  const loadRun = useCallback(async () => {
    if (!runId) return;
    try {
      setStatus(await getRun(runId));
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, [getRun, runId]);

  useEffect(() => {
    setStatus(null);
    setError('');
    void loadRun();
  }, [loadRun]);

  const runStatus = status?.run.status;
  const inProgress = !!runStatus && IN_PROGRESS_STATUSES.has(runStatus);

  useEffect(() => {
    if (!inProgress) return;
    const timer = window.setInterval(() => void loadRun(), LIVE_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [loadRun, inProgress]);

  const loadResults = useCallback(async () => {
    if (!runId) return;
    const current = ++requestId.current;
    setResultsLoading(true);
    try {
      const body = await getResults(runId, {
        status: statusFilter || undefined,
        q: searchQuery || undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      if (current !== requestId.current) return;
      const rows = Array.isArray(body.results) ? body.results : [];
      setResults({ rows, total: Array.isArray(body.results) ? body.totalMatching : 0, stats: body.stats ?? null });
      setResultsError('');
    } catch (err) {
      if (current === requestId.current) setResultsError((err as Error).message);
    } finally {
      if (current === requestId.current) setResultsLoading(false);
    }
  }, [runId, getResults, statusFilter, searchQuery, page, pageSize]);

  useEffect(() => {
    void loadResults();
  }, [loadResults]);

  // Results keep arriving while shards run.
  useEffect(() => {
    if (!inProgress) return;
    const timer = window.setInterval(() => void loadResults(), LIVE_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [inProgress, loadResults]);

  // One final refresh when the run settles, so the last shard's rows appear.
  useEffect(() => {
    if (runStatus && !IN_PROGRESS_STATUSES.has(runStatus)) void loadResults();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runStatus]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchInput]);


  async function act(fn: () => Promise<unknown>) {
    setActing(true);
    try {
      await fn();
      await loadRun();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setActing(false);
    }
  }

  if (error && !status) return <EmptyState icon={AlertTriangle} title="Failed to load run" text={error} />;
  if (!status) return null; // the top loader shows progress

  const { run } = status;
  const createdAt = new Date(run.created_at);
  const endedAt = run.completed_at ? new Date(run.completed_at) : null;
  const resultProvider = results?.rows[0]?.provider as { id?: string; label?: string } | undefined;
  const providerId = resultProvider?.label || resultProvider?.id || null;
  const strategyIds = run.strategies?.map((s) => (typeof s === 'string' ? s : s.id)) ?? null;
  const activeTab = tab ?? ((results?.stats?.total ?? 0) > 0 ? 'results' : 'testcases');

  return (
    <>
      <div className="flex flex-col gap-4">
        <PageHeader
          parent={{ label: 'Runs', to: '/test-runs' }}
          title={run.name || run.purpose || 'Untitled scan'}
          badge={<StatusBadge status={run.status} />}
          actions={
            <>
              {run.status === 'generated' && (
                <Button disabled={acting} onClick={() => act(() => startRun(run.id))}>
                  <Play className="size-4" />
                  Run {run.total_tests.toLocaleString()} test cases
                </Button>
              )}
              {run.status === 'complete_with_failures' && (
                <Button variant="outline" disabled={acting} onClick={() => act(() => retryFailed(run.id))}>
                  <RefreshCw className={`size-4 ${acting ? 'animate-spin' : ''}`} />
                  Retry failed shards
                </Button>
              )}
              {CANCELLABLE_STATUSES.has(run.status) && (
                <ConfirmDialog
                  trigger={<Button variant="destructiveOutline" disabled={acting} />}
                  title="Cancel this scan?"
                  description="Are you sure you want to cancel this scan? Queued test cases are dropped and shards already running stop after their current batch. This can't be undone."
                  confirmLabel="Cancel scan"
                  cancelLabel="Keep running"
                  destructive
                  onConfirm={() => act(() => cancelRun(run.id))}
                >
                  {t('actions.cancel')}
                </ConfirmDialog>
              )}
              <Button variant="outline" onClick={() => navigate(`/r/${run.id}/shards`)}>
                <Layers3 className="size-4" />
                {t('actions.shards')}
              </Button>
            </>
          }
        />
        <MetaList>
          <MetaItem label="Run ID" title={run.id}>
            <code className="truncate font-mono text-xs">{run.id.slice(0, 8)}…{run.id.slice(-4)}</code>
            <CopyButton text={run.id} ariaLabel="Copy run ID" iconSize="size-3" className="size-6 shrink-0" />
          </MetaItem>
          <MetaItem label="Date" title={createdAt.toLocaleString()}>
            {createdAt.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
          </MetaItem>
          <MetaItem label="Duration">
            {endedAt && !inProgress ? formatDuration(endedAt.getTime() - createdAt.getTime()) : '—'}
          </MetaItem>
          <MetaItem label="Target" title={targetTitle(run.target)}>
            <span className="max-w-64 truncate">{targetLabel(run.target)}</span>
          </MetaItem>
          <MetaItem label="Grader" title={run.grader?.providerId ?? 'Org Azure deployment'}>
            <span className="max-w-56 truncate">{run.grader?.providerId ?? 'Org Azure'}</span>
          </MetaItem>
          <MetaItem label="Tests">{run.total_tests.toLocaleString()}</MetaItem>
          <MetaItem label="Plugins">
            <ListLink items={run.plugins} noun="plugin" onOpen={() => setListDialog('plugins')} />
          </MetaItem>
          <MetaItem label="Strategies">
            <ListLink items={strategyIds} noun="strategy" plural="strategies" onOpen={() => setListDialog('strategies')} />
          </MetaItem>
          <MetaItem label="Workers" title="Most of this run's jobs that run at once">
            {run.max_workers ? `max ${run.max_workers}` : 'No limit'}
          </MetaItem>
          {run.callback_url && (
            <MetaItem label="Callback" title={run.callback_error || run.callback_url}>
              <span className={run.callback_status === 'failed' ? 'text-destructive' : undefined}>
                {run.callback_status ?? 'on finish'}
              </span>
              {['complete', 'complete_with_failures', 'failed', 'cancelled'].includes(run.status) && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-1.5 text-xs"
                  disabled={acting}
                  onClick={() => act(() => resendCallback(run.id))}
                >
                  Resend
                </Button>
              )}
            </MetaItem>
          )}
        </MetaList>
      </div>

      <Dialog open={listDialog !== null} onOpenChange={(open) => !open && setListDialog(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogTitleHeader
            title={listDialog === 'strategies' ? 'Strategies' : 'Plugins'}
            description={
              listDialog === 'strategies'
                ? 'How generated attacks were delivered to the target.'
                : 'Vulnerability categories test cases were generated for.'
            }
          />
          <ul className="flex max-h-[60vh] flex-col divide-y overflow-y-auto rounded-lg border">
            {((listDialog === 'strategies' ? strategyIds : run.plugins) ?? []).map((item) => (
              <li key={item} className="px-3 py-2 font-mono text-sm">
                {item}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      {error && <InfoBanner variant="error">{error}</InfoBanner>}
      {run.status === 'failed' && <InfoBanner variant="error">{run.error || 'The run failed before any test cases could execute.'}</InfoBanner>}
      {run.status === 'cancelled' && <InfoBanner>This run was cancelled.</InfoBanner>}
      {['generating', 'running', 'aggregating'].includes(run.status) && <RunProgress status={status} />}

      {run.status !== 'generating' && (
        <Tabs value={activeTab} onValueChange={(v) => setTab(v as 'results' | 'testcases' | 'config')}>
          <TabsList>
            <TabsTrigger value="results">
              {t('run.tabs.results')}{results?.stats ? <span className="ml-1.5 tabular-nums text-muted-foreground">{(results.stats.pass + results.stats.fail).toLocaleString()}</span> : null}
            </TabsTrigger>
            <TabsTrigger value="testcases">
              {t('run.tabs.testCases')}<span className="ml-1.5 tabular-nums text-muted-foreground">{run.total_tests.toLocaleString()}</span>
            </TabsTrigger>
            <TabsTrigger value="config">{t('run.tabs.configuration')}</TabsTrigger>
          </TabsList>
          <TabsContent value="config" className="mt-3">
            <RunConfigPanel run={run as unknown as Record<string, unknown>} />
          </TabsContent>
          <TabsContent value="testcases" className="mt-3">
            <TestCasesPanel runId={run.id} />
          </TabsContent>
          <TabsContent value="results" className="mt-3">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <FilterTabs
              value={statusFilter}
              onValueChange={(v) => {
                setStatusFilter(v);
                setPage(1);
              }}
              ariaLabel="Filter results"
              options={STATUS_FILTERS.map((f) => {
                const s = results?.stats;
                const count = !s ? undefined : f.value === 'pass' ? s.pass : f.value === 'fail' ? s.fail : s.total;
                return { ...f, count };
              })}
            />
            <TableFilters
              searchValue={searchInput}
              onSearchChange={setSearchInput}
              searchPlaceholder="Search…"
              searchLabel="Search results"
              searchTooltip="Searches attacks, outputs and grader reasons."
              className="ml-auto w-full sm:w-72 [&>div]:max-w-none"
            />
            <TranslatePageButton
              texts={(results?.rows ?? []).flatMap((r) => [rowAttack(r), rowOutput(r), rowReason(r)]).filter(Boolean)}
            />
            <ExportMenu
              disabled={!results || results.total === 0}
              note={
                statusFilter || searchQuery
                  ? `Exports the ${(results?.total ?? 0).toLocaleString()} result${results?.total === 1 ? '' : 's'} matching your filters`
                  : `Exports all ${(results?.total ?? 0).toLocaleString()} result${results?.total === 1 ? '' : 's'}`
              }
              buildUrl={(format: ExportFormat) => {
                const params = new URLSearchParams({ format });
                if (statusFilter) params.set('status', statusFilter);
                if (searchQuery) params.set('q', searchQuery);
                return `${getBaseUrl().replace(/\/$/, '')}/runs/${run.id}/export?${params.toString()}`;
              }}
            />
          </div>
          {resultsError ? (
            <InfoBanner variant="error">{resultsError}</InfoBanner>
          ) : (
            <EvalResultsTable
              rows={results?.rows ?? []}
              totalMatching={results?.total ?? 0}
              stats={results?.stats ?? null}
              providerLabel={providerId}
              promptPreview={run.prompt}
              page={page}
              pageSize={pageSize}
              onPage={setPage}
              onPageSize={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              onOpen={(row) => navigate(`/r/${run.id}/tests/${row.globalTestIdx ?? row.testIdx}`)}
              loading={resultsLoading && !results}
              emptyText={
                statusFilter || searchQuery
                  ? 'No results match these filters'
                  : run.status === 'generated'
                    ? 'Start the run to see results -- the generated test cases are in the Test cases tab.'
                    : inProgress
                      ? 'Results appear as shards finish…'
                      : 'No results'
              }
            />
          )}
        </div>
          </TabsContent>
        </Tabs>
      )}
    </>
  );
}
