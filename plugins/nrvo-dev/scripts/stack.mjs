#!/usr/bin/env node
// Per-worktree dev stacks: a worktree's own copy of the apps on fixture data.
//
//   node stack.mjs up      [--apps autologger,study] [--data-dir <dir>] [--ref <git ref>] [--json]
//   node stack.mjs down    [--json]
//   node stack.mjs status  [--json]
//   node stack.mjs prune   [--yes] [--json]
//   node stack.mjs fixture [--apps ...] [--data-dir <dir>] [--ref <git ref>] [--rebuild] [--json]
//
// Exit codes: 0 ok, 1 error, 2 usage, 3 not ours (refused, nothing changed), 4 wrong place (up and
// down run inside a worktree), 5 failed health check (logs tailed to stderr).
//
// A stack is the database wt_<name> (copied from the fixture template nrvo_fixture_<key>), the
// bucket wt-<name> (only when the fixture has storage), the empty test databases wt_<name>_test and
// wt_<name>_test_study in AutoLogger's Postgres (for the worktree's own test runs), and detached
// node processes (API, worker, Vite per app) on the worktree's port block. Its state lives in the worktree settings
// (`stack`, `apps`, `db`, `bucket`, `ports`, `pids`, `fixture_key`, `storage`). Every database,
// bucket and process it removes passes assertOurs first; the user's own stack (databases
// autologger and study, their buckets, ports 5173/18081/5183/8790) is never touched.

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appConfig, defaultRun, ensureFixture, ensureNodeModules } from './lib/fixture.mjs';
import { cmdlineOf, groupMembers, isAlive, killTree, spawnDetached } from './lib/processes.mjs';
import {
  allocateBlock,
  assertOurs,
  freeBlock,
  NotOursError,
  pathInCommand,
  resourceNames,
  testDbNames,
} from './lib/resources.mjs';
import { makeS3 } from './lib/s3.mjs';
import {
  mainSettings,
  readSettings,
  repoRootOf,
  worktreeSettingsPath,
  writeSettings,
} from './lib/settings.mjs';

const APPS = {
  autologger: {
    server: 'apps/autologger/server',
    web: 'apps/autologger/web',
    main: 'src/main.ts',
    worker: 'src/worker/main.ts',
    api: 'autologger_api',
    webPort: 'autologger_web',
    apiUrlVar: 'API_URL',
    env: ({ api, web, db, cfg, stt }) => ({
      PORT: String(api),
      DATABASE_URL: `postgres://${cfg.user}:${cfg.password}@localhost:${cfg.pgPort}/${db}`,
      PUBLIC_URL: `http://localhost:${web}`,
      DEV_LOGIN: '1',
      EMBED_URL: '',
      STT_URL: stt,
      STT_RERUN_MAX: '0', // never queue accurate (Nemotron) re-runs on the shared stt
    }),
  },
  study: {
    server: 'apps/study/server',
    web: 'apps/study/web',
    main: 'src/main.ts',
    worker: 'src/worker.ts',
    api: 'study_api',
    webPort: 'study_web',
    apiUrlVar: 'STUDY_API_URL',
    env: ({ api, web, db, cfg, stt }) => ({
      STUDY_PORT: String(api),
      STUDY_DATABASE_URL: `postgres://${cfg.user}:${cfg.password}@localhost:${cfg.pgPort}/${db}`,
      STUDY_PUBLIC_URL: `http://localhost:${web}`,
      DEV_LOGIN: '1',
      EMBED_URL: '',
      STT_URL: stt,
    }),
  },
};

// Inherited settings that would point a worktree stack at the user's resources.
const SCRUB =
  /^(DATABASE_URL|STUDY_DATABASE_URL|PORT|STUDY_PORT|PUBLIC_URL|STUDY_PUBLIC_URL|API_URL|STUDY_API_URL|WEB_DIST|STUDY_WEB_DIST|DEV_LOGIN|S3_.*|EMBED_.*|STT_.*)$/;

const MAIN_STACK = { autologger: 'http://localhost:5173/', study: 'http://localhost:5183/' };

