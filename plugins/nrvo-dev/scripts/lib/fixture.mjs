// Builds each app's fixture (the seeded database and bucket objects) once into the plugin data
// folder and restores it as a Postgres template database, `nrvo_fixture_<key>`, that worktree
// stacks copy with `createdb -T`.
//
//   <dataDir>/build/<app>              git worktree the fixture CLI runs in (reused)
//   <dataDir>/fixture/<app>/<key>/     dump.pgc, objects/, answers.json, meta.json, build.log, done
//
// Every external command runs through `run` (execFile, argument arrays, no shell); tests inject a
// stub. Only databases named `nrvo_fixture_*` and buckets named `nrvo-fixture-*` are created or
// dropped here, never the user's own.

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { makeS3 } from './s3.mjs';
import { mainSettings, repoRootOf, dataDir as resolveDataDir } from './settings.mjs';

const APPS = {
  autologger: {
    workspace: '@autologger/server',
    scripts: 'apps/autologger/server/scripts',
    migrations: ['apps/autologger/server/drizzle'],
    dbEnv: 'DATABASE_URL',
    user: 'autologger',
    password: 'autologger',
    container: 'autologger-postgres-1',
    pgPort: 54329,
    s3: 'http://localhost:9000',
    s3Key: 'autologger',
    s3Secret: 'autologger-secret',
  },
  study: {
    workspace: '@nrvo/study-server',
    scripts: 'apps/study/server/scripts',
    migrations: ['apps/study/server/drizzle', 'packages/documents/drizzle'],
    dbEnv: 'STUDY_DATABASE_URL',
    user: 'study',
    password: 'study',
    container: 'study-postgres-1',
    pgPort: 54339,
    s3: 'http://localhost:9010',
    s3Key: 'study',
    s3Secret: 'study-secret',
  },
};

// Reads only the two S3 credential keys from an env file (never anything else).
export function envFileS3(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?(S3_ACCESS_KEY_ID|S3_SECRET_ACCESS_KEY)\s*=\s*(.*?)\s*$/.exec(
      line,
    );
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

// S3 credentials: main settings, then the main checkout's env file, then the compose defaults.
export function appConfig(repoRoot, app, envRoot = repoRoot) {
  const base = APPS[app];
  if (!base) throw new Error(`unknown app: ${app}`);
  const settings = mainSettings(repoRoot);
  const o = settings.apps?.[app] ?? {};
  const env = envFileS3(join(envRoot, app === 'study' ? '.env.study' : '.env'));
  return {
    ...base,
    container: o.postgres ?? base.container,
    pgPort: o.pg_port ?? base.pgPort,
    s3: o.s3 ?? base.s3,
    s3Key: o.s3_key ?? env.S3_ACCESS_KEY_ID ?? base.s3Key,
    s3Secret: o.s3_secret ?? env.S3_SECRET_ACCESS_KEY ?? base.s3Secret,
    fixtureRef: settings.fixture_ref ?? 'origin/main',
  };
}

export function assertRef(ref) {
  if (typeof ref !== 'string' || ref === '' || ref.startsWith('-'))
    throw new Error(`bad git ref: ${ref}`);
  return ref;
}

const git = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// sha256 (16 hex) over the app's fixture scripts and migration folders at `ref` (git ls-tree -r:
// mode, blob and path of every file), so the key moves when the seed or the schema does.
export function fixtureKey(repoRoot, app, ref = 'origin/main') {
  assertRef(ref);
  const cfg = APPS[app];
  if (!cfg) throw new Error(`unknown app: ${app}`);
  const lines = [];
  const tree = (path) =>
    git(repoRoot, ['ls-tree', '-r', ref, '--', path]).split('\n').filter(Boolean);
  for (const l of tree(cfg.scripts)) {
    const file = l.split('\t')[1].slice(cfg.scripts.length + 1);
    if (file.startsWith('fixture')) lines.push(l);
  }
  for (const m of cfg.migrations) lines.push(...tree(m));
  return createHash('sha256').update(lines.sort().join('\n')).digest('hex').slice(0, 16);
}

// Default command runner: execFile semantics through spawn, output to opts.log (appended),
// optional stdinFile / stdoutFile. Resolves { stdout } (empty when stdoutFile is set).
export function defaultRun(cmd, args, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 15 * 60 * 1000;
  return new Promise((resolvePromise, reject) => {
    const stdoutFd = opts.stdoutFile ? openSync(opts.stdoutFile, 'w') : null;
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: [opts.stdinFile ? 'pipe' : 'ignore', stdoutFd ?? 'pipe', 'pipe'],
    });
    // note: killing `docker exec` does not stop the process inside the container
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${cmd} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    if (opts.stdinFile) {
      const input = createReadStream(opts.stdinFile);
      input.on('error', (e) => {
        child.kill();
        reject(e);
      });
      // an early-exiting reader (docker exec failing) closes the pipe: EPIPE is its failure, not ours
      child.stdin.on('error', (e) => {
        input.destroy();
        reject(e);
      });
      input.pipe(child.stdin);
    }
    let stdout = '';
    let stderr = '';
    if (!stdoutFd) {
      child.stdout.on('data', (d) => {
        stdout += d;
        if (opts.log) appendFileSync(opts.log, d);
      });
    }
    child.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-2000);
      if (opts.log) appendFileSync(opts.log, d);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stdoutFd !== null) closeSync(stdoutFd);
      if (code === 0) resolvePromise({ stdout });
      else
        reject(
          new Error(
            `${cmd} ${args.slice(0, 6).join(' ')} exited ${code}: ${stderr.trim().slice(-500)}`,
          ),
        );
    });
  });
}

