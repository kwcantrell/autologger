// Retrieval eval for Study: page recall@k of `wiki.search` and document, section and exact-section
// recall@k of `documents.find` over a JSONL query set with gold pages and document sections,
// through the HTTP RPC with an agent token (the MCP surface, as agents see it). Docs:
// apps/study/docs/retrieval-eval.md.
//
//   STUDY_TOKEN=… node scripts/retrieval-eval.ts --url http://localhost:5183 \
//     --queries scripts/retrieval-eval/example.jsonl --out /tmp/study-rteval \
//     [--baseline <file>] [--write-baseline <file>] [--max-drop 0.02] \
//     [--systems wiki-search,documents-find] [--refresh]
//
// A query line: {"id"?, "query", "spaceId", "type"?, "pages"?: ["<page title>", …],
// "hubs"?: ["<topic hub title>", …], "sections"?: [{"url", "path", "subsections"?}]} with at least
// one of pages / hubs / sections. `hubs` is for thematic questions that span the wiki: hub@k is
// the share of gold hubs reached by a top-k page (the hub page itself or a page whose **Hub:**
// line names it); not gated. Page and hub
// titles are resolved with wiki.get (aliases match too), document URLs with documents.list, so a
// set works against any database holding the same space. A section hit counts when its path is the
// gold path, one of its parts or a subsection ("3" matches "3", "3~2" and "3.1"; "subsections":
// false leaves subsections out, for a parent whose own text is the answer); exact@k counts only
// the path and its parts. `type` (paraphrase, keyword, vague…) splits the report.
// Results are cached in <out>/cache.json (per server URL, system, space and query): a re-run with
// the same --out only re-scores; --refresh calls the server again. Exit 1 when a gated recall@10
// (page@10, doc@10, section@10; not exact@10) falls more than --max-drop below the baseline;
// exit 2 on bad input, a failed call or a baseline from another query set, scoring rule or set
// of systems.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const KS = [1, 3, 5, 10, 20] as const;
const DEPTH = 20;
const SYSTEMS = ['wiki-search', 'documents-find'] as const;
type System = (typeof SYSTEMS)[number];

interface GoldSection {
  url: string;
  path: string;
  /** False: the gold section's own text is the answer, its subsections are not hits. */
  subsections?: boolean;
}
interface Query {
  id: string;
  query: string;
  spaceId: string;
  type?: string;
  pages?: string[];
  hubs?: string[];
  sections?: GoldSection[];
}
/** One ranked result: a page (wiki-search) or a document section (documents-find). */
interface Hit {
  id: string;
  path?: string;
  /** wiki-search: the pageId of the topic hub the page names (null: none, or no such page). */
  hub?: string | null;
  /** wiki-search, theme pages: the pageIds of the hubs the pages it covers name. */
  hubs?: string[];
}
type Scores = Record<string, number>;

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

// An unknown or mistyped flag is bad input (exit 2), not a regression (exit 1).
const { values: args } = (() => {
  try {
    return parse();
  } catch (e) {
    fail((e as Error).message);
  }
})();
function parse() {
  return parseArgs({
    options: {
      url: { type: 'string', default: process.env.STUDY_URL ?? 'http://localhost:5183' },
      queries: { type: 'string' },
      out: { type: 'string', default: 'retrieval-eval-out' },
      baseline: { type: 'string' },
      'write-baseline': { type: 'string' },
      'max-drop': { type: 'string', default: '0.02' },
      systems: { type: 'string', default: SYSTEMS.join(',') },
      refresh: { type: 'boolean', default: false },
    },
  });
}

const token = process.env.STUDY_TOKEN;
if (!args.queries) fail('--queries <file.jsonl> is required');
const systems = [...new Set(args.systems.split(',').map((s) => s.trim()))] as System[];
for (const s of systems) if (!SYSTEMS.includes(s)) fail(`unknown system ${s}`);
const maxDrop = Number(args['max-drop']);
if (!(maxDrop >= 0)) fail('--max-drop takes a number ≥ 0');
if (args.baseline && args.baseline === args['write-baseline'])
  fail('--baseline and --write-baseline name the same file: the run would compare with itself.');
const base = args.url.replace(/\/$/, '');

