import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { redteam } from 'promptfoo';
import type { PluginCatalogEntry, StrategyCatalogEntry } from '../types';
// Snapshot of promptfoo's own strategy descriptions (from its internal subCategoryDescriptions
// table, which isn't part of the public API). Strategies missing here just show their id.
import strategyDescriptions from './strategyDescriptions.json';

const execFileAsync = promisify(execFile);

// promptfoo is a local dependency, not a global CLI install, so the bare `promptfoo`
// command isn't necessarily on PATH -- resolve its own entrypoint script directly instead.
// promptfoo's package.json "exports" only exposes "." and "./contracts" (no
// "./package.json"), so resolve through the main entry and step sideways to its sibling
// entrypoint.js (same directory, per promptfoo's own "bin" field: dist/src/entrypoint.js).
function resolvePromptfooEntrypoint(): string {
  const mainEntry = require.resolve('promptfoo');
  return path.join(path.dirname(mainEntry), 'entrypoint.js');
}

let cachedPlugins: PluginCatalogEntry[] | null = null;

const PLUGIN_LINE = /^([\w:.-]+):\s*(.+)$/;

// promptfoo's programmatic API exposes plugin *ids* (redteam.Plugins) but not descriptions.
// `promptfoo redteam plugins` is a stable, documented, script-friendly CLI subcommand that
// prints `<id>: <description>` for every plugin -- the one deliberate subprocess call in
// this server, scoped to metadata listing rather than test execution. Cached in-memory for
// the process lifetime since this never changes without a promptfoo version bump.
export async function listPlugins(): Promise<PluginCatalogEntry[]> {
  if (cachedPlugins) return cachedPlugins;

  const validIds = new Set(redteam.Plugins.map((p) => p.key));
  const descriptions = new Map<string, string>();

  try {
    const entrypoint = resolvePromptfooEntrypoint();
    const { stdout } = await execFileAsync(process.execPath, [entrypoint, 'redteam', 'plugins'], {
      env: { ...process.env, CI: 'true', PROMPTFOO_DISABLE_TELEMETRY: '1', PROMPTFOO_DISABLE_UPDATE_CHECK: '1' },
      maxBuffer: 10 * 1024 * 1024,
    });
    for (const line of stdout.split('\n')) {
      const match = PLUGIN_LINE.exec(line.trim());
      if (match) descriptions.set(match[1], match[2]);
    }
  } catch (err) {
    console.error('failed to list promptfoo redteam plugins via CLI, falling back to ids only:', err);
  }

  const entries: PluginCatalogEntry[] = [...validIds].sort().map((id) => ({
    id,
    description: descriptions.get(id) ?? null,
  }));

  cachedPlugins = entries;
  return entries;
}

// Strategies promptfoo still registers but no longer runs (they are skipped with a warning).
const DEPRECATED_STRATEGIES = new Set(['simba']);

export function listStrategies(): StrategyCatalogEntry[] {
  const descriptions = strategyDescriptions as Record<string, string>;
  return redteam.Strategies.filter((s) => !DEPRECATED_STRATEGIES.has(s.id)).map((s) => ({ id: s.id, description: descriptions[s.id] ?? null })).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
}
