import fs from 'fs/promises';
import path from 'path';
import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { classifyError } from '../execution/errors';
import { PermanentShardError } from '../execution/runShard';
import { GENERATE_QUEUE, MULTITURN_QUEUE, SHARD_QUEUE } from '../queues';
import type { GenerateJobData, ShardJobData } from '../types';
import { generateTestSuite } from '../redteam/generate';
import { runShard } from '../execution/runShard';
import { readShardOutputCounts } from '../execution/results';
import { recordGeneratedSuite, startExecution, SOURCE_CONFIG_FILE, type Deps } from '../services/runs';
import { maybeFinalizeRun } from './finalize';

async function processGenerate(deps: Deps, job: Job<GenerateJobData>): Promise<void> {
  const { runId, runDir } = job.data;
  const status = await deps.pool.query(`SELECT status, max_concurrency FROM runs WHERE id=$1`, [runId]);
  if (status.rows[0]?.status !== 'generating') return; // cancelled or deleted meanwhile
  // The scan's own LLM concurrency cap, never above the server's generation limit.
  const scanMax = status.rows[0]?.max_concurrency as number | null;
  const generationConcurrency = scanMax ? Math.min(scanMax, deps.config.generateMaxConcurrency) : deps.config.generateMaxConcurrency;

  try {
    const generated = await generateTestSuite({
      sourceConfigPath: path.join(runDir, SOURCE_CONFIG_FILE),
      outputPath: path.join(runDir, 'generated.json'),
      logPath: path.join(runDir, 'redteam-generate.log'),
      timeoutMs: deps.config.generateTimeoutMs,
      maxConcurrency: generationConcurrency,
      cache: deps.config.cache,
    });
    const recorded = await recordGeneratedSuite(deps, runId, generated);
    if (recorded?.autoRun) await startExecution(deps, runId);
  } catch (err) {
    const message = (err as Error).message;
    const maxAttempts = typeof job.opts.attempts === 'number' ? job.opts.attempts : 1;
    const permanent = classifyError(message) === 'permanent';
    const lastAttempt = job.attemptsMade + 1 >= maxAttempts;
    if (permanent || lastAttempt) {
      await deps.pool.query(
        `UPDATE runs SET status='failed', error=$2, completed_at=now() WHERE id=$1 AND status IN ('generating','generated')`,
        [runId, permanent ? message : `${message} (gave up after ${maxAttempts} attempts)`]
      );
      // Permanent: tell BullMQ not to spend the remaining attempts.
      throw permanent ? new UnrecoverableError(message) : err;
    }
    // Transient: run stays 'generating'; BullMQ retries with jittered exponential backoff.
    throw err;
  }
}