const queries: Query[] = [];
for (const [i, l] of readFileSync(args.queries, 'utf8').split('\n').entries()) {
  if (!l.trim() || l.trim().startsWith('//')) continue;
  const at = `line ${i + 1}`;
  let q: Query;
  try {
    q = JSON.parse(l) as Query;
  } catch {
    fail(`${at}: not JSON`);
  }
  if (!q || typeof q !== 'object' || Array.isArray(q)) fail(`${at}: not a JSON object`);
  if (typeof q.query !== 'string' || !q.query || typeof q.spaceId !== 'string' || !q.spaceId)
    fail(`${at}: needs query and spaceId`);
  if (
    q.pages !== undefined &&
    (!Array.isArray(q.pages) || q.pages.some((t) => typeof t !== 'string'))
  )
    fail(`${at}: pages must be a list of page titles`);
  if (q.hubs !== undefined && (!Array.isArray(q.hubs) || q.hubs.some((t) => typeof t !== 'string')))
    fail(`${at}: hubs must be a list of topic hub titles`);
  if (q.sections !== undefined && !Array.isArray(q.sections))
    fail(`${at}: sections must be a list of {url, path, subsections?}`);
  if (!q.pages?.length && !q.hubs?.length && !q.sections?.length)
    fail(`${at}: needs pages, hubs or sections`);
  for (const s of q.sections ?? [])
    if (
      !s ||
      typeof s.url !== 'string' ||
      typeof s.path !== 'string' ||
      !s.path ||
      (s.subsections !== undefined && typeof s.subsections !== 'boolean') ||
      Object.keys(s).some((key) => !['url', 'path', 'subsections'].includes(key))
    )
      fail(`${at}: a section is {url, path, subsections?: true|false}, with no other keys`);
  const id = q.id ?? `line${i + 1}`;
  if (queries.some((x) => x.id === id)) fail(`${at}: duplicate id ${id}`);
  queries.push({ ...q, id });
}
if (!queries.length) fail('no queries');

mkdirSync(args.out, { recursive: true });
const cachePath = join(args.out, 'cache.json');
let cache: {
  runs: Record<string, Hit[]>;
  pages: Record<string, string>;
  docs: Record<string, string>;
} = { runs: {}, pages: {}, docs: {} };
try {
  cache = { ...cache, ...JSON.parse(readFileSync(cachePath, 'utf8')) };
} catch {}

