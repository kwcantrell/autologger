// Needs Docker, the apps' Postgres containers and a git ref that has the fixture scripts.
// Run with NRVO_STACK_IT=1 (NRVO_IT_DATA_DIR sets the data folder, NRVO_IT_REF the git ref).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureFixture } from './fixture.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
// The checkout this file is in (a worktree is fine: it has the fixture scripts and its own settings).
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  cwd: here,
  encoding: 'utf8',
}).trim();
const dataDir = process.env.NRVO_IT_DATA_DIR || mkdtempSync(join(tmpdir(), 'nrvo-fixture-it-'));
// S3 credentials come from the main checkout's .env / .env.study (only the two S3 keys are read).
const envRoot = process.env.NRVO_IT_ENV_ROOT || '/home/ymh/nrvo';
const ref = process.env.NRVO_IT_REF || 'HEAD';

const psql = (container, user, db, sql) =>
  execFileSync('docker', ['exec', container, 'psql', '-U', user, '-d', db, '-tAc', sql], {
    encoding: 'utf8',
  }).trim();

test('builds and restores the AutoLogger template', {
  skip: !process.env.NRVO_STACK_IT,
}, async () => {
  const out = await ensureFixture(root, 'autologger', { dataDir, ref, envRoot });
  assert.ok(existsSync(join(out.dir, 'done')));
  const meta = JSON.parse(readFileSync(join(out.dir, 'meta.json'), 'utf8'));
  assert.equal(meta.app, 'autologger');
  assert.ok(JSON.parse(readFileSync(join(out.dir, 'answers.json'), 'utf8')));
  assert.equal(
    psql('autologger-postgres-1', 'autologger', out.template, 'select count(*) from sessions'),
    '3',
  );
  // a second call finds everything in place
  const again = await ensureFixture(root, 'autologger', { dataDir, ref, envRoot });
  assert.equal(again.template, out.template);
});

test('builds and restores the Study template', { skip: !process.env.NRVO_STACK_IT }, async () => {
  const out = await ensureFixture(root, 'study', { dataDir, ref, envRoot });
  assert.ok(existsSync(join(out.dir, 'done')));
  assert.ok(JSON.parse(readFileSync(join(out.dir, 'answers.json'), 'utf8')));
  assert.equal(
    psql('study-postgres-1', 'study', out.template, 'select count(*) > 0 from pg_tables'),
    't',
  );
});