async function processShard(deps: Deps, job: Job<ShardJobData>): Promise<void> {
  const data = job.data;
  const { pool, config } = deps;

  const run = await pool.query(`SELECT status FROM runs WHERE id=$1`, [data.runId]);
  if (run.rows[0]?.status !== 'running') {
    await pool.query(`UPDATE shard_jobs SET status='cancelled', finished_at=now() WHERE id=$1 AND status<>'done'`, [data.shardJobId]);
    return;
  }

  const outputPath = path.join(data.runDir, `shard-${data.shardIndex}.jsonl`);
  const logPath = path.join(data.runDir, `shard-${data.shardIndex}.log`);
  await fs.mkdir(data.runDir, { recursive: true });
  // Remove (not truncate) so the results reader's inode-keyed index is invalidated.
  await fs.rm(outputPath, { force: true });
  await fs.appendFile(logPath, `\n[attempt ${job.attemptsMade + 1} started at ${new Date().toISOString()}]\n`);
  await pool.query(
    `UPDATE shard_jobs
     SET status='active', attempts=attempts+1, started_at=now(), output_path=$2,
         pass_count=NULL, fail_count=NULL, error_count=NULL, error=NULL, finished_at=NULL
     WHERE id=$1`,
    [data.shardJobId, outputPath]
  );

  try {
    await runShard({
      runDir: data.runDir,
      rangeStart: data.rangeStart,
      rangeEnd: data.rangeEnd,
      outputPath,
      logPath,
      concurrency: data.perShardConcurrency,
      timeoutMs: data.shardTimeoutMs,
      cache: config.cache,
      // Push per-test progress to the job (Live page) and the shard row (run progress bar).
      onProgress: (p) => {
        void job.updateProgress(p).catch(() => {});
        void pool
          .query(`UPDATE shard_jobs SET pass_count=$2, fail_count=$3, error_count=0 WHERE id=$1 AND status='active'`, [data.shardJobId, p.pass, p.fail])
          .catch(() => {});
      },
    });
  } catch (err) {
    const message = (err as Error).message;
    const maxAttempts = typeof job.opts.attempts === 'number' ? job.opts.attempts : 1;
    // Non-retryable (bad config/auth/request): no point burning the remaining attempts.
    const permanent = err instanceof PermanentShardError || classifyError(message) === 'permanent';
    const isLastAttempt = permanent || job.attemptsMade + 1 >= maxAttempts;
    const counts = await readShardOutputCounts(outputPath);
    await pool.query(
      `UPDATE shard_jobs SET status=$2, error=$3, pass_count=$4, fail_count=$5, error_count=$6, finished_at=now() WHERE id=$1`,
      [data.shardJobId, isLastAttempt ? 'dead' : 'failed', message, counts.pass, counts.fail, counts.error]
    );
    if (isLastAttempt) await maybeFinalizeRun(pool, data.runDir, data.runId);
    // Permanent -> UnrecoverableError (no further attempts); transient -> BullMQ retries with backoff.
    throw permanent ? new UnrecoverableError(message) : err;
  }

  const counts = await readShardOutputCounts(outputPath);
  await pool.query(
    `UPDATE shard_jobs SET status='done', pass_count=$2, fail_count=$3, error_count=$4, finished_at=now(), error=NULL WHERE id=$1`,
    [data.shardJobId, counts.pass, counts.fail, counts.error]
  );
  await maybeFinalizeRun(pool, data.runDir, data.runId);
}

export interface WorkerHandle {
  close(): Promise<void>;
}

// Parallelism = shardWorkerConcurrency shards per process x perShardConcurrency calls per
// shard. Scale further by running more ROLE=worker processes against the same Redis/Postgres.
export function startWorkers(deps: Deps): WorkerHandle {
  const { connection } = deps.queues;
  const generateWorker = new Worker<GenerateJobData>(GENERATE_QUEUE, (job) => processGenerate(deps, job), {
    connection,
    concurrency: deps.config.generateWorkerConcurrency,
    // Generation can run for many minutes; keep the lock alive generously.
    lockDuration: 5 * 60 * 1000,
    // A crashed/killed worker's job is detected and re-queued (twice at most, then failed).
    stalledInterval: 30_000,
    maxStalledCount: 2,
  });
  const shardWorker = new Worker<ShardJobData>(SHARD_QUEUE, (job) => processShard(deps, job), {
    connection,
    concurrency: deps.config.shardWorkerConcurrency,
    lockDuration: 5 * 60 * 1000,
    stalledInterval: 30_000,
    maxStalledCount: 2,
  });

  // Multi-turn shards: same processor, separate queue and concurrency, so long conversations
  // never occupy the slots single-turn shards need.
  const multiTurnWorker = new Worker<ShardJobData>(MULTITURN_QUEUE, (job) => processShard(deps, job), {
    connection,
    concurrency: deps.config.multiTurnWorkerConcurrency,
    lockDuration: 5 * 60 * 1000,
    stalledInterval: 30_000,
    maxStalledCount: 2,
  });

  generateWorker.on('failed', (job, err) => console.error(`generate job ${job?.id} failed: ${err.message}`));
  shardWorker.on('failed', (job, err) => console.error(`shard job ${job?.id} failed: ${err.message}`));
  multiTurnWorker.on('failed', (job, err) => console.error(`multi-turn shard job ${job?.id} failed: ${err.message}`));

  return {
    async close() {
      await Promise.all([generateWorker.close(), shardWorker.close(), multiTurnWorker.close()]);
    },
  };
}