async function rpc<T>(op: string, input: unknown): Promise<T> {
  if (!token) fail('Set STUDY_TOKEN (a personal access token) to call the server.');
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

const key = (...parts: unknown[]) => createHash('sha1').update(JSON.stringify(parts)).digest('hex');

/** A gold page title's id in the space (wiki.get matches titles and aliases). */
async function pageId(q: Query, title: string): Promise<string> {
  const k = key(base, q.spaceId, title);
  if (args.refresh || !cache.pages[k]) {
    const page = await rpc<{ id: string }>('wiki.get', { showId: q.spaceId, title });
    cache.pages[k] = page.id;
  }
  return cache.pages[k] as string;
}

/** A gold document URL's id in the space. */
async function documentId(q: Query, url: string): Promise<string> {
  const k = key(base, q.spaceId, url);
  if (args.refresh || !cache.docs[k]) {
    const list = await rpc<{ documents: { id: string; url: string }[] }>('documents.list', {
      spaceId: q.spaceId,
      query: url,
      limit: 200,
    });
    const doc = list.documents.find((d) => d.url === url);
    if (!doc) fail(`${q.id}: no document with url ${url} in space ${q.spaceId}`);
    cache.docs[k] = doc.id;
  }
  return cache.docs[k] as string;
}

/** The top DEPTH results of one system. */
async function run(system: System, q: Query): Promise<Hit[]> {
  // wiki-search hits carry their hub since hubs were added: older cached rankings lack it.
  const k = key(
    base,
    system,
    q.spaceId,
    q.query,
    DEPTH,
    ...(system === 'wiki-search' ? ['hub', 'themes'] : []),
  );
  if (!args.refresh && cache.runs[k]) return cache.runs[k];
  let hits: Hit[];
  if (system === 'wiki-search') {
    const res = await rpc<{
      hits: {
        pageId: string;
        hub: { pageId: string | null } | null;
        hubs?: { pageId: string | null }[];
      }[];
    }>('wiki.search', { showId: q.spaceId, query: q.query, limit: DEPTH });
    hits = res.hits.map((h) => ({
      id: h.pageId,
      hub: h.hub?.pageId ?? null,
      ...(h.hubs ? { hubs: h.hubs.flatMap((x) => (x.pageId ? [x.pageId] : [])) } : {}),
    }));
  } else {
    const res = await rpc<{ hits: { documentId: string; sectionPath: string }[] }>(
      'documents.find',
      { spaceId: q.spaceId, query: q.query, limit: DEPTH },
    );
    hits = res.hits.map((h) => ({ id: h.documentId, path: h.sectionPath }));
  }
  cache.runs[k] = hits.slice(0, DEPTH);
  return cache.runs[k];
}

/** A section path is the gold one or one of its parts ("3~2" of "3"). */
const isSection = (path: string | undefined, gold: string) =>
  path === gold || (path?.startsWith(`${gold}~`) ?? false);

/**
 * A section path lies in the gold section: the gold one, one of its parts, or a subsection of it
 * ("3.1" and "3.1~2" of "3"). A parent section holds only its own intro, its content is in its
 * subsections, so gold "3" means the whole branch; a parent of the gold section is not in it.
 */
const inSection = (path: string | undefined, gold: string, subsections = true) =>
  isSection(path, gold) ||
  (subsections && path !== undefined && path.split('~')[0]!.startsWith(`${gold}.`));

/** Reciprocal rank of the first hit that `isGold` accepts (0 when none in the top DEPTH). */
function rr(hits: Hit[], isGold: (h: Hit) => boolean): number {
  const i = hits.findIndex(isGold);
  return i < 0 ? 0 : 1 / (i + 1);
}

/**
 * Per query: recall@k of gold pages and of gold hubs (wiki-search), or of gold documents and
 * sections (documents-find).
 */
function score(
  system: System,
  hits: Hit[],
  gold: {
    pages: string[];
    hubs: string[];
    sections: { documentId: string; path: string; subsections?: boolean }[];
  },
): Scores | null {
  const out: Scores = {};
  if (system === 'wiki-search') {
    if (!gold.pages.length && !gold.hubs.length) return null;
    if (gold.pages.length) {
      for (const k of KS) {
        const top = new Set(hits.slice(0, k).map((h) => h.id));
        out[`page@${k}`] = gold.pages.filter((p) => top.has(p)).length / gold.pages.length;
      }
      out.mrr = rr(hits, (h) => gold.pages.includes(h.id));
    }
    // A hub is reached by its own page, by a page filed under it, or by a theme page covering
    // pages filed under it.
    if (gold.hubs.length)
      for (const k of KS) {
        const top = hits.slice(0, k);
        out[`hub@${k}`] =
          gold.hubs.filter((hub) =>
            top.some((h) => h.id === hub || h.hub === hub || h.hubs?.includes(hub)),
          ).length / gold.hubs.length;
      }
    return out;
  }
  if (!gold.sections.length) return null;
  const docs = [...new Set(gold.sections.map((s) => s.documentId))];
  for (const k of KS) {
    const top = hits.slice(0, k);
    out[`doc@${k}`] = docs.filter((d) => top.some((h) => h.id === d)).length / docs.length;
    out[`section@${k}`] =
      gold.sections.filter((s) =>
        top.some((h) => h.id === s.documentId && inSection(h.path, s.path, s.subsections)),
      ).length / gold.sections.length;
    out[`exact@${k}`] =
      gold.sections.filter((s) =>
        top.some((h) => h.id === s.documentId && isSection(h.path, s.path)),
      ).length / gold.sections.length;
  }
  out.mrr = rr(hits, (h) =>
    gold.sections.some((s) => h.id === s.documentId && inSection(h.path, s.path, s.subsections)),
  );
  return out;
}

/** Sums and counts per system and group ("all" and each query type), for means. */
const groups = new Map<string, Map<string, { sum: number; n: number }>>();
function add(group: string, scores: Scores) {
  const g = groups.get(group) ?? new Map<string, { sum: number; n: number }>();
  groups.set(group, g);
  for (const [m, v] of Object.entries(scores)) {
    const cur = g.get(m) ?? { sum: 0, n: 0 };
    g.set(m, { sum: cur.sum + v, n: cur.n + 1 });
  }
}

const perQuery: Record<string, Record<string, Scores>> = {};
for (const q of queries) {
  const gold = {
    pages: [] as string[],
    hubs: [] as string[],
    sections: [] as { documentId: string; path: string; subsections?: boolean }[],
  };
  for (const t of q.pages ?? []) gold.pages.push(await pageId(q, t));
  for (const t of q.hubs ?? []) gold.hubs.push(await pageId(q, t));
  for (const s of q.sections ?? [])
    gold.sections.push({
      documentId: await documentId(q, s.url),
      path: s.path,
      subsections: s.subsections,
    });
  const row: Record<string, Scores> = {};
  for (const s of systems) {
    const sc = score(s, await run(s, q), gold);
    if (!sc) continue;
    row[s] = sc;
    add(`${s}|all`, sc);
    if (q.type) add(`${s}|${q.type}`, sc);
  }
  perQuery[q.id] = row;
}
writeFileSync(cachePath, JSON.stringify(cache));

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}
/** Means per system and group: { "wiki-search": { all: {...}, paraphrase: {...} } }. */
const totals: Record<string, Record<string, Scores & { queries: number }>> = {};
for (const [name, g] of groups) {
  const [system, group] = name.split('|') as [string, string];
  const n = Math.max(...[...g.values()].map((x) => x.n));
  totals[system] ??= {};
  totals[system][group] = {
    queries: n,
    ...Object.fromEntries([...g].map(([m, x]) => [m, round(x.sum / x.n)])),
  };
}

