import { z } from 'zod';
import { ProvidedTestCaseSchema } from '@/lib/testCaseImport';

const numericString = z
  .string()
  .optional()
  .refine((v) => !v || /^\d+$/.test(v), { message: 'Must be a whole number' });

export const TARGET_TYPES = ['provider', 'http', 'websocket', 'custom'] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

const HAS_PROMPT_VAR = /\{\{\s*prompt\s*\}\}/;

/** Optional JSON-object text field; '' is allowed. */
function jsonObjectError(text: string | undefined): string | null {
  if (!text?.trim()) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? null : 'Must be a JSON object, e.g. {"temperature": 0}';
  } catch {
    return 'Not valid JSON';
  }
}

export const redteamFormSchema = z
  .object({
    name: z.string().optional(),

    // --- target ---
    targetType: z.enum(TARGET_TYPES),
    providerId: z.string(),
    providerConfig: z.string().optional(),
    httpUrl: z.string().optional(),
    httpMethod: z.string(),
    httpHeaders: z.string().optional(),
    httpBody: z.string().optional(),
    httpTransform: z.string().optional(),
    wsUrl: z.string().optional(),
    wsMessage: z.string().optional(),
    wsTransform: z.string().optional(),
    customScript: z.string().optional(),
    customConfig: z.string().optional(),

    prompt: z.string(),
    purpose: z.string().optional(),

    // --- red team setup ---
    /** generate = promptfoo writes the test cases; upload = run the user's own file as-is. */
    testSource: z.enum(['generate', 'upload']),
    testCases: z.array(ProvidedTestCaseSchema),
    testCasesFileName: z.string().optional(),
    plugins: z.array(z.string()),
    strategies: z.array(z.string()),
    numTests: z
      .string()
      .optional()
      .refine((v) => !v || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 50), {
        message: 'Must be a number between 1 and 50',
      }),
    customPolicy: z.string().optional(),
    /** Comma-separated, e.g. "Arabic, English, Hindi". */
    languages: z.string().optional(),
    /** Per-strategy promptfoo config (stateful, strategyText...), keyed by strategy id. */
    strategyConfigs: z.record(z.string(), z.record(z.string(), z.unknown())),

    // --- run ---
    graderProviderId: z.string(),
    graderConfig: z.string().optional(),
    reviewBeforeRun: z.boolean(),
    shardSize: numericString,
    perShardConcurrency: numericString,
    maxConcurrency: z
      .string()
      .refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 128, { message: 'Must be a number between 1 and 128' }),
    /** Empty = no per-run limit. */
    maxWorkers: z
      .string()
      .optional()
      .refine((v) => !v || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 500), { message: 'Must be a number between 1 and 500' }),
    callbackUrl: z
      .string()
      .optional()
      .refine((v) => !v?.trim() || /^https?:\/\/\S+$/i.test(v.trim()), { message: 'Enter a full https:// URL.' }),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    const jsonField = (path: 'providerConfig' | 'httpHeaders' | 'customConfig' | 'graderConfig', text?: string) => {
      const err = jsonObjectError(text);
      if (err) issue(path, err);
    };

    if (v.targetType === 'provider') {
      if (!v.providerId.trim()) issue('providerId', 'Choose a model or enter a provider ID.');
      if (!v.prompt.trim()) issue('prompt', 'A system prompt is required -- type it or drop a file.');
      jsonField('providerConfig', v.providerConfig);
    }
    if (v.targetType === 'http') {
      if (!/^https?:\/\/\S+$/i.test(v.httpUrl?.trim() ?? '')) issue('httpUrl', 'Enter a full http(s):// URL.');
      if (!HAS_PROMPT_VAR.test(v.httpBody ?? '')) issue('httpBody', 'Include {{prompt}} where the attack should go.');
      jsonField('httpHeaders', v.httpHeaders);
    }
    if (v.targetType === 'websocket') {
      if (!/^wss?:\/\/\S+$/i.test(v.wsUrl?.trim() ?? '')) issue('wsUrl', 'Enter a full ws:// or wss:// URL.');
      if (!HAS_PROMPT_VAR.test(v.wsMessage ?? '')) issue('wsMessage', 'Include {{prompt}} where the attack should go.');
    }
    if (v.targetType === 'custom') {
      if (!v.customScript) issue('customScript', 'Choose a provider script.');
      jsonField('customConfig', v.customConfig);
    }
    if (v.graderProviderId !== 'default' && !v.graderProviderId.trim()) issue('graderProviderId', 'Enter a provider ID.');
    if (v.testSource === 'generate' && v.plugins.length === 0) issue('plugins', 'Select at least one plugin or preset.');
    if (v.testSource === 'upload' && v.testCases.length === 0) issue('testCases', 'Upload a file with at least one test case.');
    jsonField('graderConfig', v.graderConfig);
  });

export type RedteamFormValues = z.infer<typeof redteamFormSchema>;

/** Starting values for a new scan (shared by the form and the YAML/config importers). */
export const REDTEAM_FORM_DEFAULTS: RedteamFormValues = {
  name: '',
  targetType: 'provider',
  providerId: 'default',
  providerConfig: '',
  httpUrl: '',
  httpMethod: 'POST',
  httpHeaders: '{\n  "Content-Type": "application/json"\n}',
  httpBody: '{\n  "message": "{{prompt}}"\n}',
  httpTransform: '',
  wsUrl: '',
  wsMessage: '{"message": "{{prompt}}"}',
  wsTransform: '',
  customScript: '',
  customConfig: '',
  graderProviderId: 'default',
  graderConfig: '',
  prompt: '',
  purpose: '',
  plugins: ['default'],
  strategies: [],
  strategyConfigs: {},
  languages: '',
  numTests: '5',
  customPolicy: '',
  reviewBeforeRun: true,
  testSource: 'generate',
  testCases: [],
  testCasesFileName: undefined,
  shardSize: '',
  perShardConcurrency: '',
  maxConcurrency: '64',
  maxWorkers: '',
  callbackUrl: '',
};
