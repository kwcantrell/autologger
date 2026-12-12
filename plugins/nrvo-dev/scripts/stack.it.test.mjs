// Needs Docker, the AutoLogger Postgres container and a few minutes. Run with NRVO_STACK_IT=1;
// NRVO_IT_DATA_DIR reuses a fixture data folder (else a fresh one: the fixture is built), and
// NRVO_IT_REF picks the fixture's git ref (default HEAD).
//
// Makes a throw-away worktree of this repo under .claude/worktrees/, adds a migration there that
// the fixture template doesn't have, brings its stack up (AutoLogger only), checks it migrated
// forward, takes it down, and removes the worktree. The user's `autologger` database must
// survive.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureNodeModules } from './lib/fixture.mjs';
import { isAlive } from './lib/processes.mjs';
import { freeBlock } from './lib/resources.mjs';
import { repoRootOf } from './lib/settings.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const stack = join(here, 'stack.mjs');
const skip = !process.env.NRVO_STACK_IT;

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const psql = (sql) =>
  execFileSync(
    'docker',
    ['exec', 'autologger-postgres-1', 'psql', '-U', 'autologger', '-d', 'postgres', '-tAc', sql],
    { encoding: 'utf8' },
  ).trim();
const dbExists = (name) => psql(`select 1 from pg_database where datname = '${name}'`) === '1';

test('up, migrate-forward, down', { skip, timeout: 20 * 60 * 1000 }, async (t) => {
  const top = git(here, 'rev-parse', '--show-toplevel');
  const { root } = repoRootOf(top);
  const name = `agent-stackit-${randomBytes(4).toString('hex')}`;
  const wt = join(root, '.claude', 'worktrees', name);
  const mainFile = join(root, '.claude', 'nrvo-dev.local.md');
  const hadMainFile = existsSync(mainFile);
  const lockDir = join(root, '.claude', 'nrvo-dev'); // allocateBlock's lock folder
  const hadLockDir = existsSync(lockDir);
  const dataDir = process.env.NRVO_IT_DATA_DIR || mkdtempSync(join(tmpdir(), 'nrvo-stack-it-'));
  const ref = process.env.NRVO_IT_REF || 'HEAD';
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDE_PLUGIN_DATA)$/.test(k)) delete env[k];
  const cli = (...args) =>
    spawnSync(process.execPath, [stack, ...args], {
      cwd: wt,
      env,
      encoding: 'utf8',
      timeout: 15 * 60 * 1000,
    });

  t.after(async () => {
    if (existsSync(wt)) {
      const r = cli('down');
      if (r.status !== 0) process.stderr.write(`cleanup down: ${r.stderr}\n`);
      git(top, 'worktree', 'remove', '--force', wt);
    }
    await freeBlock(root, name);
    if (!hadMainFile) rmSync(mainFile, { force: true });
    if (!hadLockDir)
      try {
        rmdirSync(lockDir);
      } catch {}
  });

  git(top, 'worktree', 'add', '--detach', wt, 'HEAD');
  await ensureNodeModules(root, wt);
  const server = join(wt, 'apps', 'autologger', 'server');
  execFileSync('npx', ['drizzle-kit', 'generate', '--custom', '--name', 'stack_it'], {
    cwd: server,
    stdio: 'ignore',
  });
  const journal = JSON.parse(readFileSync(join(server, 'drizzle/meta/_journal.json'), 'utf8'));
  const added = journal.entries.at(-1);
  assert.match(added.tag, /stack_it$/);

  const up = cli('up', '--apps', 'autologger', '--data-dir', dataDir, '--ref', ref, '--json');
  assert.equal(up.status, 0, `stack up failed:\n${up.stderr}\n${up.stdout}`);
  const s = JSON.parse(up.stdout);
  const db = `wt_${name.replace(/-/g, '_')}`;
  assert.equal(s.db, db);
  assert.ok(existsSync(s.fixture.autologger.answers));

  const res = await fetch(`${s.urls.autologger.api}/api/capabilities`);
  assert.equal(res.status, 200);
  await res.body?.cancel();
  const web = await fetch(`${s.urls.autologger.web}/`);
  assert.equal(web.status, 200);
  await web.body?.cancel();
  const last = execFileSync(
    'docker',
    [
      'exec',
      'autologger-postgres-1',
      'psql',
      '-U',
      'autologger',
      '-d',
      db,
      '-tAc',
      'select max(created_at) from drizzle.__drizzle_migrations',
    ],
    { encoding: 'utf8' },
  ).trim();
  assert.equal(Number(last), added.when, 'the worktree-only migration was applied');

  const down = cli('down', '--json');
  assert.equal(down.status, 0, down.stderr);
  for (const pid of Object.values(s.pids)) assert.equal(isAlive(pid), false, `pid ${pid} running`);
  assert.equal(dbExists(db), false, `${db} dropped`);
  assert.equal(dbExists('autologger'), true, "the user's database is untouched");
});
