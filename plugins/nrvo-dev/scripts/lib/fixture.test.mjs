import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultRun, ensureFixture, envFileS3, fixtureKey, withLock } from './fixture.mjs';
import { signRequest } from './s3.mjs';
import { writeSettings } from './settings.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function tempRepo() {
  const root = mkdtempSync(join(tmpdir(), 'nrvo-fixture-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  const put = (rel, text) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put('apps/autologger/server/scripts/fixture.ts', 'seed v1');
  put('apps/autologger/server/drizzle/0000_init.sql', 'create table a();');
  put('apps/study/server/drizzle/0000_init.sql', 'create table s();');
  put('packages/documents/drizzle/0000_docs.sql', 'create table d();');
  put('README.md', 'x');
  put('package-lock.json', '{}');
  const commit = (msg) => {
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', msg);
  };
  commit('one');
  return { root, put, commit };
}

test('key changes when a migration is added', () => {
  const { root, put, commit } = tempRepo();
  const before = fixtureKey(root, 'autologger', 'HEAD');
  assert.match(before, /^[0-9a-f]{16}$/);
  put('apps/autologger/server/drizzle/0001_more.sql', 'alter table a();');
  commit('migration');
  assert.notEqual(fixtureKey(root, 'autologger', 'HEAD'), before);
});

test('key ignores unrelated files and the other app', () => {
  const { root, put, commit } = tempRepo();
  const before = fixtureKey(root, 'autologger', 'HEAD');
  put('README.md', 'changed');
  put('apps/study/server/drizzle/0001_x.sql', 'x');
  commit('unrelated');
  assert.equal(fixtureKey(root, 'autologger', 'HEAD'), before);
});

test('study key follows the documents package migrations', () => {
  const { root, put, commit } = tempRepo();
  const before = fixtureKey(root, 'study', 'HEAD');
  put('packages/documents/drizzle/0001_x.sql', 'x');
  commit('docs migration');
  assert.notEqual(fixtureKey(root, 'study', 'HEAD'), before);
});

// A command runner that records calls and answers the few queries ensureFixture makes.
function stubRun({ templateExists = false } = {}) {
  const calls = [];
  const run = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args, opts });
    if (opts.stdoutFile) writeFileSync(opts.stdoutFile, 'stub');
    if (cmd === 'docker' && args.includes('psql')) return { stdout: templateExists ? '1\n' : '' };
    return { stdout: '' };
  };
  return { run, calls };
}

const noS3 = {
  reachable: async () => false,
  createBucket: async () => assert.fail('no bucket without storage'),
  deleteBucket: async () => {},
  list: async () => [],
  get: async () => Buffer.alloc(0),
};

test('ensureFixture skips the build when done exists', async () => {
  const { root } = tempRepo();
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const key = fixtureKey(root, 'autologger', 'HEAD');
  const dir = join(dataDir, 'fixture', 'autologger', key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'done'), '');
  const { run, calls } = stubRun({ templateExists: true });
  const out = await ensureFixture(root, 'autologger', { dataDir, ref: 'HEAD', run, s3: noS3 });
  assert.deepEqual(out, { key, template: `nrvo_fixture_${key}`, dir });
  assert.equal(calls.filter((c) => c.cmd === 'npm').length, 0);
  assert.equal(calls.filter((c) => c.args.includes('pg_restore')).length, 0);
  assert.equal(calls.filter((c) => c.args.includes('createdb')).length, 0);
});

test('ensureFixture restores the template when done exists but the template is gone', async () => {
  const { root } = tempRepo();
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const key = fixtureKey(root, 'autologger', 'HEAD');
  const dir = join(dataDir, 'fixture', 'autologger', key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'done'), '');
  writeFileSync(join(dir, 'dump.pgc'), 'x');
  const { run, calls } = stubRun({ templateExists: false });
  await ensureFixture(root, 'autologger', { dataDir, ref: 'HEAD', run, s3: noS3 });
  assert.equal(calls.filter((c) => c.cmd === 'npm').length, 0);
  assert.equal(calls.filter((c) => c.args.includes('createdb')).length, 1);
  const restore = calls.find((c) => c.args.includes('pg_restore'));
  assert.ok(restore.args.includes(`nrvo_fixture_${key}_tmp`));
  const rename = calls.find((c) => c.args.some((a) => /rename to/.test(a)));
  assert.ok(rename.args.some((a) => a.endsWith(`to nrvo_fixture_${key}`)));
  assert.equal(restore.opts.stdinFile, join(dir, 'dump.pgc'));
});

