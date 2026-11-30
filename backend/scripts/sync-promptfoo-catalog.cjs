#!/usr/bin/env node
// Regenerates src/redteam/promptfoo-catalog.json from the INSTALLED promptfoo package.
//
// promptfoo's public API exposes plugin and strategy ids, but not strategy descriptions,
// the compliance-framework presets, or which strategies are defaults / multi-turn -- those
// live in its internal `tables-*.js` chunk. This script reads them from there so the app
// serves promptfoo's own data instead of a hand-maintained copy.
//
// Run after upgrading promptfoo:   npm run sync-catalog
'use strict';

const fs = require('fs');
const path = require('path');

// promptfoo's "exports" hides package.json, so walk up from its main entry to the package root.
let pkgDir = path.dirname(require.resolve('promptfoo', { paths: [__dirname + '/..'] }));
// (dist/ contains type-marker package.json files too -- stop at the one named "promptfoo".)
const isRoot = (dir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name === 'promptfoo';
  } catch {
    return false;
  }
};
while (!isRoot(pkgDir)) {
  if (path.dirname(pkgDir) === pkgDir) throw new Error('could not locate the promptfoo package root');
  pkgDir = path.dirname(pkgDir);
}
const srcDir = path.join(pkgDir, 'dist', 'src');
const { version } = require(path.join(pkgDir, 'package.json'));
const { redteam } = require(require.resolve('promptfoo', { paths: [__dirname + '/..'] }));

// The internal chunk name is content-hashed; find the one that defines the tables.
const tablesFile = fs
  .readdirSync(srcDir)
  .filter((f) => /^tables-.*\.js$/.test(f))
  .map((f) => path.join(srcDir, f))
  .find((f) => fs.readFileSync(f, 'utf8').includes('const subCategoryDescriptions = {'));
if (!tablesFile) throw new Error(`could not find promptfoo's tables chunk in ${srcDir}`);
const src = fs.readFileSync(tablesFile, 'utf8');

/** Evaluates a top-level `const NAME = <literal>;` from the chunk (spreads of other consts dropped). */
function readLiteral(name, open, close) {
  const marker = `const ${name} = ${open}`;
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(`${name} not found in ${path.basename(tablesFile)}`);
  const end = src.indexOf(`\n${close};`, start);
  const literal = src
    .slice(start + `const ${name} = `.length, end + 2)
    .replace(/^\s*\.\.\.[A-Za-z_$][\w$]*,?\s*$/gm, '')
    .replace(/:\s*[A-Z][A-Z0-9_]+(,?)\s*$/gm, ': null$1'); // references to other consts
  return Function(`"use strict"; return (${literal});`)();
}

const descriptions = readLiteral('subCategoryDescriptions', '{', '}');
const frameworks = readLiteral('FRAMEWORK_COMPLIANCE_IDS', '[', ']');
const defaultStrategies = readLiteral('DEFAULT_STRATEGIES', '[', ']');
const multiTurnStrategies = readLiteral('MULTI_TURN_STRATEGIES', '[', ']');

const strategyIds = redteam.Strategies.map((s) => s.id).sort();
const strategyDescriptions = {};
for (const id of strategyIds) if (typeof descriptions[id] === 'string') strategyDescriptions[id] = descriptions[id];

const out = {
  promptfooVersion: version,
  generatedAt: new Date().toISOString(),
  strategyDescriptions,
  frameworks,
  defaultStrategies,
  multiTurnStrategies,
};
const target = path.join(__dirname, '..', 'src', 'redteam', 'promptfoo-catalog.json');
fs.writeFileSync(target, JSON.stringify(out, null, 2) + '\n');
const missing = strategyIds.filter((id) => !strategyDescriptions[id]);
console.log(
  `promptfoo ${version}: ${Object.keys(strategyDescriptions).length}/${strategyIds.length} strategy descriptions, ` +
    `${frameworks.length} frameworks, ${defaultStrategies.length} default + ${multiTurnStrategies.length} multi-turn strategies` +
    (missing.length ? ` (no description: ${missing.join(', ')})` : '')
);
console.log(`wrote ${path.relative(process.cwd(), target)}`);
