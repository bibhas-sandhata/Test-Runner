import fs from 'fs';
import path from 'path';
import { evaluate } from 'promptfoo';
import type { EvaluateTestSuite } from 'promptfoo';
import type { GeneratedSuite } from '../redteam/generate';
import { backoffMs, classifyError, sleep } from './errors';

// Self-contained eval suite assembled by the generate step: prompts, providers, defaultTest
// (with the grader provider pinned) and every generated test case.
export const SUITE_FILE = 'suite.json';

// Per-process cache of parsed suites, so a worker running many shards of the same run parses
// the generated JSON once instead of once per shard. Keyed by path + mtime so a regenerated
// suite is picked up.
const suiteCache = new Map<string, { mtimeMs: number; suite: GeneratedSuite }>();
const MAX_CACHED_SUITES = 8;

export async function loadGeneratedSuite(runDir: string): Promise<GeneratedSuite> {
  const suitePath = path.join(runDir, SUITE_FILE);
  const { mtimeMs } = await fs.promises.stat(suitePath);
  const cached = suiteCache.get(suitePath);
  if (cached && cached.mtimeMs === mtimeMs) {
    suiteCache.delete(suitePath);
    suiteCache.set(suitePath, cached);
    return cached.suite;
  }
  const suite = JSON.parse(await fs.promises.readFile(suitePath, 'utf-8')) as GeneratedSuite;
  suiteCache.set(suitePath, { mtimeMs, suite });
  if (suiteCache.size > MAX_CACHED_SUITES) {
    const oldest = suiteCache.keys().next().value;
    if (oldest) suiteCache.delete(oldest);
  }
  return suite;
}

export interface RunShardOptions {
  runDir: string;
  rangeStart: number;
  rangeEnd: number;
  outputPath: string;
  logPath: string;
  concurrency: number;
  timeoutMs: number;
  cache: boolean;
  /** Called after each test case completes (pass/fail so far within this shard). */
  onProgress?: (p: ShardProgress) => void;
}

export interface ShardProgress {
  completed: number;
  total: number;
  pass: number;
  fail: number;
}

function log(logPath: string, line: string): void {
  try {
    fs.appendFileSync(logPath, `${line}\n`);
  } catch {
    // best-effort logging only
  }
}

/** Thrown when every test in a shard failed with the same non-retryable provider error. */
export class PermanentShardError extends Error {
  readonly permanent = true;
}

/** Re-run rounds for test cases that failed with a transient provider error (429/5xx/timeout...). */
export const TEST_RETRY_ROUNDS = Number(process.env.TEST_RETRY_ROUNDS ?? 3);

type Row = Record<string, any>;

const rowError = (r: Row): string => String(r.response?.error ?? r.error ?? '');
/** A provider/grader exception (not a judged FAIL) whose cause is worth retrying. */
const isTransientErrorRow = (r: Row) => r.failureReason === 2 && classifyError(rowError(r)) === 'transient';

/** Checkpoint of finished tests for a shard: one jsonl row per completed test, appended live. */
export const checkpointPathFor = (outputPath: string) => `${outputPath}.checkpoint`;

/** Rows from an earlier attempt that already have a verdict (transient errors are dropped, so they re-run). */
function readCheckpoint(file: string, testCount: number): Map<number, Row> {
  const done = new Map<number, Row>();
  let content = '';
  try {
    content = fs.readFileSync(file, 'utf-8');
  } catch {
    return done;
  }
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Row;
      const idx = row.testIdx;
      if (typeof idx === 'number' && idx >= 0 && idx < testCount && !isTransientErrorRow(row)) done.set(idx, row);
    } catch {
      // a line cut off by a crash mid-write -- that test simply runs again
    }
  }
  return done;
}

const isPass = (r: Row) => r.failureReason !== 1 && r.failureReason !== 2 && (r.success === true || r.gradingResult?.pass === true);
const toJsonl = (rows: Row[]) => (rows.length ? `${rows.map((r) => JSON.stringify(r)).join('\n')}\n` : '');
const byTestIdx = (rows: Iterable<Row>) => [...rows].sort((a, b) => (a.testIdx as number) - (b.testIdx as number));

/**
 * Executes one shard, one test case at a time through a pool of `concurrency` slots:
 *
 * - Idempotent at test level: every finished test is appended to a checkpoint the moment it
 *   completes. If the shard runs again (BullMQ retry, crashed/restarted worker, "retry failed
 *   shards"), tests that already have a verdict are reused and never sent to the provider again.
 * - Transient provider errors (429/5xx/timeouts) are retried per test with exponential
 *   backoff + jitter, up to TEST_RETRY_ROUNDS, so a rate limit never shows up as a FAIL.
 * - If the tests run so far all failed with the same PERMANENT error (bad credentials,
 *   invalid request...), the shard stops early with PermanentShardError.
 *
 * The final results are written as jsonl in promptfoo's EvaluateResult shape; `testIdx` is
 * local to the shard and the results reader adds range_start to get the global index.
 */
