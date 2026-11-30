import { Router, type Request, type Response, type NextFunction } from 'express';
import fs from 'fs/promises';
import path from 'path';
import type { Config } from '../../config';
import type { ScanInput } from '../../types';
import { CUSTOM_PROVIDER_EXTENSIONS } from '../../redteam/buildConfig';
import { listPlugins, listStrategies } from '../../redteam/catalog';
import {
  HttpError,
  cancelRun,
  createScan,
  getReport,
  getResults,
  getRun,
  getShards,
  getTestCases,
  listRuns,
  retryFailedShards,
  runDirFor,
  SOURCE_CONFIG_FILE,
  startExecution,
  type Deps,
} from '../../services/runs';
import { redactSecrets, sendExport, toExportRow } from '../../execution/export';
import { cacheKey, TTL } from '../../cache';
import {
  EmptyBody,
  EmptyQuery,
  ExportQuery,
  ListRunsQuery,
  PageQuery,
  ResultsQuery,
  RunIdParams,
  ScanBodySchema,
  ShardLogParams,
  TestCasesQuery,
  validate,
} from '../validation';

type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

/** Route `:id` must be a UUID; mutating routes take no body. */
const runId = (req: Request) => validate(RunIdParams, req.params, 'query').id;

/**
 * Validates POST /runs with zod (strict: unknown keys are rejected) and maps it to ScanInput.
 * `maxConcurrency` caps the scan's parallel LLM calls (promptfoo's own knob): generation uses
 * it directly; execution splits it across the shards that run at once, so the total stays near
 * the cap. Without it, the legacy per-shard setting / server default applies.
 */
export function parseScanInput(body: unknown, config: Config): ScanInput {
  const b = validate(ScanBodySchema, body);
  const perShardConcurrency = b.maxConcurrency
    ? Math.max(1, Math.ceil(b.maxConcurrency / config.shardWorkerConcurrency))
    : b.perShardConcurrency ?? config.defaultPerShardConcurrency;
  return {
    name: b.name || undefined,
    target: b.target,
    grader: b.grader ?? null,
    prompt: b.prompt,
    purpose: b.purpose,
    plugins: b.plugins,
    strategies: b.strategies,
    languages: b.languages,
    numTests: b.numTests,
    customPolicy: b.customPolicy,
    autoRun: b.autoRun,
    testCases: b.testCases,
    tuning: {
      shardSize: b.shardSize ?? config.defaultShardSize,
      perShardConcurrency,
      maxConcurrency: b.maxConcurrency ?? null,
      maxAttemptsPerShard: b.maxAttemptsPerShard ?? config.defaultMaxAttemptsPerShard,
      shardTimeoutMs: b.shardTimeoutMs ?? config.defaultShardTimeoutMs,
    },
  };
}

