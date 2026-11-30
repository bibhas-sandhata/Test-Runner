import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  Layers3,
  Pause,
  RefreshCw,
  Timer,
  Wand2,
} from 'lucide-react';
import { apiRequest } from '@/api/client';
import PageHeader from '@/components/reusables/PageHeader';
import FilterTabs from '@/components/reusables/FilterTabs';
import ChoiceGroup from '@/components/reusables/ChoiceGroup';
import StatusBadge from '@/components/reusables/StatusBadge';
import CopyButton from '@/components/reusables/CopyButton';
import EmptyState from '@/components/reusables/EmptyState';
import InfoBanner from '@/components/reusables/InfoBanner';
import MetaList, { MetaItem } from '@/components/reusables/MetaList';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface QueueSummary {
  name: string;
  counts: Partial<Record<'waiting' | 'active' | 'completed' | 'failed' | 'delayed' | 'paused', number>>;
  paused: boolean;
}

type Lane = 'promptfoo-shards' | 'promptfoo-shards-iterative' | 'promptfoo-shards-multiturn';
const LANE_COPY: Record<Lane, { noun: string; title: string }> = {
  'promptfoo-shards': { noun: 'single-turn shards', title: 'Single-turn shards' },
  'promptfoo-shards-iterative': { noun: 'iterative tests', title: 'Iterative tests' },
  'promptfoo-shards-multiturn': { noun: 'multi-turn conversations', title: 'Multi-turn conversations' },
};
const LANES: { value: Lane; label: string }[] = [
  { value: 'promptfoo-shards', label: 'Single-turn' },
  { value: 'promptfoo-shards-iterative', label: 'Iterative' },
  { value: 'promptfoo-shards-multiturn', label: 'Multi-turn' },
];

interface LiveShardJob {
  queue?: string;
  kind?: 'single' | 'iterative' | 'multiturn';
  jobId: string;
  runId: string;
  shardIndex: number;
  rangeStart: number;
  rangeEnd: number;
  testCount: number;
  attemptsMade: number;
  attempts: number;
  queuedAt: number;
  delay: number;
  startedAt: number | null;
  finishedAt: number | null;
  pass: number;
  fail: number;
  error: number;
  total: number;
  data: unknown;
  opts: unknown;
}

interface LiveGenerationJob {
  jobId: string;
  runId: string;
  sourceConfigPath: string;
  shardSize: number;
  attemptsMade: number;
  attempts: number;
  queuedAt: number;
  delay: number;
  startedAt: number | null;
  finishedAt: number | null;
  data: unknown;
  opts: unknown;
}

interface LiveSnapshot {
  queues: QueueSummary[];
  activeShards: LiveShardJob[];
  activeGenerations: LiveGenerationJob[];
}

const COUNT_FIELDS: { key: keyof QueueSummary['counts']; label: string }[] = [
  { key: 'waiting', label: 'Waiting' },
  { key: 'active', label: 'Active' },
  { key: 'completed', label: 'Completed' },
  { key: 'failed', label: 'Failed' },
  { key: 'delayed', label: 'Delayed' },
];

const REFRESH_INTERVAL_MS = 2000;

