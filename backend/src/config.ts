// The single place environment variables are read. Everything else takes `config` (or a
// slice of it) explicitly.

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

export type Role = 'all' | 'api' | 'worker';

export interface Config {
  role: Role;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  runsBaseDir: string;
  corsOrigins: string[];
  /** Where custom (Python/JS) target provider scripts live. */
  customProvidersDir: string;

  azure: { apiHost: string; deploymentName: string };

  // Execution tuning defaults (each overridable per run).
  defaultShardSize: number;
  defaultPerShardConcurrency: number;
  defaultMaxAttemptsPerShard: number;
  defaultShardTimeoutMs: number;

  // Process-level parallelism.
  shardWorkerConcurrency: number;
  /** Multi-turn queue: tests per shard, shards running at once per process, shard timeout. */
  multiTurnShardSize: number;
  multiTurnWorkerConcurrency: number;
  multiTurnShardTimeoutMs: number;
  generateWorkerConcurrency: number;
  /** Concurrent LLM calls *within* one redteam generation. */
  generateMaxConcurrency: number;
  generateTimeoutMs: number;

  cache: boolean;
}

export function loadConfig(): Config {
  const role = (process.env.ROLE ?? 'all') as Role;
  return {
    role: ['all', 'api', 'worker'].includes(role) ? role : 'all',
    port: int('PORT', 4100),
    databaseUrl: process.env.DATABASE_URL ?? 'postgres://testrunner:testrunner@localhost:5432/test_runner',
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    runsBaseDir: process.env.RUNS_BASE_DIR ?? './runs',
    corsOrigins: (process.env.CORS_ORIGIN ?? '').split(',').map((o) => o.trim()).filter(Boolean),
    customProvidersDir: process.env.CUSTOM_PROVIDERS_DIR ?? './configs',

    azure: {
      apiHost: process.env.AZURE_API_HOST ?? '',
      deploymentName: process.env.AZURE_DEPLOYMENT_NAME ?? '',
    },

    defaultShardSize: int('DEFAULT_SHARD_SIZE', 10),
    defaultPerShardConcurrency: int('DEFAULT_PER_SHARD_CONCURRENCY', 8),
    defaultMaxAttemptsPerShard: int('DEFAULT_MAX_ATTEMPTS_PER_SHARD', 3),
    defaultShardTimeoutMs: int('DEFAULT_SHARD_TIMEOUT_MS', 30 * 60 * 1000),

    shardWorkerConcurrency: int('SHARD_WORKER_CONCURRENCY', int('WORKER_CONCURRENCY', 8)),
    multiTurnShardSize: int('MULTITURN_SHARD_SIZE', 1),
    multiTurnWorkerConcurrency: int('MULTITURN_WORKER_CONCURRENCY', 24),
    multiTurnShardTimeoutMs: int('MULTITURN_SHARD_TIMEOUT_MS', 60 * 60 * 1000),
    generateWorkerConcurrency: int('GENERATE_WORKER_CONCURRENCY', 2),
    generateMaxConcurrency: int('GENERATE_MAX_CONCURRENCY', 8),
    generateTimeoutMs: int('GENERATE_TIMEOUT_MS', 30 * 60 * 1000),

    cache: process.env.PROMPTFOO_CACHE !== 'false' && process.env.PROMPTFOO_EVAL_CACHE !== 'false',
  };
}
