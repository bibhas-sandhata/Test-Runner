import yaml from 'js-yaml';
import { importTestCases } from '@/lib/testCaseImport';
import type { RedteamFormValues, TargetType } from '@/forms/schemas';
import { formatIssues, ScanYamlSchema } from '@/lib/apiSchemas';

// Two-way mapping between the New Scan form and a promptfoo-shaped YAML config, so a scan can
// be set up in either and switching never loses anything. The YAML follows promptfoo's own
// keys (description / targets|providers / prompts / redteam.*) so existing promptfoo configs
// can be pasted in; app-only settings live under `execution`.

const ORG_DEFAULT = 'default';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const json = (v: unknown) => (v === undefined || v === null ? '' : JSON.stringify(v, null, 2));
const parseJson = (text: string | undefined): Obj | undefined => {
  if (!text?.trim()) return undefined;
  try {
    const v = JSON.parse(text);
    return isObj(v) ? v : undefined;
  } catch {
    return undefined;
  }
};
const emptyToUndef = (o: Obj): Obj | undefined => (Object.keys(o).length ? o : undefined);

// ---------------------------------------------------------------------------------------
// Form -> YAML
// ---------------------------------------------------------------------------------------
function targetToYaml(v: RedteamFormValues): Obj {
  switch (v.targetType) {
    case 'provider':
      return {
        id: v.providerId || ORG_DEFAULT,
        ...(v.providerId === ORG_DEFAULT || !v.providerId ? { label: 'Org Azure deployment' } : {}),
        ...(parseJson(v.providerConfig) ? { config: parseJson(v.providerConfig) } : {}),
      };
    case 'http': {
      const body = parseJson(v.httpBody) ?? (v.httpBody?.trim() ? v.httpBody : undefined);
      return {
        id: 'http',
        config: {
          url: v.httpUrl || '',
          method: v.httpMethod || 'POST',
          ...(parseJson(v.httpHeaders) ? { headers: parseJson(v.httpHeaders) } : {}),
          ...(body !== undefined ? { body } : {}),
          ...(v.httpTransform?.trim() ? { transformResponse: v.httpTransform.trim() } : {}),
        },
      };
    }
    case 'websocket':
      return {
        id: 'websocket',
        config: {
          url: v.wsUrl || '',
          messageTemplate: v.wsMessage || '',
          ...(v.wsTransform?.trim() ? { transformResponse: v.wsTransform.trim() } : {}),
        },
      };
    case 'custom':
      return { id: `file://${v.customScript || ''}`, ...(parseJson(v.customConfig) ? { config: parseJson(v.customConfig) } : {}) };
  }
}

export function formToYaml(v: RedteamFormValues): string {
  const plugins: unknown[] = [...v.plugins];
  if (v.customPolicy?.trim()) plugins.push({ id: 'policy', config: { policy: v.customPolicy.trim() } });
  const strategies = v.strategies.map((id) => (v.strategyConfigs[id] && Object.keys(v.strategyConfigs[id]).length ? { id, config: v.strategyConfigs[id] } : id));
  const languages = splitList(v.languages);
  const grader =
    v.graderProviderId && v.graderProviderId !== ORG_DEFAULT
      ? parseJson(v.graderConfig)
        ? { id: v.graderProviderId, config: parseJson(v.graderConfig) }
        : v.graderProviderId
      : undefined;

  const doc: Obj = {
    description: v.name || undefined,
    targets: [targetToYaml(v)],
    prompts: v.prompt.trim() ? [v.prompt] : undefined,
    redteam: emptyToUndef({
      ...(v.purpose?.trim() ? { purpose: v.purpose.trim() } : {}),
      ...(v.numTests ? { numTests: Number(v.numTests) } : {}),
      maxConcurrency: Number(v.maxConcurrency) || 64,
      ...(languages.length ? { language: languages } : {}),
      ...(grader ? { provider: grader } : {}),
      plugins,
      strategies,
    }),
    execution: emptyToUndef({
      ...(v.shardSize ? { shardSize: Number(v.shardSize) } : {}),
    }),
  };
  // Uploaded test cases: promptfoo's own `tests:` list replaces generation.
  if (v.testSource === 'upload' && v.testCases.length) {
    delete (doc.redteam as Obj | undefined)?.plugins;
    delete (doc.redteam as Obj | undefined)?.strategies;
    doc.tests = v.testCases.map((t) => {
      const metadata = emptyToUndef({
        ...(t.plugin ? { pluginId: t.plugin } : {}),
        ...(t.strategy ? { strategyId: t.strategy } : {}),
        ...(t.goal ? { goal: t.goal } : {}),
        ...(t.severity ? { severity: t.severity } : {}),
        ...(t.language ? { language: t.language } : {}),
      });
      return metadata ? { vars: { prompt: t.prompt }, metadata } : { vars: { prompt: t.prompt } };
    });
  }
  Object.keys(doc).forEach((k) => doc[k] === undefined && delete doc[k]);
  const header =
    '# Red team scan -- promptfoo config format.\n' +
    '# targets[0].id: "default" = the org Azure deployment; or any provider id, "http", "websocket", or "file://<script in backend/configs>".\n' +
    '# Edit here or in the form; switching keeps both in sync.\n';
  return header + yaml.dump(doc, { lineWidth: 120, noRefs: true });
}

