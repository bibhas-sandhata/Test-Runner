import fs from 'fs';
import { redteam } from 'promptfoo';

export interface GenerateOptions {
  sourceConfigPath: string;
  outputPath: string;
  logPath: string;
  timeoutMs: number;
  maxConcurrency: number;
  cache: boolean;
}

export interface GeneratedSuite {
  tests: unknown[];
  [key: string]: unknown;
}

function log(logPath: string, line: string): void {
  try {
    fs.appendFileSync(logPath, `${line}\n`);
  } catch {
    // best-effort logging only
  }
}

/**
 * Runs promptfoo's redteam generation in-process with `maxConcurrency` parallel LLM calls,
 * and writes the full generated suite (prompts, targets, defaultTest, tests) as JSON --
 * JSON rather than YAML because every shard reads it back, and JSON parses far faster.
 */
export async function generateTestSuite(opts: GenerateOptions): Promise<GeneratedSuite> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs);

  log(opts.logPath, `[generate started ${new Date().toISOString()}] maxConcurrency=${opts.maxConcurrency}`);
  try {
    const generated = (await redteam.generate({
      config: opts.sourceConfigPath,
      force: true,
      write: false,
      cache: opts.cache,
      maxConcurrency: opts.maxConcurrency,
      abortSignal: controller.signal,
      progressBar: false,
    })) as GeneratedSuite | null;

    const tests = Array.isArray(generated?.tests) ? generated.tests : [];
    if (!generated || tests.length === 0) {
      throw new Error('generation produced zero test cases -- check the plugin/strategy selection');
    }

    fs.writeFileSync(opts.outputPath, JSON.stringify(generated));
    log(opts.logPath, `[generate finished ${new Date().toISOString()}] ${tests.length} test case(s)`);
    return generated;
  } catch (err) {
    const message = timedOut ? `generation timed out after ${opts.timeoutMs}ms` : (err as Error).message;
    log(opts.logPath, `[generate error ${new Date().toISOString()}] ${message}\n${(err as Error).stack ?? ''}`);
    throw new Error(message);
  } finally {
    clearTimeout(timer);
  }
}