class Exit extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const usage = (m) => new Exit(2, m);

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = { cmd, apps: Object.keys(APPS), json: false, yes: false, rebuild: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const val = () => {
      const v = rest[++i];
      if (v === undefined || v.startsWith('--')) throw usage(`${a} needs a value`);
      return v;
    };
    if (a === '--json') o.json = true;
    else if (a === '--yes') o.yes = true;
    else if (a === '--rebuild') o.rebuild = true;
    else if (a === '--data-dir') o.dataDir = resolve(val());
    else if (a === '--ref') o.ref = val();
    else if (a === '--apps') {
      const apps = [...new Set(val().split(',').filter(Boolean))];
      for (const x of apps) if (!APPS[x]) throw usage(`unknown app: ${x}`);
      if (!apps.length) throw usage('--apps needs at least one app');
      o.apps = apps;
    } else throw usage(`unknown option: ${a}`);
  }
  if (!['up', 'down', 'status', 'prune', 'fixture'].includes(cmd))
    throw usage('usage: stack.mjs up|down|status|prune|fixture [options]');
  if ((cmd === 'up' || cmd === 'fixture') && !o.dataDir)
    throw usage(`${cmd} needs --data-dir <path> (the plugin's data folder)`);
  return o;
}

function where(cwd) {
  let loc;
  let top;
  try {
    loc = repoRootOf(cwd);
    top = realpathSync(
      execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim(),
    );
  } catch {
    throw new Exit(4, `${cwd} is not inside a git checkout`);
  }
  return { root: loc.root, isWorktree: loc.isWorktree, name: loc.worktreeName, top };
}

const mainFile = (root) => join(root, '.claude', 'nrvo-dev.local.md');
const pidsOf = (data) => Object.values(data?.pids ?? {}).filter(Number.isInteger);

// A recorded pid leads a process group: it is running while the leader or any member is alive
// (node --watch's server or Vite's esbuild can outlive their leader).
const running = (d, pid) => d.isAlive(pid) || d.groupMembers(pid).length > 0;

// Throws NotOursError unless `pid` (alive: assertOurs) or, with its leader gone, every live member
// of its group runs inside the worktree.
function assertGroupOurs(d, pid, wt) {
  if (d.isAlive(pid)) return assertOurs('pid', pid, wt);
  if (!wt.pids.includes(pid)) throw new NotOursError(`pid ${pid} is not recorded for ${wt.name}`);
  for (const m of d.groupMembers(pid))
    if (!pathInCommand(d.cmdlineOf(m), wt.path))
      throw new NotOursError(`process ${m} in group ${pid} does not run inside ${wt.path}`);
}

async function httpOk(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

function tail(file, lines = 40) {
  try {
    return readFileSync(file, 'utf8').split('\n').slice(-lines).join('\n');
  } catch {
    return '(no log)';
  }
}

function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));
}

export async function main(argv, deps = {}) {
  const d = {
    cwd: process.cwd(),
    env: process.env,
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    run: defaultRun,
    ensureFixture,
    ensureNodeModules,
    allocateBlock,
    freeBlock,
    spawnDetached,
    isAlive,
    groupMembers,
    cmdlineOf,
    killTree,
    health: httpOk,
    healthTimeoutMs: 90_000,
    s3For: (_app, cfg) => makeS3({ endpoint: cfg.s3, key: cfg.s3Key, secret: cfg.s3Secret }),
    ...deps,
  };
  try {
    const o = parseArgs(argv);
    const here = where(d.cwd);
    if (d.env.EVAL_NRVO_STACK_STUB === '1' && (o.cmd === 'up' || o.cmd === 'down'))
      return evalStub(o, here, d);
    const cmds = { up, down, status, prune, fixture };
    return (await cmds[o.cmd](o, here, d)) ?? 0;
  } catch (e) {
    if (e instanceof Exit) {
      d.err(`${e.message}\n`);
      return e.code;
    }
    if (e instanceof NotOursError) {
      d.err(`refused: ${e.message}\n`);
      return 3;
    }
    d.err(`stack: ${e.message}\n`);
    return 1;
  }
}