test('build without reachable storage seeds without S3 and records storage: false', async () => {
  const { root } = tempRepo();
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const { run, calls } = stubRun();
  const out = await ensureFixture(root, 'autologger', { dataDir, ref: 'HEAD', run, s3: noS3 });
  const seed = calls.find(
    (c) => c.cmd === 'npm' && c.args[0] === 'run' && !c.args.includes('--answers'),
  );
  assert.ok(seed, 'the fixture CLI ran');
  assert.deepEqual(seed.args.slice(0, 4), ['run', '-s', 'fixture', '-w']);
  assert.match(seed.opts.env.DATABASE_URL, /\/nrvo_fixture_build_[0-9a-f]{16}$/);
  assert.equal(seed.opts.env.S3_BUCKET, undefined);
  assert.equal(seed.opts.env.S3_ENDPOINT, undefined);
  const meta = JSON.parse(readFileSync(join(out.dir, 'meta.json'), 'utf8'));
  assert.equal(meta.storage, false);
  assert.equal(meta.app, 'autologger');
  assert.equal(meta.key, out.key);
  assert.ok(existsSync(join(out.dir, 'done')));
  assert.ok(existsSync(join(out.dir, 'answers.json')));
  // the build worktree is added, then removed and pruned once the build succeeded
  const wtCalls = calls.filter((c) => c.cmd === 'git' && c.args.includes('worktree'));
  const verbs = wtCalls.map((c) => c.args[c.args.indexOf('worktree') + 1]);
  assert.deepEqual(verbs, ['prune', 'add', 'remove', 'prune']);
  assert.ok(wtCalls[2].args.includes('--force'));
  // every database it creates or drops is a nrvo_fixture_ one
  for (const c of calls.filter((x) => x.args.some((a) => /^(createdb|dropdb)$/.test(a)))) {
    assert.ok(
      c.args.some((a) => a.startsWith('nrvo_fixture_')),
      c.args.join(' '),
    );
  }
});

test('signRequest produces an AWS4 authorization with signed host and date', () => {
  const h = signRequest({
    method: 'GET',
    url: new URL('http://localhost:9000/bucket?list-type=2'),
    key: 'AKID',
    secret: 'SECRET',
    region: 'us-east-1',
    body: Buffer.alloc(0),
    now: new Date('2026-01-02T03:04:05Z'),
  });
  assert.equal(h['x-amz-date'], '20260102T030405Z');
  assert.match(
    h.authorization,
    /^AWS4-HMAC-SHA256 Credential=AKID\/20260102\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
  );
});

test('a failing pg_restore leaves no final template', async () => {
  const { root } = tempRepo();
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const key = fixtureKey(root, 'autologger', 'HEAD');
  const dir = join(dataDir, 'fixture', 'autologger', key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'done'), '');
  const { run, calls } = stubRun();
  const failing = async (cmd, args, opts) => {
    if (args.includes('pg_restore')) throw new Error('boom');
    return run(cmd, args, opts);
  };
  await assert.rejects(
    ensureFixture(root, 'autologger', { dataDir, ref: 'HEAD', run: failing, s3: noS3 }),
    /boom/,
  );
  assert.equal(calls.filter((c) => c.args.some((a) => /rename to/.test(a))).length, 0);
  const last = calls.at(-1);
  assert.ok(last.args.includes('dropdb') && last.args.includes(`nrvo_fixture_${key}_tmp`));
  assert.equal(existsSync(join(dir, '..', '.lock')), false, 'lock released');
});

test('two concurrent calls build once and share the template', async () => {
  const { root } = tempRepo();
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const created = new Set();
  const calls = [];
  const run = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args });
    await new Promise((r) => setTimeout(r, 5));
    if (opts.stdoutFile) writeFileSync(opts.stdoutFile, 'stub');
    const rename = args.find((a) => /rename to/.test(a));
    if (rename) created.add(rename.split(' to ')[1]);
    if (args.includes('psql')) {
      const m = /datname = '(\w+)'/.exec(args.join(' '));
      return { stdout: m && created.has(m[1]) ? '1\n' : '' };
    }
    return { stdout: '' };
  };
  const [a, b] = await Promise.all([
    ensureFixture(root, 'autologger', { dataDir, ref: 'HEAD', run, s3: noS3 }),
    ensureFixture(root, 'autologger', { dataDir, ref: 'HEAD', run, s3: noS3 }),
  ]);
  assert.deepEqual(a, b);
  assert.equal(
    calls.filter((c) => c.cmd === 'npm' && c.args[0] === 'run' && !c.args.includes('--answers'))
      .length,
    1,
  );
  assert.equal(calls.filter((c) => c.args.includes('pg_restore')).length, 1);
});

