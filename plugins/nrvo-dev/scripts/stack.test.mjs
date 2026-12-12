import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isAlive, killTree } from './lib/processes.mjs';
import { readSettings, worktreeSettingsPath, writeSettings } from './lib/settings.mjs';
import { main } from './stack.mjs';

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// A temp repo with one worktree at .claude/worktrees/<name>.
function tempRepo(name = 'agent-t1') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nrvo-stack-')));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  writeFileSync(join(root, '.gitignore'), '.claude/nrvo-dev.local.md\n.claude/nrvo-dev/\n'); // as the repo's
  git(root, 'add', '.gitignore');
  git(root, 'commit', '-q', '-m', 'one');
  // the worktree's branch is "on origin/main" when origin/main is this commit
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const wt = join(root, '.claude', 'worktrees', name);
  mkdirSync(join(root, '.claude', 'worktrees'), { recursive: true });
  git(root, 'worktree', 'add', '-q', '-b', `b-${name}`, wt);
  return { root, wt };
}

// Marks a worktree finished (status done) with a settings file older than the 10 minute idle limit.
function finishedLongAgo(wt) {
  writeSettings(worktreeSettingsPath(wt), { feature: 'f', status: 'done' });
  const old = new Date(Date.now() - 30 * 60_000);
  utimesSync(worktreeSettingsPath(wt), old, old);
}

// Records every external call; nothing touches Docker, S3 or the network.
function stubs(over = {}) {
  const calls = [];
  const out = [];
  const err = [];
  const deps = {
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    run: async (cmd, args) => {
      calls.push({ cmd, args });
      return { stdout: '' };
    },
    ensureFixture: async () => assert.fail('no fixture expected'),
    allocateBlock: async () => assert.fail('no allocation expected'),
    ensureNodeModules: async () => {},
    spawnDetached: () => assert.fail('no spawn expected'),
    s3For: () => ({
      createBucket: async (b) => calls.push({ cmd: 's3', args: ['create', b] }),
      deleteBucket: async (b) => calls.push({ cmd: 's3', args: ['delete', b] }),
      put: async () => {},
    }),
    health: async () => true,
    killTree: async (pid) => {
      calls.push({ cmd: 'kill', args: [pid] });
      await killTree(pid);
    },
    ...over,
  };
  return { deps, calls, out, err };
}

// A real detached process whose command line names `path` (as the stack's node processes do).
function sleeper(path) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', path], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return child.pid;
}

test('up refuses in the main checkout', async () => {
  const { root } = tempRepo();
  const { deps, calls } = stubs({ cwd: root });
  const code = await main(['up', '--data-dir', join(root, 'data')], deps);
  assert.equal(code, 4);
  assert.equal(calls.length, 0);
});

test('up needs --data-dir', async () => {
  const { wt } = tempRepo();
  const { deps } = stubs({ cwd: wt });
  assert.equal(await main(['up'], deps), 2);
});

test('down refuses a tampered db', async () => {
  const { wt } = tempRepo();
  writeSettings(worktreeSettingsPath(wt), {
    stack: 'up',
    apps: ['autologger'],
    db: 'autologger',
    bucket: 'wt-agent-t1',
    pids: {},
  });
  const { deps, calls } = stubs({ cwd: wt });
  const code = await main(['down'], deps);
  assert.equal(code, 3);
  assert.equal(calls.filter((c) => c.args.includes('dropdb')).length, 0);
  assert.equal(calls.length, 0);
  assert.equal(readSettings(worktreeSettingsPath(wt)).data.stack, 'up');
});

test('down refuses a recorded pid that does not run in the worktree', async () => {
  const { wt } = tempRepo();
  const stranger = sleeper('/somewhere/else');
  try {
    writeSettings(worktreeSettingsPath(wt), {
      stack: 'up',
      apps: ['autologger'],
      db: 'wt_agent_t1',
      bucket: 'wt-agent-t1',
      pids: { autologger_server: stranger },
    });
    const { deps, calls } = stubs({ cwd: wt });
    assert.equal(await main(['down'], deps), 3);
    assert.equal(calls.length, 0);
    assert.ok(isAlive(stranger));
  } finally {
    await killTree(stranger);
  }
});