// `claude plugin eval` cases set EVAL_NRVO_STACK_STUB=1 (a case's `execution.env`): `up` and
// `down` then print a fixed summary and change nothing (no Docker, processes, ports or settings),
// so an agent that runs the stack can be evaluated in a scaffold repo without the apps.
function evalStub(o, here, d) {
  d.err('stack: EVAL_NRVO_STACK_STUB=1 is set: stub output, no stack was started or stopped\n');
  const s =
    o.cmd === 'up'
      ? {
          worktree: here.name,
          path: here.top,
          stack: 'up',
          stub: true,
          apps: o.apps,
          db: 'wt_stub',
          ports: { autologger_api: 20000, autologger_web: 20001 },
          urls: Object.fromEntries(
            o.apps.map((a, i) => [
              a,
              {
                web: `http://localhost:${20001 + 2 * i}`,
                api: `http://localhost:${20000 + 2 * i}`,
              },
            ]),
          ),
          fixture: Object.fromEntries(o.apps.map((a) => [a, { key: 'stub', storage: false }])),
          sign_in: 'fixture-owner@example.com (dev login)',
        }
      : { worktree: here.name, stack: 'down', stub: true, killed: [] };
  d.out(o.json ? `${JSON.stringify(s, null, 2)}\n` : `stack ${s.stack} (stub) for ${s.worktree}\n`);
  return 0;
}

const psql = (cfg, sql) => [
  'exec',
  cfg.container,
  'psql',
  '-U',
  cfg.user,
  '-d',
  'postgres',
  '-tAc',
  sql,
];

async function dbExists(d, cfg, db) {
  if (!/^[a-z0-9_]+$/.test(db)) throw new NotOursError(`bad database name: ${db}`);
  const { stdout } = await d.run(
    'docker',
    psql(cfg, `select 1 from pg_database where datname = '${db}'`),
  );
  return stdout.trim() !== '';
}