test('a dead owner leaves a stale lock that is taken over', async () => {
  const { root } = tempRepo();
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  mkdirSync(join(dataDir, 'fixture', 'autologger', '.lock'), { recursive: true });
  writeFileSync(join(dataDir, 'fixture', 'autologger', '.lock', 'owner'), '2147483646:abc');
  const { run } = stubRun({ templateExists: true });
  await ensureFixture(root, 'autologger', { dataDir, ref: 'HEAD', run, s3: noS3 });
});

test('S3 credentials: settings, then the env file, then defaults', async () => {
  const { root } = tempRepo();
  const env = mkdtempSync(join(tmpdir(), 'nrvo-env-'));
  writeFileSync(
    join(env, '.env.study'),
    'OTHER=1\nS3_ACCESS_KEY_ID=envkey\nS3_SECRET_ACCESS_KEY="envsecret"\n',
  );
  assert.deepEqual(envFileS3(join(env, '.env.study')), {
    S3_ACCESS_KEY_ID: 'envkey',
    S3_SECRET_ACCESS_KEY: 'envsecret',
  });
  assert.deepEqual(envFileS3(join(env, 'missing')), {});
  const seen = [];
  const mkS3 = (label) => ({ ...noS3, reachable: async () => false, label });
  void mkS3;
  // Credentials reach the S3 client only through appConfig; check via a seed env when reachable.
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const s3 = {
    ...noS3,
    reachable: async () => true,
    createBucket: async () => {},
    deleteBucket: async () => {},
  };
  const { run, calls } = stubRun();
  await ensureFixture(root, 'study', { dataDir, ref: 'HEAD', run, s3, envRoot: env });
  const seed = calls.find(
    (c) => c.cmd === 'npm' && c.args[0] === 'run' && !c.args.includes('--answers'),
  );
  seen.push(seed.opts.env.S3_ACCESS_KEY_ID, seed.opts.env.S3_SECRET_ACCESS_KEY);
  assert.deepEqual(seen, ['envkey', 'envsecret']);
});

test('refs starting with a dash are refused', () => {
  const { root } = tempRepo();
  assert.throws(() => fixtureKey(root, 'autologger', '--output=x'), /bad git ref/);
});

test('defaultRun rejects when the reader fails without consuming stdin', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nrvo-run-'));
  const big = join(dir, 'big');
  writeFileSync(big, Buffer.alloc(8 * 1024 * 1024));
  await assert.rejects(defaultRun('false', [], { stdinFile: big }));
});

test('two waiters on a dead-pid lock never hold it together', async () => {
  const lock = join(mkdtempSync(join(tmpdir(), 'nrvo-lock-')), '.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner'), '999999:dead');
  let holders = 0;
  let maxHolders = 0;
  let runs = 0;
  const opts = { pollMs: 1, isAlive: (pid) => pid !== 999999 };
  const job = () =>
    withLock(
      lock,
      async () => {
        runs++;
        holders++;
        maxHolders = Math.max(maxHolders, holders);
        await new Promise((r) => setTimeout(r, 20));
        holders--;
      },
      opts,
    );
  await Promise.all([job(), job(), job()]);
  assert.equal(runs, 3);
  assert.equal(maxHolders, 1);
  assert.equal(existsSync(lock), false);
});

test('settings credentials beat the env file; the env file is read from the main checkout', async () => {
  const { root } = tempRepo();
  mkdirSync(join(root, '.claude'), { recursive: true });
  writeFileSync(
    join(root, '.claude', 'nrvo-dev.local.md'),
    '---\napps:\n  study: { s3_key: setkey, s3_secret: setsecret }\n---\n',
  );
  writeFileSync(
    join(root, '.env.study'),
    'S3_ACCESS_KEY_ID=envkey\nS3_SECRET_ACCESS_KEY=envsecret\n',
  );
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const s3 = {
    ...noS3,
    reachable: async () => true,
    createBucket: async () => {},
    deleteBucket: async () => {},
  };
  const { run, calls } = stubRun();
  await ensureFixture(root, 'study', { dataDir, ref: 'HEAD', run, s3 });
  const seed = calls.find(
    (c) => c.cmd === 'npm' && c.args[0] === 'run' && !c.args.includes('--answers'),
  );
  assert.equal(seed.opts.env.S3_ACCESS_KEY_ID, 'setkey');
  assert.equal(seed.opts.env.S3_SECRET_ACCESS_KEY, 'setsecret');
});