export function createRunsRouter(deps: Deps): Router {
  const router = Router();
  const { pool } = deps;

  // Catalog first, so "/catalog" is never captured by "/:id".
  router.get('/catalog/plugins', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const { value, hit } = await deps.cache.getOrSet('catalog:plugins', TTL.catalog, listPlugins);
    res.setHeader('X-Cache', hit ? 'HIT' : 'MISS').json({ plugins: value });
  }));
  router.get('/catalog/strategies', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const { value, hit } = await deps.cache.getOrSet('catalog:strategies', TTL.catalog, async () => listStrategies());
    res.setHeader('X-Cache', hit ? 'HIT' : 'MISS').json({ strategies: value });
  }));
  // Python/JS provider scripts available for "custom" targets.
  router.get('/catalog/custom-providers', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const dir = path.resolve(deps.config.customProvidersDir);
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const scripts = entries
      .filter((e) => e.isFile() && CUSTOM_PROVIDER_EXTENSIONS.includes(path.extname(e.name).toLowerCase()))
      .map((e) => e.name)
      .sort();
    res.json({ scripts, directory: dir });
  }));

  // Create a red-team scan: prompt -> generate test cases -> (optionally auto) run.
  // Duplicate submissions are deduped by the Idempotency-Key middleware (see http/idempotency.ts).
  router.post('/', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const input = parseScanInput(req.body, deps.config);
    res.status(201).json(await createScan(deps, input, req.body));
  }));

  router.get('/', wrap(async (req, res) => {
    const { limit, offset, status, q } = validate(ListRunsQuery, req.query, 'query');
    res.json({ ...(await listRuns(pool, { limit, offset, status, q })), limit, offset });
  }));

  router.get('/:id', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const id = runId(req);
    const result = await getRun(pool, id);
    if (!result) throw new HttpError(404, 'run not found');
    // Runs created before scan_config was stored: recover the settings that were never
    // columns (languages, custom policy) from the run's saved redteam source config.
    if (!result.run.scan_config) {
      const source = await fs
        .readFile(path.join(runDirFor(deps.config, id), SOURCE_CONFIG_FILE), 'utf-8')
        .then((t) => JSON.parse(t) as Record<string, any>)
        .catch(() => null);
      const rt = source?.redteam ?? {};
      const policy = (rt.plugins ?? []).find((p: any) => p && typeof p === 'object' && p.id === 'policy')?.config?.policy;
      result.run.languages = Array.isArray(rt.language) ? rt.language : rt.language ? [rt.language] : [];
      result.run.custom_policy = typeof policy === 'string' ? policy : null;
    }
    res.json(result);
  }));

  router.post('/:id/start', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    validate(EmptyBody, req.body);
    res.json(await startExecution(deps, runId(req)));
  }));

  router.post('/:id/cancel', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    validate(EmptyBody, req.body);
    res.json(await cancelRun(deps, runId(req)));
  }));

  router.post('/:id/retry-failed', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    validate(EmptyBody, req.body);
    res.json(await retryFailedShards(deps, runId(req)));
  }));

  router.get('/:id/testcases', wrap(async (req, res) => {
    const query = validate(TestCasesQuery, req.query, 'query');
    const { limit, offset } = query;
    const id = runId(req);
    // Generated test cases never change once generation finished; cache per filter set.
    const runRow = await getRun(pool, id);
    if (!runRow) throw new HttpError(404, 'run not found');
    const generated = !['generating'].includes(String(runRow.run.status)) && Number(runRow.run.total_tests) > 0;
    const { value: result, hit } = generated
      ? await deps.cache.getOrSet(`testcases:${id}:${cacheKey(query)}`, TTL.testCases, () => getTestCases(deps, id, query))
      : { value: await getTestCases(deps, id, query), hit: false };
    if (!result) throw new HttpError(404, 'run not found');
    res.setHeader('X-Cache', hit ? 'HIT' : 'MISS').json({ runId: id, ...result, limit, offset });
  }));

  router.get('/:id/generate/log', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const logPath = path.join(runDirFor(deps.config, runId(req)), 'redteam-generate.log');
    res.json({ log: await fs.readFile(logPath, 'utf-8').catch(() => '') });
  }));

  router.get('/:id/shards', wrap(async (req, res) => {
    const { limit, offset } = validate(PageQuery(25, 100), req.query, 'query');
    const result = await getShards(pool, runId(req), { limit, offset });
    if (!result) throw new HttpError(404, 'run not found');
    res.json({ runId: req.params.id, ...result, limit, offset });
  }));

  router.get('/:id/shards/:shardIndex/log', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const { id, shardIndex } = validate(ShardLogParams, req.params, 'query');
    const logPath = path.join(runDirFor(deps.config, id), `shard-${shardIndex}.log`);
    res.json({ log: await fs.readFile(logPath, 'utf-8').catch(() => '') });
  }));

  router.get('/:id/results', wrap(async (req, res) => {
    const { limit, offset, status, q, shardIndex } = validate(ResultsQuery, req.query, 'query');
    const id = runId(req);
    // Results are only immutable once the run has finished -- never cache an in-flight run.
    const runRow = await getRun(pool, id);
    if (!runRow) throw new HttpError(404, 'run not found');
    const finished = ['complete', 'complete_with_failures', 'failed', 'cancelled'].includes(String(runRow.run.status));
    const load = () => getResults(pool, id, { status, q, limit, offset, shardIndex });
    const { value: result, hit } = finished
      ? await deps.cache.getOrSet(`results:${id}:${new Date(String(runRow.run.completed_at ?? 0)).getTime()}:${cacheKey({ status, q, limit, offset, shardIndex })}`, TTL.finishedResults, load)
      : { value: await load(), hit: false };
    if (!result) throw new HttpError(404, 'run not found');
    res.setHeader('X-Cache', hit ? 'HIT' : 'MISS').json({ runId: id, ...result, limit, offset });
  }));

  // Download every result matching the current filters as json | csv | xlsx | pdf.
  router.get('/:id/export', wrap(async (req, res) => {
    const { format, status, q } = validate(ExportQuery, req.query, 'query');
    const id = runId(req);

    const runRes = await getRun(pool, id);
    if (!runRes) throw new HttpError(404, 'run not found');
    const run = runRes.run as Record<string, any>;
    const results = await getResults(pool, id, { status, q, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
    const rows = (results?.results ?? []).map((r) => toExportRow(r as Record<string, any>));

    const target = run.target as Record<string, any> | null;
    const targetLabel =
      !target || (target.type === 'provider' && target.providerId === 'default')
        ? 'Org Azure deployment'
        : target.type === 'provider'
          ? target.providerId
          : target.type === 'custom'
            ? `script ${target.script}`
            : `${target.type} ${target.url}`;
    // Configuration sheet: run row + the saved redteam source config, secrets redacted.
    const source = await fs
      .readFile(path.join(runDirFor(deps.config, id), SOURCE_CONFIG_FILE), 'utf-8')
      .then((t) => JSON.parse(t) as Record<string, any>)
      .catch(() => null);
    const rt = (source?.redteam ?? {}) as Record<string, any>;
    const show = (v: unknown) => (v === undefined || v === null || v === '' ? '—' : typeof v === 'string' ? v : JSON.stringify(redactSecrets(v), null, 2));
    const plugins = (rt.plugins ?? run.plugins ?? []) as unknown[];
    const config: { section: string; key: string; value: string }[] = [
      { section: 'Target', key: 'Type', value: show(target?.type ?? 'provider') },
      { section: 'Target', key: 'Provider', value: targetLabel },
      { section: 'Target', key: 'Provider config', value: show(source?.targets?.[0]?.config ?? target) },
      { section: 'Grader', key: 'Provider', value: show(rt.provider?.id ?? run.grader?.providerId ?? 'Org Azure deployment') },
      { section: 'Grader', key: 'Provider config', value: show(rt.provider?.config) },
      { section: 'Red team', key: 'Purpose', value: show(rt.purpose ?? run.purpose) },
      { section: 'Red team', key: 'Test cases per plugin', value: show(rt.numTests ?? run.num_tests) },
      { section: 'Red team', key: 'Languages', value: show(Array.isArray(rt.language) ? rt.language.join(', ') : rt.language) },
      ...plugins.map((p) => {
        const id = typeof p === 'string' ? p : (p as any).id;
        const cfg = typeof p === 'string' ? undefined : (p as any).config;
        return { section: 'Plugin', key: String(id), value: id === 'policy' ? show(cfg?.policy) : cfg ? show(cfg) : 'enabled' };
      }),
      ...((rt.strategies ?? run.strategies ?? []) as unknown[]).map((st) => {
        const id = typeof st === 'string' ? st : (st as any).id;
        const cfg = typeof st === 'string' ? undefined : (st as any).config;
        return { section: 'Strategy', key: String(id), value: cfg ? show(cfg) : 'enabled' };
      }),
      { section: 'Execution', key: 'Shard size', value: show(run.shard_size) },
      { section: 'Execution', key: 'Per-shard concurrency', value: show(run.per_shard_concurrency) },
      { section: 'Execution', key: 'Max attempts per shard', value: show(run.max_attempts_per_shard) },
      { section: 'Execution', key: 'Shard timeout (ms)', value: show(run.shard_timeout_ms) },
      { section: 'Execution', key: 'Auto-run after generation', value: show(run.auto_run) },
      { section: 'Prompt', key: 'Target prompt', value: show(run.prompt) },
    ];
    await sendExport(res, format, {
      runId: run.id,
      status: run.status,
      config,
      name: run.name || run.purpose || 'Untitled scan',
      target: targetLabel,
      grader: (run.grader as Record<string, any> | null)?.providerId ?? 'Org Azure deployment',
      createdAt: new Date(run.created_at).toISOString(),
      completedAt: run.completed_at ? new Date(run.completed_at).toISOString() : null,
      filters: { status, q },
      stats: { pass: results?.stats.pass ?? 0, fail: results?.stats.fail ?? 0, total: (results?.stats.pass ?? 0) + (results?.stats.fail ?? 0) },
    }, rows);
  }));

  router.get('/:id/report', wrap(async (req, res) => {
    validate(EmptyQuery, req.query, 'query');
    const result = await getReport(pool, runId(req));
    if (!result) throw new HttpError(404, 'run not found');
    res.status(result.summary ? 200 : 202).json(result);
  }));

  return router;
}
