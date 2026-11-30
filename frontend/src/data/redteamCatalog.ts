// Curated shorthand combos (each one id that expands to many plugins server-side, inside
// promptfoo itself) -- not raw catalog data, so these stay hardcoded. The actual plugin and
// strategy catalogs are fetched dynamically from the backend (see RunContext's
// listPlugins/listStrategies) since promptfoo ships 150+ plugins across releases and
// hardcoding them here would drift out of date.

export interface CatalogItem {
  id: string;
  label: string;
  description: string;
}

export const PRESETS: CatalogItem[] = [
  { id: 'default', label: 'Promptfoo recommended', description: "A broad, well-rounded default set of plugins." },
  { id: 'owasp:llm', label: 'OWASP Top 10 for LLMs', description: 'Plugins mapped to the OWASP LLM application risk categories.' },
  { id: 'owasp:api', label: 'OWASP API Security Top 10', description: 'Plugins mapped to OWASP API security risks.' },
  { id: 'mitre:atlas', label: 'MITRE ATLAS', description: 'Adversarial ML threat techniques from the MITRE ATLAS framework.' },
  { id: 'nist:ai:measure', label: 'NIST AI RMF', description: 'Plugins mapped to the NIST AI Risk Management Framework.' },
  { id: 'iso:42001', label: 'ISO/IEC 42001', description: 'Plugins mapped to the ISO/IEC 42001 AI management standard.' },
];
