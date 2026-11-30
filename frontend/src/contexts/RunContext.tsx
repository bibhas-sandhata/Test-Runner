import { createContext, useContext, type ReactNode } from 'react';
import { apiRequest } from '../api/client';
import { formatIssues, ScanPayloadSchema } from '../lib/apiSchemas';
import type {
  ScanPayload,
  ResultsResponse,
  RunActivityResponse,
  RunShardsResponse,
  RunStatusResponse,
  RunSummary,
  TestCasesResponse,
  TestCaseFilters,
} from '../types/run-types';
import type { PluginCatalogEntry, StrategyCatalogEntry } from '../types/catalog-types';

interface RunContextValue {
  listRuns: (opts?: { limit?: number; offset?: number; status?: string; q?: string }) => Promise<{
    runs: RunSummary[];
    limit: number;
    offset: number;
    total: number;
  }>;
  getRun: (runId: string) => Promise<RunStatusResponse>;
  getShards: (runId: string, opts?: { limit?: number; offset?: number }) => Promise<RunShardsResponse>;
  getActivity: (
    runId: string,
    opts: { shardIndex: number; status?: string; q?: string; limit?: number; offset?: number }
  ) => Promise<RunActivityResponse>;
  getResults: (runId: string, opts: { shardIndex?: number; status?: string; q?: string; limit?: number; offset?: number }) => Promise<ResultsResponse>;
  retryFailed: (runId: string) => Promise<{ retried: number }>;
  resendCallback: (runId: string) => Promise<{ queued: boolean }>;
  createScan: (payload: ScanPayload) => Promise<{ runId: string }>;
  startRun: (runId: string) => Promise<{ numShards: number; totalTests: number }>;
  cancelRun: (runId: string) => Promise<{ status: string }>;
  getTestCases: (runId: string, opts?: { limit?: number; offset?: number } & TestCaseFilters) => Promise<TestCasesResponse>;
  getGenerateLog: (runId: string) => Promise<{ log: string }>;
  listPlugins: () => Promise<PluginCatalogEntry[]>;
  listStrategies: () => Promise<StrategyCatalogEntry[]>;
  listCustomProviders: () => Promise<{ scripts: string[]; directory: string }>;
}

// None of these close over component state, so they're plain functions, not useCallback --
// there's no changing dependency to stabilize against, and React doesn't auto-memoize
// without the separate React Compiler (not configured here), so useCallback would just be
// inert ceremony. Module-level also means they're created once, not per RunProvider render.
function listRuns(opts: { limit?: number; offset?: number; status?: string; q?: string } = {}) {
  const params = new URLSearchParams();
  params.set('limit', String(opts.limit ?? 50));
  params.set('offset', String(opts.offset ?? 0));
  if (opts.status) params.set('status', opts.status);
  if (opts.q) params.set('q', opts.q);
  return apiRequest<{ runs: RunSummary[]; limit: number; offset: number; total: number }>(`/runs?${params.toString()}`);
}

function getRun(runId: string) {
  return apiRequest<RunStatusResponse>(`/runs/${runId}`);
}

function getShards(runId: string, opts: { limit?: number; offset?: number } = {}) {
  const params = new URLSearchParams({
    limit: String(opts.limit ?? 25),
    offset: String(opts.offset ?? 0),
  });
  return apiRequest<RunShardsResponse>(`/runs/${runId}/shards?${params.toString()}`);
}

function getResults(runId: string, opts: { shardIndex?: number; status?: string; q?: string; limit?: number; offset?: number }) {
  const q = new URLSearchParams();
  q.set('limit', String(opts.limit ?? 100));
  q.set('offset', String(opts.offset ?? 0));
  if (opts.shardIndex !== undefined) q.set('shardIndex', String(opts.shardIndex));
  if (opts.status) q.set('status', opts.status);
  if (opts.q) q.set('q', opts.q);
  return apiRequest<ResultsResponse>(`/runs/${runId}/results?${q.toString()}`);
}

function getShardLog(runId: string, shardIndex: number) {
  return apiRequest<{ log: string }>(`/runs/${runId}/shards/${shardIndex}/log`);
}

