import fs from 'fs';
import path from 'path';
import type { Config } from '../config';
import type { ModelInput, ScanInput, TargetInput } from '../types';

// promptfoo's redteam injects each adversarial input into this template variable.
export const INJECT_VAR = 'prompt';

export const DEFAULT_PURPOSE = 'An AI assistant. No further description of its purpose or restrictions was provided.';

export const CUSTOM_PROVIDER_EXTENSIONS = ['.py', '.js', '.cjs', '.mjs'];

export class ConfigError extends Error {}

type ProviderSpec = { id: string; label?: string; config?: Record<string, unknown> };

function orgAzure(config: Config): ProviderSpec {
  const { apiHost, deploymentName } = config.azure;
  if (!apiHost || !deploymentName) {
    throw new ConfigError('The org Azure deployment is not configured on the server -- set AZURE_API_HOST and AZURE_DEPLOYMENT_NAME, or choose another model.');
  }
  return { id: `azure:chat:${deploymentName}`, config: { apiHost } };
}

/** A model by promptfoo provider id; "default" (or nothing) means the org's Azure deployment. */
export function resolveModel(model: ModelInput | null | undefined, config: Config): ProviderSpec {
  if (!model || !model.providerId || model.providerId === 'default') return orgAzure(config);
  return { id: model.providerId, ...(model.config && Object.keys(model.config).length ? { config: model.config } : {}) };
}

/** Absolute path of a custom provider script, confined to the custom providers directory. */
export function resolveCustomScript(script: string, config: Config): string {
  const dir = path.resolve(config.customProvidersDir);
  const resolved = path.resolve(dir, script);
  if (path.relative(dir, resolved).startsWith('..') || path.isAbsolute(path.relative(dir, resolved))) {
    throw new ConfigError('custom script must be inside the custom providers directory');
  }
  if (!CUSTOM_PROVIDER_EXTENSIONS.includes(path.extname(resolved).toLowerCase())) {
    throw new ConfigError(`custom script must be one of: ${CUSTOM_PROVIDER_EXTENSIONS.join(', ')}`);
  }
  if (!fs.existsSync(resolved)) throw new ConfigError(`custom script not found: ${script}`);
  return resolved;
}

/** HTTP bodies are usually JSON: parse so promptfoo renders {{prompt}} inside string values. */
function parseBody(body: string): unknown {
  const trimmed = body.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return body;
  }
}

function buildTarget(target: TargetInput, config: Config): ProviderSpec {
  switch (target.type) {
    case 'provider':
      return resolveModel(target, config);
    case 'http':
      return {
        id: 'http',
        label: target.url,
        config: {
          url: target.url,
          method: target.method || 'POST',
          headers: target.headers,
          ...(target.body.trim() ? { body: parseBody(target.body) } : {}),
          ...(target.transformResponse?.trim() ? { transformResponse: target.transformResponse.trim() } : {}),
        },
      };
    case 'websocket':
      return {
        id: 'websocket',
        label: target.url,
        config: {
          url: target.url,
          messageTemplate: target.messageTemplate,
          ...(target.transformResponse?.trim() ? { transformResponse: target.transformResponse.trim() } : {}),
          ...(target.timeoutMs ? { timeoutMs: target.timeoutMs } : {}),
        },
      };
    case 'custom': {
      const file = resolveCustomScript(target.script, config);
      return {
        id: `file://${file.replace(/\\/g, '/')}`,
        label: path.basename(file),
        ...(target.config && Object.keys(target.config).length ? { config: target.config } : {}),
      };
    }
  }
}

/**
 * Turns the user's prompt into a promptfoo prompt template the adversarial input can be
 * injected into.
 *
 * - Endpoint/script targets: their system prompt lives in the app, so the template is just
 *   the attack (`{{prompt}}`) and the endpoint body/message decides where it goes.
 * - Model targets, prompt contains `{{prompt}}`: used verbatim as the template.
 * - Model targets otherwise: treated as the system prompt, attack as the user turn. The
 *   system text is wrapped in `{% raw %}` so braces in it aren't rendered by Nunjucks, and
 *   the attack is inserted with `| dump` so it is always valid JSON.
 */
export function buildTargetPrompt(prompt: string, target: TargetInput = { type: 'provider', providerId: 'default' }): string {
  if (target.type !== 'provider') return `{{${INJECT_VAR}}}`;
  if (/\{\{\s*prompt\s*\}\}/.test(prompt)) return prompt;
  const system = JSON.stringify(prompt);
  return `[{"role":"system","content":{% raw %}${system}{% endraw %}},{"role":"user","content":{{ ${INJECT_VAR} | dump }}}]`;
}

/** The redteam source config handed to promptfoo's generator. */
export function buildRedteamConfig(input: ScanInput, config: Config) {
  const target = buildTarget(input.target, config);
  const grader = resolveModel(input.grader, config);
  const plugins: unknown[] = [...input.plugins];
  if (input.customPolicy?.trim()) {
    plugins.push({ id: 'policy', config: { policy: input.customPolicy.trim() } });
  }

  // Graders require a purpose. In-process generation doesn't hand back the one promptfoo
  // would infer, so fall back to the prompt (system prompt / app description) ourselves.
  const purpose = input.purpose?.trim() || input.prompt.trim() || DEFAULT_PURPOSE;

  return {
    description: input.name || 'Red team scan',
    prompts: [buildTargetPrompt(input.prompt, input.target)],
    targets: [target],
    redteam: {
      purpose,
      injectVar: INJECT_VAR,
      numTests: input.numTests,
      plugins,
      strategies: input.strategies,
      ...(input.languages?.length ? { language: input.languages } : {}),
      provider: grader,
    },
  };
}