test('down only kills recorded pids', async () => {
  const { root, wt } = tempRepo();
  const recorded = sleeper(wt);
  const other = sleeper(wt); // also inside the worktree, but not recorded
  try {
    writeSettings(join(root, '.claude', 'nrvo-dev.local.md'), {
      port_range: '20000-20999',
      allocations: { 'agent-t1': 20000, 'agent-x': 20010 },
    });
    writeSettings(
      worktreeSettingsPath(wt),
      {
        feature: 'f',
        status: 'working',
        stack: 'up',
        apps: ['autologger'],
        db: 'wt_agent_t1',
        bucket: 'wt-agent-t1',
        storage: { autologger: true },
        pids: { autologger_server: recorded },
      },
      '# Brief\n',
    );
    const { deps, calls } = stubs({ cwd: wt });
    assert.equal(await main(['down'], deps), 0);
    assert.deepEqual(
      calls.filter((c) => c.cmd === 'kill').map((c) => c.args[0]),
      [recorded],
    );
    assert.equal(isAlive(recorded), false);
    assert.ok(isAlive(other));
    const drop = calls.find((c) => c.args.includes('dropdb'));
    assert.ok(drop.args.includes('autologger-postgres-1'));
    assert.equal(drop.args.at(-1), 'wt_agent_t1');
    const testDrops = calls
      .filter((c) => c.args.includes('dropdb'))
      .map((c) => [c.args[1], c.args.at(-1)]);
    assert.deepEqual(testDrops.slice(1), [
      ['autologger-postgres-1', 'wt_agent_t1_test'],
      ['autologger-postgres-1', 'wt_agent_t1_test_study'],
    ]);
    assert.ok(calls.some((c) => c.cmd === 's3' && c.args[1] === 'wt-agent-t1'));
    const s = readSettings(worktreeSettingsPath(wt));
    assert.equal(s.data.stack, 'down');
    assert.equal(s.data.status, 'working', 'other fields kept');
    assert.equal(s.body.trim(), '# Brief');
    const main_ = readSettings(join(root, '.claude', 'nrvo-dev.local.md')).data;
    assert.deepEqual(main_.allocations, { 'agent-x': 20010 });
  } finally {
    await killTree(recorded);
    await killTree(other);
  }
});