// The backend has no single combined "activity" endpoint -- this composes one from its
// separate run/shard/results/log calls so ShardDetail.tsx (ported from the old backend-backed
// app) doesn't need to change its own shape of consumption. `getShards` with limit:1 at
// offset:shardIndex works because shard_index is a dense 0-based sequence ordered the same way
// (see the backend's getShards query), so offset==shardIndex always lands on it.
async function getActivity(
  runId: string,
  opts: { shardIndex: number; status?: string; q?: string; limit?: number; offset?: number }
): Promise<RunActivityResponse> {
  const [runRes, shardRes, resultsRes, logRes] = await Promise.all([
    getRun(runId),
    getShards(runId, { limit: 1, offset: opts.shardIndex }),
    getResults(runId, { shardIndex: opts.shardIndex, status: opts.status, q: opts.q, limit: opts.limit, offset: opts.offset }),
    getShardLog(runId, opts.shardIndex),
  ]);
  return {
    ...runRes,
    runId,
    selectedShardIndex: opts.shardIndex,
    shards: shardRes.shards,
    log: logRes.log,
    results: resultsRes.results,
    totalMatching: resultsRes.totalMatching,
    offset: opts.offset ?? 0,
    limit: opts.limit ?? 50,
    statusFilter: opts.status ?? null,
  };
}

function retryFailed(runId: string) {
  return apiRequest<{ retried: number }>(`/runs/${runId}/retry-failed`, { method: 'POST' });
}

function resendCallback(runId: string) {
  return apiRequest<{ queued: boolean }>(`/runs/${runId}/callback`, { method: 'POST' });
}

// Red-team scan: the backend builds the promptfoo config (target, grader, prompt template)
// itself, so the browser only sends the user's choices.
function createScan(payload: ScanPayload) {
  // Validate (strict) before sending -- same contract the backend enforces.
  const checked = ScanPayloadSchema.safeParse(payload);
  if (!checked.success) return Promise.reject(new Error(`Invalid scan request -- ${formatIssues(checked.error)}`));
  return apiRequest<{ runId: string }>('/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(checked.data),
  });
}

function startRun(runId: string) {
  return apiRequest<{ numShards: number; totalTests: number }>(`/runs/${runId}/start`, { method: 'POST' });
}

function cancelRun(runId: string) {
  return apiRequest<{ status: string }>(`/runs/${runId}/cancel`, { method: 'POST' });
}

function getTestCases(runId: string, opts: { limit?: number; offset?: number } & TestCaseFilters = {}) {
  const params = new URLSearchParams({ limit: String(opts.limit ?? 50), offset: String(opts.offset ?? 0) });
  for (const key of ['q', 'plugin', 'strategy', 'language', 'severity'] as const) {
    if (opts[key]) params.set(key, opts[key]!);
  }
  return apiRequest<TestCasesResponse>(`/runs/${runId}/testcases?${params.toString()}`);
}

function getGenerateLog(runId: string) {
  return apiRequest<{ log: string }>(`/runs/${runId}/generate/log`);
}

// The real, dynamic promptfoo catalog (150+ plugins, ~36 strategies) -- fetched once and
// cached for the session, since it doesn't change at runtime.
let pluginsCache: Promise<PluginCatalogEntry[]> | null = null;
function listPlugins(): Promise<PluginCatalogEntry[]> {
  if (!pluginsCache) {
    pluginsCache = apiRequest<{ plugins: PluginCatalogEntry[] }>('/runs/catalog/plugins').then((r) => r.plugins);
  }
  return pluginsCache;
}

let strategiesCache: Promise<StrategyCatalogEntry[]> | null = null;
function listStrategies(): Promise<StrategyCatalogEntry[]> {
  if (!strategiesCache) {
    strategiesCache = apiRequest<{ strategies: StrategyCatalogEntry[] }>('/runs/catalog/strategies').then((r) => r.strategies);
  }
  return strategiesCache;
}

// Not cached: scripts can be added to the server folder at any time.
function listCustomProviders() {
  return apiRequest<{ scripts: string[]; directory: string }>('/runs/catalog/custom-providers');
}

const value: RunContextValue = {
  listRuns,
  getRun,
  getShards,
  getActivity,
  getResults,
  retryFailed,
  resendCallback,
  createScan,
  startRun,
  cancelRun,
  getTestCases,
  getGenerateLog,
  listPlugins,
  listStrategies,
  listCustomProviders,
};

const RunContext = createContext<RunContextValue>(value);

// One context per domain: this one owns everything about runs, built directly on the
// generic apiRequest from api/client.ts. The provider's value never changes, so there's
// nothing here for a re-render to invalidate -- consumers use useRun() purely for the
// domain boundary.
export function RunProvider({ children }: { children: ReactNode }) {
  return <RunContext.Provider value={value}>{children}</RunContext.Provider>;
}

export function useRun(): RunContextValue {
  return useContext(RunContext);
}