export async function runShard(opts: RunShardOptions): Promise<void> {
  const suite = await loadGeneratedSuite(opts.runDir);
  const allTests = suite.tests.slice(opts.rangeStart, opts.rangeEnd);
  const { tests: _all, ...base } = suite;
  const checkpoint = checkpointPathFor(opts.outputPath);

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs);

  /** Runs a single test case and returns its row, re-keyed to this shard's index space. */
  const evaluateOne = async (idx: number): Promise<Row> => {
    // evaluate() may mutate test objects, and the parsed suite is shared via the cache.
    const testSuite = { ...base, tests: [structuredClone(allTests[idx])], basePath: opts.runDir } as unknown as EvaluateTestSuite;
    const evalResult = await evaluate(testSuite, {
      maxConcurrency: 1,
      cache: opts.cache,
      abortSignal: controller.signal,
      timeoutMs: opts.timeoutMs,
    } as Parameters<typeof evaluate>[1]);
    const result = evalResult.results[0];
    if (!result) throw new Error('evaluate() returned no result');
    const row = result.toEvaluateResult({
      shouldStripPromptText: false,
      shouldStripResponseOutput: false,
      shouldStripTestVars: false,
      shouldStripGradingResult: false,
      shouldStripMetadata: false,
    }) as Row;
    row.testIdx = idx;
    // promptfoo's sanitiser blanks base64-looking vars to "[REDACTED]"; keep the real attack.
    const original = (allTests[idx] as { vars?: Record<string, unknown> } | undefined)?.vars;
    if (original) {
      row.vars = { ...(row.vars ?? {}), ...original };
      if (row.testCase) row.testCase = { ...row.testCase, vars: { ...(row.testCase.vars ?? {}), ...original } };
    }
    return row;
  };

  const rows = readCheckpoint(checkpoint, allTests.length);
  const reused = rows.size;
  // Rewrite the checkpoint with only the reusable rows (drops transient errors and torn lines).
  fs.writeFileSync(checkpoint, toJsonl([...rows.values()]));
  fs.writeFileSync(opts.outputPath, '');
  log(
    opts.logPath,
    `[run started ${new Date().toISOString()}] tests ${opts.rangeStart}..${opts.rangeEnd - 1} (${allTests.length})` +
      (reused ? ` -- ${reused} already done in an earlier attempt, reused without calling the provider` : '')
  );

  const report = () => {
    const done = [...rows.values()];
    const pass = done.filter(isPass).length;
    opts.onProgress?.({ completed: done.length, total: allTests.length, pass, fail: done.length - pass });
  };
  report();

  let permanentError: string | null = null;
  const pending = allTests.map((_, i) => i).filter((i) => !rows.has(i));

  const runTest = async (idx: number) => {
    let row: Row | null = null;
    for (let attempt = 0; attempt <= TEST_RETRY_ROUNDS; attempt++) {
      if (timedOut || permanentError) return;
      if (attempt > 0 && row) {
        const wait = backoffMs(attempt);
        log(opts.logPath, `[retry ${attempt}/${TEST_RETRY_ROUNDS} ${new Date().toISOString()}] test ${idx} in ${wait}ms -- ${rowError(row).split('\n')[0].slice(0, 160)}`);
        await sleep(wait);
        if (timedOut || permanentError) return;
      }
      row = await evaluateOne(idx);
      if (attempt > 0) row.metadata = { ...(row.metadata ?? {}), retryRounds: attempt };
      if (!isTransientErrorRow(row)) break;
    }
    if (!row) return;
    rows.set(idx, row);
    fs.appendFileSync(checkpoint, `${JSON.stringify(row)}\n`);
    report();

    // Systemic config/auth problem: stop early once the first few tests all hit the same permanent error.
    const done = [...rows.values()];
    const errors = done.filter((r) => r.failureReason === 2).map(rowError);
    if (
      done.length >= Math.min(3, allTests.length) &&
      errors.length === done.length &&
      classifyError(errors[0]) === 'permanent' &&
      errors.every((e) => e === errors[0])
    ) {
      permanentError = errors[0];
    }
  };

  try {
    // Fixed pool of `concurrency` slots pulling from the queue of pending tests.
    let next = 0;
    const slot = async () => {
      while (next < pending.length && !timedOut && !permanentError) {
        await runTest(pending[next++]);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, pending.length)) }, slot));

    if (permanentError) {
      throw new PermanentShardError(`every test failed with a non-retryable error: ${String(permanentError).split('\n')[0].slice(0, 300)}`);
    }
    if (timedOut) throw new Error(`shard timed out after ${opts.timeoutMs}ms`);

    const ordered = byTestIdx(rows.values());
    fs.writeFileSync(opts.outputPath, toJsonl(ordered));
    const stillErrored = ordered.filter(isTransientErrorRow).length;
    log(
      opts.logPath,
      `[run finished ${new Date().toISOString()}] ${ordered.length} result(s)` +
        (reused ? `, ${reused} reused from checkpoint` : '') +
        (stillErrored ? `, ${stillErrored} still erroring after ${TEST_RETRY_ROUNDS} retry round(s)` : '')
    );
  } catch (err) {
    // Keep what finished visible in results even though the shard failed; the checkpoint
    // stays, so the next attempt only runs what's missing.
    fs.writeFileSync(opts.outputPath, toJsonl(byTestIdx(rows.values())));
    if (err instanceof PermanentShardError) {
      log(opts.logPath, `[run error ${new Date().toISOString()}] ${err.message}`);
      throw err;
    }
    const message = timedOut ? `shard timed out after ${opts.timeoutMs}ms` : `promptfoo evaluate() failed: ${(err as Error).message}`;
    log(opts.logPath, `[run error ${new Date().toISOString()}] ${message}\n${(err as Error).stack ?? ''}`);
    throw new Error(message);
  } finally {
    clearTimeout(timer);
  }
}
