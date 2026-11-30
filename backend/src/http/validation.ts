import path from 'path';
import { z } from 'zod';
import { HttpError } from '../services/runs';
import { CUSTOM_PROVIDER_EXTENSIONS } from '../redteam/buildConfig';

// Every request body and query string is validated here with zod. All object schemas are
// .strict(): a key the endpoint doesn't define is rejected (400) rather than silently ignored.

export const MAX_CONCURRENCY_LIMIT = 128;
export const EXPORT_FORMATS = ['json', 'csv', 'xlsx', 'pdf'] as const;
export const JOB_STATES = ['waiting', 'active', 'completed', 'failed', 'delayed', 'paused'] as const;
const HAS_PROMPT_VAR = /\{\{\s*prompt\s*\}\}/;

/** Parses or throws a 400 listing each issue as `path: message`. */
export function validate<S extends z.ZodType>(schema: S, data: unknown, where: 'body' | 'query' = 'body'): z.infer<S> {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const details = result.error.issues
    .map((i) => {
      const at = i.path.length ? i.path.join('.') : where;
      if (i.code === 'unrecognized_keys') return `${at}: unexpected key(s) ${(i as { keys: string[] }).keys.map((k) => `"${k}"`).join(', ')}`;
      return `${at}: ${i.message}`;
    })
    .join('; ');
  throw new HttpError(400, `Invalid ${where} -- ${details}`);
}

// ---- reusable pieces ------------------------------------------------------------------
const nonEmpty = z.string().trim().min(1, 'is required');
const jsonObject = z.record(z.string(), z.unknown());
const positiveInt = z.number().int('must be a whole number').positive('must be positive');
/** Query-string integers arrive as strings. */
const queryInt = (min: number, max: number, fallback: number) =>
  z.preprocess((v) => (v === undefined || v === '' ? fallback : Number(v)), z.number().int().min(min).max(max));
const queryText = z.string().trim().max(500).optional().transform((v) => (v ? v : undefined));

const url = (protocols: string[]) =>
  nonEmpty.refine(
    (v) => {
      try {
        return protocols.includes(new URL(v).protocol);
      } catch {
        return false;
      }
    },
    { message: `must be a valid ${protocols.map((p) => p.replace(':', '://')).join(' or ')} URL` }
  );

export const ModelSchema = z.object({ providerId: nonEmpty, config: jsonObject.optional() }).strict();

export const TargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('provider'), providerId: nonEmpty, config: jsonObject.optional() }).strict(),
  z
    .object({
      type: z.literal('http'),
      url: url(['http:', 'https:']),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH']).default('POST'),
      headers: z.record(z.string(), z.string()).default({}),
      body: z.string().refine((b) => HAS_PROMPT_VAR.test(b), 'must contain {{prompt}} where the attack is inserted'),
      transformResponse: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('websocket'),
      url: url(['ws:', 'wss:']),
      messageTemplate: nonEmpty.refine((m) => HAS_PROMPT_VAR.test(m), 'must contain {{prompt}}'),
      transformResponse: z.string().optional(),
      timeoutMs: positiveInt.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('custom'),
      script: nonEmpty.refine((s) => CUSTOM_PROVIDER_EXTENSIONS.includes(path.extname(s).toLowerCase()), {
        message: `must be one of: ${CUSTOM_PROVIDER_EXTENSIONS.join(', ')}`,
      }),
      config: jsonObject.optional(),
    })
    .strict(),
]);

export const StrategySchema = z.union([nonEmpty, z.object({ id: nonEmpty, config: jsonObject.optional() }).strict()]);

// ---- POST /runs -----------------------------------------------------------------------
/** One user-supplied test case (CSV/JSON/YAML upload or API). */
export const ProvidedTestCaseSchema = z
  .object({
    prompt: nonEmpty.max(20000, 'must be at most 20,000 characters'),
    goal: z.string().trim().max(2000).optional(),
    plugin: z.string().trim().max(100).optional(),
    strategy: z.string().trim().max(100).optional(),
    severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
    language: z.string().trim().max(50).optional(),
  })
  .strict();

export const MAX_PROVIDED_TEST_CASES = 5000;