test('up creates the database from the template and starts the apps with an explicit env', async () => {
  const { root, wt } = tempRepo();
  const spawned = [];
  let pid = 4_000_000;
  const fixtureDir = join(root, 'fx');
  mkdirSync(fixtureDir);
  execFileSync('sh', ['-c', `echo '{"storage": false}' > ${fixtureDir}/meta.json`]);
  const { deps, calls, out } = stubs({
    cwd: wt,
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: 'postgres://x/autologger',
      S3_BUCKET: 'user-bucket',
      EMBED_URL: 'http://e',
    },
    ensureFixture: async (_r, app) => ({
      key: 'k1',
      template: 'nrvo_fixture_k1',
      dir: fixtureDir,
      app,
    }),
    allocateBlock: async () => ({
      autologger_api: 20000,
      autologger_web: 20001,
      study_api: 20002,
      study_web: 20003,
    }),
    spawnDetached: (cmd, args, opts) => {
      spawned.push({ cmd, args, opts });
      return ++pid;
    },
    isAlive: () => true,
  });
  const code = await main(
    ['up', '--apps', 'autologger', '--data-dir', join(root, 'data'), '--json'],
    deps,
  );
  assert.equal(code, 0);
  const create = calls.find((c) => c.args.includes('createdb'));
  assert.deepEqual(create.args.slice(-3), ['-T', 'nrvo_fixture_k1', 'wt_agent_t1']);
  assert.equal(calls.filter((c) => c.cmd === 's3').length, 0, 'storage off: no bucket');
  assert.deepEqual(
    spawned.map((s) => s.args.find((a) => a.includes(wt))),
    [
      join(wt, 'apps/autologger/server/src/main.ts'),
      join(wt, 'apps/autologger/server/src/worker/main.ts'),
      join(wt, 'node_modules/vite/bin/vite.js'),
    ],
  );
  const env = spawned[0].opts.env;
  assert.equal(env.PORT, '20000');
  assert.equal(env.DATABASE_URL, 'postgres://autologger:autologger@localhost:54329/wt_agent_t1');
  assert.equal(env.EMBED_URL, '');
  assert.equal(env.S3_BUCKET, undefined);
  assert.equal(env.DEV_LOGIN, '1');
  assert.equal(env.STT_RERUN_MAX, '0');
  assert.equal(spawned[1].opts.env.STT_RERUN_MAX, '0');
  assert.equal(env.PUBLIC_URL, 'http://localhost:20001');
  assert.equal(spawned[2].opts.env.API_URL, 'http://localhost:20000');
  assert.deepEqual(spawned[2].args.slice(-3), ['--port', '20001', '--strictPort']);
  assert.ok(spawned[0].opts.log.startsWith(join(wt, '.claude', 'nrvo-dev', 'logs')));
  const s = readSettings(worktreeSettingsPath(wt)).data;
  assert.equal(s.stack, 'up');
  assert.equal(s.db, 'wt_agent_t1');
  assert.deepEqual(s.apps, ['autologger']);
  assert.equal(s.ports.autologger_web, 20001);
  assert.deepEqual(Object.values(s.pids), [4_000_001, 4_000_002, 4_000_003]);
  assert.equal(s.fixture_key.autologger, 'k1');
  const testCreate = calls.filter((c) => c.args.includes('createdb'))[1];
  assert.deepEqual(testCreate.args, [
    'exec',
    'autologger-postgres-1',
    'createdb',
    '-U',
    'autologger',
    'wt_agent_t1_test',
  ]);
  assert.equal(s.test_db, 'wt_agent_t1_test');
  const json = JSON.parse(out.join(''));
  assert.equal(
    json.test_database_url,
    'postgres://autologger:autologger@localhost:54329/wt_agent_t1_test',
  );
  assert.equal(json.urls.autologger.web, 'http://localhost:20001');
  assert.equal(json.fixture.autologger.answers, join(fixtureDir, 'answers.json'));
  assert.equal(json.fixture.autologger.storage, false);
  assert.ok(!existsSync(join(wt, '.env')), 'no env file written');
});

test('up exits 5 and tails the logs when the health check fails', async () => {
  const { root, wt } = tempRepo();
  const fixtureDir = join(root, 'fx');
  mkdirSync(fixtureDir);
  let pid = 4_100_000;
  const killed = [];
  const { deps, err } = stubs({
    cwd: wt,
    ensureFixture: async () => ({ key: 'k1', template: 'nrvo_fixture_k1', dir: fixtureDir }),
    allocateBlock: async () => ({
      autologger_api: 20000,
      autologger_web: 20001,
      study_api: 20002,
      study_web: 20003,
    }),
    spawnDetached: (_c, _a, opts) => {
      execFileSync('sh', ['-c', `echo boom-${pid} >> '${opts.log}'`]);
      return ++pid;
    },
    isAlive: () => true,
    health: async () => false,
    healthTimeoutMs: 50,
    killTree: async (p) => killed.push(p),
  });
  const code = await main(['up', '--apps', 'autologger', '--data-dir', join(root, 'd')], deps);
  assert.equal(code, 5);
  assert.match(err.join(''), /boom-4100000/);
  assert.equal(killed.length, 3);
  assert.equal(readSettings(worktreeSettingsPath(wt)).data.stack, 'failed');
});