const FIXTURE_DB = /^nrvo_fixture_[0-9a-z_]+$/;
const FIXTURE_BUCKET = /^nrvo-fixture-[0-9a-z-]+$/;
function assertDb(name) {
  if (!FIXTURE_DB.test(name)) throw new Error(`refusing to touch database ${name}`);
  return name;
}
function assertBucket(name) {
  if (!FIXTURE_BUCKET.test(name)) throw new Error(`refusing to touch bucket ${name}`);
  return name;
}

const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

// Exclusive per-app lock: a directory holding an `owner` file with a unique token
// `<pid>:<random>`. A lock whose owner is dead (or whose owner file never appeared and the
// directory is older than STALE_MS) is removed under a second mutex, `<lock>.takeover`, after
// re-reading the owner: only the very lock we judged stale is removed, and ownership is never
// assumed after a removal (the acquire loop starts over). Release removes the lock only when the
// token is still ours.
const STALE_MS = 10_000;

export async function withLock(
  lockDir,
  fn,
  { waitMs = 30 * 60 * 1000, pollMs = 100, isAlive = pidAlive, onTakeover } = {},
) {
  const started = Date.now();
  const takeoverDir = `${lockDir}.takeover`;
  const token = `${process.pid}:${randomBytes(8).toString('hex')}`;
  const readOwner = () => {
    try {
      return readFileSync(join(lockDir, 'owner'), 'utf8').trim() || null;
    } catch {
      return null;
    }
  };
  const ageMs = (path) => {
    try {
      return Date.now() - statSync(path).mtimeMs;
    } catch {
      return null; // gone
    }
  };
  // 'live' | 'dead' | 'gone' for the lock as it is now
  const judge = (owner) => {
    if (owner) return isAlive(Number(owner.split(':')[0])) ? 'live' : 'dead';
    const age = ageMs(lockDir);
    if (age === null) return 'gone';
    return age > STALE_MS ? 'dead' : 'live';
  };
  const sleep = () => new Promise((r) => setTimeout(r, pollMs));

  for (;;) {
    try {
      mkdirSync(lockDir);
      writeFileSync(join(lockDir, 'owner'), token);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    const owner = readOwner();
    const verdict = judge(owner);
    if (verdict === 'gone') continue;
    if (verdict === 'live') {
      if (Date.now() - started > waitMs) throw new Error(`timed out waiting for ${lockDir}`);
      await sleep();
      continue;
    }
    try {
      mkdirSync(takeoverDir);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if ((ageMs(takeoverDir) ?? 0) > STALE_MS)
        rmSync(takeoverDir, { recursive: true, force: true });
      else await sleep();
      continue;
    }
    try {
      onTakeover?.();
      // still the same stale lock?
      const now = readOwner();
      if (now === owner && judge(now) === 'dead') rmSync(lockDir, { recursive: true, force: true });
    } finally {
      rmSync(takeoverDir, { recursive: true, force: true });
    }
  }
  try {
    return await fn();
  } finally {
    if (readOwner() === token) rmSync(lockDir, { recursive: true, force: true });
  }
}

function lockSha(file) {
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
}

// `repoRoot` is the checkout whose git refs (HEAD included) pick the fixture's commit; it may be a
// worktree. Settings (fixture_ref, containers, S3) and env files always come from the main
// checkout, so every caller builds and restores in the same place.
export async function ensureFixture(repoRoot, app, opts = {}) {
  const main = repoRootOf(repoRoot).root;
  const cfg = appConfig(main, app, opts.envRoot ?? main);
  const ref = assertRef(opts.ref ?? cfg.fixtureRef);
  const run = opts.run ?? defaultRun;
  const data = resolve(resolveDataDir(opts.dataDir));
  const s3 = opts.s3 ?? makeS3({ endpoint: cfg.s3, key: cfg.s3Key, secret: cfg.s3Secret });
  const key = fixtureKey(repoRoot, app, ref);
  const dir = join(data, 'fixture', app, key);
  const template = assertDb(`nrvo_fixture_${key}`);
  const log = join(dir, 'build.log');
  mkdirSync(dir, { recursive: true });

  const pg = (...args) => ['exec', cfg.container, ...args];
  const pgArgs = (tool, ...rest) => pg(tool, '-U', cfg.user, ...rest);

  const exists = async (name) =>
    (
      await run(
        'docker',
        pgArgs(
          'psql',
          '-d',
          'postgres',
          '-tAc',
          `select 1 from pg_database where datname = '${assertDb(name)}'`,
        ),
        { log },
      )
    ).stdout.trim() !== '';

  await withLock(join(data, 'fixture', app, '.lock'), async () => {
    if (opts.rebuild) {
      rmSync(join(dir, 'done'), { force: true });
      await run('docker', pgArgs('dropdb', '--if-exists', template), { log });
    }
    if (!existsSync(join(dir, 'done'))) await build();
    if (await exists(template)) return;
    // restore under a temporary name and rename once complete: the final name means "complete"
    const tmp = assertDb(`${template}_tmp`);
    await run('docker', pgArgs('dropdb', '--if-exists', tmp), { log });
    await run('docker', pgArgs('createdb', tmp), { log });
    try {
      await run(
        'docker',
        ['exec', '-i', cfg.container, 'pg_restore', '-U', cfg.user, '-d', tmp, '--no-owner'],
        { stdinFile: join(dir, 'dump.pgc'), log },
      );
      await run(
        'docker',
        pgArgs('psql', '-d', 'postgres', '-c', `alter database ${tmp} rename to ${template}`),
        { log },
      );
    } catch (e) {
      await run('docker', pgArgs('dropdb', '--if-exists', tmp), { log }).catch(() => {});
      throw e;
    }
  });
  return { key, template, dir };

  async function build() {
    const work = join(data, 'build', app);
    const scratchDb = assertDb(`nrvo_fixture_build_${key}`);
    const bucket = assertBucket(`nrvo-fixture-${key}`);
    mkdirSync(dirname(work), { recursive: true });
    writeFileSync(log, '');
    for (const f of ['dump.pgc', 'answers.json', 'meta.json'])
      rmSync(join(dir, f), { force: true });
    rmSync(join(dir, 'objects'), { recursive: true, force: true });

    // 1. build worktree at ref
    if (!existsSync(join(work, '.git'))) {
      await run('git', ['-C', repoRoot, 'worktree', 'prune'], { log });
      await run('git', ['-C', repoRoot, 'worktree', 'add', '--detach', work, ref], { log });
    } else {
      await run('git', ['-C', work, 'checkout', '--detach', ref, '--'], { log });
    }
    // 2. dependencies
    await ensureNodeModules(repoRoot, work, { run, log });
    // 3. scratch database and (when reachable) bucket
    const storage = await s3.reachable();
    await run('docker', pgArgs('dropdb', '--if-exists', scratchDb), { log });
    await run('docker', pgArgs('createdb', scratchDb), { log });
    try {
      if (storage) {
        await s3.deleteBucket(bucket);
        await s3.createBucket(bucket);
      }
      // 4. seed (the fixture CLI refuses anything but nrvo_fixture_* / nrvo-fixture-* targets)
      const env = { ...process.env };
      for (const k of Object.keys(env))
        if (/^(S3_|DATABASE_URL$|STUDY_DATABASE_URL$|EMBED_URL$|STT_)/.test(k)) delete env[k];
      env[cfg.dbEnv] =
        `postgres://${cfg.user}:${cfg.password}@localhost:${cfg.pgPort}/${scratchDb}`;
      if (storage) {
        Object.assign(env, {
          S3_ENDPOINT: cfg.s3,
          S3_BUCKET: bucket,
          S3_ACCESS_KEY_ID: cfg.s3Key,
          S3_SECRET_ACCESS_KEY: cfg.s3Secret,
          S3_REGION: 'us-east-1',
          S3_FORCE_PATH_STYLE: '1',
        });
      }
      await run('npm', ['run', '-s', 'fixture', '-w', cfg.workspace], { cwd: work, env, log });
      // 5. answers, dump, objects
      await run('npm', ['run', '-s', 'fixture', '-w', cfg.workspace, '--', '--answers'], {
        cwd: work,
        env,
        log,
        stdoutFile: join(dir, 'answers.json'),
      });
      await run('docker', pgArgs('pg_dump', '-Fc', '-d', scratchDb), {
        log,
        stdoutFile: join(dir, 'dump.pgc'),
      });
      if (storage) {
        for (const k of await s3.list(bucket)) {
          const target = resolve(dir, 'objects', k);
          if (!target.startsWith(resolve(dir, 'objects') + sep))
            throw new Error(`bad object key: ${k}`);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, await s3.get(bucket, k));
        }
      }
    } finally {
      // 6. drop the scratch resources
      await run('docker', pgArgs('dropdb', '--if-exists', scratchDb), { log }).catch(() => {});
      if (storage) await s3.deleteBucket(bucket).catch(() => {});
    }
    writeFileSync(
      join(dir, 'meta.json'),
      `${JSON.stringify({ key, app, builtAt: new Date().toISOString(), storage }, null, 2)}\n`,
    );
    writeFileSync(join(dir, 'done'), '');
    // 7. the build worktree is not left registered in the user's repo; the next build recreates it
    await run('git', ['-C', repoRoot, 'worktree', 'remove', '--force', work], { log }).catch(
      () => {},
    );
    await run('git', ['-C', repoRoot, 'worktree', 'prune'], { log }).catch(() => {});
  }
}

