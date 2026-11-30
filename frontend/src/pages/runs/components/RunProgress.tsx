import { useEffect, useState } from 'react';
import { Activity, ClipboardCheck, FlaskConical, Loader2, Play, Sparkles } from 'lucide-react';
import type { RunStatusResponse, TurnGroupProgress, WorkerProgress } from '@/types/run-types';
import SectionCard from '@/components/reusables/SectionCard';
import PhaseIndicator, { type PhaseStep } from '@/components/reusables/PhaseIndicator';

function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}h ${m}m ${sec}s` : m ? `${m}m ${sec}s` : `${sec}s`;
}

/** Ticks once a second while mounted. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

const GROUP_COPY: Record<TurnGroupProgress['kind'], { label: string; hint: string }> = {
  single: { label: 'Single-turn', hint: 'One message per test, run in shards of ~25 -- these finish first.' },
  iterative: { label: 'Iterative', hint: 'Many one-shot attempts per test (jailbreak, tree, meta, best-of-n), one test per job.' },
  multiturn: { label: 'Multi-turn', hint: 'Full conversations (crescendo, GOAT, hydra...), one test per job on their own queue.' },
};

/** A compact number tile for the live dashboard. */
function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'success' | 'destructive' }) {
  const color = tone === 'success' ? 'text-[var(--success)]' : tone === 'destructive' ? 'text-destructive' : 'text-foreground';
  return (
    <div className="rounded-lg border bg-card px-3 py-2" title={hint}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${color}`}>{value}</div>
    </div>
  );
}