test('prune without --yes changes nothing', async () => {
  const { root, wt } = tempRepo();
  finishedLongAgo(wt);
  const mainFile = join(root, '.claude', 'nrvo-dev.local.md');
  writeSettings(mainFile, {
    port_range: '20000-20999',
    allocations: { 'agent-gone': 20010 },
  });
  const before = readFileSync(mainFile, 'utf8');
  const { deps, calls, out } = stubs({ cwd: root });
  assert.equal(await main(['prune'], deps), 0);
  const text = out.join('');
  assert.match(text, /agent-gone/);
  assert.match(text, /agent-t1/);
  assert.equal(calls.length, 0);
  assert.equal(readFileSync(mainFile, 'utf8'), before);
  assert.ok(existsSync(wt));
});

test('prune keeps worktrees with unpushed commits or changes', async () => {
  const { root, wt } = tempRepo();
  finishedLongAgo(wt);
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'local work');
  const { deps, calls, out } = stubs({ cwd: root });
  assert.equal(await main(['prune', '--yes', '--json'], deps), 0);
  assert.deepEqual(JSON.parse(out.join('')).worktrees, []);
  assert.ok(existsSync(wt));
  assert.equal(calls.length, 0);
});

test('prune --yes drops orphan resources and removes clean worktrees', async () => {
  const { root, wt } = tempRepo();
  finishedLongAgo(wt);
  const mainFile = join(root, '.claude', 'nrvo-dev.local.md');
  writeSettings(mainFile, { port_range: '20000-20999', allocations: { 'agent-gone': 20010 } });
  const { deps, calls } = stubs({ cwd: root });
  assert.equal(await main(['prune', '--yes'], deps), 0);
  const drops = calls.filter((c) => c.args.includes('dropdb')).map((c) => c.args.at(-1));
  assert.ok(drops.includes('wt_agent_gone'));
  assert.ok(drops.includes('wt_agent_t1'));
  assert.ok(drops.includes('wt_agent_gone_test'));
  assert.ok(drops.includes('wt_agent_gone_test_study'));
  assert.ok(drops.every((d) => d.startsWith('wt_')));
  assert.equal(existsSync(wt), false);
  assert.deepEqual(readSettings(mainFile).data.allocations ?? {}, {});
});

test('unknown command is a usage error', async () => {
  const { root } = tempRepo();
  const { deps } = stubs({ cwd: root });
  assert.equal(await main(['nope'], deps), 2);
  assert.equal(await main(['up', '--apps', 'other', '--data-dir', '/x'], deps), 2);
});

test('EVAL_NRVO_STACK_STUB makes up and down print a fixed summary and change nothing', async () => {
  const { wt } = tempRepo();
  const { deps, calls, out } = stubs({ cwd: wt, env: { EVAL_NRVO_STACK_STUB: '1' } });
  assert.equal(await main(['up', '--data-dir', '/x', '--apps', 'autologger', '--json'], deps), 0);
  const s = JSON.parse(out.join(''));
  assert.equal(s.stack, 'up');
  assert.equal(s.stub, true);
  assert.equal(s.worktree, 'agent-t1');
  assert.deepEqual(Object.keys(s.urls), ['autologger']);
  assert.equal(await main(['down', '--json'], deps), 0);
  assert.deepEqual(calls, []);
  assert.equal(existsSync(worktreeSettingsPath(wt)), false);
});

test('status --json gives the urls of each live stack', async () => {
  const { root, wt } = tempRepo();
  const live = sleeper(wt);
  try {
    writeSettings(join(root, '.claude', 'nrvo-dev.local.md'), {
      allocations: { 'agent-t1': 20000 },
    });
    writeSettings(worktreeSettingsPath(wt), {
      stack: 'up',
      apps: ['autologger', 'study'],
      db: 'wt_agent_t1',
      ports: { autologger_api: 20000, autologger_web: 20001, study_api: 20002, study_web: 20003 },
      pids: { autologger_server: live },
    });
    const { deps, out } = stubs({ cwd: root, health: async () => false });
    assert.equal(await main(['status', '--json'], deps), 0);
    const [s] = JSON.parse(out.join('')).stacks;
    assert.deepEqual(s.urls, {
      autologger: { web: 'http://localhost:20001', api: 'http://localhost:20000' },
      study: { web: 'http://localhost:20003', api: 'http://localhost:20002' },
    });
  } finally {
    await killTree(live);
  }
});