function formatElapsed(startedAt: number | null, now: number): string {
  if (!startedAt) return '—';
  const seconds = Math.max(0, Math.round((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) return `${minutes}m ${remainder}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function basename(filePath: string): string {
  return filePath.split(/[/\\]/).pop() || filePath;
}

function formatDate(timestamp: number | null): string {
  return timestamp ? new Date(timestamp).toLocaleString() : '—';
}

// A Bull Board-style ring: the one thing its job cards show that ours didn't -- an
// at-a-glance completion percentage, drawn as a simple SVG arc rather than pulling in a
// charting library for a single number.
function CircularProgress({ value, size = 56, strokeWidth = 5 }: { value: number; size?: number; strokeWidth?: number }) {
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.min(100, Math.max(0, value));
  const offset = circumference - (clamped / 100) * circumference;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} strokeWidth={strokeWidth} className="stroke-muted" fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={strokeWidth}
          className="stroke-primary transition-[stroke-dashoffset]"
          fill="none"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center text-xs font-semibold tabular-nums">
        {Math.round(clamped)}%
      </span>
    </div>
  );
}

function JobTimestamps({ queuedAt, delay, startedAt, finishedAt }: { queuedAt: number; delay: number; startedAt: number | null; finishedAt: number | null }) {
  const rows: { label: string; value: string }[] = [
    { label: 'Added at', value: formatDate(queuedAt) },
    ...(delay > 0 ? [{ label: 'Process delayed until', value: formatDate(queuedAt + delay) }] : []),
    { label: 'Processed on', value: formatDate(startedAt) },
    { label: 'Finished on', value: formatDate(finishedAt) },
  ];
  return (
    <MetaList>
      {rows.map((row) => (
        <MetaItem key={row.label} label={row.label}>
          {row.value}
        </MetaItem>
      ))}
    </MetaList>
  );
}

function JsonBox({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs text-foreground">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export default function LiveQueue() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [data, setData] = useState<LiveSnapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [selectedShard, setSelectedShard] = useState<LiveShardJob | null>(null);
  const [selectedGeneration, setSelectedGeneration] = useState<LiveGenerationJob | null>(null);
  const requestId = useRef(0);

  const load = useCallback(async (background = false) => {
    const currentRequestId = ++requestId.current;
    if (background) setRefreshing(true);
    try {
      const response = await apiRequest<LiveSnapshot>('/admin/queue/live');
      if (currentRequestId !== requestId.current) return;
      setData(response);
      setError('');
    } catch (err) {
      if (currentRequestId === requestId.current) setError((err as Error).message);
    } finally {
      if (currentRequestId === requestId.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => void load(true), REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Keeps an open job dialog showing live progress as `data` refreshes, and closes it once
  // the job leaves the active list (it finished, failed, or was retried into a new job).
  useEffect(() => {
    if (!data) return;
    setSelectedShard((current) => (current ? data.activeShards.find((job) => job.jobId === current.jobId) ?? null : null));
    setSelectedGeneration((current) => (current ? data.activeGenerations.find((job) => job.jobId === current.jobId) ?? null : null));
  }, [data]);

  const hasActivity = Boolean(data && (data.activeShards.length > 0 || data.activeGenerations.length > 0));
  const [lane, setLane] = useState<Lane>('promptfoo-shards');
  const shardCounts = data?.queues.find((q) => q.name === lane)?.counts;
  const laneActive = (l: Lane) => data?.queues.find((q) => q.name === l)?.counts?.active ?? 0;
  const laneShards = (data?.activeShards ?? []).filter((s) => (s.queue ?? 'promptfoo-shards') === lane);

  return (
    <>
      <PageHeader
        title={t('pages.live.title')}
        description={t('pages.live.description')}
        actions={
          <>
            <Badge variant="outline" className="gap-1.5 border-transparent bg-primary/10 px-2.5 py-1 text-primary">
              <span className={`size-1.5 rounded-full bg-primary ${hasActivity ? 'animate-pulse' : ''}`} />
              Live
            </Badge>
            <Button variant="outline" onClick={() => void load(true)} disabled={refreshing}>
              <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button variant="outline" onClick={() => navigate('/queue')}>
              View job table
            </Button>
          </>
        }
      />

      {error && <InfoBanner variant="error">{error}</InfoBanner>}

      {data && (
        <div className="flex flex-wrap items-center gap-3">
          <ChoiceGroup
            ariaLabel="Shard queue"
            value={lane}
            onChange={setLane}
            options={LANES.map((l) => ({ value: l.value, label: `${l.label} (${laneActive(l.value)})` }))}
          />
        </div>
      )}

      {shardCounts && (
        <FilterTabs
          ariaLabel="Shard jobs by state"
          value="active"
          options={COUNT_FIELDS.map(({ key, label }) => ({ value: key, label, count: shardCounts[key] ?? 0 }))}
          // This page shows what's active; any other state opens the job table filtered to it.
          onValueChange={(next) => {
            if (next !== 'active') navigate(`/queue?queue=${lane}&state=${next}`);
          }}
        />
      )}

      {data && !hasActivity && (
        <Card>
          <EmptyState
            icon={Pause}
            title="Nothing executing right now"
            text="Shards and test-case generation appear here the moment a worker picks them up."
            compact
          />
        </Card>
      )}

      {data && hasActivity && laneShards.length === 0 && (
        <Card>
          <EmptyState
            icon={Pause}
            title={`No ${LANE_COPY[lane].noun} running`}
            text="Switch queues above to see the other group."
            compact
          />
        </Card>
      )}

      {((loading && !data) || laneShards.length > 0) && (
      <section className="flex flex-col gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
          <Layers3 className="size-4" /> {LANE_COPY[lane].title} executing now
          {data && <span className="tabular-nums">({laneShards.length})</span>}
        </h2>
        {loading && !data ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => <Skeleton key={index} className="h-[172px] rounded-xl" />)}
          </div>
        ) : laneShards.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {laneShards.map((shard) => {
              const progress = shard.testCount ? Math.min((shard.total / shard.testCount) * 100, 100) : 0;
              return (
                <Card
                  key={shard.jobId}
                  className="cursor-pointer gap-3 transition-colors hover:border-primary/40"
                  onClick={() => setSelectedShard(shard)}
                >
                  <CardHeader className="gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="text-sm">Shard {shard.shardIndex + 1}</CardTitle>
                    </div>
                    <div className="flex min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground">
                      <span className="truncate" title={shard.runId}>{shard.runId}</span>
                      <span onClick={(event) => event.stopPropagation()}>
                        <CopyButton text={shard.runId} ariaLabel="Copy run ID" iconSize="size-3" className="size-6" />
                      </span>
                    </div>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    <div>
                      <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                        <span>{shard.total} / {shard.testCount} tests</span>
                        <span>{formatElapsed(shard.startedAt, now)}</span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${progress}%` }} />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <Badge variant="outline" className="gap-1 border-transparent bg-[var(--success)]/10 px-2 py-0.5 text-[var(--success)]">
                        <CheckCircle2 className="size-3" /> {shard.pass}
                      </Badge>
                      <Badge variant="outline" className="gap-1 border-transparent bg-destructive/10 px-2 py-0.5 text-destructive">
                        <AlertCircle className="size-3" /> {shard.fail}
                      </Badge>
                      <Badge variant="outline" className="gap-1 border-transparent bg-[var(--warning)]/10 px-2 py-0.5 text-[var(--warning)]">
                        <Timer className="size-3" /> {shard.error}
                      </Badge>
                      <span className="ml-auto text-muted-foreground">Attempt {shard.attemptsMade}/{shard.attempts}</span>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        ) : null}
      </section>
      )}

      {((loading && !data) || (data && data.activeGenerations.length > 0)) && (
      <section className="flex flex-col gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
          <Wand2 className="size-4" /> Generating now
          {data && <span className="tabular-nums">({data.activeGenerations.length})</span>}
        </h2>
        {loading && !data ? (
          <Skeleton className="h-[96px] rounded-xl" />
        ) : data && data.activeGenerations.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {data.activeGenerations.map((job) => (
              <Card
                key={job.jobId}
                className="cursor-pointer gap-3 transition-colors hover:border-primary/40"
                onClick={() => setSelectedGeneration(job)}
              >
                <CardHeader className="gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="text-sm">Generating test cases</CardTitle>
                  </div>
                  <div className="flex min-w-0 items-center gap-1 font-mono text-xs text-muted-foreground">
                    <span className="truncate" title={job.runId}>{job.runId}</span>
                    <span onClick={(event) => event.stopPropagation()}>
                      <CopyButton text={job.runId} ariaLabel="Copy run ID" iconSize="size-3" className="size-6" />
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="truncate" title={job.sourceConfigPath}>{basename(job.sourceConfigPath)}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    <Clock3 className="size-3" /> {formatElapsed(job.startedAt, now)}
                  </span>
                </CardContent>
              </Card>
            ))}
          </div>
        ) : null}
      </section>
      )}

      <Dialog open={selectedShard !== null} onOpenChange={(open) => !open && setSelectedShard(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          {selectedShard && (
            <>
              <DialogHeader>
                <div className="flex items-center justify-between gap-2 pr-6">
                  <DialogTitle>Shard {selectedShard.shardIndex + 1}</DialogTitle>
                  <Badge variant="outline" className="gap-1.5 px-2.5 py-1 font-normal">
                    Attempt <span className="font-semibold tabular-nums">{selectedShard.attemptsMade}/{selectedShard.attempts}</span>
                  </Badge>
                </div>
                <DialogDescription className="flex items-center gap-1 font-mono text-xs">
                  <span className="break-all">Run {selectedShard.runId}</span>
                  <CopyButton text={selectedShard.runId} ariaLabel="Copy run ID" />
                </DialogDescription>
              </DialogHeader>

              <div className="flex items-center gap-4 rounded-lg border p-3">
                <CircularProgress value={selectedShard.testCount ? (selectedShard.total / selectedShard.testCount) * 100 : 0} />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium">{selectedShard.total} / {selectedShard.testCount} tests</span>
                    <StatusBadge status="active" />
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <Badge variant="outline" className="gap-1 border-transparent bg-[var(--success)]/10 px-2 py-0.5 text-[var(--success)]">
                      <CheckCircle2 className="size-3" /> {selectedShard.pass} pass
                    </Badge>
                    <Badge variant="outline" className="gap-1 border-transparent bg-destructive/10 px-2 py-0.5 text-destructive">
                      <AlertCircle className="size-3" /> {selectedShard.fail} fail
                    </Badge>
                    <Badge variant="outline" className="gap-1 border-transparent bg-[var(--warning)]/10 px-2 py-0.5 text-[var(--warning)]">
                      <Timer className="size-3" /> {selectedShard.error} error
                    </Badge>
                  </div>
                </div>
              </div>

              <JobTimestamps
                queuedAt={selectedShard.queuedAt}
                delay={selectedShard.delay}
                startedAt={selectedShard.startedAt}
                finishedAt={selectedShard.finishedAt}
              />

              <Tabs defaultValue="data">
                <TabsList variant="line">
                  <TabsTrigger value="data">Data</TabsTrigger>
                  <TabsTrigger value="options">Options</TabsTrigger>
                </TabsList>
                <TabsContent value="data"><JsonBox value={selectedShard.data} /></TabsContent>
                <TabsContent value="options"><JsonBox value={selectedShard.opts} /></TabsContent>
              </Tabs>

              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => navigate(`/r/${selectedShard.runId}/shards/${selectedShard.shardIndex}`)}
                >
                  View more details <ArrowUpRight className="size-4" />
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={selectedGeneration !== null} onOpenChange={(open) => !open && setSelectedGeneration(null)}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          {selectedGeneration && (
            <>
              <DialogHeader>
                <div className="flex items-center justify-between gap-2 pr-6">
                  <DialogTitle>Generating test cases</DialogTitle>
                  <Badge variant="outline" className="gap-1.5 px-2.5 py-1 font-normal">
                    Attempt <span className="font-semibold tabular-nums">{selectedGeneration.attemptsMade}/{selectedGeneration.attempts}</span>
                  </Badge>
                </div>
                <DialogDescription className="flex items-center gap-1 font-mono text-xs">
                  <span className="break-all">Run {selectedGeneration.runId}</span>
                  <CopyButton text={selectedGeneration.runId} ariaLabel="Copy run ID" />
                </DialogDescription>
              </DialogHeader>

              <div className="flex items-center justify-between rounded-lg border p-3 text-sm">
                <span className="truncate" title={selectedGeneration.sourceConfigPath}>{basename(selectedGeneration.sourceConfigPath)}</span>
                <StatusBadge status="generating" />
              </div>

              <JobTimestamps
                queuedAt={selectedGeneration.queuedAt}
                delay={selectedGeneration.delay}
                startedAt={selectedGeneration.startedAt}
                finishedAt={selectedGeneration.finishedAt}
              />

              <Tabs defaultValue="data">
                <TabsList variant="line">
                  <TabsTrigger value="data">Data</TabsTrigger>
                  <TabsTrigger value="options">Options</TabsTrigger>
                </TabsList>
                <TabsContent value="data"><JsonBox value={selectedGeneration.data} /></TabsContent>
                <TabsContent value="options"><JsonBox value={selectedGeneration.opts} /></TabsContent>
              </Tabs>

              <DialogFooter>
                <Button variant="outline" onClick={() => navigate(`/r/${selectedGeneration.runId}`)}>
                  Open run <ArrowUpRight className="size-4" />
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
