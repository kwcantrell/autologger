#!/usr/bin/env node
// Runs `claude plugin eval` on a temporary copy of this plugin with `dependencies: []`. The eval
// sandbox cannot install marketplace dependencies, and a plugin with an unsatisfied dependency
// does not load (0 skills). Every argument is passed on to `claude plugin eval <copy> …`.
//
//   node plugins/nrvo-dev/scripts/eval-nodeps.mjs --case <glob> --scaffold -j 8 --judge-model sonnet

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'nrvo-dev-eval-'));
const copy = join(tmp, 'nrvo-dev');
let code = 1;
try {
  cpSync(pluginDir, copy, {
    recursive: true,
    filter: (src) => !/[\\/](node_modules|results)$/.test(src),
  });
  const manifest = join(copy, '.claude-plugin', 'plugin.json');
  const json = JSON.parse(readFileSync(manifest, 'utf8'));
  json.dependencies = [];
  writeFileSync(manifest, `${JSON.stringify(json, null, 2)}\n`);
  code = await new Promise((resolve) => {
    const child = spawn('claude', ['plugin', 'eval', copy, ...process.argv.slice(2)], {
      stdio: 'inherit',
    });
    child.on('error', (e) => {
      console.error(`eval-nodeps: ${e.message}`);
      resolve(1);
    });
    child.on('close', (c, signal) => resolve(c ?? (signal ? 1 : 0)));
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(code);