/** Which worker processes are running this scan, and how much each has done. */
function WorkerTable({ workers }: { workers: WorkerProgress[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <caption className="sr-only">Per-worker progress</caption>
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="py-1 pr-3 font-medium">Worker</th>
            <th className="py-1 pr-3 font-medium">Queues</th>
            <th className="py-1 pr-3 text-right font-medium">Running</th>
            <th className="py-1 pr-3 text-right font-medium">Jobs done</th>
            <th className="py-1 text-right font-medium">Tests done</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {workers.map((w) => (
            <tr key={w.workerId}>
              <td className="max-w-56 truncate py-1 pr-3 font-mono" title={w.workerId}>{w.workerId}</td>
              <td className="py-1 pr-3 text-muted-foreground">{w.kinds.map((k) => GROUP_COPY[k]?.label ?? k).join(', ')}</td>
              <td className="py-1 pr-3 text-right tabular-nums">{w.active}</td>
              <td className="py-1 pr-3 text-right tabular-nums">
                {w.done}
                {w.failed ? <span className="text-destructive"> +{w.failed} failed</span> : null}
              </td>
              <td className="py-1 text-right tabular-nums">{w.completedTests.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One queue group's progress: label, counts and a thin bar. */
function GroupProgress({ group }: { group: TurnGroupProgress }) {
  const copy = GROUP_COPY[group.kind] ?? GROUP_COPY.single;
  const pct = group.tests ? Math.min(100, (group.completed / group.tests) * 100) : 0;
  const finished = group.shards > 0 && group.shards_finished === group.shards;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span title={copy.hint}>
          <span className="font-medium text-foreground">{copy.label}</span>
          <span className="text-muted-foreground">
            {' '}· {group.completed.toLocaleString()}/{group.tests.toLocaleString()} tests
            {finished ? ' · done' : group.shards_active ? ` · ${group.shards_active} running` : ' · queued'}
          </span>
        </span>
        <span className="tabular-nums text-muted-foreground">
          <span className="text-[var(--success)]">{group.pass.toLocaleString()} pass</span> ·{' '}
          <span className="text-destructive">{group.fail.toLocaleString()} fail</span>
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={`${copy.label} progress`} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-[var(--success)]/80 transition-[width] duration-500" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/**
 * Live progress for a run that hasn't finished: the lifecycle as steps, what's happening
 * now, how long it has taken, and (while executing) shard/test progress with live counts.
 */
export default function RunProgress({ status }: { status: RunStatusResponse }) {
  const now = useNow();
  const { run, shardStatusBreakdown } = status;
  const groups = status.turnGroups ?? [];
  const showGroups = groups.length > 1;
  const workers = status.workers ?? [];
  const activeJobs = groups.reduce((n, g) => n + g.shards_active, 0);

  const steps: PhaseStep[] = [
    { key: 'generating', label: 'Generate test cases', icon: Sparkles },
    ...(run.auto_run === false ? [{ key: 'generated', label: 'Review', icon: ClipboardCheck }] : []),
    { key: 'running', label: 'Run', icon: Play },
    { key: 'report', label: 'Results', icon: FlaskConical },
  ];
  const phase = run.status === 'aggregating' ? 'report' : run.status;

  const shardTotal = shardStatusBreakdown.reduce((n, s) => n + s.count, 0);
  const shardDone = shardStatusBreakdown.filter((s) => s.status === 'done' || s.status === 'dead').reduce((n, s) => n + s.count, 0);
  const pass = shardStatusBreakdown.reduce((n, s) => n + s.pass, 0);
  const fail = shardStatusBreakdown.reduce((n, s) => n + s.fail, 0);
  const graded = pass + fail;
  const pct = run.total_tests ? Math.min(100, (graded / run.total_tests) * 100) : 0;

  const startedAt = new Date((run.status === 'generating' ? run.created_at : run.started_at ?? run.created_at) as string).getTime();
  const copy: Record<string, { title: string; text: string }> = {
    generating: {
      title: 'Generating adversarial test cases',
      text: 'Crafting attacks for every plugin, strategy and language from your prompt. Large scans can take several minutes.',
    },
    running: {
      title: 'Running test cases against the target',
      text: 'Single-turn, iterative and multi-turn tests run on separate queues in parallel, so quick results arrive while the slow attacks continue.',
    },
    aggregating: { title: 'Finalizing results', text: 'All shards are done -- merging results into the report.' },
  };
  const now_ = copy[run.status] ?? copy.generating;
  const runningMs = run.started_at ? now - new Date(run.started_at).getTime() : 0;
  const perMin = runningMs > 30_000 && graded > 0 ? graded / (runningMs / 60_000) : null;
  const remaining = Math.max(0, run.total_tests - graded);
  const etaMs = perMin ? (remaining / perMin) * 60_000 : null;

  return (
    <SectionCard title="Scan progress" icon={Activity} actions={<span className="text-sm tabular-nums text-muted-foreground">{formatElapsed(now - startedAt)}</span>}>
      <PhaseIndicator steps={steps} currentPhase={phase} donePhase="__never__" />
      <div className="flex items-start gap-3">
        <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-primary" aria-hidden="true" />
        <div className="min-w-0" role="status" aria-live="polite">
          <div className="text-sm font-medium">{now_.title}</div>
          <p className="mt-0.5 text-sm text-muted-foreground">{now_.text}</p>
        </div>
      </div>
      {run.status !== 'generating' && run.total_tests > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
            <span>
              <span className="font-medium tabular-nums">{graded.toLocaleString()}</span>
              <span className="text-muted-foreground"> / {run.total_tests.toLocaleString()} test cases</span>
              {shardTotal > 0 && (
                <span className="text-muted-foreground">
                  {' '}· {shardDone}/{shardTotal} shards
                </span>
              )}
            </span>
            <span className="tabular-nums text-muted-foreground">
              <span className="text-[var(--success)]">{pass.toLocaleString()} pass</span> ·{' '}
              <span className="text-destructive">{fail.toLocaleString()} fail</span>
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
            {graded === 0 ? (
              // Nothing graded yet: an indeterminate shimmer shows work is happening.
              <div className="h-full w-1/3 animate-[progress-indeterminate_1.4s_ease-in-out_infinite] rounded-full bg-primary/60" />
            ) : (
              <div className="h-full rounded-full bg-[var(--success)] transition-[width] duration-500" style={{ width: `${pct}%` }} />
            )}
          </div>
          <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-5">
            <Tile label="Pass" value={pass.toLocaleString()} tone="success" />
            <Tile label="Fail" value={fail.toLocaleString()} tone="destructive" hint="Attacks that succeeded" />
            <Tile
              label="Jobs running"
              value={run.max_workers ? `${activeJobs} / ${run.max_workers}` : String(activeJobs)}
              hint={run.max_workers ? 'Running now / this run\'s worker limit' : 'Jobs running now'}
            />
            <Tile label="Tests / min" value={perMin ? perMin.toFixed(1) : '—'} hint="Average since the run started" />
            <Tile label="Time left" value={etaMs !== null ? formatElapsed(etaMs) : '—'} hint="Estimate at the current rate" />
          </div>
          {showGroups && (
            <div className="mt-2 grid gap-3 sm:grid-cols-3">
              {groups.map((g) => (
                <GroupProgress key={g.kind} group={g} />
              ))}
            </div>
          )}
          {workers.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                {workers.length} worker{workers.length === 1 ? '' : 's'} on this scan
              </summary>
              <div className="mt-2">
                <WorkerTable workers={workers} />
              </div>
            </details>
          )}
        </div>
      )}
    </SectionCard>
  );
}