test('with no settings credentials the main checkout env file is found from a worktree', async (t) => {
  const { root } = tempRepo();
  writeFileSync(
    join(root, '.env.study'),
    'S3_ACCESS_KEY_ID=envkey\nS3_SECRET_ACCESS_KEY=envsecret\n',
  );
  git(root, 'worktree', 'add', '--detach', `${root}-wt`, 'HEAD');
  t.after(() => rmSync(`${root}-wt`, { recursive: true, force: true }));
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const s3 = {
    ...noS3,
    reachable: async () => true,
    createBucket: async () => {},
    deleteBucket: async () => {},
  };
  const { run, calls } = stubRun();
  await ensureFixture(`${root}-wt`, 'study', { dataDir, ref: 'HEAD', run, s3 });
  const seed = calls.find(
    (c) => c.cmd === 'npm' && c.args[0] === 'run' && !c.args.includes('--answers'),
  );
  assert.equal(seed.opts.env.S3_ACCESS_KEY_ID, 'envkey');
});

const tempLock = () => join(mkdtempSync(join(tmpdir(), 'nrvo-lock-')), '.lock');

test('a takeover that finds a new live owner does not remove it', async () => {
  const lock = tempLock();
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner'), '999999:dead');
  let ran = false;
  let sawLive = false;
  await withLock(
    lock,
    async () => {
      ran = true;
    },
    {
      pollMs: 1,
      isAlive: (pid) => pid !== 999999,
      onTakeover: () => {
        if (sawLive) return;
        sawLive = true;
        // another process replaced the dead lock between our read and our takeover
        rmSync(lock, { recursive: true });
        mkdirSync(lock);
        writeFileSync(join(lock, 'owner'), `${process.pid}:other`);
        setTimeout(() => rmSync(lock, { recursive: true, force: true }), 30);
      },
    },
  );
  assert.ok(sawLive && ran);
});

test('release leaves a lock that is no longer ours', async () => {
  const lock = tempLock();
  await withLock(lock, async () => {
    rmSync(lock, { recursive: true });
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner'), '1:someoneelse');
  });
  assert.equal(readFileSync(join(lock, 'owner'), 'utf8'), '1:someoneelse');
});

test('a takeover dir older than 10 s is cleared', async () => {
  const lock = tempLock();
  mkdirSync(lock);
  writeFileSync(join(lock, 'owner'), '999999:dead');
  mkdirSync(`${lock}.takeover`);
  const old = new Date(Date.now() - 60_000);
  utimesSync(`${lock}.takeover`, old, old);
  await withLock(lock, async () => {}, { pollMs: 1, isAlive: (pid) => pid !== 999999 });
  assert.equal(existsSync(`${lock}.takeover`), false);
  assert.equal(existsSync(lock), false);
});

test('ensureFixture from a worktree uses the main settings and leaves the worktree settings alone', async () => {
  const { root } = tempRepo();
  const wt = join(root, '.claude', 'worktrees', 'agent-f1');
  git(root, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
  writeSettings(join(root, '.claude', 'nrvo-dev.local.md'), {
    fixture_ref: 'HEAD', // the default origin/main does not exist here: only main's value works
    apps: { autologger: { postgres: 'main-pg-override', pg_port: 1 } },
  });
  const dataDir = mkdtempSync(join(tmpdir(), 'nrvo-data-'));
  const key = fixtureKey(root, 'autologger', 'HEAD');
  const dir = join(dataDir, 'fixture', 'autologger', key);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'done'), '');
  const { run, calls } = stubRun({ templateExists: true });
  const out = await ensureFixture(wt, 'autologger', { dataDir, run, s3: noS3 });
  assert.equal(out.key, key);
  assert.ok(calls.length > 0);
  for (const c of calls.filter((x) => x.cmd === 'docker'))
    assert.equal(c.args[1], 'main-pg-override', c.args.join(' '));
  assert.equal(existsSync(join(wt, '.claude', 'nrvo-dev.local.md')), false);
});