async function createFromTemplate(d, cfg, template, db) {
  for (let attempt = 1; ; attempt++) {
    try {
      await d.run('docker', [
        'exec',
        cfg.container,
        'createdb',
        '-U',
        cfg.user,
        '-T',
        template,
        db,
      ]);
      return;
    } catch (e) {
      // another stack copying the same template at this moment
      if (attempt >= 10 || !/being accessed by other users/.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

// The test databases live in AutoLogger's Postgres (Study's vitest config adds `_study` to
// TEST_DATABASE_URL, the same server).
function testDb(root, name) {
  const cfg = appConfig(root, 'autologger');
  const [db] = testDbNames(name);
  return {
    name: db,
    container: cfg.container,
    user: cfg.user,
    url: `postgres://${cfg.user}:${cfg.password}@localhost:${cfg.pgPort}/${db}`,
  };
}

// Best effort: a missing AutoLogger container leaves the stack without a test database (warned).
async function createTestDb(root, name, d) {
  const t = testDb(root, name);
  assertOurs('test_db', t.name, { name });
  try {
    if (!(await dbExists(d, { container: t.container, user: t.user }, t.name)))
      await d.run('docker', ['exec', t.container, 'createdb', '-U', t.user, t.name]);
    return t.name;
  } catch (e) {
    d.err(`stack: no test database (${t.container}: ${e.message})\n`);
    return null;
  }
}

async function dropTestDbs(root, name, d, warn) {
  const cfg = appConfig(root, 'autologger');
  for (const t of testDbNames(name)) {
    assertOurs('test_db', t, { name });
    await d
      .run('docker', ['exec', cfg.container, 'dropdb', '-U', cfg.user, '--if-exists', '--force', t])
      .catch((e) => warn(`dropdb ${t}: ${e.message}`));
  }
}

async function up(o, here, d) {
  if (!here.isWorktree)
    throw new Exit(
      4,
      'stack up runs inside a worktree (.claude/worktrees/<name>), not the main checkout',
    );
  const { root, top, name } = here;
  const { db, bucket } = resourceNames(name);
  const wt = { name, path: top, pids: [] };
  assertOurs('db', db, wt);
  assertOurs('bucket', bucket, wt);
  const file = worktreeSettingsPath(top);
  const prev = readSettings(file) ?? { data: {}, body: '' };
  const prevPids = pidsOf(prev.data);
  const alive = prevPids.filter((p) => running(d, p));
  if (alive.length) {
    if (prev.data.stack === 'up' && prevPids.every((p) => d.isAlive(p))) {
      print(o, d, summary(prev.data, top, name, null, root));
      return 0;
    }
    throw new Exit(1, `stack is partly running (pids ${alive.join(', ')}): run stack down first`);
  }

  const ports = await d.allocateBlock(root, name);
  const logDir = join(top, '.claude', 'nrvo-dev', 'logs');
  // no-op when the stamp matches the lock; copies or installs otherwise
  await d.ensureNodeModules(root, top, { run: d.run, log: join(logDir, 'install.log') });

  const settings = mainSettings(root);
  const stt = String(settings.shared?.stt ?? settings.stt ?? '');
  const fixtures = {};
  for (const app of o.apps) {
    const fx = await d.ensureFixture(top, app, {
      dataDir: o.dataDir,
      ref: o.ref,
      run: d.run,
      rebuild: false,
    });
    let meta = {};
    try {
      meta = JSON.parse(readFileSync(join(fx.dir, 'meta.json'), 'utf8'));
    } catch {}
    fixtures[app] = { ...fx, storage: meta.storage === true };
  }

  const pids = {};
  const logs = {};
  let testDbName = null;
  const record = (stack) =>
    writeSettings(
      file,
      {
        ...prev.data,
        stack,
        apps: o.apps,
        db,
        bucket,
        ports,
        pids,
        fixture_key: Object.fromEntries(o.apps.map((a) => [a, fixtures[a].key])),
        storage: Object.fromEntries(o.apps.map((a) => [a, fixtures[a].storage])),
        test_db: testDbName,
        stack_started: new Date().toISOString(),
      },
      prev.body,
    );
  // recorded before anything is created, so `stack down` can always clean up
  record('creating');

  // databases and buckets
  for (const app of o.apps) {
    const cfg = appConfig(root, app);
    const fx = fixtures[app];
    const fresh = !(await dbExists(d, cfg, db));
    if (fresh) await createFromTemplate(d, cfg, fx.template, db);
    if (fx.storage) {
      const s3 = d.s3For(app, cfg);
      await s3.createBucket(bucket);
      if (fresh) {
        const objects = join(fx.dir, 'objects');
        for (const f of filesUnder(objects))
          await s3.put(bucket, relative(objects, f).split(sep).join('/'), readFileSync(f));
      }
    }
  }

  testDbName = await createTestDb(root, name, d);
  record('creating');

  // processes
  const base = {};
  for (const [k, v] of Object.entries(d.env)) if (!SCRUB.test(k)) base[k] = v;
  const start = (proc, args, cwd, env) => {
    const log = join(logDir, `${proc}.log`);
    mkdirSync(logDir, { recursive: true });
    writeFileSync(log, '');
    logs[proc] = log;
    pids[proc] = d.spawnDetached(process.execPath, args, { cwd, env, log });
  };
  try {
    for (const app of o.apps) {
      const a = APPS[app];
      const cfg = appConfig(root, app);
      const api = ports[a.api];
      const web = ports[a.webPort];
      const env = { ...base, ...a.env({ api, web, db, cfg, stt }) };
      if (fixtures[app].storage)
        Object.assign(env, {
          S3_ENDPOINT: cfg.s3,
          S3_BUCKET: bucket,
          S3_ACCESS_KEY_ID: cfg.s3Key,
          S3_SECRET_ACCESS_KEY: cfg.s3Secret,
          S3_REGION: 'us-east-1',
          S3_FORCE_PATH_STYLE: '1',
        });
      const server = join(top, a.server);
      // node directly (not npm run): the absolute script path puts the worktree in the command
      // line, which assertOurs checks before `down` kills anything
      start(`${app}-server`, ['--watch', join(server, a.main)], server, env);
      start(`${app}-worker`, ['--watch', join(server, a.worker)], server, env);
      start(
        `${app}-web`,
        [join(top, 'node_modules/vite/bin/vite.js'), '--port', String(web), '--strictPort'],
        join(top, a.web),
        { ...base, [a.apiUrlVar]: `http://localhost:${api}` },
      );
    }
  } finally {
    record('starting');
  }

  // health
  const pending = new Set(
    o.apps.flatMap((app) => [
      `http://localhost:${ports[APPS[app].api]}/api/capabilities`,
      `http://localhost:${ports[APPS[app].webPort]}/`,
    ]),
  );
  const deadline = Date.now() + d.healthTimeoutMs;
  let dead = [];
  while (pending.size && Date.now() < deadline) {
    dead = Object.entries(pids).filter(([, p]) => !d.isAlive(p));
    if (dead.length) break;
    for (const url of [...pending]) if (await d.health(url)) pending.delete(url);
    if (pending.size) await new Promise((r) => setTimeout(r, Math.min(500, d.healthTimeoutMs)));
  }
  if (pending.size) {
    const why = dead.length
      ? `exited: ${dead.map(([k]) => k).join(', ')}`
      : `no answer within ${Math.round(d.healthTimeoutMs / 1000)} s from ${[...pending].join(', ')}`;
    d.err(`stack up failed (${why})\n`);
    for (const log of Object.values(logs)) d.err(`--- ${log}\n${tail(log)}\n`);
    for (const p of Object.values(pids)) if (running(d, p)) await d.killTree(p);
    for (const k of Object.keys(pids)) delete pids[k];
    record('failed');
    d.err('processes stopped; the database is kept: run stack down to remove it\n');
    return 5;
  }
  record('up');
  print(o, d, summary(readSettings(file).data, top, name, fixtures, root, logDir));
  return 0;
}

function urlsOf(data) {
  const urls = {};
  for (const app of data.apps ?? [])
    if (APPS[app] && data.ports)
      urls[app] = {
        web: `http://localhost:${data.ports[APPS[app].webPort]}`,
        api: `http://localhost:${data.ports[APPS[app].api]}`,
      };
  return urls;
}

function summary(
  data,
  top,
  name,
  fixtures,
  root,
  logDir = join(top, '.claude', 'nrvo-dev', 'logs'),
) {
  const apps = data.apps ?? [];
  const urls = urlsOf(data);
  const t = data.test_db ? testDb(root, name) : null;
  const fixture = {};
  for (const app of apps) {
    const fx = fixtures?.[app];
    fixture[app] = {
      key: fx?.key ?? data.fixture_key?.[app],
      storage: fx?.storage ?? data.storage?.[app] ?? false,
      answers: fx ? join(fx.dir, 'answers.json') : null,
      repo_answers: join(top, APPS[app].server, 'scripts', 'fixture-answers.json'),
    };
  }
  return {
    worktree: name,
    path: top,
    stack: data.stack,
    apps,
    db: data.db,
    bucket: data.bucket,
    ports: data.ports,
    pids: data.pids,
    urls,
    fixture,
    test_db: t ? { name: t.name, container: t.container, user: t.user } : null,
    test_database_url: t ? t.url : null,
    sign_in: 'fixture-owner@example.com (dev login)',
    logs: logDir,
  };
}

function print(o, d, s) {
  if (o.json) return d.out(`${JSON.stringify(s, null, 2)}\n`);
  const lines = [`stack ${s.stack} for ${s.worktree} (database ${s.db})`];
  for (const app of s.apps) {
    const f = s.fixture[app];
    lines.push(
      `  ${app}: web ${s.urls[app].web}  api ${s.urls[app].api}  fixture ${f.key}${f.storage ? '' : '  storage off (no S3: uploads and audio unavailable)'}`,
    );
  }
  lines.push(`  sign in: ${s.sign_in}`, `  logs: ${s.logs}`);
  d.out(`${lines.join('\n')}\n`);
}

async function down(o, here, d) {
  if (!here.isWorktree)
    throw new Exit(4, 'stack down runs inside a worktree, not the main checkout');
  const { root, top, name } = here;
  const file = worktreeSettingsPath(top);
  const s = readSettings(file);
  if (!s || (!s.data.db && !pidsOf(s.data).length)) {
    await d.freeBlock(root, name);
    if (o.json) d.out(`${JSON.stringify({ worktree: name, stack: 'down' })}\n`);
    else d.out(`no stack recorded for ${name}\n`);
    return 0;
  }
  const data = s.data;
  const recorded = pidsOf(data);
  const wt = { name, path: top, pids: recorded };
  // every check first: any mismatch refuses with nothing changed
  const apps = data.apps ?? [];
  for (const app of apps) if (!APPS[app]) throw new NotOursError(`unknown app in settings: ${app}`);
  if (data.db != null) assertOurs('db', data.db, wt);
  if (data.bucket != null) assertOurs('bucket', data.bucket, wt);
  const live = recorded.filter((p) => running(d, p));
  for (const p of live) assertGroupOurs(d, p, wt);

  for (const p of live) await d.killTree(p);
  writeSettings(file, { ...data, pids: {} }, s.body);
  for (const app of apps) {
    const cfg = appConfig(root, app);
    if (data.db != null)
      await d.run('docker', [
        'exec',
        cfg.container,
        'dropdb',
        '-U',
        cfg.user,
        '--if-exists',
        '--force',
        data.db,
      ]);
    if (data.bucket != null && data.storage?.[app])
      await d.s3For(app, cfg).deleteBucket(data.bucket);
  }
  if (data.db != null) await dropTestDbs(root, name, d, (m) => d.err(`stack: ${m}\n`));
  await d.freeBlock(root, name);
  writeSettings(file, { ...data, stack: 'down', pids: {} }, s.body);
  if (o.json) d.out(`${JSON.stringify({ worktree: name, stack: 'down', killed: live })}\n`);
  else
    d.out(
      `stack down for ${name}: stopped ${live.length} processes, dropped ${data.db ?? 'nothing'}\n`,
    );
  return 0;
}

function gitWorktrees(root) {
  const out = execFileSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const list = [];
  for (const block of out.split('\n\n')) {
    const lines = block.split('\n');
    const path = lines.find((l) => l.startsWith('worktree '))?.slice(9);
    if (path) list.push({ path, locked: lines.some((l) => l.startsWith('locked')) });
  }
  return list;
}

function stacks(root, d) {
  const allocations = readSettings(mainFile(root))?.data.allocations ?? {};
  const worktrees = gitWorktrees(root);
  return Object.entries(allocations).map(([name, base]) => {
    const path =
      worktrees.find((w) => basename(w.path) === name)?.path ??
      join(root, '.claude', 'worktrees', name);
    const folder = existsSync(path);
    const data = folder ? (readSettings(worktreeSettingsPath(path))?.data ?? {}) : {};
    const pids = pidsOf(data);
    const alive = pids.filter((p) => running(d, p)).length;
    const state = !folder
      ? 'orphan (worktree gone)'
      : alive === 0
        ? 'orphan (no process alive)'
        : `live (${alive}/${pids.length} processes)`;
    const urls = alive > 0 ? urlsOf(data) : {};
    return {
      name,
      base,
      path,
      folder,
      stack: data.stack ?? null,
      apps: data.apps ?? [],
      urls,
      state,
    };
  });
}

async function status(o, here, d) {
  const list = stacks(here.root, d);
  const mainStack = {};
  for (const [app, url] of Object.entries(MAIN_STACK))
    mainStack[app] = { url, answers: await d.health(url) };
  if (o.json) {
    d.out(`${JSON.stringify({ stacks: list, main: mainStack }, null, 2)}\n`);
    return 0;
  }
  const lines = list.length
    ? list.map(
        (s) => `${s.name}  ports ${s.base}-${s.base + 3}  ${s.apps.join(',') || '-'}  ${s.state}`,
      )
    : ['no worktree stacks allocated'];
  lines.push(
    `main stack: ${Object.entries(mainStack)
      .map(([app, m]) => `${app} ${m.url} ${m.answers ? 'answers' : 'down'}`)
      .join(', ')}`,
  );
  d.out(`${lines.join('\n')}\n`);
  return 0;
}

const gitIn = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

// Clean and fully on origin/main: no uncommitted or untracked changes and no commit that
// origin/main lacks. Any doubt (no origin/main, git error) keeps the worktree.
function removable(path) {
  try {
    if (gitIn(path, 'status', '--porcelain') !== '') return false;
    return gitIn(path, 'rev-list', '--count', 'origin/main..HEAD') === '0';
  } catch {
    return false;
  }
}

// Drops wt_<name> in every app's Postgres and wt-<name> in every app's S3 (each when present).
async function dropResources(root, name, d, warn) {
  const { db, bucket } = resourceNames(name);
  assertOurs('db', db, { name });
  assertOurs('bucket', bucket, { name });
  for (const app of Object.keys(APPS)) {
    const cfg = appConfig(root, app);
    await d
      .run('docker', [
        'exec',
        cfg.container,
        'dropdb',
        '-U',
        cfg.user,
        '--if-exists',
        '--force',
        db,
      ])
      .catch((e) => warn(`${app} dropdb ${db}: ${e.message}`));
    await d
      .s3For(app, cfg)
      .deleteBucket(bucket)
      .catch((e) => warn(`${app} bucket ${bucket}: ${e.message}`));
  }
  await dropTestDbs(root, name, d, warn);
}

const PRUNE_IDLE_MS = 10 * 60 * 1000;

async function prune(o, here, d) {
  const { root } = here;
  const list = stacks(root, d);
  const orphans = list.filter((s) => !s.folder).map((s) => s.name);
  const prefix = join(root, '.claude', 'worktrees') + sep;
  const worktrees = [];
  const kept = [];
  for (const w of gitWorktrees(root)) {
    const name = basename(w.path);
    if (!w.path.startsWith(prefix) || !name.startsWith('agent-')) continue;
    if (w.path === here.top || w.locked || !existsSync(w.path)) continue;
    // only worktrees whose settings file says they are finished (lead done or blocked, or their
    // stack stopped) and that have been idle for 10 minutes: a just-started lead or an isolated
    // agent has no settings file or a live status, and is never removed
    const file = worktreeSettingsPath(w.path);
    const settings = existsSync(file) ? readSettings(file) : null;
    const data = settings?.data ?? {};
    const finished = ['done', 'blocked'].includes(data.status) || data.stack === 'down';
    const idleMs = (d.now?.() ?? Date.now()) - statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (!settings || !finished || !(idleMs > PRUNE_IDLE_MS)) {
      kept.push(name);
      continue;
    }
    const live = pidsOf(data).filter((p) => running(d, p));
    if (live.length) continue;
    if (removable(w.path)) worktrees.push({ name, path: w.path });
    else kept.push(name);
  }
  // stacks whose processes all died but whose worktree still has work: left to `stack down` there
  const stale = list
    .filter((s) => s.folder && s.state.startsWith('orphan') && kept.includes(s.name))
    .map((s) => s.name);

  const warnings = [];
  const warn = (m) => warnings.push(m);
  if (o.yes) {
    for (const name of orphans) {
      await dropResources(root, name, d, warn);
      await d.freeBlock(root, name);
    }
    for (const w of worktrees) {
      await dropResources(root, w.name, d, warn);
      await d.freeBlock(root, w.name);
      try {
        gitIn(root, 'worktree', 'remove', w.path);
      } catch (e) {
        warn(`worktree remove ${w.path}: ${e.stderr?.toString().trim() || e.message}`);
      }
    }
  }
  const result = {
    removed: o.yes,
    orphans,
    worktrees: worktrees.map((w) => w.name),
    stale,
    warnings,
  };
  if (o.json) d.out(`${JSON.stringify(result, null, 2)}\n`);
  else {
    const verb = o.yes ? 'removed' : 'would remove';
    const lines = [
      `orphan stacks (${verb}): ${orphans.join(', ') || 'none'}`,
      `clean worktrees (${verb}): ${result.worktrees.join(', ') || 'none'}`,
    ];
    if (stale.length)
      lines.push(`dead stacks kept (worktree has work; run stack down there): ${stale.join(', ')}`);
    if (!o.yes && (orphans.length || worktrees.length)) lines.push('run with --yes to remove them');
    for (const w of warnings) lines.push(`warning: ${w}`);
    d.out(`${lines.join('\n')}\n`);
  }
  return 0;
}

async function fixture(o, here, d) {
  const out = {};
  for (const app of o.apps) {
    const fx = await d.ensureFixture(here.top, app, {
      dataDir: o.dataDir,
      ref: o.ref,
      run: d.run,
      rebuild: o.rebuild,
    });
    let storage = false;
    try {
      storage = JSON.parse(readFileSync(join(fx.dir, 'meta.json'), 'utf8')).storage === true;
    } catch {}
    out[app] = { ...fx, storage, answers: join(fx.dir, 'answers.json') };
  }
  if (o.json) d.out(`${JSON.stringify(out, null, 2)}\n`);
  else
    d.out(
      `${Object.entries(out)
        .map(([app, f]) => `${app}: ${f.template}${f.storage ? '' : ' (storage off)'}`)
        .join('\n')}\n`,
    );
  return 0;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]);
if (invoked && pathToFileURL(invoked).href === import.meta.url)
  process.exit(await main(process.argv.slice(2)));
