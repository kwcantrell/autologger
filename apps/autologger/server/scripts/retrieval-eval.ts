// Retrieval eval: session and range recall@k of `search` and `moments.search` (meaning off and
// on) over a JSONL query set with gold ranges, through the HTTP RPC with an agent token (the MCP
// surface, as agents see it). Docs: apps/autologger/docs/developers/retrieval-eval.md.
//
//   AUTOLOGGER_TOKEN=alp_… node scripts/retrieval-eval.ts --url http://localhost:5173 \
//     --queries scripts/retrieval-eval/example.jsonl --out /tmp/rteval \
//     [--baseline scripts/retrieval-eval/baseline.json] [--write-baseline <file>] \
//     [--max-drop 0.02] [--tolerance 5] [--systems search,moments-words,moments-meaning] [--refresh]
//
// A query line: {"id"?, "query", "showId" | "teamId", "gold": [{"sessionId" | "episode",
// "startSec", "endSec"}]} — `episode` (with showId) is looked up with sessions.list.
// Results are cached in <out>/cache.json (per server URL, system, scope and query): a re-run with the same
// --out only re-scores, so change the scoring or the baseline without calling the server again;
// --refresh calls it again. Exit 1 when recall@10 (session or range) of any system falls more than
// --max-drop below the baseline; exit 2 on bad input, a failed call or a baseline from another
// query set, tolerance or set of systems.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const KS = [5, 10, 20, 30] as const;
const DEPTH = 30;
const SYSTEMS = ['search', 'moments-words', 'moments-meaning'] as const;
type System = (typeof SYSTEMS)[number];

interface Gold {
  sessionId?: string;
  episode?: string | number;
  startSec: number;
  endSec: number;
}
interface Query {
  id?: string;
  query: string;
  showId?: string;
  teamId?: string;
  gold: Gold[];
}
/** One ranked result: where it points. endSec null = a point (events, wiki hits). */
interface Hit {
  sessionId: string | null;
  startSec: number | null;
  endSec: number | null;
}
type Scores = Record<string, number>;

