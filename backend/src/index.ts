import './bootstrapEnv';
import { loadConfig } from './config';
import { createPool, migrate } from './db';
import { createQueues } from './queues';
import { createApp } from './http/app';
import { startWorkers, type WorkerHandle } from './workers';
import type { Deps } from './services/runs';
import { pruneIdempotencyKeys } from './http/idempotency';
import { createCache } from './cache';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  await migrate(pool);
  const queues = createQueues(config.redisUrl);
  const deps: Deps = { pool, queues, config, cache: createCache(queues.connection) };

  let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;
  let workers: WorkerHandle | undefined;

  if (config.role === 'all' || config.role === 'api') {
    const prune = () => pruneIdempotencyKeys(pool).catch((err) => console.error('idempotency key prune failed', err));
    void prune();
    setInterval(prune, 60 * 60 * 1000).unref();
    server = createApp(deps).listen(config.port, () => console.log(`API listening on :${config.port}`));
  }
  if (config.role === 'all' || config.role === 'worker') {
    workers = startWorkers(deps);
    console.log(
      `workers started (shards x${config.shardWorkerConcurrency}, generate x${config.generateWorkerConcurrency}, ` +
        `generation maxConcurrency ${config.generateMaxConcurrency})`
    );
  }

  const shutdown = async () => {
    server?.close();
    await workers?.close();
    await queues.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