// Gives `work` the node_modules of `from` when their package-lock.json match (hard links when
// both share a filesystem, else a copy), otherwise runs `npm ci` there. A stamp file records the
// lock it was made for, so a later call with the same lock does nothing.
export async function ensureNodeModules(from, work, { run = defaultRun, log } = {}) {
  const sha = lockSha(join(work, 'package-lock.json'));
  const stamp = join(work, 'node_modules', '.nrvo-fixture-lock');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === (sha ?? '')) return;
  if (
    sha &&
    sha === lockSha(join(from, 'package-lock.json')) &&
    existsSync(join(from, 'node_modules'))
  ) {
    const copy = async (rel) => {
      rmSync(join(work, rel), { recursive: true, force: true });
      await run('cp', ['-al', join(from, rel), join(work, rel)], { log }).catch(async () => {
        rmSync(join(work, rel), { recursive: true, force: true });
        await run('cp', ['-a', join(from, rel), join(work, rel)], { log });
      });
    };
    await copy('node_modules');
    // a workspace `from` has and `work` doesn't (another branch) has nothing to copy into
    for (const rel of workspaceModules(from))
      if (existsSync(join(work, rel, '..'))) await copy(rel);
  } else {
    await run('npm', ['ci'], { cwd: work, log });
  }
  if (existsSync(join(work, 'node_modules'))) writeFileSync(stamp, sha ?? '');
}

function workspaceModules(repoRoot) {
  const out = [];
  for (const parent of ['apps', 'packages']) {
    const root = join(repoRoot, parent);
    if (!existsSync(root)) continue;
    const entries = execFileSync(
      'find',
      [
        root,
        '-maxdepth',
        '3',
        '-name',
        'node_modules',
        '-type',
        'd',
        '-not',
        '-path',
        '*/node_modules/*',
      ],
      { encoding: 'utf8' },
    );
    for (const p of entries.split('\n').filter(Boolean)) out.push(p.slice(repoRoot.length + 1));
  }
  return out;
}
