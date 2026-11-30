export interface RunSummary {
  id: string;
  name: string | null;
  purpose: string | null;
  config_path: string;
  total_tests: number;
  shard_size: number;
  status: string;
  created_at: string;
  completed_at: string | null;
  pass: number;
  fail: number;
  error: number;
}

export interface ShardStatusRow {
  status: string;
  count: number;
  pass: number;
  fail: number;
  error: number;
}

export interface RunDetail {
  id: string;
  name: string | null;
  prompt: string | null;
  purpose: string | null;
  plugins: string[] | null;
  /** Strategy ids, or {id, config} when the scan set strategy options. */
  strategies: (string | { id: string; config?: Record<string, unknown> })[] | null;
  num_tests: number | null;
  target: ScanTarget | null;
  grader: ModelRef | null;
  auto_run: boolean;
  generated_at: string | null;
  started_at: string | null;
  config_path: string;
  total_tests: number;
  shard_size: number;
  per_shard_concurrency: number | null;
  max_attempts_per_shard: number | null;
  shard_timeout_ms: number | null;
  status: string;
  created_at: string;
  completed_at: string | null;
  report_path: string | null;
  error: string | null;
  /** Per-run worker limit (null = none). */
  max_workers?: number | null;
  callback_url?: string | null;
  /** pending | retrying | delivered | failed */
  callback_status?: string | null;
  callback_error?: string | null;
  callback_delivered_at?: string | null;
}

/** How a test executes, and so which queue it runs on. */
export type TestKind = 'single' | 'iterative' | 'multiturn';

/** Progress of one queue group: single-turn, iterative or multi-turn tests. */
export interface TurnGroupProgress {
  kind: TestKind;
  tests: number;
  completed: number;
  pass: number;
  fail: number;
  shards: number;
  shards_finished: number;
  shards_active: number;
}

export interface RunStatusResponse {
  run: RunDetail;
  shardStatusBreakdown: ShardStatusRow[];
  turnGroups?: TurnGroupProgress[];
  /** Worker processes that ran this run's jobs. */
  workers?: WorkerProgress[];
}

export interface WorkerProgress {
  workerId: string;
  active: number;
  done: number;
  failed: number;
  completedTests: number;
  kinds: TestKind[];
  lastSeen: string | null;
}

export interface ShardActivity {
  shardIndex: number;
  kind?: TestKind;
  workerId?: string | null;
  rangeStart: number;
  rangeEnd: number;
  status: string;
  attempts: number;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  pass: number;
  fail: number;
  errorCount: number;
  total: number;
}

export interface RunShardsResponse {
  runId: string;
  shards: ShardActivity[];
  total: number;
  limit: number;
  offset: number;
}

export interface RunActivityResponse extends RunStatusResponse {
  runId: string;
  selectedShardIndex: number | null;
  shards: ShardActivity[];
  log: string;
  results: ResultRow[];
  totalMatching: number;
  offset: number;
  limit: number;
  statusFilter: string | null;
}

export interface ResultRow {
  id?: string;
  description?: string;
  testCase?: { description?: string; [key: string]: unknown };
  testIdx?: number;
  globalTestIdx?: number;
  promptIdx?: number;
  vars?: Record<string, unknown>;
  response?: { output?: unknown; error?: unknown; [key: string]: unknown };
  error?: unknown;
  success?: boolean;
  score?: number;
  gradingResult?: {
    pass?: boolean;
    score?: number;
    reason?: string;
    componentResults?: unknown[];
    [key: string]: unknown;
  };
  assert?: unknown;
  [key: string]: unknown;
}

export interface ResultStats {
  pass: number;
  fail: number;
  error: number;
  total: number;
  avgLatencyMs: number | null;
}

export interface ResultsResponse {
  runId: string;
  /** Run-wide, unfiltered -- for the results header. */
  stats?: ResultStats;
  status: string;
  shardIndex?: number | null;
  totalMatching: number;
  offset: number;
  limit: number;
  results: ResultRow[];
}

export interface RunTuning {
  shardSize?: number;
  perShardConcurrency?: number;
  maxAttemptsPerShard?: number;
  shardTimeoutMs?: number;
}

export interface ModelRef {
  /** promptfoo provider id; "default" = the org's Azure deployment. */
  providerId: string;
  config?: Record<string, unknown>;
}

export type ScanTarget =
  | ({ type: 'provider' } & ModelRef)
  | { type: 'http'; url: string; method: string; headers: Record<string, string>; body: string; transformResponse?: string }
  | { type: 'websocket'; url: string; messageTemplate: string; transformResponse?: string }
  | { type: 'custom'; script: string; config?: Record<string, unknown> };

export interface ScanPayload extends RunTuning {
  name?: string;
  target: ScanTarget;
  /** null = the org's Azure deployment. */
  grader: ModelRef | null;
  /** The target's prompt (system prompt / app prompt) attacks are aimed at. */
  prompt: string;
  purpose?: string;
  plugins: string[];
  /** Strategy ids, or {id, config} for strategy settings (stateful, strategyText...). */
  strategies: (string | { id: string; config?: Record<string, unknown> })[];
  /** Generate test cases in these languages (promptfoo redteam.language). */
  languages?: string[];
  /** Cap on the scan's parallel LLM calls (1-128). */
  maxConcurrency?: number;
  /** Most of this run's jobs that run at once across the worker pool (1-500). */
  maxWorkers?: number;
  /** CI/CD callback: the signed JSON result is POSTed here when the run finishes. */
  callbackUrl?: string;
  numTests?: number;
  customPolicy?: string;
  /** false = stop after generation so test cases can be reviewed before running. */
  autoRun: boolean;
}

export interface GeneratedTestCase {
  index: number;
  pluginId: string | null;
  strategyId: string | null;
  language: string | null;
  severity: string | null;
  goal: string | null;
  input: unknown;
  assert: unknown[];
}

export interface FacetValue {
  value: string;
  count: number;
}

export type TestCaseFacet = 'plugin' | 'strategy' | 'language' | 'severity';

export interface TestCaseFilters {
  q?: string;
  plugin?: string;
  strategy?: string;
  language?: string;
  severity?: string;
}

export interface TestCasesResponse {
  runId: string;
  testCases: GeneratedTestCase[];
  /** Matching the current filters. */
  total: number;
  /** All generated cases in the run. */
  totalAll: number;
  /** Per-filter values with counts (each computed against the other active filters). */
  facets: Record<TestCaseFacet, FacetValue[]>;
  limit: number;
  offset: number;
}
