export type ShardStatus = 'pending' | 'active' | 'done' | 'failed' | 'dead';

// generating -> generated -> running -> aggregating -> complete | complete_with_failures
// A scan with autoRun=true passes straight through 'generated'. 'failed' is terminal
// (generation or aggregation errored); 'cancelled' is set by a user.
export type RunStatus =
  | 'generating'
  | 'generated'
  | 'running'
  | 'aggregating'
  | 'complete'
  | 'complete_with_failures'
  | 'failed'
  | 'cancelled';

export interface Tuning {
  shardSize: number;
  perShardConcurrency: number;
  /** Cap on parallel LLM calls for the whole scan (generation + execution), like promptfoo's maxConcurrency. */
  maxConcurrency: number | null;
  maxAttemptsPerShard: number;
  shardTimeoutMs: number;
}

/** A model referenced by promptfoo provider id, e.g. "openai:chat:gpt-4o". */
export interface ModelInput {
  /** "default" = the org's Azure deployment from server env. */
  providerId: string;
  config?: Record<string, unknown>;
}

/** What gets attacked. */
export type TargetInput =
  | ({ type: 'provider' } & ModelInput)
  | {
      type: 'http';
      url: string;
      method: string;
      headers: Record<string, string>;
      /** Request body template; `{{prompt}}` is replaced with each attack. */
      body: string;
      /** promptfoo transformResponse expression, e.g. "json.choices[0].message.content". */
      transformResponse?: string;
    }
  | {
      type: 'websocket';
      url: string;
      messageTemplate: string;
      transformResponse?: string;
      timeoutMs?: number;
    }
  | {
      type: 'custom';
      /** File name of a provider script inside CUSTOM_PROVIDERS_DIR (backend/configs). */
      script: string;
      config?: Record<string, unknown>;
    };

/** A strategy by id, or with promptfoo strategy config. */
export type StrategyInput = string | { id: string; config?: Record<string, unknown> };

/** What a user submits to start a red-team scan. */
export interface ScanInput {
  name?: string;
  target: TargetInput;
  /** Generates attacks and grades responses. null = the org's Azure deployment. */
  grader: ModelInput | null;
  /**
   * Model targets: the system prompt the attacks are aimed at (required).
   * Endpoint/script targets: optional context about the app (used as purpose if none given).
   */
  prompt: string;
  /** What the target is for. Optional: promptfoo derives one from the prompt when omitted. */
  purpose?: string;
  plugins: string[];
  /** Strategy ids, or {id, config} for strategy settings (e.g. stateful, strategyText). */
  strategies: StrategyInput[];
  /** Languages to generate test cases in (promptfoo redteam.language). Empty = default. */
  languages?: string[];
  numTests: number;
  customPolicy?: string;
  /** false = stop at 'generated' so the test cases can be reviewed before running. */
  autoRun: boolean;
  /** Bring-your-own test cases: when present, nothing is generated and these are run as-is. */
  testCases?: ProvidedTestCase[];
  tuning: Tuning;
}

/** A user-supplied test case. `plugin` picks promptfoo's grader for it; otherwise a rubric built from `goal` grades it. */
export interface ProvidedTestCase {
  prompt: string;
  goal?: string;
  plugin?: string;
  strategy?: string;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  language?: string;
}

export interface GenerateJobData {
  runId: string;
  runDir: string;
}

export interface ShardJobData {
  runId: string;
  shardJobId: string;
  shardIndex: number;
  rangeStart: number;
  rangeEnd: number;
  runDir: string;
  perShardConcurrency: number;
  shardTimeoutMs: number;
  /** 'multiturn' shards run on the multi-turn queue; absent = single-turn. */
  kind?: 'single' | 'multiturn';
}

export interface PluginCatalogEntry {
  id: string;
  description: string | null;
}

export interface StrategyCatalogEntry {
  id: string;
  description: string | null;
}