const anyHubs = queries.some((q) => q.hubs?.length);
const columns: Record<System, string[]> = {
  'wiki-search': [
    ...KS.map((k) => `page@${k}`),
    'mrr',
    ...(anyHubs ? ['hub@5', 'hub@10', 'hub@20'] : []),
  ],
  'documents-find': [
    ...KS.flatMap((k) => [`doc@${k}`, `section@${k}`]).filter((m) => !m.endsWith('@20')),
    'exact@10',
    'mrr',
  ],
};
console.log(`${queries.length} queries · ${base}`);
for (const s of systems) {
  const rows = totals[s];
  if (!rows) continue;
  console.log(`\n${s}`);
  console.log(
    ['group'.padEnd(14), 'n'.padStart(4), ...columns[s].map((m) => m.padStart(11))].join(''),
  );
  for (const [group, sc] of Object.entries(rows).sort(([a], [b]) =>
    a === 'all' ? -1 : b === 'all' ? 1 : a.localeCompare(b),
  ))
    console.log(
      [
        group.padEnd(14),
        String(sc.queries).padStart(4),
        ...columns[s].map((m) => (sc[m] === undefined ? '—' : sc[m].toFixed(3)).padStart(11)),
      ].join(''),
    );
}

/**
 * Identifies the query set and how it is scored, so a baseline is only compared with the same
 * queries, gold and scoring rule. Bump SCORING when a metric changes meaning.
 */
const SCORING = 'section-subtree-v1';
const querySet = createHash('sha1')
  .update(
    JSON.stringify([
      SCORING,
      queries.map((q) => [
        q.id,
        q.query,
        q.spaceId,
        q.pages,
        q.sections?.map((s) => [s.url, s.path, s.subsections !== false]),
        // Only when given, so a set without hubs keeps its baseline.
        ...(q.hubs ? [q.hubs] : []),
      ]),
    ]),
  )
  .digest('hex')
  .slice(0, 12);
const report = {
  at: new Date().toISOString(),
  url: base,
  queries: queries.length,
  querySet,
  systems: totals,
  perQuery,
};
writeFileSync(join(args.out, 'report.json'), JSON.stringify(report, null, 1));
if (args['write-baseline']) {
  writeFileSync(
    args['write-baseline'],
    `${JSON.stringify({ queries: queries.length, querySet, systems: totals }, null, 1)}\n`,
  );
  console.log(`\nbaseline written to ${args['write-baseline']}`);
}

/** The recall@10 metrics compared with the baseline, per system. */
const GATED: Record<System, string[]> = {
  'wiki-search': ['page@10'],
  'documents-find': ['doc@10', 'section@10'],
};
if (args.baseline) {
  const baseline = JSON.parse(readFileSync(args.baseline, 'utf8')) as {
    queries?: number;
    querySet?: string;
    systems: Record<string, Record<string, Scores>>;
  };
  const mismatch: string[] = [];
  if (baseline.querySet !== querySet || baseline.queries !== queries.length)
    mismatch.push(
      `query set ${baseline.querySet} (${baseline.queries} queries) ≠ ${querySet} (${queries.length})`,
    );
  for (const s of systems)
    if (totals[s] && !baseline.systems[s]?.all) mismatch.push(`no ${s} in the baseline`);
  if (mismatch.length) fail(`The baseline does not match this run:\n  ${mismatch.join('\n  ')}`);
  const drops: string[] = [];
  for (const s of systems)
    for (const m of GATED[s]) {
      const was = baseline.systems[s]?.all?.[m];
      const now = totals[s]?.all?.[m];
      if (was !== undefined && now !== undefined && now < was - maxDrop)
        drops.push(`${s} ${m}: ${was.toFixed(3)} → ${now.toFixed(3)}`);
    }
  if (drops.length) {
    console.error(
      `recall@10 dropped more than ${maxDrop} below the baseline:\n  ${drops.join('\n  ')}`,
    );
    process.exit(1);
  }
  console.log('recall@10 within the baseline');
}
