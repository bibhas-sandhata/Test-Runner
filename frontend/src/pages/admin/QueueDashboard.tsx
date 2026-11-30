import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PlayCircle,
  AlertCircle,
  CheckCircle2,
  Clock3,
  Layers3,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  Timer,
} from 'lucide-react';
import { apiRequest } from '@/api/client';
import PageHeader from '@/components/reusables/PageHeader';
import StatusBadge from '@/components/reusables/StatusBadge';
import DataTable, { type Column } from '@/components/reusables/DataTable';
import CopyButton from '@/components/reusables/CopyButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import SectionCard from '@/components/reusables/SectionCard';
import MetaList, { MetaItem } from '@/components/reusables/MetaList';
import TableFilters from '@/components/reusables/TableFilters';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import FilterTabs from '@/components/reusables/FilterTabs';
import InfoBanner from '@/components/reusables/InfoBanner';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import StatCard from '@/components/reusables/StatCard';

type JobState = 'waiting' | 'active' | 'completed' | 'failed' | 'delayed' | 'paused';
type QueueCounts = Partial<Record<JobState, number>> & Record<string, number>;

interface QueueJob {
  id: string;
  name: string;
  data: unknown;
  progress: number | object;
  attemptsMade: number;
  attempts: number;
  timestamp: number;
  processedOn: number | null;
  finishedOn: number | null;
  delay: number;
  failedReason: string | null;
  stacktrace: string[];
  returnvalue: unknown;
}

interface QueueJobsResponse {
  name: string;
  state: JobState;
  counts: QueueCounts;
  paused: boolean;
  total: number;
  limit: number;
  offset: number;
  jobs: QueueJob[];
}

const JOB_STATES: { value: JobState; label: string; icon: typeof Clock3 }[] = [
  { value: 'waiting', label: 'Waiting', icon: Clock3 },
  { value: 'active', label: 'Active', icon: PlayCircle },
  { value: 'completed', label: 'Completed', icon: CheckCircle2 },
  { value: 'failed', label: 'Failed', icon: AlertCircle },
  { value: 'delayed', label: 'Delayed', icon: Timer },
  { value: 'paused', label: 'Paused', icon: Pause },
];

const PAGE_SIZE = 25;
const REFRESH_INTERVAL_MS = 5000;

function formatDate(timestamp: number | null): string {
  return timestamp ? new Date(timestamp).toLocaleString() : '—';
}