// ---------------------------------------------------------------------------------------
// YAML -> Form
// ---------------------------------------------------------------------------------------
export class ScanYamlError extends Error {}

function splitList(text: string | undefined): string[] {
  return (text ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const asText = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v, null, 2));

export interface YamlParseResult {
  values: Partial<RedteamFormValues>;
  warnings: string[];
}

export function yamlToForm(text: string): YamlParseResult {
  let doc: unknown;
  try {
    doc = yaml.load(text);
  } catch (err) {
    const e = err as { mark?: { line: number; column: number }; reason?: string; message: string };
    throw new ScanYamlError(e.mark ? `YAML error on line ${e.mark.line + 1}, column ${e.mark.column + 1}: ${e.reason ?? e.message}` : e.message);
  }
  if (!isObj(doc)) throw new ScanYamlError('The YAML must be a mapping (key: value pairs) at the top level.');
  const shape = ScanYamlSchema.safeParse(doc);
  if (!shape.success) throw new ScanYamlError(`Invalid config -- ${formatIssues(shape.error)}`);

  const warnings: string[] = [];
  const values: Partial<RedteamFormValues> = {};
  const redteam = isObj(doc.redteam) ? doc.redteam : {};
  const execution = isObj(doc.execution) ? doc.execution : {};

  for (const key of ['defaultTest', 'scenarios', 'outputPath', 'evaluateOptions']) {
    if (doc[key] !== undefined) warnings.push(`"${key}" is ignored by this app.`);
  }

  if (typeof doc.description === 'string') values.name = doc.description;

  // --- target
  const targets = (Array.isArray(doc.targets) ? doc.targets : Array.isArray(doc.providers) ? doc.providers : []) as unknown[];
  if (targets.length > 1) warnings.push(`Only the first of ${targets.length} targets is used.`);
  const t = targets[0];
  const target: Obj = typeof t === 'string' ? { id: t } : isObj(t) ? t : { id: ORG_DEFAULT };
  const id = String(target.id ?? ORG_DEFAULT);
  const cfg = isObj(target.config) ? target.config : {};
  let targetType: TargetType = 'provider';
  if (id === 'http' || id.startsWith('http:') || id.startsWith('https:')) {
    targetType = 'http';
    values.httpUrl = asText(cfg.url ?? (id.startsWith('http') && id !== 'http' ? id : ''));
    values.httpMethod = String(cfg.method ?? 'POST').toUpperCase();
    values.httpHeaders = cfg.headers ? json(cfg.headers) : '';
    values.httpBody = typeof cfg.body === 'string' ? cfg.body : cfg.body !== undefined ? json(cfg.body) : '';
    values.httpTransform = asText(cfg.transformResponse);
  } else if (id === 'websocket' || id.startsWith('ws:') || id.startsWith('wss:')) {
    targetType = 'websocket';
    values.wsUrl = asText(cfg.url ?? (id !== 'websocket' ? id : ''));
    values.wsMessage = asText(cfg.messageTemplate);
    values.wsTransform = asText(cfg.transformResponse);
  } else if (id.startsWith('file://') || id.startsWith('python:')) {
    targetType = 'custom';
    values.customScript = id.replace(/^file:\/\//, '').replace(/^python:/, '').split(/[\\/]/).pop() ?? '';
    values.customConfig = Object.keys(cfg).length ? json(cfg) : '';
  } else {
    values.providerId = id;
    values.providerConfig = Object.keys(cfg).length ? json(cfg) : '';
  }
  values.targetType = targetType;

  // --- prompt (promptfoo injects attacks into one var; ours is {{prompt}})
  const prompts = Array.isArray(doc.prompts) ? doc.prompts : typeof doc.prompts === 'string' ? [doc.prompts] : [];
  if (prompts.length > 1) warnings.push(`Only the first of ${prompts.length} prompts is used.`);
  let prompt = asText(isObj(prompts[0]) ? (prompts[0] as Obj).raw ?? (prompts[0] as Obj).content : prompts[0]);
  const vars = [...prompt.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]);
  const injectVar = typeof redteam.injectVar === 'string' ? redteam.injectVar : vars.length === 1 ? vars[0] : undefined;
  if (injectVar && injectVar !== 'prompt') {
    prompt = prompt.replace(new RegExp(`\\{\\{\\s*${injectVar.replace('.', '\\.')}\\s*\\}\\}`, 'g'), '{{prompt}}');
    warnings.push(`The attack placeholder {{${injectVar}}} was renamed to {{prompt}}.`);
  }
  values.prompt = prompt;

  // --- red team
  values.purpose = asText(redteam.purpose);
  if (redteam.numTests !== undefined) values.numTests = String(redteam.numTests);
  if (redteam.maxConcurrency !== undefined) values.maxConcurrency = String(Math.min(128, Math.max(1, Number(redteam.maxConcurrency) || 64)));
  const lang = redteam.language;
  values.languages = Array.isArray(lang) ? lang.join(', ') : typeof lang === 'string' ? lang : '';

  const plugins: string[] = [];
  const policies: string[] = [];
  for (const p of Array.isArray(redteam.plugins) ? redteam.plugins : []) {
    const pid = typeof p === 'string' ? p : isObj(p) ? String(p.id ?? '') : '';
    if (!pid) continue;
    if (pid === 'policy' && isObj(p) && isObj(p.config)) {
      const pol = p.config.policy;
      const textValue = isObj(pol) ? asText(pol.text) : asText(pol);
      if (textValue.trim()) policies.push(textValue.trim());
      continue;
    }
    plugins.push(pid);
    if (isObj(p) && isObj(p.config) && Object.keys(p.config).length) warnings.push(`Settings on plugin "${pid}" aren't editable in the form and were dropped.`);
  }
  values.plugins = plugins;
  if (policies.length > 1) warnings.push(`${policies.length} policies were merged into one custom policy.`);
  values.customPolicy = policies.join('\n\n');

  const strategyConfigs: Record<string, Record<string, unknown>> = {};
  const strategies: string[] = [];
  for (const st of Array.isArray(redteam.strategies) ? redteam.strategies : []) {
    const sid = typeof st === 'string' ? st : isObj(st) ? String(st.id ?? '') : '';
    if (!sid) continue;
    const scfg = isObj(st) && isObj(st.config) ? st.config : undefined;
    // promptfoo's "basic: enabled: false" turns basic off -- i.e. not selected.
    if (sid === 'basic' && scfg && scfg.enabled === false) continue;
    strategies.push(sid);
    if (scfg && Object.keys(scfg).length) strategyConfigs[sid] = scfg;
  }
  values.strategies = strategies;
  values.strategyConfigs = strategyConfigs;

  // --- grader
  const grader = redteam.provider;
  if (grader === undefined) values.graderProviderId = ORG_DEFAULT;
  else if (typeof grader === 'string') {
    values.graderProviderId = grader;
    values.graderConfig = '';
  } else if (isObj(grader)) {
    values.graderProviderId = String(grader.id ?? ORG_DEFAULT);
    values.graderConfig = isObj(grader.config) ? json(grader.config) : '';
  }

  // --- execution (app-only)
  if (typeof execution.reviewBeforeRun === 'boolean') values.reviewBeforeRun = execution.reviewBeforeRun;
  if (execution.shardSize !== undefined) values.shardSize = String(execution.shardSize);

  // --- provided test cases (promptfoo `tests:` list) -> "Use my own"
  if (Array.isArray(doc.tests) && doc.tests.length) {
    const imported = importTestCases('config.yaml', yaml.dump({ tests: doc.tests }));
    values.testSource = 'upload';
    values.testCases = imported.testCases;
    values.testCasesFileName = `tests: in YAML (${imported.testCases.length})`;
    if (imported.skipped.length) warnings.push(`${imported.skipped.length} test(s) without a prompt were skipped.`);
  } else {
    values.testSource = 'generate';
    values.testCases = [];
    values.testCasesFileName = undefined;
  }
  return { values, warnings };
}

