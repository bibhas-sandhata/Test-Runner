import path from 'path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { EmptyBody, EmptyQuery, QueueCleanBody, QueueJobsQuery, validate } from '../validation';
import type { Queue, JobType } from 'bullmq';
import type { Queues } from '../../queues';
import { readShardOutputCounts } from '../../execution/results';
import type { ShardJobData, GenerateJobData } from '../../types';

const JOB_STATES: JobType[] = ['waiting', 'active', 'completed', 'failed', 'delayed', 'paused'];

export function createAdminQueueRouter(q: Queues): Router {
  const router = Router();
  // Forward async errors (validation 400s, Redis failures) to the app's error handler.
  for (const method of ['get', 'post'] as const) {
    const original = router[method].bind(router) as (path: string, ...handlers: unknown[]) => Router;
    (router as any)[method] = (routePath: string, ...handlers: ((req: Request, res: Response, next: NextFunction) => unknown)[]) =>
      original(routePath, ...handlers.map((h) => (req: Request, res: Response, next: NextFunction) => Promise.resolve(h(req, res, next)).catch(next)));
  }
  const queues: Record<string, Queue> = {
    [q.shards.name]: q.shards,
    [q.multiturn.name]: q.multiturn,
    [q.generate.name]: q.generate,
  };

  async function summarizeQueue(queue: Queue, name: string) {
    const [counts, paused] = await Promise.all([queue.getJobCounts(...JOB_STATES), queue.isPaused()]);
    return { name, counts, paused };
  }

  function resolveQueue(req: { params: { name: string } }, res: { status: (n: number) => { json: (b: unknown) => void } }): Queue | null {
    const queue = queues[req.params.name];
    if (!queue) {
      res.status(404).json({ error: `unknown queue "${req.params.name}". Known queues: ${Object.keys(queues).join(', ')}` });
      return null;
    }
    return queue;
  }

  router.get('/', (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    res.json({ queues: Object.keys(queues) });
  });

  router.get('/:name/counts', async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const queue = resolveQueue(req, res);
    if (!queue) return;
    res.json({ name: req.params.name, counts: await queue.getJobCounts(), paused: await queue.isPaused() });
  });

  // Snapshot for a live board: per-queue counts plus the actual in-flight jobs, with
  // shard jobs enriched by live pass/fail/error counts read straight off the shard's
  // still-growing output file.
  router.get('/live', async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    try {
      const [shardSummary, multiTurnSummary, generateSummary, activeSingleJobs, activeMultiJobs, activeGenerateJobs] = await Promise.all([
        summarizeQueue(q.shards, q.shards.name),
        summarizeQueue(q.multiturn, q.multiturn.name),
        summarizeQueue(q.generate, q.generate.name),
        q.shards.getJobs(['active'], 0, -1, true),
        q.multiturn.getJobs(['active'], 0, -1, true),
        q.generate.getJobs(['active'], 0, -1, true),
      ]);
      const activeShardJobs = [...activeSingleJobs, ...activeMultiJobs];

      const activeShards = await Promise.all(
        activeShardJobs.map(async (job) => {
          const data = job.data as ShardJobData;
          // Live per-test progress pushed by the worker; fall back to the results file.
          const progress = job.progress as { completed?: number; pass?: number; fail?: number } | number | undefined;
          const outputPath = path.join(data.runDir, `shard-${data.shardIndex}.jsonl`);
          const counts =
            progress && typeof progress === 'object' && typeof progress.completed === 'number'
              ? { pass: progress.pass ?? 0, fail: progress.fail ?? 0, error: 0, total: progress.completed }
              : await readShardOutputCounts(outputPath);
          return {
            jobId: job.id ?? '',
            queue: job.queueName,
            kind: data.kind ?? 'single',
            runId: data.runId,
            shardIndex: data.shardIndex,
            rangeStart: data.rangeStart,
            rangeEnd: data.rangeEnd,
            testCount: Math.max(0, data.rangeEnd - data.rangeStart),
            attemptsMade: job.attemptsMade,
            attempts: job.opts.attempts ?? 1,
            queuedAt: job.timestamp,
            delay: job.delay,
            startedAt: job.processedOn ?? null,
            finishedAt: job.finishedOn ?? null,
            pass: counts.pass,
            fail: counts.fail,
            error: counts.error,
            total: counts.total,
            data,
            opts: job.opts,
          };
        })
      );

      const activeGenerations = activeGenerateJobs.map((job) => {
        const data = job.data as GenerateJobData;
        return {
          jobId: job.id ?? '',
          runId: data.runId,
          sourceConfigPath: `${data.runDir}/redteam-source.json`,
          attemptsMade: job.attemptsMade,
          attempts: job.opts.attempts ?? 1,
          queuedAt: job.timestamp,
          delay: job.delay,
          startedAt: job.processedOn ?? null,
          finishedAt: job.finishedOn ?? null,
          data,
          opts: job.opts,
        };
      });

      res.json({ queues: [shardSummary, multiTurnSummary, generateSummary], activeShards, activeGenerations });
    } catch (err) {
      console.error('failed to load live queue snapshot:', err);
      res.status(500).json({ error: 'failed to load live queue snapshot' });
    }
  });

  router.get('/:name/jobs', async (req, res) => {
    const queue = resolveQueue(req, res);
    if (!queue) return;
    const { state, limit, offset, q = '' } = validate(QueueJobsQuery, req.query, 'query');
    const bullState = (state === 'waiting' ? 'wait' : state) as JobType;

    // Counts for every state (the page's stat cards + tab badges) and the pause flag.
    const [counts, paused] = await Promise.all([queue.getJobCounts(...JOB_STATES), queue.isPaused()]);

    // Server-side search: an exact job id, shown only if it is currently in the selected state.
    let jobs: Awaited<ReturnType<typeof queue.getJobs>>;
    let total: number;
    if (q) {
      const job = await queue.getJob(q);
      const inState = job ? (await job.getState()) === (state === 'waiting' ? 'waiting' : state) : false;
      jobs = job && inState ? [job] : [];
      total = jobs.length;
    } else {
      jobs = await queue.getJobs(bullState, offset, offset + limit - 1, false);
      total = (counts as Record<string, number>)[state] ?? 0;
    }

    res.json({
      name: req.params.name,
      state,
      counts,
      paused,
      total,
      limit,
      offset,
      jobs: jobs.map((job) => ({
        id: job.id ?? '',
        name: job.name,
        data: job.data,
        progress: job.progress,
        attemptsMade: job.attemptsMade,
        attempts: job.opts.attempts ?? 1,
        timestamp: job.timestamp,
        processedOn: job.processedOn ?? null,
        finishedOn: job.finishedOn ?? null,
        delay: job.opts.delay ?? 0,
        failedReason: job.failedReason || null,
        stacktrace: job.stacktrace ?? [],
        returnvalue: job.returnvalue ?? null,
      })),
    });
  });

  router.post('/:name/pause', async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    validate(EmptyBody, req.body);
    const queue = resolveQueue(req, res);
    if (!queue) return;
    await queue.pause();
    res.json({ paused: true });
  });

  router.post('/:name/resume', async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    validate(EmptyBody, req.body);
    const queue = resolveQueue(req, res);
    if (!queue) return;
    await queue.resume();
    res.json({ paused: false });
  });

  router.post('/:name/obliterate', async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    validate(EmptyBody, req.body);
    const queue = resolveQueue(req, res);
    if (!queue) return;
    try {
      const wasPaused = await queue.isPaused();
      if (!wasPaused) await queue.pause();
      await queue.obliterate({ force: true });
      if (!wasPaused) await queue.resume();
      res.json({ obliterated: true, counts: await queue.getJobCounts() });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/:name/clean', async (req, res) => {
    const queue = resolveQueue(req, res);
    if (!queue) return;
    validate(EmptyQuery, req.query, 'query');
    const { grace, limit, status: cleanStatus } = validate(QueueCleanBody, req.body ?? {});
    const removed = await queue.clean(grace, limit, cleanStatus);
    res.json({ removed: removed.length, status: cleanStatus });
  });

  return router;
}