function formatDuration(start: number, end: number | null): string {
  if (!end) return 'In progress';
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}m ${remainder}s`;
}

function summarizeData(data: unknown): string {
  if (!data || typeof data !== 'object') return String(data ?? 'No job data');
  const record = data as Record<string, unknown>;
  const runId = typeof record.runId === 'string' ? record.runId.slice(0, 8) : null;
  const shardIndex = typeof record.shardIndex === 'number' ? `shard ${record.shardIndex + 1}` : null;
  const rangeStart = typeof record.rangeStart === 'number' ? record.rangeStart : null;
  const rangeEnd = typeof record.rangeEnd === 'number' ? record.rangeEnd : null;
  const range = rangeStart !== null && rangeEnd !== null ? `tests ${rangeStart}–${rangeEnd}` : null;
  const parts = [runId ? `run ${runId}` : null, shardIndex, range].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Queue job';
}



export default function QueueDashboard() {
  const { t } = useTranslation();
  const [queueNames, setQueueNames] = useState<string[] | null>(null);
  const [searchParams] = useSearchParams();
  const [queueName, setQueueName] = useState(() => searchParams.get('queue') ?? '');
  const [state, setState] = useState<JobState>(() => {
    const s = searchParams.get('state');
    return s && ['waiting', 'active', 'completed', 'failed', 'delayed', 'paused'].includes(s) ? (s as JobState) : 'waiting';
  });
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<QueueJobsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState('');
  const [selectedJob, setSelectedJob] = useState<QueueJob | null>(null);
  const requestId = useRef(0);
  const loadingMoreRef = useRef(false);

  const queueLabels = useMemo(
    () => ({
      'promptfoo-shards': 'Single-turn test shards',
      'promptfoo-shards-iterative': 'Iterative tests (1 per job)',
      'promptfoo-shards-multiturn': 'Multi-turn tests (1 per job)',
      'enterprise-push': 'Enterprise push',
      'run-callback': 'CI/CD callbacks',
      'redteam-generate': 'Red-team generation',
    }),
    []
  );

  useEffect(() => {
    let active = true;
    apiRequest<{ queues: string[] }>('/admin/queue')
      .then(({ queues }) => {
        if (!active) return;
        setQueueNames(queues);
        setQueueName((current) => current || queues[0] || '');
      })
      .catch((err) => {
        if (active) {
          setError((err as Error).message);
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const loadJobs = useCallback(
    async (background = false, appendOffset?: number) => {
      if (!queueName) return;
      if (background && loadingMoreRef.current) return;
      const append = appendOffset !== undefined;
      if (append && loadingMoreRef.current) return;
      const currentRequestId = ++requestId.current;
      if (background) setRefreshing(true);
      if (append) {
        loadingMoreRef.current = true;
        setLoadingMore(true);
      }
      try {
        const query = new URLSearchParams({
          state,
          limit: String(PAGE_SIZE),
          offset: String(appendOffset ?? 0),
        });
        if (search) query.set('q', search);
        const response = await apiRequest<QueueJobsResponse>(
          `/admin/queue/${encodeURIComponent(queueName)}/jobs?${query.toString()}`
        );
        if (currentRequestId !== requestId.current) return;
        if (append) {
          setData((current) => {
            if (!current) return response;
            const existingIds = new Set(current.jobs.map((job) => job.id));
            return {
              ...response,
              jobs: [...current.jobs, ...response.jobs.filter((job) => !existingIds.has(job.id))],
            };
          });
        } else if (background) {
          setData((current) => current
            ? {
                ...response,
                jobs: [...response.jobs, ...current.jobs.slice(response.jobs.length)].slice(0, response.total),
              }
            : response);
        } else {
          setData(response);
        }
        setError('');
      } catch (err) {
        if (currentRequestId === requestId.current) {
          setError((err as Error).message);
          if (!background) setData(null);
        }
      } finally {
        if (append && currentRequestId === requestId.current) {
          loadingMoreRef.current = false;
          setLoadingMore(false);
        }
        if (currentRequestId === requestId.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [queueName, state, search]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void loadJobs(), 0);
    return () => window.clearTimeout(timer);
  }, [loadJobs]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const nextSearch = searchInput.trim();
      if (nextSearch !== search) {
        requestId.current += 1;
        loadingMoreRef.current = false;
        setLoadingMore(false);
        setLoading(true);
        setData(null);
        setSearch(nextSearch);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput, search]);

  useEffect(() => {
    const timer = window.setInterval(() => loadJobs(true), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [loadJobs]);

  useEffect(() => () => {
    requestId.current += 1;
  }, []);

  async function toggleQueue() {
    if (!data) return;
    setActing(true);
    try {
      await apiRequest(`/admin/queue/${encodeURIComponent(queueName)}/${data.paused ? 'resume' : 'pause'}`, {
        method: 'POST',
      });
      await loadJobs(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setActing(false);
    }
  }

  function changeState(nextState: string) {
    requestId.current += 1;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    setLoading(true);
    setData(null);
    setState(nextState as JobState);
  }

  const counts = data?.counts ?? {};
  const runningTotal = (counts.waiting ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0) + (counts.paused ?? 0);
  const queueTitle = queueLabels[queueName as keyof typeof queueLabels] ?? queueName;

  const columns: Column<QueueJob>[] = [
    {
      key: 'job',
      label: 'Job',
      cell: (job) => (
        <div className="max-w-[360px]">
          <div className="truncate font-medium">{job.name}</div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground">
            <span className="truncate" title={job.id}>{job.id}</span>
            <span onClick={(event) => event.stopPropagation()}>
              <CopyButton text={job.id} ariaLabel="Copy job ID" iconSize="size-3" className="size-6" />
            </span>
            <span className="min-w-0 truncate font-sans">· {summarizeData(job.data)}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      label: 'Status',
      width: '130px',
      cell: () => <StatusBadge status={state === 'waiting' && data?.paused ? 'cancelled' : state} />,
    },
    {
      key: 'attempts',
      label: 'Attempts',
      align: 'right',
      width: '100px',
      cell: (job) => <span className="tabular-nums">{job.attemptsMade} / {job.attempts}</span>,
    },
    {
      key: 'created',
      label: 'Created',
      nowrap: true,
      cell: (job) => <span className="text-sm text-muted-foreground">{formatDate(job.timestamp)}</span>,
    },
    {
      key: 'duration',
      label: 'Duration',
      align: 'right',
      nowrap: true,
      cell: (job) => (
        <span className="text-sm tabular-nums text-muted-foreground">
          {job.processedOn ? formatDuration(job.processedOn, job.finishedOn) : '—'}
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t('pages.queue.title')}
        description={t('pages.queue.description')}
        actions={
          <>
            <Button variant="outline" onClick={() => loadJobs(true)} disabled={refreshing || !queueName}>
              <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button onClick={toggleQueue} disabled={!data || acting}>
              {acting ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : data?.paused ? (
                <Play className="size-4" />
              ) : (
                <Pause className="size-4" />
              )}
              {data?.paused ? 'Resume queue' : 'Pause queue'}
            </Button>
          </>
        }
      />

      {error && (
        <InfoBanner variant="error">{error}</InfoBanner>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Select
            value={queueName}
            onValueChange={(value) => {
              if (!value) return;
              requestId.current += 1;
              loadingMoreRef.current = false;
              setLoadingMore(false);
              setLoading(true);
              setData(null);
              setQueueName(value);
            }}
          >
            <SelectTrigger aria-label="Select queue" className="w-64 max-w-full">
              <SelectValue placeholder="Select queue" />
            </SelectTrigger>
            <SelectContent>
              {(queueNames ?? []).map((name) => (
                <SelectItem key={name} value={name}>
                  {queueLabels[name as keyof typeof queueLabels] ?? name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {data && (
            <Badge variant={data.paused ? 'outline' : 'secondary'} className="gap-1.5 px-2.5 py-1">
              <span className={`size-1.5 rounded-full ${data.paused ? 'bg-[var(--warning)]' : 'bg-[var(--success)]'}`} />
              {data.paused ? 'Paused' : 'Queue running'}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Auto-refreshes every {REFRESH_INTERVAL_MS / 1000}s
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {loading && !data ? (
          Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-[98px] rounded-xl" />)
        ) : (
          <>
            <StatCard label="Waiting" value={counts.waiting ?? 0} icon={<Clock3 />} tone="warning" />
            <StatCard label="Active" value={counts.active ?? 0} icon={<PlayCircle />} />
            <StatCard label="Completed" value={counts.completed ?? 0} icon={<CheckCircle2 />} tone="success" />
            <StatCard label="Failed" value={counts.failed ?? 0} icon={<AlertCircle />} tone="destructive" />
          </>
        )}
      </div>

      <SectionCard
        title={queueTitle}
        description={`${runningTotal.toLocaleString()} jobs waiting, active, delayed, or paused`}
        flush
        toolbar={
          <TableFilters
            searchValue={searchInput}
            onSearchChange={setSearchInput}
            searchPlaceholder="Find exact job ID…"
            searchLabel="Find queue job by exact ID"
            searchTooltip="Search uses the exact BullMQ job ID."
          >
            <FilterTabs
              value={state}
              onValueChange={changeState}
              ariaLabel="Filter queue jobs by state"
              options={JOB_STATES.map(({ value, label, icon }) => ({
                value,
                label,
                icon,
                count: counts[value] ?? 0,
              }))}
            />
          </TableFilters>
        }
      >
        <DataTable
          label={`${queueTitle} ${state} jobs`}
          columns={columns}
          rows={data?.jobs ?? []}
          rowKey={(job) => job.id}
          loading={loading}
          scrollable
          empty={{
            icon: Layers3,
            title: search ? 'No job found with this ID' : `No ${state} jobs`,
            text: search ? 'Check the exact job ID and selected state.' : 'Jobs will appear here when they enter this state.',
          }}
          onLoadMore={() => {
            if (!loadingMoreRef.current && data && data.jobs.length < data.total) {
              void loadJobs(false, data.jobs.length);
            }
          }}
          hasMore={Boolean(data && data.jobs.length < data.total)}
          loadingMore={loadingMore}
          onRowClick={setSelectedJob}
        />
      </SectionCard>

      <Dialog open={selectedJob !== null} onOpenChange={(open) => !open && setSelectedJob(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="break-all">{selectedJob?.name ?? 'Job details'}</DialogTitle>
            <DialogDescription className="flex items-center gap-1 font-mono text-xs">
              <span className="break-all">{selectedJob?.id}</span>
              {selectedJob && <CopyButton text={selectedJob.id} ariaLabel="Copy job ID" />}
            </DialogDescription>
          </DialogHeader>
          {selectedJob && (
            <div className="space-y-5">
              <MetaList>
                <MetaItem label="State">
                  <StatusBadge status={state} />
                </MetaItem>
                <MetaItem label="Attempts">
                  <span className="tabular-nums">{selectedJob.attemptsMade} / {selectedJob.attempts}</span>
                </MetaItem>
                <MetaItem label="Progress">
                  <span className="truncate">
                    {typeof selectedJob.progress === 'object'
                      ? JSON.stringify(selectedJob.progress)
                      : `${selectedJob.progress}%`}
                  </span>
                </MetaItem>
              </MetaList>

              <Trace>
                <TraceLine status={selectedJob.failedReason ? 'error' : undefined}>
                  <TraceIcon><Layers3 /></TraceIcon>
                  <TraceTitle>Added to {queueTitle}</TraceTitle>
                  <TraceDescription>{formatDate(selectedJob.timestamp)}</TraceDescription>
                </TraceLine>
                {selectedJob.processedOn && (
                  <TraceLine status={selectedJob.finishedOn ? undefined : 'running'}>
                    <TraceIcon><Play /></TraceIcon>
                    <TraceTitle>Processing started</TraceTitle>
                    <TraceDescription>{formatDate(selectedJob.processedOn)}</TraceDescription>
                  </TraceLine>
                )}
                {selectedJob.finishedOn && (
                  <TraceLine status={selectedJob.failedReason ? 'error' : undefined}>
                    <TraceIcon>{selectedJob.failedReason ? <AlertCircle /> : <CheckCircle2 />}</TraceIcon>
                    <TraceTitle>{selectedJob.failedReason ? 'Processing failed' : 'Processing completed'}</TraceTitle>
                    <TraceDescription>{formatDate(selectedJob.finishedOn)}</TraceDescription>
                  </TraceLine>
                )}
                <TraceCollapsible>
                  <TraceCollapsibleTrigger>
                    <TraceLine>
                      <TraceIcon><Layers3 /></TraceIcon>
                      <TraceTitle>Job payload</TraceTitle>
                    </TraceLine>
                  </TraceCollapsibleTrigger>
                  <TraceCollapsibleContent>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs text-foreground">
                      {JSON.stringify(selectedJob.data, null, 2)}
                    </pre>
                  </TraceCollapsibleContent>
                </TraceCollapsible>
                {selectedJob.failedReason && (
                  <TraceCollapsible defaultOpen>
                    <TraceCollapsibleTrigger>
                      <TraceLine status="error">
                        <TraceIcon><AlertCircle /></TraceIcon>
                        <TraceTitle>Failure details</TraceTitle>
                      </TraceLine>
                    </TraceCollapsibleTrigger>
                    <TraceCollapsibleContent>
                      <p className="whitespace-pre-wrap text-sm text-destructive">{selectedJob.failedReason}</p>
                      {!!selectedJob.stacktrace.length && (
                        <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs text-foreground">
                          {selectedJob.stacktrace.join('\n')}
                        </pre>
                      )}
                    </TraceCollapsibleContent>
                  </TraceCollapsible>
                )}
              </Trace>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