export const ScanBodySchema = z
  .object({
    name: z.string().trim().max(200).optional(),
    target: TargetSchema.default({ type: 'provider', providerId: 'default' }),
    grader: ModelSchema.nullable().optional(),
    prompt: z.string().default(''),
    purpose: z.string().optional(),
    plugins: z.array(nonEmpty).default([]),
    strategies: z.array(StrategySchema).default([]),
    languages: z.array(nonEmpty).default([]),
    numTests: positiveInt.max(50, 'must be at most 50').default(5),
    customPolicy: z.string().optional(),
    // Generated test cases stop at 'generated' for review unless autoRun is set.
    autoRun: z.boolean().default(false),
    testCases: z
      .array(ProvidedTestCaseSchema)
      .min(1, 'must contain at least one test case')
      .max(MAX_PROVIDED_TEST_CASES, `must contain at most ${MAX_PROVIDED_TEST_CASES} test cases`)
      .optional(),
    shardSize: positiveInt.optional(),
    perShardConcurrency: positiveInt.optional(),
    maxConcurrency: positiveInt.max(MAX_CONCURRENCY_LIMIT, `must be between 1 and ${MAX_CONCURRENCY_LIMIT}`).optional(),
    maxAttemptsPerShard: positiveInt.max(10).optional(),
    shardTimeoutMs: positiveInt.optional(),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.target.type === 'provider' && !b.prompt.trim()) {
      ctx.addIssue({ code: 'custom', path: ['prompt'], message: 'is required (the system prompt the model target runs with)' });
    }
    if (!b.testCases && b.plugins.length === 0 && !b.customPolicy?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['plugins'], message: 'select at least one plugin (or provide a customPolicy)' });
    }
  });
export type ScanBody = z.infer<typeof ScanBodySchema>;

// ---- query strings --------------------------------------------------------------------
export const ListRunsQuery = z
  .object({
    limit: queryInt(1, 100, 20),
    offset: queryInt(0, Number.MAX_SAFE_INTEGER, 0),
    status: z.string().optional().transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined)),
    q: queryText,
  })
  .strict();

export const PageQuery = (defaultLimit: number, maxLimit: number) =>
  z.object({ limit: queryInt(1, maxLimit, defaultLimit), offset: queryInt(0, Number.MAX_SAFE_INTEGER, 0) }).strict();

export const ResultsQuery = z
  .object({
    limit: queryInt(1, 1000, 100),
    offset: queryInt(0, Number.MAX_SAFE_INTEGER, 0),
    status: z.enum(['pass', 'fail']).optional(),
    q: queryText,
    shardIndex: z.preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.number().int().min(0).optional()),
  })
  .strict();

export const TestCasesQuery = z
  .object({
    limit: queryInt(1, 500, 50),
    offset: queryInt(0, Number.MAX_SAFE_INTEGER, 0),
    q: queryText,
    plugin: queryText,
    strategy: queryText,
    language: queryText,
    severity: queryText,
  })
  .strict();

export const ExportQuery = z
  .object({ format: z.enum(EXPORT_FORMATS).default('csv'), status: z.enum(['pass', 'fail']).optional(), q: queryText })
  .strict();

export const EmptyQuery = z.object({}).strict();
export const EmptyBody = z.union([z.undefined(), z.object({}).strict()]);

export const RunIdParams = z.object({ id: z.uuid('must be a run id (UUID)') }).strict();
export const ShardLogParams = z.object({ id: z.uuid('must be a run id (UUID)'), shardIndex: z.coerce.number().int().min(0) }).strict();

// ---- /translate -----------------------------------------------------------------------
export const TranslateBody = z.object({ texts: z.array(z.string().max(8000)).min(1).max(50) }).strict();

// ---- /admin/queue ---------------------------------------------------------------------
export const QueueJobsQuery = z
  .object({ state: z.enum(JOB_STATES).default('waiting'), limit: queryInt(1, 100, 25), offset: queryInt(0, Number.MAX_SAFE_INTEGER, 0), q: queryText })
  .strict();
export const QueueCleanBody = z
  .object({
    grace: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(10_000).default(1000),
    status: z.enum(['completed', 'failed', 'active', 'wait', 'delayed']).default('completed'),
  })
  .strict();
