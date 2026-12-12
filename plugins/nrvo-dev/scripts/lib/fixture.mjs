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
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { makeS3 } from './s3.mjs';
import { mainSettings, dataDir as resolveDataDir } from './settings.mjs';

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

function appConfig(repoRoot, app) {
  const base = APPS[app];
  if (!base) throw new Error(`unknown app: ${app}`);
  const o = mainSettings(repoRoot).apps?.[app] ?? {};
  return {
    ...base,
    container: o.postgres ?? base.container,
    pgPort: o.pg_port ?? base.pgPort,
    s3: o.s3 ?? base.s3,
    s3Key: o.s3_key ?? base.s3Key,
    s3Secret: o.s3_secret ?? base.s3Secret,
  };
}

const git = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// sha256 (16 hex) over the app's fixture scripts and migration folders at `ref` (git ls-tree -r:
// mode, blob and path of every file), so the key moves when the seed or the schema does.
export function fixtureKey(repoRoot, app, ref = 'origin/main') {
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
  return new Promise((resolvePromise, reject) => {
    const stdoutFd = opts.stdoutFile ? openSync(opts.stdoutFile, 'w') : null;
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: [opts.stdinFile ? 'pipe' : 'ignore', stdoutFd ?? 'pipe', 'pipe'],
    });
    if (opts.stdinFile) {
      const input = createReadStream(opts.stdinFile);
      input.on('error', reject);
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
    child.on('error', reject);
    child.on('close', (code) => {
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

function lockSha(file) {
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
}

export async function ensureFixture(repoRoot, app, opts = {}) {
  const cfg = appConfig(repoRoot, app);
  const ref = opts.ref ?? 'origin/main';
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

  if (!existsSync(join(dir, 'done'))) {
    await build();
  }
  const exists = await run(
    'docker',
    pgArgs(
      'psql',
      '-d',
      'postgres',
      '-tAc',
      `select 1 from pg_database where datname = '${template}'`,
    ),
    { log },
  );
  if (!exists.stdout.trim()) {
    await run('docker', pgArgs('createdb', template), { log });
    try {
      await run(
        'docker',
        ['exec', '-i', cfg.container, 'pg_restore', '-U', cfg.user, '-d', template, '--no-owner'],
        {
          stdinFile: join(dir, 'dump.pgc'),
          log,
        },
      );
    } catch (e) {
      await run('docker', pgArgs('dropdb', '--if-exists', template), { log });
      throw e;
    }
  }
  return { key, template, dir };

  async function build() {
    const work = join(data, 'build', app);
    const scratchDb = assertDb(`nrvo_fixture_build_${key}`);
    const bucket = assertBucket(`nrvo-fixture-${key}`);
    mkdirSync(dirname(work), { recursive: true });
    for (const f of ['dump.pgc', 'answers.json', 'meta.json'])
      rmSync(join(dir, f), { force: true });
    rmSync(join(dir, 'objects'), { recursive: true, force: true });

    // 1. build worktree at ref
    if (!existsSync(join(work, '.git'))) {
      await run('git', ['-C', repoRoot, 'worktree', 'prune'], { log });
      await run('git', ['-C', repoRoot, 'worktree', 'add', '--detach', work, ref], { log });
    } else {
      await run('git', ['-C', work, 'checkout', '--detach', ref], { log });
    }
    // 2. dependencies
    const sha = lockSha(join(work, 'package-lock.json'));
    const stamp = join(work, 'node_modules', '.nrvo-fixture-lock');
    if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== sha) {
      if (
        sha &&
        sha === lockSha(join(repoRoot, 'package-lock.json')) &&
        existsSync(join(repoRoot, 'node_modules'))
      ) {
        const copy = async (rel) => {
          rmSync(join(work, rel), { recursive: true, force: true });
          // hard links when both folders share a filesystem, a plain copy otherwise
          await run('cp', ['-al', join(repoRoot, rel), join(work, rel)], { log }).catch(
            async () => {
              rmSync(join(work, rel), { recursive: true, force: true });
              await run('cp', ['-a', join(repoRoot, rel), join(work, rel)], { log });
            },
          );
        };
        await copy('node_modules');
        for (const rel of workspaceModules(repoRoot)) await copy(rel);
      } else {
        await run('npm', ['ci'], { cwd: work, log });
      }
      if (existsSync(join(work, 'node_modules'))) writeFileSync(stamp, sha ?? '');
    }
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
  }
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