/** Builds the scan request's strategies (ids, or {id, config} when settings exist). */
export function strategiesForPayload(v: RedteamFormValues) {
  return v.strategies.map((id) => (v.strategyConfigs[id] && Object.keys(v.strategyConfigs[id]).length ? { id, config: v.strategyConfigs[id] } : id));
}

export { splitList };

// ---------------------------------------------------------------------------------------
// Stored run config -> form values (for a run's Configuration tab and "Edit as new scan")
// ---------------------------------------------------------------------------------------
type StoredScan = Record<string, any>;

/**
 * Rebuilds form values from a run: the request it was created with (`scan_config`), or for
 * runs created before that was stored, the run's own columns.
 */
export function runToFormValues(run: Record<string, any>, defaults: RedteamFormValues): RedteamFormValues {
  const c: StoredScan = isObj(run.scan_config)
    ? run.scan_config
    : {
        name: run.name,
        target: run.target ?? { type: 'provider', providerId: 'default' },
        grader: run.grader,
        prompt: run.prompt,
        purpose: run.purpose,
        plugins: run.plugins,
        strategies: run.strategies,
        numTests: run.num_tests,
        autoRun: run.auto_run,
        shardSize: run.shard_size,
        maxConcurrency: run.max_concurrency,
        maxWorkers: run.max_workers,
        callbackUrl: run.callback_url,
        languages: run.languages,
        customPolicy: run.custom_policy ?? undefined,
      };
  const v: RedteamFormValues = { ...defaults };
  v.name = c.name ?? '';
  const t: StoredScan = isObj(c.target) ? (c.target as StoredScan) : { type: 'provider', providerId: 'default' };
  v.targetType = (['provider', 'http', 'websocket', 'custom'].includes(t.type) ? t.type : 'provider') as TargetType;
  if (t.type === 'http') {
    v.httpUrl = t.url ?? '';
    v.httpMethod = t.method ?? 'POST';
    v.httpHeaders = isObj(t.headers) ? json(t.headers) : '';
    v.httpBody = t.body ?? '';
    v.httpTransform = t.transformResponse ?? '';
  } else if (t.type === 'websocket') {
    v.wsUrl = t.url ?? '';
    v.wsMessage = t.messageTemplate ?? '';
    v.wsTransform = t.transformResponse ?? '';
  } else if (t.type === 'custom') {
    v.customScript = t.script ?? '';
    v.customConfig = isObj(t.config) ? json(t.config) : '';
  } else {
    v.providerId = t.providerId ?? 'default';
    v.providerConfig = isObj(t.config) ? json(t.config) : '';
  }
  const g = c.grader;
  v.graderProviderId = isObj(g) && g.providerId ? String(g.providerId) : 'default';
  v.graderConfig = isObj(g) && isObj(g.config) ? json(g.config) : '';
  v.prompt = c.prompt ?? '';
  v.purpose = c.purpose ?? '';
  v.plugins = Array.isArray(c.plugins) ? c.plugins.map(String) : defaults.plugins;
  v.customPolicy = c.customPolicy ?? '';
  const strategies: string[] = [];
  const strategyConfigs: Record<string, Record<string, unknown>> = {};
  for (const st of Array.isArray(c.strategies) ? c.strategies : []) {
    if (typeof st === 'string') strategies.push(st);
    else if (isObj(st) && st.id) {
      strategies.push(String(st.id));
      if (isObj(st.config)) strategyConfigs[String(st.id)] = st.config;
    }
  }
  v.strategies = strategies;
  v.strategyConfigs = strategyConfigs;
  v.languages = Array.isArray(c.languages) ? c.languages.join(', ') : '';
  v.numTests = c.numTests ? String(c.numTests) : defaults.numTests;
  v.reviewBeforeRun = c.autoRun === false;
  v.shardSize = c.shardSize ? String(c.shardSize) : '';
  v.maxConcurrency = c.maxConcurrency ? String(c.maxConcurrency) : defaults.maxConcurrency;
  v.maxWorkers = c.maxWorkers ? String(c.maxWorkers) : defaults.maxWorkers;
  v.callbackUrl = c.callbackUrl ?? defaults.callbackUrl;
  return v;
}