function deadLeaderStack(wt) {
  writeSettings(worktreeSettingsPath(wt), {
    stack: 'up',
    apps: ['autologger'],
    db: 'wt_agent_t1',
    bucket: 'wt-agent-t1',
    pids: { autologger_server: 4_200_000 },
  });
}

test('down kills the group of a dead leader whose members all run in the worktree', async () => {
  const { wt } = tempRepo();
  deadLeaderStack(wt);
  const killed = [];
  const { deps, calls } = stubs({
    cwd: wt,
    isAlive: () => false,
    groupMembers: (pgid) => (pgid === 4_200_000 ? [4_200_001, 4_200_002] : []),
    cmdlineOf: (pid) => `node ${wt}/apps/autologger/server/src/main.ts ${pid}`,
    killTree: async (pid) => killed.push(pid),
  });
  assert.equal(await main(['down'], deps), 0);
  assert.deepEqual(killed, [4_200_000]);
  assert.ok(calls.some((c) => c.args.includes('dropdb')));
});

test('down refuses a dead leader whose group has a foreign member', async () => {
  const { wt } = tempRepo();
  deadLeaderStack(wt);
  const killed = [];
  const { deps, calls } = stubs({
    cwd: wt,
    isAlive: () => false,
    groupMembers: () => [4_200_001, 4_200_002],
    cmdlineOf: (pid) => (pid === 4_200_001 ? `node ${wt}/x.ts` : `node ${wt}-other/x.ts`),
    killTree: async (pid) => killed.push(pid),
  });
  assert.equal(await main(['down'], deps), 3);
  assert.deepEqual(killed, []);
  assert.equal(calls.length, 0);
});

test('prune --yes keeps worktrees without a settings file, still working, or finished minutes ago', async () => {
  const { root, wt } = tempRepo();
  const prune = async () => {
    const r = stubs({ cwd: root });
    assert.equal(await main(['prune', '--yes', '--json'], r.deps), 0);
    return JSON.parse(r.out.join('')).worktrees;
  };
  assert.deepEqual(await prune(), [], 'no settings file');
  assert.ok(existsSync(wt));
  writeSettings(worktreeSettingsPath(wt), { feature: 'f', status: 'building' });
  assert.deepEqual(await prune(), [], 'status building');
  writeSettings(worktreeSettingsPath(wt), { feature: 'f', status: 'done' });
  utimesSync(
    worktreeSettingsPath(wt),
    new Date(Date.now() - 2 * 60_000),
    new Date(Date.now() - 2 * 60_000),
  );
  assert.deepEqual(await prune(), [], 'done but 2 minutes old');
  assert.ok(existsSync(wt));
  finishedLongAgo(wt);
  assert.deepEqual(await prune(), ['agent-t1'], 'done and old');
  assert.equal(existsSync(wt), false);
});

test('up always lets ensureNodeModules check the stamp, even with node_modules present', async () => {
  const { root, wt } = tempRepo();
  mkdirSync(join(wt, 'node_modules'));
  const fixtureDir = join(root, 'fx');
  mkdirSync(fixtureDir);
  let ensured = 0;
  let pid = 4_300_000;
  const { deps } = stubs({
    cwd: wt,
    ensureNodeModules: async () => {
      ensured++;
    },
    ensureFixture: async () => ({ key: 'k1', template: 'nrvo_fixture_k1', dir: fixtureDir }),
    allocateBlock: async () => ({
      autologger_api: 20000,
      autologger_web: 20001,
      study_api: 20002,
      study_web: 20003,
    }),
    spawnDetached: () => ++pid,
    isAlive: () => true,
  });
  assert.equal(await main(['up', '--apps', 'autologger', '--data-dir', join(root, 'd')], deps), 0);
  assert.equal(ensured, 1);
});
