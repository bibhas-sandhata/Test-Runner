import { z } from 'zod';
import { MAX_TEST_CASES, ProvidedTestCaseSchema } from '@/lib/testCaseImport';

// Frontend zod schemas. The scan request mirrors the backend's ScanBodySchema (strict: only
// known keys) so a malformed request is caught before it leaves the browser; the YAML schema
// validates promptfoo configs pasted into New Scan before they are mapped onto the form.

const nonEmpty = z.string().trim().min(1, 'is required');
const jsonObject = z.record(z.string(), z.unknown());
const positiveInt = z.number().int('must be a whole number').positive('must be positive');

const ModelRefSchema = z.object({ providerId: nonEmpty, config: jsonObject.optional() }).strict();

const ScanTargetSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('provider'), providerId: nonEmpty, config: jsonObject.optional() }).strict(),
  z
    .object({
      type: z.literal('http'),
      url: z.url('must be a valid URL'),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH']),
      headers: z.record(z.string(), z.string()),
      body: z.string(),
      transformResponse: z.string().optional(),
    })
    .strict(),
  z.object({ type: z.literal('websocket'), url: nonEmpty, messageTemplate: nonEmpty, transformResponse: z.string().optional() }).strict(),
  z.object({ type: z.literal('custom'), script: nonEmpty, config: jsonObject.optional() }).strict(),
]);

const StrategySchema = z.union([nonEmpty, z.object({ id: nonEmpty, config: jsonObject.optional() }).strict()]);

export const ScanPayloadSchema = z
  .object({
    name: z.string().max(200).optional(),
    target: ScanTargetSchema,
    grader: ModelRefSchema.nullable(),
    prompt: z.string(),
    purpose: z.string().optional(),
    plugins: z.array(nonEmpty),
    strategies: z.array(StrategySchema),
    languages: z.array(nonEmpty).optional(),
    numTests: positiveInt.max(50).optional(),
    customPolicy: z.string().optional(),
    autoRun: z.boolean(),
    testCases: z.array(ProvidedTestCaseSchema).min(1).max(MAX_TEST_CASES).optional(),
    shardSize: positiveInt.optional(),
    perShardConcurrency: positiveInt.optional(),
    maxConcurrency: positiveInt.max(128).optional(),
    maxWorkers: positiveInt.max(500).optional(),
    callbackUrl: z.string().url().optional(),
    maxAttemptsPerShard: positiveInt.optional(),
    shardTimeoutMs: positiveInt.optional(),
  })
  .strict();

// ---- promptfoo-style YAML (shape check before mapping onto the form) --------------------
const IdOrObject = z.union([z.string(), z.object({ id: z.string(), config: jsonObject.optional() }).loose()]);

export const ScanYamlSchema = z
  .object({
    description: z.string().optional(),
    targets: z.array(IdOrObject).optional(),
    providers: z.array(IdOrObject).optional(),
    prompts: z.union([z.string(), z.array(z.union([z.string(), jsonObject]))]).optional(),
    redteam: z
      .object({
        purpose: z.string().optional(),
        numTests: positiveInt.max(50, 'numTests must be at most 50').optional(),
        maxConcurrency: positiveInt.max(128, 'maxConcurrency must be between 1 and 128').optional(),
        language: z.union([z.string(), z.array(z.string())]).optional(),
        injectVar: z.string().optional(),
        provider: IdOrObject.optional(),
        plugins: z.array(IdOrObject).optional(),
        strategies: z.array(IdOrObject).optional(),
      })
      .loose() // other promptfoo redteam keys (entities, ...) are allowed but unused
      .optional(),
    execution: z.object({ reviewBeforeRun: z.boolean().optional(), shardSize: positiveInt.optional() }).strict().optional(),
  })
  .loose(); // other promptfoo top-level keys produce warnings in yamlToForm

/** Formats zod issues as "path: message; ..." for banners. */
export function formatIssues(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.length ? i.path.join('.') : 'config'}: ${i.message}`).join('; ');
}
