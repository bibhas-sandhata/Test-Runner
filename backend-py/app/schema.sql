-- Idempotent: applied on every startup. New columns are added with ADD COLUMN IF NOT EXISTS
-- so a database created by the old orchestrator keeps working.

CREATE TABLE IF NOT EXISTS runs (
  id UUID PRIMARY KEY,
  config_path TEXT NOT NULL,
  total_tests INTEGER NOT NULL,
  shard_size INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'generating',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  report_path TEXT,
  error TEXT,
  per_shard_concurrency INTEGER,
  max_attempts_per_shard INTEGER,
  shard_timeout_ms INTEGER
);

-- Red-team scan inputs, kept on the row so a run is self-describing without reading files.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS prompt TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS purpose TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS plugins JSONB;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS strategies JSONB;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS num_tests INTEGER;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS auto_run BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS generated_at TIMESTAMPTZ;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS target JSONB;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS grader JSONB;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS max_concurrency INTEGER;
-- The scan request exactly as submitted, so a run's configuration can be viewed and re-run.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS scan_config JSONB;

CREATE INDEX IF NOT EXISTS idx_runs_created_at ON runs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs (status);

CREATE TABLE IF NOT EXISTS shard_jobs (
  id UUID PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  shard_index INTEGER NOT NULL,
  range_start INTEGER NOT NULL,
  range_end INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  generation INTEGER NOT NULL DEFAULT 0,
  output_path TEXT,
  error TEXT,
  pass_count INTEGER,
  fail_count INTEGER,
  error_count INTEGER,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  UNIQUE (run_id, shard_index)
);

CREATE INDEX IF NOT EXISTS idx_shard_jobs_run_id ON shard_jobs (run_id);
CREATE INDEX IF NOT EXISTS idx_shard_jobs_status ON shard_jobs (status);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Which queue a shard runs on: 'single' (one-shot attacks), 'iterative' (many one-shot calls
-- per test: jailbreak, tree, meta, best-of-n) or 'multiturn' (conversations).
ALTER TABLE shard_jobs ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'single';

-- Python backend additions ---------------------------------------------------------------
-- Who started the scan (SSO subject / email, or the service API key's name).
ALTER TABLE runs ADD COLUMN IF NOT EXISTS created_by TEXT;
-- Push of the merged run to the on-prem promptfoo Enterprise server (one eval per run).
ALTER TABLE runs ADD COLUMN IF NOT EXISTS enterprise_status TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS enterprise_eval_id TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS enterprise_url TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS enterprise_error TEXT;
-- Times a shard was put back on the queue because the provider rate-limited it (429).
ALTER TABLE shard_jobs ADD COLUMN IF NOT EXISTS rate_limited_requeues INTEGER NOT NULL DEFAULT 0;

-- Mixed execution ---------------------------------------------------------------------------
-- Per-run worker limit: at most this many of the run's jobs are active at once (NULL = no limit),
-- so one large run cannot take the whole worker pool from other runs.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS max_workers INTEGER;
-- Worker process (pod-pid) that is running / last ran a job; drives per-worker progress.
ALTER TABLE shard_jobs ADD COLUMN IF NOT EXISTS worker_id TEXT;
CREATE INDEX IF NOT EXISTS idx_shard_jobs_run_status ON shard_jobs (run_id, status);

-- CI/CD callback: signed JSON POST of the result when the run finishes.
ALTER TABLE runs ADD COLUMN IF NOT EXISTS callback_url TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS callback_status TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS callback_error TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS callback_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS callback_delivered_at TIMESTAMPTZ;
