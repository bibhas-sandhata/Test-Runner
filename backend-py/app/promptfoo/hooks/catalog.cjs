// Prints the installed promptfoo's red team plugin and strategy ids as JSON.
'use strict';
const { redteam } = require('promptfoo');
process.stdout.write(
  JSON.stringify({ plugins: redteam.Plugins.map((p) => p.key), strategies: redteam.Strategies.map((s) => s.id) })
);