const { values: args } = parseArgs({
  options: {
    url: { type: 'string', default: process.env.AUTOLOGGER_URL ?? 'http://localhost:5173' },
    queries: { type: 'string' },
    out: { type: 'string', default: 'retrieval-eval-out' },
    baseline: { type: 'string' },
    'write-baseline': { type: 'string' },
    'max-drop': { type: 'string', default: '0.02' },
    tolerance: { type: 'string', default: '5' },
    systems: { type: 'string', default: SYSTEMS.join(',') },
    refresh: { type: 'boolean', default: false },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const token = process.env.AUTOLOGGER_TOKEN;
if (!args.queries) fail('--queries <file.jsonl> is required');
const systems = args.systems.split(',').map((s) => s.trim()) as System[];
for (const s of systems) if (!SYSTEMS.includes(s)) fail(`unknown system ${s}`);
const tolerance = Number(args.tolerance);
const maxDrop = Number(args['max-drop']);
if (!(tolerance >= 0) || !(maxDrop >= 0)) fail('--tolerance and --max-drop take numbers ≥ 0');
const base = args.url.replace(/\/$/, '');

const queries: Query[] = [];
const ids = new Set<string>();
for (const [i, l] of readFileSync(args.queries, 'utf8').split('\n').entries()) {
  if (!l.trim() || l.trim().startsWith('//')) continue;
  const at = `line ${i + 1}`;
  let q: Query;
  try {
    q = JSON.parse(l) as Query;
  } catch {
    fail(`${at}: not JSON`);
  }
  if (!q.query || !Array.isArray(q.gold) || !q.gold.length || !q.showId === !q.teamId)
    fail(`${at}: needs query, exactly one of showId/teamId, and gold ranges`);
  for (const g of q.gold)
    if (
      !Number.isFinite(g.startSec) ||
      !Number.isFinite(g.endSec) ||
      g.endSec < g.startSec ||
      g.startSec < 0
    )
      fail(`${at}: each gold range needs numeric startSec ≥ 0 and endSec ≥ startSec`);
  const id = q.id ?? `line${i + 1}`;
  if (ids.has(id)) fail(`${at}: duplicate id ${id}`);
  ids.add(id);
  queries.push({ ...q, id });
}
if (!queries.length) fail('no queries');

mkdirSync(args.out, { recursive: true });
const cachePath = join(args.out, 'cache.json');
let cache: { runs: Record<string, Hit[]>; episodes: Record<string, Record<string, string>> } = {
  runs: {},
  episodes: {},
};
try {
  cache = { ...cache, ...JSON.parse(readFileSync(cachePath, 'utf8')) };
} catch {}

async function rpc<T>(op: string, input: unknown): Promise<T> {
  if (!token) fail('Set AUTOLOGGER_TOKEN (a personal access token, alp_…) to call the server.');
  const res = await fetch(`${base}/api/rpc/${op}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  }).catch((e: Error) => fail(`${op}: ${base} unreachable (${e.cause ?? e.message})`));
  const body = (await res.json().catch(() => null)) as {
    ok: boolean;
    data?: T;
    error?: { code: string; message: string };
  } | null;
  if (!body?.ok) fail(`${op}: ${body?.error?.code ?? res.status} ${body?.error?.message ?? ''}`);
  return body.data as T;
}

async function sessionOf(q: Query, g: Gold): Promise<string> {
  if (g.sessionId) return g.sessionId;
  if (g.episode === undefined || !q.showId)
    fail(`${q.id}: gold needs sessionId (or episode with showId)`);
  let map = args.refresh ? undefined : cache.episodes[q.showId];
  if (!map) {
    const list = await rpc<{ id: string; episode: string }[]>('sessions.list', {
      showId: q.showId,
      includeArchived: true,
      limit: 500,
    });
    map = Object.fromEntries(list.filter((s) => s.episode).map((s) => [String(s.episode), s.id]));
    cache.episodes[q.showId] = map;
  }
  const id = map[String(g.episode)];
  if (!id) fail(`${q.id}: no session with episode ${g.episode} in show ${q.showId}`);
  return id;
}

/** The top DEPTH results of one system, following nextOffset (compact pages can stop early). */
async function run(system: System, q: Query): Promise<Hit[]> {
  const scope = q.showId ? { showId: q.showId } : { teamId: q.teamId };
  const key = createHash('sha1')
    .update(JSON.stringify([base, system, scope, q.query, DEPTH]))
    .digest('hex');
  if (!args.refresh && cache.runs[key]) return cache.runs[key];
  const hits: Hit[] = [];
  let offset: number | null = 0;
  while (offset !== null && hits.length < DEPTH) {
    if (system === 'search') {
      const page: {
        hits: { sessionId?: string; atSec?: number; endSec?: number }[];
        nextOffset: number | null;
      } = await rpc('search', { ...scope, query: q.query, limit: DEPTH, offset });
      for (const h of page.hits)
        hits.push({
          sessionId: h.sessionId ?? null,
          startSec: h.atSec ?? null,
          endSec: h.endSec ?? null,
        });
      offset = page.hits.length ? page.nextOffset : null;
    } else {
      const page: {
        moments: { sessionId: string; startSec: number; endSec: number | null }[];
        nextOffset: number | null;
      } = await rpc('moments.search', {
        ...scope,
        query: q.query,
        meaning: system === 'moments-meaning',
        limit: DEPTH,
        offset,
      });
      for (const m of page.moments)
        hits.push({ sessionId: m.sessionId, startSec: m.startSec, endSec: m.endSec });
      offset = page.moments.length ? page.nextOffset : null;
    }
  }
  cache.runs[key] = hits.slice(0, DEPTH);
  return cache.runs[key];
}

function overlaps(h: Hit, sessionId: string, g: Gold): boolean {
  if (h.sessionId !== sessionId || h.startSec === null) return false;
  const end = h.endSec ?? h.startSec;
  return h.startSec <= g.endSec + tolerance && end >= g.startSec - tolerance;
}

/**
 * Per query: share of gold sessions, and of gold ranges, found in the top k; plus hitSec@k, the
 * mean length of the top k's ranged hits (points left out), because a long hit (a whole topic)
 * overlaps a gold range easily: compare it alongside range recall.
 */
function score(hits: Hit[], gold: { sessionId: string; g: Gold }[]): Scores {
  const out: Scores = {};
  const sessions = [...new Set(gold.map((x) => x.sessionId))];
  for (const k of KS) {
    const top = hits.slice(0, k);
    out[`session@${k}`] =
      sessions.filter((s) => top.some((h) => h.sessionId === s)).length / sessions.length;
    out[`range@${k}`] =
      gold.filter((x) => top.some((h) => overlaps(h, x.sessionId, x.g))).length / gold.length;
    const lengths = top.flatMap((h) =>
      h.startSec !== null && h.endSec !== null ? [h.endSec - h.startSec] : [],
    );
    out[`hitSec@${k}`] = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
  }
  return out;
}

const perQuery: Record<string, Record<string, Scores>> = {};
const sums = new Map<System, Map<string, number>>(systems.map((s) => [s, new Map()]));
for (const [i, q] of queries.entries()) {
  const gold = [];
  for (const g of q.gold) gold.push({ sessionId: await sessionOf(q, g), g });
  const row: Record<string, Scores> = {};
  for (const s of systems) {
    const sc = score(await run(s, q), gold);
    row[s] = sc;
    const sum = sums.get(s) as Map<string, number>;
    for (const [m, v] of Object.entries(sc)) sum.set(m, (sum.get(m) ?? 0) + v);
  }
  perQuery[q.id ?? `q${i + 1}`] = row;
}
writeFileSync(cachePath, JSON.stringify(cache));
/** Mean over the queries, per system and metric. */
const totals: Record<string, Scores> = Object.fromEntries(
  [...sums].map(([s, sum]) => [
    s,
    Object.fromEntries([...sum].map(([m, v]) => [m, round(v / queries.length)])),
  ]),
);
const metric = (s: string, m: string): number => totals[s]?.[m] ?? 0;

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

const metrics = KS.flatMap((k) => [`session@${k}`, `range@${k}`]);
const lengths = KS.map((k) => `hitSec@${k}`);
const table = (names: string[], digits: number) => {
  console.log(['system'.padEnd(16), ...names.map((m) => m.padStart(11))].join(''));
  for (const s of systems)
    console.log(
      [s.padEnd(16), ...names.map((m) => metric(s, m).toFixed(digits).padStart(11))].join(''),
    );
};
console.log(`${queries.length} queries · ${base}`);
table(metrics, 3);
console.log('mean length of ranged hits, seconds (long hits overlap gold ranges easily):');
table(lengths, 0);

/** Identifies the query set, so a baseline is only compared with the same queries and gold. */
const querySet = createHash('sha1')
  .update(JSON.stringify(queries.map((q) => [q.id, q.query, q.showId, q.teamId, q.gold])))
  .digest('hex')
  .slice(0, 12);
const report = {
  at: new Date().toISOString(),
  url: base,
  queries: queries.length,
  querySet,
  tolerance,
  systems: totals,
  perQuery,
};
writeFileSync(join(args.out, 'report.json'), JSON.stringify(report, null, 1));
if (args['write-baseline']) {
  writeFileSync(
    args['write-baseline'],
    `${JSON.stringify({ queries: queries.length, querySet, tolerance, systems: totals }, null, 1)}\n`,
  );
  console.log(`baseline written to ${args['write-baseline']}`);
}

if (args.baseline) {
  const baseline = JSON.parse(readFileSync(args.baseline, 'utf8')) as {
    queries?: number;
    querySet?: string;
    tolerance?: number;
    systems: Record<string, Scores>;
  };
  const mismatch: string[] = [];
  if (baseline.querySet !== querySet || baseline.queries !== queries.length)
    mismatch.push(
      `query set ${baseline.querySet} (${baseline.queries} queries) ≠ ${querySet} (${queries.length})`,
    );
  if (baseline.tolerance !== tolerance)
    mismatch.push(`tolerance ${baseline.tolerance} ≠ ${tolerance}`);
  for (const s of systems)
    if (baseline.systems[s]?.['session@10'] === undefined) mismatch.push(`no ${s} in the baseline`);
  if (mismatch.length) fail(`The baseline does not match this run:\n  ${mismatch.join('\n  ')}`);
  const drops: string[] = [];
  for (const s of systems)
    for (const m of ['session@10', 'range@10']) {
      const was = baseline.systems[s]?.[m] ?? 0;
      if (metric(s, m) < was - maxDrop)
        drops.push(`${s} ${m}: ${was.toFixed(3)} → ${metric(s, m).toFixed(3)}`);
    }
  if (drops.length) {
    console.error(
      `recall@10 dropped more than ${maxDrop} below the baseline:\n  ${drops.join('\n  ')}`,
    );
    process.exit(1);
  }
  console.log('recall@10 within the baseline');
}
