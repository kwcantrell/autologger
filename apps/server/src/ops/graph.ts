// The show knowledge graph: a read-only projection of what AutoLogger already stores — sessions,
// wiki pages with their [[links]], aliases and citations, topics and events — into entities,
// relations and "moments" (clip-ready session ranges tagged with the entities they are about).
// Nothing here is stored: every call reads the current data, so it never drifts from the wiki.

import {
  blockKind,
  type CompactMoment,
  claimTargets,
  framesToAtSec,
  type GraphEntity,
  type GraphEntityCounts,
  MAX_CLIP_SEC,
  MIN_CLIP_SEC,
  type Moment,
  type MomentClip,
  type MomentEntity,
  type MomentHighlight,
  type MomentHighlights,
  normTitle,
  plainText,
  shortCapsName,
  taggableName,
  type WikiKind,
  wikiBlocks,
  wikiCitations,
  wikiSections,
} from '@autologger/contract';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  readableShowCondition,
  requireSession,
  requireShow,
  requireTeamRole,
} from '../core/authz.ts';
import { notFound } from '../core/errors.ts';
import { type Ctx, defineOp, fitCompact } from '../core/op.ts';
import { db, schema } from '../db/client.ts';
import { embeddingsConfigured, env } from '../env.ts';
import { embedTexts, textHash, vectorLiteral } from '../media/embeddings.ts';
import { readHotspots } from './comments.ts';
import { firstParagraph, teamShowNames } from './wiki.ts';

const {
  wikiPages: pages,
  sessions,
  shows,
  teams,
  topics,
  events,
  transcriptSegments: segments,
} = schema;

interface SessionInfo {
  id: string;
  showId: string;
  title: string;
  episode: string;
  episodeDate: string | null;
  /** Episode date, or the creation instant — the same "sessionDate" search returns. */
  date: string;
  /** Position in episode order (episode number when every session has one, else date; then title). */
  order: number;
  frameRate: number;
  startOffsetFrames: number;
}

interface PageInfo {
  id: string;
  /** Null for a team wiki page. */
  showId: string | null;
  title: string;
  kind: WikiKind;
  aliases: string[];
  bodyMd: string;
  sessionId: string | null;
  revision: number;
  updatedAt: string;
}

interface Knowledge {
  /** The show of a show graph; null for a team graph (every show of the team the actor reads). */
  show: { id: string; name: string; code: string } | null;
  team: { id: string; name: string };
  /**
   * The scope's sessions, then (in a show graph) sessions of the team's other shows that the
   * show's own pages cite: those count only for citations, never for topics, events or lines.
   */
  sessions: Map<string, SessionInfo>;
  /** The scope's own sessions (every show's in a team graph): where topics, events and lines come from. */
  ownSessionIds: string[];
  /** The scope's show pages and the team wiki's pages. */
  pages: Map<string, PageInfo>;
  /**
   * Normalised title or alias → page id, for entity names given by the caller and found in free
   * text: in a show graph a show page wins over a team page; in a team graph a team page wins,
   * then the first show's. Titles win over aliases within a wiki.
   */
  names: Map<string, string>;
  /** Ids of citation moments that sit on a heading line. */
  headingIds: Set<string>;
  /**
   * The page a [[link]] on `from` names: on a show page its show's pages first, then the team
   * wiki's; on a team page the team wiki's, then a show page whose name only one show uses.
   */
  resolve(from: PageInfo, target: string): string | undefined;
  /**
   * Every citation of a session of this scope, as a moment (rank 0); in a show graph also the
   * show's own pages' citations of other shows' sessions of the team (that the actor can read).
   */
  citations: Moment[];
}

const entityOf = (p: PageInfo): MomentEntity => ({ pageId: p.id, title: p.title, kind: p.kind });

/** Normalised title or alias → page id over some pages (titles win over aliases). */
function namesOf(list: PageInfo[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const p of list) names.set(normTitle(p.title), p.id);
  for (const p of list)
    for (const a of p.aliases) if (!names.has(normTitle(a))) names.set(normTitle(a), p.id);
  return names;
}

/**
 * Load a show graph ({ showId }: its sessions, its wiki and the team wiki) or a team graph
 * ({ teamId }: every show of the team the actor can read, their wikis and the team wiki).
 */
async function loadKnowledge(
  ctx: Ctx,
  scope: { showId?: string; teamId?: string },
): Promise<Knowledge> {
  let show: Knowledge['show'] = null;
  let teamId: string;
  let showIds: string[];
  if (scope.showId) {
    const r = await requireShow(ctx, scope.showId, 'read');
    show = { id: r.show.id, name: r.show.name, code: r.show.code };
    teamId = r.show.teamId;
    showIds = [r.show.id];
  } else {
    teamId = scope.teamId!;
    await requireTeamRole(ctx, teamId, 'member');
    showIds = (
      await ctx.db
        .select({ id: shows.id })
        .from(shows)
        .where(and(eq(shows.teamId, teamId), readableShowCondition(ctx, shows.id)))
    ).map((r) => r.id);
  }
  const [team] = await ctx.db
    .select({ id: teams.id, name: teams.name })
    .from(teams)
    .where(eq(teams.id, teamId));
  if (!team) throw notFound('Team');
  const sessionColumns = {
    id: sessions.id,
    showId: sessions.showId,
    title: sessions.title,
    episode: sessions.episode,
    episodeDate: sessions.episodeDate,
    createdAt: sessions.createdAt,
    frameRate: sessions.frameRate,
    startOffsetFrames: sessions.startOffsetFrames,
  };
  const sessionRows = await ctx.db
    .select(sessionColumns)
    .from(sessions)
    .where(showIds.length ? inArray(sessions.showId, showIds) : sql`false`);
  const dated = (s: (typeof sessionRows)[number]) => ({
    ...s,
    date: s.episodeDate ?? s.createdAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
  });
  const withDate = sessionRows.map(dated);
  // Episode numbers when every session has one (dates are often import dates), else the date.
  const numbered = show !== null && withDate.every((s) => /^\d+$/.test(s.episode.trim()));
  withDate.sort(
    (a, b) =>
      (numbered ? Number(a.episode) - Number(b.episode) : 0) ||
      a.date.localeCompare(b.date) ||
      a.title.localeCompare(b.title, undefined, { numeric: true }) ||
      a.id.localeCompare(b.id),
  );
  const info = (s: ReturnType<typeof dated>, i: number): [string, SessionInfo] => [
    s.id,
    {
      id: s.id,
      showId: s.showId,
      title: s.title,
      episode: s.episode,
      episodeDate: s.episodeDate,
      date: s.date,
      order: i,
      frameRate: s.frameRate,
      startOffsetFrames: s.startOffsetFrames,
    },
  ];
  const sessionMap = new Map<string, SessionInfo>(withDate.map(info));
  const ownSessionIds = [...sessionMap.keys()];

  const pageRows = await ctx.db
    .select()
    .from(pages)
    .where(
      and(
        isNull(pages.deletedAt),
        or(
          showIds.length ? inArray(pages.showId, showIds) : undefined,
          and(isNull(pages.showId), eq(pages.teamId, teamId)),
        ),
      ),
    )
    .orderBy(asc(pages.kind), asc(pages.title));
  const pageMap = new Map<string, PageInfo>(
    pageRows.map((p) => [
      p.id,
      {
        id: p.id,
        showId: p.showId,
        title: p.title,
        kind: p.kind,
        aliases: p.aliases,
        bodyMd: p.bodyMd,
        sessionId: p.sessionId,
        revision: p.revision,
        updatedAt: p.updatedAt.toISOString(),
      },
    ]),
  );
  if (show) {
    // The show's own pages may cite sessions of the team's other shows: those citations are the
    // show's moments too (after its own sessions, by date), if the actor can read that show.
    const foreign = new Set<string>();
    for (const p of pageMap.values())
      if (p.showId === show.id)
        for (const c of wikiCitations(p.bodyMd, p.sessionId))
          if (!sessionMap.has(c.sessionId)) foreign.add(c.sessionId);
    if (foreign.size) {
      const rows = (
        await ctx.db
          .select(sessionColumns)
          .from(sessions)
          .innerJoin(shows, eq(shows.id, sessions.showId))
          .where(
            and(
              inArray(sessions.id, [...foreign]),
              eq(shows.teamId, teamId),
              readableShowCondition(ctx, shows.id),
            ),
          )
      )
        .map(dated)
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
      for (const [i, s] of rows.entries()) sessionMap.set(...info(s, ownSessionIds.length + i));
    }
  }
  const all = [...pageMap.values()];
  const teamNames = namesOf(all.filter((p) => !p.showId));
  const showNames = new Map(showIds.map((id) => [id, namesOf(all.filter((p) => p.showId === id))]));
  // Team pages link down, and show pages across, to show pages by names only one show of the team
  // uses (counted over every show, not just those loaded); a target outside this graph resolves
  // to nothing.
  const downNames = await teamShowNames(ctx.db, teamId);
  const resolve = (from: PageInfo, target: string) => {
    const n = normTitle(target);
    const id = from.showId
      ? (showNames.get(from.showId)?.get(n) ?? teamNames.get(n) ?? downNames.get(n))
      : (teamNames.get(n) ?? downNames.get(n));
    return id && pageMap.has(id) ? id : undefined;
  };
  const names = new Map<string, string>();
  const layers = show ? [teamNames, showNames.get(show.id)!] : [...showNames.values()].reverse();
  for (const m of show ? layers : [...layers, teamNames]) for (const [n, id] of m) names.set(n, id);

  const citations: Moment[] = [];
  const headingIds = new Set<string>();
  for (const page of pageMap.values()) {
    let ord = 0;
    for (const block of wikiBlocks(page.bodyMd, page.sessionId)) {
      // Each citation is described by its own sentence. Its entities: in a short list item (one
      // story, at most STORY_CITATIONS citations) every page the item links, even from another
      // sentence; in a longer one (a list of dates or facts) its own sentence's; in a table row its own cell and
      // the cells before it (a guide row isn't about every segment in its last column); in a
      // paragraph only its own sentence's links.
      const shape = blockKind(block.markdown);
      const several = block.claims.length > 1 || shape === 'row';
      const targets = claimTargets(block);
      // A citing heading is a block under itself: its text is the heading and nothing else.
      const heading =
        block.headings.length > 0 && plainText(block.markdown) === block.headings.at(-1);
      for (const [i, { citation: c, text, sentenceEnd }] of block.claims.entries()) {
        ord++;
        const s = sessionMap.get(c.sessionId);
        // In a show graph a team page counts only for the show's own sessions.
        if (!s || (show && !page.showId && s.showId !== show.id)) continue;
        const linked = targets[i]!.map((t) => resolve(page, t)).filter(
          (id): id is string => Boolean(id) && id !== page.id,
        );
        if (heading) headingIds.add(`${page.id}#${ord}`);
        citations.push({
          kind: 'citation',
          id: `${page.id}#${ord}`,
          sessionId: s.id,
          sessionTitle: s.title,
          sessionDate: s.date,
          startSec: c.startSec,
          endSec: c.endSec !== undefined && c.endSec > c.startSec ? c.endSec : null,
          title: c.label,
          // One citation: a list item is one story (all of it); a paragraph is described up to
          // the end of the citation's sentence, as it is tagged (#434) — what follows is not what
          // the citation supports, and must not make it match ("Ep 30 has no theme [cite]. Viewers
          // call it the intro song." is not a moment about the intro song).
          text: several
            ? text || block.text
            : plainText(
                shape === 'paragraph' ? block.markdown.slice(0, sentenceEnd) : block.markdown,
                { citations: false },
              ),
          ...(several || (shape === 'paragraph' && sentenceEnd < block.markdown.length)
            ? { context: block.text }
            : {}),
          source: {
            pageId: page.id,
            pageTitle: page.title,
            pageKind: page.kind,
            headings: block.headings,
          },
          entities: [page.id, ...new Set(linked)].map((id) => entityOf(pageMap.get(id)!)),
          rank: 0,
        });
      }
    }
  }
  return {
    show,
    team,
    sessions: sessionMap,
    ownSessionIds,
    pages: pageMap,
    names,
    resolve,
    citations,
    headingIds,
  };
}

/** Resolve page titles, aliases or ids to page ids; unknown values are returned separately. */
function resolveEntities(k: Knowledge, values: string[]): { ids: string[]; unknown: string[] } {
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const v of values) {
    const id = k.pages.has(v) ? v : k.names.get(normTitle(v));
    if (id) ids.push(id);
    else unknown.push(v);
  }
  return { ids: [...new Set(ids)], unknown };
}

/** Words of a text or name, lowercased: what entity names are matched on. */
const words = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu) ?? []).map((w) =>
    w.replace(/\u2019/g, "'"),
  );

/**
 * A matcher that finds which pages a free text (topic, event, transcript line) names: whole-word,
 * case-insensitive matches of their titles and aliases (3+ characters; a 2-character name in
 * capitals, like "AI", only as that exact word), by looking up the text's word n-grams in a map —
 * linear in the text, whatever the number of names.
 */
function nameMatcher(k: Knowledge): (text: string) => MomentEntity[] {
  const hits = nameHits(k);
  return (text) => [...hits(text).keys()].map((id) => entityOf(k.pages.get(id)!));
}

/** As nameMatcher, with the names (title or alias, as written) that matched each page. */
function nameHits(k: Knowledge): (text: string) => Map<string, Set<string>> {
  const byWords = new Map<string, { id: string; name: string }>();
  let longest = 0;
  // Each name as written on its page, to report which one matched.
  const written = new Map<string, string>();
  for (const p of k.pages.values())
    for (const n of [p.title, ...p.aliases]) written.set(normTitle(n), n.trim());
  for (const [norm, id] of k.names) {
    const w = words(norm);
    if (norm.length < 3 || !w.length) continue;
    const key = w.join(' ');
    if (!byWords.has(key)) byWords.set(key, { id, name: written.get(norm) ?? norm });
    longest = Math.max(longest, w.length);
  }
  // Short capitalised names, as written, to the page that wins that name.
  const caps = new Map<string, string>();
  for (const p of k.pages.values())
    for (const n of [p.title, ...p.aliases]) {
      const id = k.names.get(normTitle(n));
      if (shortCapsName(n) && id && !caps.has(n.trim())) caps.set(n.trim(), id);
    }
  if (!byWords.size && !caps.size) return () => new Map();
  return (text) => {
    const w = words(text);
    const found = new Map<string, Set<string>>();
    const add = (id: string, name: string) => {
      const set = found.get(id) ?? new Set();
      set.add(name);
      found.set(id, set);
    };
    if (caps.size)
      for (const t of text.match(/[\p{L}\p{N}]+/gu) ?? []) {
        const id = caps.get(t);
        if (id) add(id, t);
      }
    for (let i = 0; i < w.length; i++) {
      let key = '';
      for (let n = 0; n < longest && i + n < w.length; n++) {
        key = n ? `${key} ${w[i + n]}` : w[i]!;
        // A possessive names its owner too: "Trump's funeral" is about Trump.
        const hit =
          byWords.get(key) ?? (key.endsWith("'s") ? byWords.get(key.slice(0, -2)) : undefined);
        if (hit) add(hit.id, hit.name);
      }
    }
    return found;
  };
}

/** The query's words, letters and digits only. */
const queryWords = (query: string) => query.match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * `query` split for the relaxed fallback: the text without its excluded terms (`-word`,
 * `-"a phrase"`), and the words of those terms. An excluded word must stay excluded when the other
 * words are OR-ed ("tom -bert" must not bring back moments about Bert as partial matches).
 */
function splitExcluded(query: string): { positive: string; excluded: string[] } {
  const terms: string[] = [];
  const positive = query.replace(/(^|\s)-("[^"]*"|\S+)/g, (_m, space: string, term: string) => {
    terms.push(term);
    return space;
  });
  // A phrase stays a phrase (`a <-> b`), so -"shark tank" does not exclude every "tank".
  return {
    positive,
    excluded: terms.map((t) => queryWords(t).join(' <-> ')).filter(Boolean),
  };
}

/**
 * The query as a tsquery: websearch syntax (all words, "phrases", -not, or), or with `any` every
 * word OR-ed (and none of the excluded ones) — the fallback when few moments match all of them.
 */
function tsQuery(query: string, any: boolean) {
  if (!any) return sql`websearch_to_tsquery('english', ${query})`;
  const { positive, excluded } = splitExcluded(query);
  // Letters and digits only, so the joined string is always valid to_tsquery syntax.
  const or = `(${queryWords(positive).join(' | ')})`;
  const not = excluded.map((e) => `!(${e})`).join(' & ');
  return sql`to_tsquery('english', ${not ? `${or} & ${not}` : or})`;
}

/**
 * Whether OR-ing the words of `query` can find more: it has at least two words to find that
 * full-text search keeps. (With only stop words left, e.g. "the a -foo", the OR-ed query would
 * shrink to `!foo` and match everything.)
 */
async function severalWords(ctx: Ctx, query: string): Promise<boolean> {
  const { positive } = splitExcluded(query);
  if (queryWords(positive).length < 2) return false;
  const [{ n } = { n: 0 }] = await ctx.db.execute<{ n: number }>(
    sql`select coalesce(array_length(tsvector_to_array(to_tsvector('english', ${positive})), 1), 0)::int as n`,
  );
  return Number(n) > 1;
}

/** Text reduced to lowercase words separated by single spaces, for literal phrase checks. */
const normPhrase = (text: string) =>
  ` ${(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `;

/**
 * The quoted phrases of a query that are to be found (not `-"excluded"` ones), normalised. Full
 * text search drops stop words, so `"talk about this once"` becomes just `talk` and `"what it
 * is"` nothing at all: a quoted phrase is therefore also checked literally against the text.
 */
const quotedPhrases = (query: string) =>
  [...splitExcluded(query).positive.matchAll(/"([^"]+)"/g)]
    .map((m) => normPhrase(m[1]!))
    .filter((p) => p.trim());

/** What a moment is ranked on: where it sits (page, headings, topic title) and what it says. */
interface RankDoc {
  head: string;
  body: string;
  /**
   * Headings that label what the items under them are ("Age", "Pig Talk letters"): they count as
   * the moment's own words. A story's title or the page title places a moment but does not.
   */
  label?: string;
}

/** Rank of a citation listed only because a quoted phrase is its page's title or alias. */
const NAMED_PAGE_RANK = 0.01;

/** A heading of at most this many words is a label for its items, not a story title. */
const LABEL_HEADING_WORDS = 3;

/**
 * ts_rank of each document against the query (0 when it doesn't match), in input order. The head
 * (page title, headings, topic title) weighs most, so an item under "Age" ranks first for "age".
 * With `any` (the relaxed fallback) a document must match at least half of the query's words, and
 * `hits` says how many it matches (the caller ranks partial matches by that first).
 */
async function rankTexts(
  ctx: Ctx,
  query: string,
  docs: RankDoc[],
  any = false,
): Promise<{ ranks: number[]; hits: number[]; bodyHits: number[]; words: number }> {
  if (!docs.length) return { ranks: [], hits: [], bodyHits: [], words: 0 };
  const rows = await ctx.db.execute<{
    i: string;
    r: number;
    hits: number;
    bh: number;
    n: number;
  }>(sql`
    with lx as (select unnest(tsvector_to_array(to_tsvector('english', ${splitExcluded(query).positive}))) as l),
         x as (
           select d.i,
                  setweight(to_tsvector('english', d.v->>'head'), 'A') ||
                  setweight(to_tsvector('english', d.v->>'body'), 'B') as v,
                  to_tsvector('english', coalesce(d.v->>'body', '') || ' ' || coalesce(d.v->>'label', '')) as bv
           from jsonb_array_elements(${JSON.stringify(docs)}::jsonb) with ordinality as d(v, i)
         )
    select x.i, ts_rank(x.v, q) as r,
           (select count(*) from lx where x.v @@ to_tsquery('simple', quote_literal(lx.l)))::int as hits,
           (select count(*) from lx where x.bv @@ to_tsquery('simple', quote_literal(lx.l)))::int as bh,
           (select count(*) from lx)::int as n
    from x, ${tsQuery(query, any)} as q
    where x.v @@ q`);
  const ranks = new Array<number>(docs.length).fill(0);
  const hitCounts = new Array<number>(docs.length).fill(0);
  const bodyHits = new Array<number>(docs.length).fill(0);
  let words = 0;
  for (const r of rows) {
    const n = Number(r.n);
    words = n;
    bodyHits[Number(r.i) - 1] = Number(r.bh);
    const hits = Number(r.hits);
    if (any && n > 1 && hits < Math.ceil(n / 2)) continue;
    ranks[Number(r.i) - 1] = Number(r.r);
    if (any) hitCounts[Number(r.i) - 1] = hits;
  }
  return { ranks, hits: hitCounts, bodyHits, words };
}

async function topicMoments(ctx: Ctx, k: Knowledge, sessionIds: string[]): Promise<Moment[]> {
  if (!sessionIds.length) return [];
  const rows = await ctx.db.select().from(topics).where(inArray(topics.sessionId, sessionIds));
  return rows.map((t) => {
    const s = k.sessions.get(t.sessionId)!;
    return {
      kind: 'topic' as const,
      id: t.id,
      sessionId: s.id,
      sessionTitle: s.title,
      sessionDate: s.date,
      startSec: t.startSec,
      endSec: t.durationSec > 0 ? t.startSec + t.durationSec : null,
      title: t.title,
      text: t.summary ? `${t.title} — ${t.summary}` : t.title,
      entities: [],
      rank: 0,
    };
  });
}

/**
 * Editorial notes ("Note" events, e.g. "speakers named by hand") are about the recording, not its
 * content: findable by query, but never tagged with entities.
 */
const isNote = (m: Moment) => m.kind === 'event' && m.title.trim().toLowerCase() === 'note';

async function eventMoments(ctx: Ctx, k: Knowledge, sessionIds: string[]): Promise<Moment[]> {
  if (!sessionIds.length) return [];
  const rows = await ctx.db.select().from(events).where(inArray(events.sessionId, sessionIds));
  return rows
    .filter((e) => e.timecodeFrames !== null)
    .map((e) => {
      const s = k.sessions.get(e.sessionId)!;
      return {
        kind: 'event' as const,
        id: e.id,
        sessionId: s.id,
        sessionTitle: s.title,
        sessionDate: s.date,
        // Events logged before the session start are clamped to 0, as search does.
        startSec: Math.max(0, framesToAtSec(e.timecodeFrames!, s)),
        endSec: null,
        title: e.category,
        text: [e.message, e.value].filter(Boolean).join(' — ') || e.category,
        entities: [],
        rank: 0,
      };
    });
}

/** Most transcript lines one search considers (best matches first when there is a query). */
const TRANSCRIPT_CAP = 5000;

/** Transcript lines matching the query (full text) or naming one of `names` — never the whole transcript. */
async function transcriptMoments(
  ctx: Ctx,
  k: Knowledge,
  sessionIds: string[],
  query: string | undefined,
  names: string[],
  any = false,
): Promise<{ moments: Moment[]; capped: boolean }> {
  if (!sessionIds.length || (!query && !names.length)) return { moments: [], capped: false };
  // Names: whole words, any non-word characters between them (the same matching as nameMatcher);
  // a short capitalised name only as that exact word.
  const namePatterns = names
    .map((n) => ({ caps: shortCapsName(n), w: words(n) }))
    .filter(({ w }) => w.length)
    .map(({ caps, w }) =>
      caps
        ? sql`${segments.text} ~ ${`\\m${w[0]!.toUpperCase()}\\M`}`
        : sql`${segments.text} ~* ${`\\m${w.join('[^[:alnum:]]+')}\\M`}`,
    );
  if (!query && !namePatterns.length) return { moments: [], capped: false };
  const q = query ? tsQuery(query, any) : null;
  const textMatch = q
    ? sql`${segments.search} @@ ${q}`
    : sql`(${sql.join(namePatterns, sql` or `)})`;
  const rows = await ctx.db
    .select()
    .from(segments)
    .where(and(inArray(segments.sessionId, sessionIds), textMatch))
    .orderBy(
      ...(q ? [sql`ts_rank(${segments.search}, ${q}) desc`] : []),
      asc(segments.sessionId),
      asc(segments.startSec),
    )
    .limit(TRANSCRIPT_CAP);
  const moments = rows.map((t) => {
    const s = k.sessions.get(t.sessionId)!;
    return {
      kind: 'transcript' as const,
      id: t.id,
      sessionId: s.id,
      sessionTitle: s.title,
      sessionDate: s.date,
      startSec: t.startSec,
      endSec: t.endSec,
      title: t.speaker || 'Speaker',
      text: t.text,
      entities: [],
      rank: 0,
    };
  });
  return { moments, capped: rows.length === TRANSCRIPT_CAP };
}

/** Transcript windows that bring in moments the words missed (or passages), best first. */
const MEANING_TOP = 40;
/** A window brings moments in when its cosine similarity is at least this… */
const MEANING_FLOOR = 0.35;
/** …and at most this far below the best window (a query with no good answer keeps few). */
const MEANING_SPREAD = 0.12;
/** Windows scored per search at most (every window of a show; a team search scores the best). */
const MEANING_SCORED = 20000;
/** Moments longer than this (whole chapters, episode summaries) are scored by their best window minus WIDE_PENALTY. */
const MEANING_MAX_SPAN_SEC = 180;
const MEANING_WIDE_PENALTY = 0.08;
/** A moment takes a window's score when at least this share of it lies inside the window. */
const MEANING_INSIDE = 0.5;
/**
 * Fusion: a moment's score is its meaning score (cosine of its best window) plus a bonus when
 * the query's words match it — WORDS_FULL × (share of the query's words it holds)², all of them
 * for a full match — plus a little for its place in the words ranking. Tuned on paraphrased and
 * keyword questions (run 7, YMH).
 */
const WORDS_FULL = 0.15;
const WORDS_ORDER = 0.02;
/** Rank lost by each further moment scored by the same window (see the fusion in moments.search). */
const MEANING_SAME_WINDOW = 0.03;
/** On equal scores: the tightest, most descriptive kind first. */
const MEANING_KIND_ORDER: Record<Moment['kind'], number> = {
  citation: 0,
  event: 1,
  transcript: 2,
  passage: 3,
  topic: 4,
};

interface MeaningWindow {
  id: string;
  sessionId: string;
  startSec: number;
  endSec: number;
  score: number;
}

/**
 * Every transcript window of `sessionIds` scored against `query` (worker/embed.ts builds them),
 * best first, and the ones good enough to bring in moments the words missed: at most
 * MEANING_TOP, within MEANING_SPREAD of the best and above MEANING_FLOOR, overlapping windows
 * folded into the best of them. Null when none of the sessions is indexed.
 */
async function meaningWindows(
  ctx: Ctx,
  sessionIds: string[],
  query: string,
): Promise<{ scored: MeaningWindow[]; strong: MeaningWindow[]; vector: number[] } | null> {
  if (!sessionIds.length) return null;
  const inSessions = sql`(${sql.join(
    sessionIds.map((id) => sql`${id}`),
    sql`, `,
  )})`;
  const [indexed] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n
    from transcript_windows where session_id in ${inSessions} and model = ${env.embed.model}`);
  if (!Number(indexed?.n)) return null;
  const [vec] = await embedTexts('query', [query]);
  const q = vectorLiteral(vec!);
  const rows = await ctx.db.execute<{
    id: string;
    session_id: string;
    start_sec: number;
    end_sec: number;
    score: number;
  }>(sql`select id, session_id, start_sec, end_sec, 1 - (embedding <=> ${q}::halfvec) as score
    from transcript_windows
    where session_id in ${inSessions} and model = ${env.embed.model}
    order by embedding <=> ${q}::halfvec
    limit ${MEANING_SCORED}`);
  const scored = rows.map((r) => ({
    id: r.id,
    sessionId: r.session_id,
    startSec: Number(r.start_sec),
    endSec: Number(r.end_sec),
    score: Number(r.score),
  }));
  const top = scored[0]?.score ?? 0;
  const strong: MeaningWindow[] = [];
  for (const w of scored.slice(0, MEANING_TOP)) {
    if (w.score < MEANING_FLOOR || w.score < top - MEANING_SPREAD) break;
    // Windows overlap by two thirds: one story fills several. Keep the best of each stretch.
    const near = strong.some(
      (o) =>
        o.sessionId === w.sessionId &&
        Math.min(o.endSec, w.endSec) - Math.max(o.startSec, w.startSec) >
          0.5 * Math.min(o.endSec - o.startSec, w.endSec - w.startSec),
    );
    if (!near) strong.push(w);
  }
  return { scored, strong, vector: vec! };
}

/**
 * A window's score is shared by everything said in it, so the best OWN_SCORED moments are also
 * scored on their own text: their meaning score moves OWN_WEIGHT of the way from the window's
 * cosine to their own text's. Tuned on run 7 (held-out paraphrases 20 → 23 of 24 at rank 1,
 * keyword and vague questions unchanged; team-wide themes lose lines that only sat next to the
 * answer, like an album quote under "parents being weird about money").
 */
const OWN_SCORED = 200;
const OWN_WEIGHT = 0.5;
/** Texts embedded per search at most (the rest keep their window's score until a later search). */
const OWN_EMBED_MAX = 256;

/**
 * Cosine of each text with `query` (unit vectors), from text_vectors; texts without a vector are
 * embedded (at most OWN_EMBED_MAX per call) and kept for the next search. Null for a text left
 * for later.
 */
async function ownScores(query: number[], texts: string[]): Promise<(number | null)[]> {
  const model = env.embed.model;
  const hashes = texts.map((t) => textHash(model, t));
  const unique = [...new Set(hashes)];
  const have = new Map<string, number>();
  const q = vectorLiteral(query);
  for (let i = 0; i < unique.length; i += 500) {
    const rows = await db.execute<{ hash: string; score: number }>(
      sql`select hash, 1 - (embedding <=> ${q}::halfvec) as score from text_vectors
        where model = ${model} and hash in (${sql.join(
          unique.slice(i, i + 500).map((h) => sql`${h}`),
          sql`, `,
        )})`,
    );
    for (const r of rows) have.set(r.hash, Number(r.score));
  }
  const missing = unique.filter((h) => !have.has(h)).slice(0, OWN_EMBED_MAX);
  if (missing.length) {
    const textOf = new Map(hashes.map((h, i) => [h, texts[i]!]));
    const vectors = await embedTexts(
      'passage',
      missing.map((h) => textOf.get(h)!),
    );
    await db
      .insert(schema.textVectors)
      .values(missing.map((hash, i) => ({ hash, model, embedding: vectors[i]! })))
      .onConflictDoNothing();
    missing.forEach((h, i) => {
      have.set(
        h,
        vectors[i]!.reduce((s, x, j) => s + x * query[j]!, 0),
      );
    });
  }
  return hashes.map((h) => have.get(h) ?? null);
}

/** For each text, the share of the query's words (English lexemes, stop words left out) in it. */
async function wordShares(ctx: Ctx, query: string, texts: string[]): Promise<number[]> {
  if (!texts.length) return [];
  const rows = await ctx.db.execute<{ i: number; share: number }>(sql`
    with q as (select array(select lexeme from unnest(to_tsvector('english', ${query}))) as lx)
    select t.i, case when cardinality(q.lx) = 0 then 0 else (
        select count(*) from unnest(q.lx) l
        where to_tsvector('english', t.text) @@ to_tsquery('english', quote_literal(l))
      )::float8 / cardinality(q.lx) end as share
    from q, jsonb_to_recordset(${JSON.stringify(texts.map((text, i) => ({ i, text })))}::jsonb)
      as t(i int, text text)`);
  const out = texts.map(() => 0);
  for (const r of rows) out[Number(r.i)] = Number(r.share);
  return out;
}

/** Does a window hold most of a moment (MEANING_INSIDE of it)? */
function holds(w: MeaningWindow, m: Moment): boolean {
  if (m.sessionId !== w.sessionId) return false;
  const end = m.endSec ?? m.startSec + 1;
  const span = Math.max(end - m.startSec, 1);
  const inside = Math.min(end, w.endSec) - Math.max(m.startSec, w.startSec);
  return inside > 0 && inside >= MEANING_INSIDE * span;
}

/**
 * A moment's meaning score: the best window holding most of it; for a moment longer than
 * MEANING_MAX_SPAN_SEC, the best window inside it minus MEANING_WIDE_PENALTY; 0 when no
 * window is near it.
 */
function meaningScorer(
  scored: MeaningWindow[],
): (m: Moment) => { score: number; window: string | null } {
  const bySession = new Map<string, MeaningWindow[]>();
  for (const w of scored) {
    const list = bySession.get(w.sessionId) ?? [];
    list.push(w);
    bySession.set(w.sessionId, list);
  }
  return (m) => {
    const list = bySession.get(m.sessionId);
    if (!list) return { score: 0, window: null };
    const end = m.endSec ?? m.startSec + 1;
    if (end - m.startSec > MEANING_MAX_SPAN_SEC) {
      // Best first: the first window overlapping the moment is its best.
      const w = list.find((x) => x.startSec < end && x.endSec > m.startSec);
      return w
        ? { score: w.score - MEANING_WIDE_PENALTY, window: w.id }
        : { score: 0, window: null };
    }
    const w = list.find((x) => holds(x, m));
    return w ? { score: w.score, window: w.id } : { score: 0, window: null };
  };
}

/**
 * Moments the strong windows bring in: the moments of `pool` (what the words search looked
 * at, entity filters applied) at most MEANING_MAX_SPAN_SEC long that a strong window holds; a
 * strong window holding none of them comes back itself, as a `passage` (its transcript lines).
 */
async function meaningMoments(
  ctx: Ctx,
  k: Knowledge,
  strong: MeaningWindow[],
  pool: Moment[],
  keep: (m: Moment) => boolean,
): Promise<Moment[]> {
  const out = new Map<string, Moment>();
  const bare: MeaningWindow[] = [];
  for (const w of strong) {
    let covered = false;
    for (const m of pool) {
      const end = m.endSec ?? m.startSec + 1;
      if (end - m.startSec > MEANING_MAX_SPAN_SEC || !holds(w, m)) continue;
      covered = true;
      out.set(m.id, m);
    }
    if (!covered) bare.push(w);
  }
  if (bare.length) {
    const texts = await ctx.db
      .select({ id: schema.transcriptWindows.id, text: schema.transcriptWindows.text })
      .from(schema.transcriptWindows)
      .where(
        inArray(
          schema.transcriptWindows.id,
          bare.map((w) => w.id),
        ),
      );
    const textOf = new Map(texts.map((t) => [t.id, t.text]));
    for (const w of bare) {
      const s = k.sessions.get(w.sessionId);
      if (!s) continue;
      const passage: Moment = {
        kind: 'passage',
        id: `passage:${w.sessionId}:${Math.round(w.startSec * 10) / 10}`,
        sessionId: w.sessionId,
        sessionTitle: s.title,
        sessionDate: s.date,
        startSec: w.startSec,
        endSec: w.endSec,
        title: 'Transcript',
        text: textOf.get(w.id) ?? '',
        entities: [],
        rank: 0,
      };
      if (keep(passage)) out.set(passage.id, passage);
    }
  }
  return [...out.values()];
}

/**
 * Citations of the same range (session, start, end) from several pages — a recap, a bit page and
 * a person page citing one story — become one moment: the best-ranked one, with every entity and
 * the other citing pages in `alsoCitedBy`. Other kinds are kept as they are.
 */
function mergeSameRange(moments: Moment[]): Moment[] {
  const groups = new Map<string, Moment[]>();
  const order: (Moment | string)[] = [];
  for (const m of moments) {
    if (m.kind !== 'citation') {
      order.push(m);
      continue;
    }
    const key = `${m.sessionId}\u0000${m.startSec}\u0000${m.endSec}`;
    const group = groups.get(key);
    if (group) group.push(m);
    else {
      groups.set(key, [m]);
      order.push(key);
    }
  }
  return order.map((item) => {
    if (typeof item !== 'string') return item;
    const group = groups.get(item)!;
    if (group.length === 1) return group[0]!;
    // The best-ranked copy (the first on ties) describes the moment; the rest add entities.
    const best = group.reduce((a, b) => (b.rank > a.rank ? b : a));
    const entities = [...best.entities];
    for (const m of group)
      for (const e of m.entities)
        if (!entities.some((x) => x.pageId === e.pageId)) entities.push(e);
    const alsoCitedBy: { pageId: string; pageTitle: string }[] = [];
    for (const m of group)
      if (
        m.source &&
        m.source.pageId !== best.source?.pageId &&
        !alsoCitedBy.some((c) => c.pageId === m.source!.pageId)
      )
        alsoCitedBy.push({ pageId: m.source.pageId, pageTitle: m.source.pageTitle });
    return { ...best, entities, ...(alsoCitedBy.length ? { alsoCitedBy } : {}) };
  });
}

const KIND_WEIGHT: Record<Moment['kind'], number> = {
  passage: 1,
  citation: 1.3,
  // Just under a citation: on equal words the sentence that cites 20 seconds comes before the
  // chapter that holds it.
  topic: 1.2,
  event: 1,
  transcript: 1,
};

/** A citation longer than this is a summary of a stretch, not a moment someone would clip. */
const WIDE_CITATION_SEC = 600;

/**
 * Rank factor of a citation by its length: 1 up to WIDE_CITATION_SEC, then falling with the
 * square root of the length. A recap's opening paragraph citing the whole episode names every
 * subject of it, and would otherwise outrank the moment where a thing is actually said.
 */
const wideFactor = (m: Moment) => {
  const length = m.kind === 'citation' && m.endSec !== null ? m.endSec - m.startSec : 0;
  return length > WIDE_CITATION_SEC ? Math.sqrt(WIDE_CITATION_SEC / length) : 1;
};

/** Rank share of a full match whose own text holds none of the query words (title or heading only). */
const HEAD_ONLY = 0.05;
/**
 * Rank share of a full match by the share of the query words its own text holds: share to the
 * power OWN_POWER, at least OWN_FLOOR. Title and heading words weigh more than body words in
 * ts_rank (A against B), so the fall has to be steep: under a page titled "…Jesus Christ is a Mirror", a line
 * holding only "like" must not outrank another page's line that says all three words.
 */
const OWN_FLOOR = 0.05;
const OWN_POWER = 2;
/** In the relaxed pass, a word found only in the title or headings counts this much of a hit. */
const HEAD_HIT = 0.5;
/** A citing heading ranks just under a sentence with the same words, and lower the longer it is. */
const HEADING_FACTOR = 0.85;
const WIDE_HEADING_SEC = 120;
/** Two citations are one moment when they share this much of their combined range. */
const NEAR_OVERLAP = 0.5;
/** Partial matches are added when fewer than this many moments match every word. */
const RELAX_BELOW = 30;

/**
 * A story heading that cites is a moment whose only text is the heading, often minutes long:
 * useful as "where the story starts", but not above the sentence that tells the moment.
 */
const headingFactor = (k: Knowledge, m: Moment) => {
  if (!k.headingIds.has(m.id) || m.endSec === null) return 1;
  const length = m.endSec - m.startSec;
  return HEADING_FACTOR * (length > WIDE_HEADING_SEC ? Math.sqrt(WIDE_HEADING_SEC / length) : 1);
};

/**
 * Citations of nearly the same range in one session (a story told on the recap, the person page
 * and the bit page, each cut a second differently) collapsed into the best-ranked one; the
 * others' pages go to `alsoCitedBy`. Two ranges are the same moment when their overlap is at
 * least NEAR_OVERLAP of their union, so a sentence inside a longer story stays its own moment.
 * Expects best first.
 */
function collapseNear(sorted: Moment[]): Moment[] {
  const kept: Moment[] = [];
  const bySession = new Map<string, number[]>();
  const end = (m: Moment) => m.endSec ?? m.startSec;
  for (const m of sorted) {
    if (m.kind !== 'citation' || m.endSec === null) {
      kept.push(m);
      continue;
    }
    const idx = bySession.get(m.sessionId) ?? [];
    const at = idx.find((i) => {
      const o = kept[i]!;
      const inter = Math.min(end(o), end(m)) - Math.max(o.startSec, m.startSec);
      const union = Math.max(end(o), end(m)) - Math.min(o.startSec, m.startSec);
      return union > 0 && inter / union >= NEAR_OVERLAP;
    });
    if (at === undefined) {
      idx.push(kept.length);
      bySession.set(m.sessionId, idx);
      kept.push(m);
      continue;
    }
    const o = kept[at]!;
    const also = [...(o.alsoCitedBy ?? [])];
    for (const c of [
      m.source && { pageId: m.source.pageId, pageTitle: m.source.pageTitle },
      ...(m.alsoCitedBy ?? []),
    ])
      if (c && c.pageId !== o.source?.pageId && !also.some((x) => x.pageId === c.pageId))
        also.push(c);
    kept[at] = also.length ? { ...o, alsoCitedBy: also } : o;
  }
  return kept;
}

/**
 * Moments of one session merged into ranges when they overlap or are at most `gap` apart, never
 * past `maxSec`. A moment longer than `maxSec` (a whole-segment topic) is left out when tighter
 * moments overlap it, and otherwise becomes a clip of its own.
 */
function mergeClips(
  moments: Moment[],
  gap: number,
  pointSec: number,
  maxSec: number,
): MomentClip[] {
  const bySession = new Map<string, Moment[]>();
  for (const m of moments) {
    const list = bySession.get(m.sessionId);
    if (list) list.push(m);
    else bySession.set(m.sessionId, [m]);
  }
  type Building = MomentClip & { titles: string[] };
  const clips: Building[] = [];
  const endOf = (m: Moment) => m.endSec ?? m.startSec + pointSec;
  for (const all of bySession.values()) {
    const tight = all.filter((m) => endOf(m) - m.startSec <= maxSec);
    const broad = all.filter(
      (m) =>
        endOf(m) - m.startSec > maxSec &&
        !tight.some((t) => t.startSec < endOf(m) && endOf(t) > m.startSec),
    );
    const list = [...tight, ...broad].sort((a, b) => a.startSec - b.startSec);
    let cur: Building | null = null;
    for (const m of list) {
      const end = endOf(m);
      if (
        cur &&
        m.startSec <= cur.endSec + gap &&
        Math.max(cur.endSec, end) - cur.startSec <= maxSec
      ) {
        cur.endSec = Math.max(cur.endSec, end);
        cur.momentIds.push(m.id);
        cur.titles.push(m.title);
        for (const e of m.entities)
          if (!cur.entities.some((x) => x.pageId === e.pageId)) cur.entities.push(e);
        continue;
      }
      // A moment that would grow the clip past maxSec starts the next one where this one ends,
      // so two clips of a session never share seconds (a compilation would play them twice).
      const startSec: number = cur ? Math.max(m.startSec, cur.endSec) : m.startSec;
      if (cur) clips.push(cur);
      cur = {
        sessionId: m.sessionId,
        sessionTitle: m.sessionTitle,
        startSec,
        endSec: end,
        label: '',
        momentIds: [m.id],
        entities: [...m.entities],
        titles: [m.title || m.text.slice(0, 60)],
      };
    }
    if (cur) clips.push(cur);
  }
  // Keep every clip within compilations' limits: at least MIN_CLIP_SEC, longer ones split.
  return clips.flatMap(({ titles, ...c }) => {
    const label = titles.length > 1 ? `${titles[0]} (+${titles.length - 1})` : (titles[0] ?? '');
    const end = Math.max(c.endSec, c.startSec + MIN_CLIP_SEC);
    const parts: MomentClip[] = [];
    for (let from = c.startSec, i = 1; from < end; from += MAX_CLIP_SEC, i++)
      parts.push({
        ...c,
        startSec: from,
        endSec: Math.min(end, from + MAX_CLIP_SEC),
        label: end - c.startSec > MAX_CLIP_SEC ? `${label} (part ${i})` : label,
      });
    return parts;
  });
}

/** Longest moment text in compact results. */
const COMPACT_TEXT = 160;

function compactMoment(m: Moment): CompactMoment {
  // Cut between words, so a trimmed sentence never ends mid-word ("the greatest guy th…").
  const head = m.text.slice(0, COMPACT_TEXT);
  const space = head.lastIndexOf(' ');
  const text =
    m.text.length > COMPACT_TEXT
      ? `${(space > COMPACT_TEXT / 2 ? head.slice(0, space) : head).replace(/[\s,;:]+$/, '')}…`
      : m.text;
  return {
    kind: m.kind,
    id: m.id,
    sessionId: m.sessionId,
    sessionTitle: m.sessionTitle,
    startSec: m.startSec,
    endSec: m.endSec,
    title: m.title,
    text,
    ...(m.source ? { page: m.source.pageTitle } : {}),
    entities: m.entities.map((e) => e.title),
    ...(m.matchedBy ? { matchedBy: m.matchedBy } : {}),
  };
}

/** A highlight starts this long before the first comment's timestamp (they mark a beat late)… */
const HIGHLIGHT_LEAD_SEC = 5;
/** …lasts at least this long… */
const HIGHLIGHT_MIN_SEC = 20;
/** …and at most this long (a clip, not a segment). */
const HIGHLIGHT_MAX_SEC = 120;
/**
 * A highlight longer than this shrinks to a wiki citation inside it (give or take SLACK) that
 * is BEAT_MIN to BEAT_MAX long: the line or exchange fans reacted to, ready to post.
 */
const HIGHLIGHT_TIGHTEN_FROM_SEC = 60;
const HIGHLIGHT_BEAT_MIN_SEC = 8;
const HIGHLIGHT_BEAT_MAX_SEC = 75;
const HIGHLIGHT_BEAT_SLACK_SEC = 10;
/** A clip shorter than this is widened to it (mostly earlier: the setup), so it plays on its own. */
const HIGHLIGHT_CONTEXT_SEC = 45;
/** Citations longer than this don't describe a highlight (a whole story or chapter). */
const HIGHLIGHT_CITE_MAX_SEC = 180;
/** Transcript excerpt of a highlight, characters. */
const HIGHLIGHT_TEXT = 500;
/** Comment hotspots starting this early are about the video, not a moment ("clicked for the comments 0:01"). */
const HIGHLIGHT_SKIP_START_SEC = 60;
/** Chapters that are ad reads or plugs ("Ad read: Helix Sleep", "Ads: …", "Sponsors", "Plug break-in: …"). */
const AD_TOPIC =
  /^\s*(ads?|ad reads?|ad break|sponsors?|sponsor reads?|sponsored|plugs?|plug break-in)\b/i;
/** Event buttons that log ad reads; an ad read event covers this long after it. */
const AD_EVENT = /^\s*(ads?|ad reads?|sponsors?|sponsor reads?)\s*$/i;
const AD_EVENT_SEC = 60;
/** What a sponsor read says: AD_CUES_MIN lines like these, AD_CUE_GAP_SEC apart at most, are an ad read. */
const AD_CUE =
  /\b(promo code|use code|offer code|code [a-z]+ ?\d*\b.{0,20}(off|save|checkout)|brought to you by|sponsored by|(\d+|\w+) percent off|\d+% off|free shipping|first month free|free trial|(dot )?com slash|\.com\/)/i;
const AD_CUES_MIN = 2;
const AD_CUE_GAP_SEC = 60;
const AD_CUE_BEFORE_SEC = 30;
const AD_CUE_AFTER_SEC = 5;
/** Wiki sections whose citations are best moments, to fill episodes with few comments. */
const BEST_SECTIONS = new Set([
  'iconic moments',
  'best moments',
  'best lines',
  'best of',
  'highlights by episode',
]);

defineOp({
  name: 'moments.highlights',
  description:
    'Clip candidates per episode: the moments of each session (sessionId) or of every session of a show (showId) that viewers reacted to most, best first, as clip ranges ready for compilations_create or a clip editor. Built from comment hotspots (comments_list groupBy "hotspot"): comments with a written timestamp, and — unless meaning: false — comments without one that media_embed placed on the stretch they describe by meaning; a hotspot needs at least minComments distinct comments (default 2). Left out: complaints (comments media_embed classified as complaining, e.g. "so boring", "skip this" — they point at a stretch, but not one to clip), hotspots in the first minute (comments about the video, like "clicked for the comments 0:01") and ad reads and plugs (inside chapters titled "Ad read…", "Ads…", "Sponsors…" or "Plug…", near events of an "Ad read" button, or around two or more lines that sound like a sponsor read: promo codes, "brought to you by", "% off"; a highlight running into an ad read is cut where it starts). Each highlight: startSec/endSec (seconds from the session start, starting a few seconds before the first timestamp and snapped to whole transcript lines, 20 s to 2 min; a highlight over 1 min shrinks to the wiki citation of the beat inside it, 8 to 75 s, when there is one — best-moment sections first; one under 45 s is then widened to 45 s, two thirds of it before, for the setup), score (likes plus a weight per comment), comments, byMeaning (how many of them were placed by meaning), likes, chapter (the topic it starts in), description and page (the wiki sentence citing it most closely, when the wiki has one), transcript (its lines, cut at ~500 characters) and topComments (up to 3, most liked). Overlapping hotspots are merged. When an episode has fewer than `limit` (default 10, max 50) audience highlights and wiki is not false, it is filled with the citations of the wiki\'s best-moment sections (Iconic moments, Best moments, Best lines; signals ["wiki"], score 0), in page order. A quote in description is the wiki\'s wording: take the words said from transcript. Read-only.',
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(ctx, input) {
    let showId = input.showId;
    if (input.sessionId) {
      const { session } = await requireSession(ctx, input.sessionId, 'read');
      showId = session.showId;
    } else await requireShow(ctx, showId!, 'read');
    const k = await loadKnowledge(ctx, { showId: showId! });
    const sessionIds = input.sessionId ? [input.sessionId] : k.ownSessionIds;
    if (!sessionIds.length) return { sessions: [] };
    const inSessions = sql`(${sql.join(
      sessionIds.map((id) => sql`${id}`),
      sql`, `,
    )})`;
    // Complaints ("so boring", "skip this") point at a stretch too, but not as one to clip.
    const { all } = await readHotspots(
      ctx,
      sql`c.session_id in ${inSessions} and c.reaction is distinct from 'complaint'`,
      input.meaning ? sql`` : sql`and a.source = 'timestamp'`,
    );
    const chapters = await topicMoments(ctx, k, sessionIds);
    const adEvents = (await eventMoments(ctx, k, sessionIds)).filter((e) => AD_EVENT.test(e.title));
    const out: MomentHighlights['sessions'] = [];
    for (const sessionId of [...sessionIds].sort(
      (a, b) => k.sessions.get(a)!.order - k.sessions.get(b)!.order,
    )) {
      const s = k.sessions.get(sessionId)!;
      const segs = await ctx.db
        .select({
          startSec: segments.startSec,
          endSec: segments.endSec,
          speaker: segments.speaker,
          text: segments.text,
        })
        .from(segments)
        .where(eq(segments.sessionId, sessionId))
        .orderBy(asc(segments.startSec));
      // Snap a range to whole lines: out to the lines its ends fall in, or in to the nearest
      // line when an end falls in silence.
      const snap = (from: number, to: number) => {
        const inside = segs.filter((g) => g.endSec > from && g.startSec < to);
        if (!inside.length) return { startSec: from, endSec: Math.max(to, from + 1) };
        return {
          startSec: inside[0]!.startSec,
          endSec: Math.max(...inside.map((g) => g.endSec)),
        };
      };
      // Ad reads and plugs: chapters titled so, ad read events, and stretches that sound like one.
      const ads = [
        ...chapters
          .filter((t) => t.sessionId === sessionId && t.endSec !== null && AD_TOPIC.test(t.title))
          .map((t) => ({ startSec: t.startSec, endSec: t.endSec! })),
        ...adEvents
          .filter((e) => e.sessionId === sessionId)
          .map((e) => ({ startSec: e.startSec, endSec: e.startSec + AD_EVENT_SEC })),
      ];
      // Lines that sound like a sponsor read, AD_CUES_MIN or more at most AD_CUE_GAP_SEC apart:
      // an ad read from a little before the first to a little after the last.
      const cues = segs.filter((g) => AD_CUE.test(g.text));
      for (let i = 0; i < cues.length; ) {
        let j = i;
        while (j + 1 < cues.length && cues[j + 1]!.startSec - cues[j]!.endSec <= AD_CUE_GAP_SEC)
          j++;
        if (j - i + 1 >= AD_CUES_MIN)
          ads.push({
            startSec: cues[i]!.startSec - AD_CUE_BEFORE_SEC,
            endSec: cues[j]!.endSec + AD_CUE_AFTER_SEC,
          });
        i = j + 1;
      }
      // A highlight overlapping an ad keeps the side of it where its comments start; too little
      // left, and it is dropped.
      const clear = (r: { startSec: number; endSec: number }, at: number) => {
        let { startSec, endSec } = r;
        for (const a of ads) {
          if (a.endSec <= startSec || a.startSec >= endSec) continue;
          if (at < a.startSec) endSec = a.startSec;
          else if (at >= a.endSec) startSec = a.endSec;
          else return null;
        }
        if (endSec - startSec < HIGHLIGHT_MIN_SEC / 2) return null;
        return snap(startSec, endSec);
      };
      const picks: (MomentHighlight & { ids: Set<string> })[] = [];
      for (const h of all) {
        if (h.sessionId !== sessionId || h.comments < input.minComments) continue;
        if (h.startSec < HIGHLIGHT_SKIP_START_SEC) continue;
        const from = Math.max(0, h.startSec - HIGHLIGHT_LEAD_SEC);
        const to = Math.min(Math.max(h.endSec, from + HIGHLIGHT_MIN_SEC), from + HIGHLIGHT_MAX_SEC);
        const range = clear(snap(from, to), h.startSec);
        if (!range) continue;
        const same = picks.find((p) => p.startSec < range.endSec && p.endSec > range.startSec);
        const top = h.top.map((t) => ({
          text: t.text,
          likes: t.likes,
          ...(t.byMeaning ? { byMeaning: true as const } : {}),
        }));
        if (same) {
          // Two hotspots on one moment: one highlight, with both audiences.
          same.startSec = Math.min(same.startSec, range.startSec);
          same.endSec = Math.min(
            Math.max(same.endSec, range.endSec),
            same.startSec + HIGHLIGHT_MAX_SEC,
          );
          Object.assign(same, clear(same, same.startSec) ?? {});
          same.score += h.score;
          same.comments += h.comments;
          same.byMeaning += h.byMeaning ?? 0;
          same.likes += h.likes;
          same.topComments = [...same.topComments, ...top]
            .sort((a, b) => b.likes - a.likes)
            .slice(0, 3);
          continue;
        }
        picks.push({
          ...range,
          score: h.score,
          signals: ['comments'],
          comments: h.comments,
          byMeaning: h.byMeaning ?? 0,
          likes: h.likes,
          transcript: '',
          topComments: top,
          ids: new Set(),
        });
      }
      picks.sort((a, b) => b.score - a.score || a.startSec - b.startSec);
      const chosen = picks.slice(0, input.limit);
      const own = k.citations.filter(
        (c) =>
          c.sessionId === sessionId &&
          (c.endSec ?? c.startSec) - c.startSec <= HIGHLIGHT_CITE_MAX_SEC,
      );
      if (input.wiki && chosen.length < input.limit) {
        for (const c of own) {
          if (chosen.length >= input.limit) break;
          const heading = c.source?.headings[0]?.toLowerCase().trim() ?? '';
          if (!BEST_SECTIONS.has(heading)) continue;
          const range = clear(
            snap(c.startSec, Math.max(c.endSec ?? c.startSec, c.startSec + HIGHLIGHT_MIN_SEC)),
            c.startSec,
          );
          if (!range) continue;
          if (chosen.some((p) => p.startSec < range.endSec && p.endSec > range.startSec)) continue;
          chosen.push({
            ...range,
            score: 0,
            signals: ['wiki'],
            comments: 0,
            byMeaning: 0,
            likes: 0,
            transcript: '',
            topComments: [],
            ids: new Set(),
          });
        }
      }
      const highlights: MomentHighlight[] = chosen.map(({ ids: _, ...p }) => {
        // A long highlight shrinks to the wiki's citation of the beat inside it: comments placed
        // by meaning point at a 90 s window, the wiki at the line itself. Best-moment sections
        // first, then a recap's, then the fullest.
        if (p.endSec - p.startSec > HIGHLIGHT_TIGHTEN_FROM_SEC) {
          const span = (c: Moment) => (c.endSec ?? c.startSec) - c.startSec;
          const isBest = (c: Moment) =>
            BEST_SECTIONS.has(c.source?.headings[0]?.toLowerCase().trim() ?? '');
          const beat = own
            .filter(
              (c) =>
                span(c) >= HIGHLIGHT_BEAT_MIN_SEC &&
                span(c) <= HIGHLIGHT_BEAT_MAX_SEC &&
                c.startSec >= p.startSec - HIGHLIGHT_BEAT_SLACK_SEC &&
                c.endSec! <= p.endSec + HIGHLIGHT_BEAT_SLACK_SEC,
            )
            .sort(
              (a, b) =>
                Number(isBest(b)) - Number(isBest(a)) ||
                Number(b.source?.pageKind === 'session') -
                  Number(a.source?.pageKind === 'session') ||
                span(b) - span(a) ||
                a.startSec - b.startSec,
            )[0];
          if (beat)
            Object.assign(
              p,
              snap(beat.startSec, Math.max(beat.endSec!, beat.startSec + HIGHLIGHT_MIN_SEC)),
            );
        }
        // A short clip gets its setup: widened to HIGHLIGHT_CONTEXT_SEC, two thirds of it before.
        if (p.endSec - p.startSec < HIGHLIGHT_CONTEXT_SEC) {
          const extra = HIGHLIGHT_CONTEXT_SEC - (p.endSec - p.startSec);
          const wider = clear(
            snap(Math.max(0, p.startSec - (extra * 2) / 3), p.endSec + extra / 3),
            p.startSec,
          );
          if (wider) Object.assign(p, wider);
        }
        // The citation covering most of the clip, the tighter the better; a recap's first.
        const overlap = (c: Moment) =>
          Math.min(c.endSec ?? c.startSec + 1, p.endSec) - Math.max(c.startSec, p.startSec);
        const best = own
          .filter((c) => overlap(c) > 0)
          .sort(
            (a, b) =>
              overlap(b) - overlap(a) ||
              Number(b.source?.pageKind === 'session') - Number(a.source?.pageKind === 'session') ||
              (a.endSec ?? a.startSec) - a.startSec - ((b.endSec ?? b.startSec) - b.startSec),
          )[0];
        const chapter = chapters
          .filter((t) => t.sessionId === sessionId && t.startSec <= p.startSec)
          .sort((a, b) => b.startSec - a.startSec)[0];
        const lines = segs
          .filter((g) => g.startSec < p.endSec && g.endSec > p.startSec)
          .map((g) => `${g.speaker || 'Speaker'}: ${g.text.trim()}`)
          .join('\n');
        const signals: MomentHighlight['signals'] = [...p.signals];
        if (
          best &&
          !signals.includes('wiki') &&
          BEST_SECTIONS.has(best.source?.headings[0]?.toLowerCase().trim() ?? '')
        )
          signals.push('wiki');
        return {
          ...p,
          signals,
          ...(chapter ? { chapter: chapter.title } : {}),
          ...(best ? { description: best.text, page: best.source?.pageTitle } : {}),
          transcript:
            lines.length > HIGHLIGHT_TEXT ? `${lines.slice(0, HIGHLIGHT_TEXT).trimEnd()}…` : lines,
        };
      });
      out.push({
        sessionId,
        sessionTitle: s.title,
        episode: s.episode || null,
        highlights,
      });
    }
    return { sessions: out };
  },
});

defineOp({
  name: 'moments.search',
  description:
    'Find clip-ready moments of a show (showId) — or of every show of a team you can read (teamId, from teams_list) to search across shows: time ranges in sessions, each with what happens there and the wiki pages (people, recurring bits, topics) it is about. Sources, by `kinds` (default all): "citation" — every citation on the show wiki (including its citations of other shows\' sessions of the team, which a show page may cite) and on the team\'s shared wiki (team pages citing this show\'s sessions), described by the sentence or list item that cites it (a paragraph with one citation: its text up to the end of the citation\'s sentence) and tagged with its page plus the [[pages]] linked in that list item (in a list item with more than 3 citations or a paragraph with several: its own sentence; in a paragraph with one citation: the links up to the end of the citation\'s sentence, not those in later sentences; in a table row: its own cell and the cells before it) (the richest source once a wiki exists); "topic" — chapters; "event" — logged events (no end: endSec null; "Note" events are editorial and never tagged with entities); "transcript" — transcript lines (only those matching query or naming an entity). Filter with `query` (full text, websearch syntax: words, "phrases", -exclude, or; a moment is ranked on its own words first: the page title and the headings above it also match and lift it, but a moment whose own text holds none of the words ranks far below one that says them; a citation over 10 minutes long, e.g. a summary citing a whole episode, ranks lower the longer it is, and a citing heading (its only text is the heading) ranks just under a sentence with the same words, lower still when its range is over 2 minutes; moments matching every word come first; when they are fewer than 30, moments matching at least half the words follow them, ranked by how many their own text holds, and relaxedQuery: true says such partial matches were added after the full ones — the top results may still match every word; the same for countOnly and any `limit`, so total does not change with the page size; with a query, citations of nearly the same range in one session (the same moment cited on a recap, a person page and a bit page a second apart: ranges sharing at least half of their combined span) are returned once, as the best match with the other pages in alsoCitedBy (a page that cites the moment twice, in its story and its index, also counts once) — without a query, or with `pages`, every citation is listed), `entities` (page titles, aliases or ids — a moment must be about all of them, so one that names no page gives no results and is listed in unknownEntities; for topics, events and transcript lines that means naming each entity\'s title or an alias in its text, as whole words in any case — names under 3 characters never match, except 2 capitals or a capital and a digit like "AI", which match only that exact word; wiki_lint lists untaggableNames) or both, and `sessionId`. With a query, best matches first; without, in episode order (episode numbers when every session has one, else dates) then time. Every moment has sessionId, startSec and endSec (seconds from the session start; archived sessions included) — cite them, as [label](/sessions/<sessionId>?t=<startSec>&to=<endSec>), or use them as compilation clips. `mergeGapSec` > 0 also returns `clips`: this page\'s moments merged per session where they overlap or are at most that many seconds apart (moments without an end count as `pointSec` long), at most `maxClipSec` long (default 180; a moment longer than that, like a whole-segment topic, is left out where tighter moments cover it) and at least 1 s — pass them to compilations_create as they are; `clipsOnly: true` returns just the clips. Agents get compact results by default (text trimmed to 160 characters between words, entities and page as titles, clips with a moment count), and a compact page of moments stops early when it reaches about 24000 characters (continue from nextOffset; clips are built from the moments returned, and clipsOnly pages are not cut); pass `compact: false` for full moments (context, headings, entity ids). `countOnly: true` returns just total (and the flags below) with no moments, e.g. to check how many moments each entity has in a verification pass; it works without query, entities or pages too, e.g. `{ kinds: ["topic", "event"], countOnly: true }` for the show\'s total to compare an entity\'s tag count with (transcript lines count only with a query or entities). `sessionId` with `fromSec` / `toSec` keeps the moments overlapping that stretch, and needs no query: `{ sessionId, fromSec: 1830, toSec: 1900 }` lists what the graph has at a comment hotspot. `exclude` (moment ids, e.g. a transcript line id) leaves those moments out of this search; a transcript line that names an entity wrongly (a misheard name, key-term bleed) is a transcript error — fix its text with transcript_updateSegments so it stops tagging for good. For checking pages: `pages` (titles, aliases or ids) keeps only the citations written on those pages, each one listed (citations of the same range are not merged, so total matches the pages\' citations that name a readable session) (usable without query or entities; citations only, so no other kinds; unknown page names are listed in unknownEntities), and `minDurationSec` only moments at least that long — e.g. `{ pages: ["Pig Talk"], minDurationSec: 180 }` lists that page\'s segment-wide citations, and `{ entities: ["Dana"], kinds: ["topic", "event"], countOnly: true }` counts the topics and events an entity tags. transcriptCapped: true means more transcript lines matched than one search considers (5000, best first): narrow it. Use graph_entity first to see an entity\'s aliases, related pages and the sessions it appears in. `kinds` alone (no query, entities or pages) lists every moment of those sources in episode order — e.g. `{ showId, kinds: ["citation"], mergeGapSec: 15, clipsOnly: true }` for a show\'s clips in one call (page with offset; clips are built per page of moments). To count many entities at once, use graph_entities. A quoted phrase is also matched literally against the moment\'s own text (its words in that order, any case and punctuation; not in a query with `or`), stop words included, so `"just what it is"` finds a catchphrase made of common words in citations, topics and events (for transcript lines use transcript_find); a quoted phrase that is exactly a page\'s title or alias (`"outro rant"`) also lists the citations written on that page. An unquoted query of only common words (what it is) can match nothing: the result then has a `note` saying so. Paged: total, limit (default 30, max 500), offset / nextOffset.',
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(ctx, input) {
    const k = await loadKnowledge(ctx, input);
    if (input.sessionId && !k.sessions.has(input.sessionId))
      throw notFound(`No such session in this ${k.show ? 'show' : 'team'}.`);
    const { ids: entityIds, unknown: unknownEntities } = resolveEntities(k, input.entities ?? []);
    const { ids: pageIds, unknown: unknownPages } = resolveEntities(k, input.pages ?? []);
    const unknown = [...unknownEntities, ...unknownPages];
    const empty = {
      total: 0,
      moments: [],
      nextOffset: null,
      ...(input.mergeGapSec > 0 ? { clips: [] } : {}),
      ...(unknown.length ? { unknownEntities: unknown } : {}),
    };
    // A query of stop words only ("what it is") matches nothing in full-text search: say so —
    // unless it quotes a phrase, which is then matched literally.
    // With `or`, a moment need not hold every phrase (`"golden ticket" or Lembo`): full text
    // search alone decides, and the literal check below would drop the alternatives.
    const phrases = input.query && !/\sor\s/i.test(input.query) ? quotedPhrases(input.query) : [];
    let stopWordsOnly = false;
    if (input.query) {
      const [{ nodes } = { nodes: 1 }] = await ctx.db.execute<{ nodes: number }>(
        sql`select numnode(websearch_to_tsquery('english', ${input.query}))::int as nodes`,
      );
      stopWordsOnly = Number(nodes) === 0;
      if (stopWordsOnly && !phrases.length)
        return {
          ...empty,
          note: `"${input.query}" has only common words (stop words such as "what", "it", "is") that full-text search ignores, so it matches nothing. Put an exact phrase in double quotes to match it literally, add a distinctive word, or find the phrase in transcripts with transcript_find.`,
        };
    }
    // Only excluded words ("-bert"): nothing to rank, so nothing would come back.
    if (input.query && !queryWords(splitExcluded(input.query).positive).length)
      return {
        ...empty,
        note: `"${input.query}" only excludes words: add at least one word to find.`,
      };
    // A moment must be about every entity given: with one that names no page, nothing is.
    if (unknownEntities.length) return empty;
    if (input.pages?.length && !pageIds.length) return empty;
    // Only citations are written on pages.
    const kinds = new Set(
      pageIds.length
        ? ['citation']
        : (input.kinds ?? ['citation', 'topic', 'event', 'transcript', 'passage']),
    );
    // Topics, events and lines only of the scope's own sessions (cited other-show sessions: citations only).
    const sessionIds = input.sessionId
      ? k.ownSessionIds.filter((id) => id === input.sessionId)
      : k.ownSessionIds;
    const matchNames = nameMatcher(k);
    // For free-text sources, an entity is named by its title or any alias.
    const entityNames = entityIds.flatMap((id) => {
      const p = k.pages.get(id)!;
      return [p.title, ...p.aliases].filter(taggableName);
    });

    let transcriptCapped = false;
    let pool: Moment[] = [];
    const collect = async (any: boolean): Promise<Moment[]> => {
      let found: Moment[] = [];
      // `pages` filters before ranking, so the relaxed fallback below looks at the page's own
      // moments: another page matching every word must not hide this page's half matches.
      const onPages = pageIds.length ? new Set(pageIds) : null;
      if (kinds.has('citation'))
        found.push(
          ...k.citations.filter(
            (m) =>
              (!input.sessionId || m.sessionId === input.sessionId) &&
              (!onPages || onPages.has(m.source!.pageId)),
          ),
        );
      // Independent reads: run them together.
      const [topicRows, eventRows, lines] = await Promise.all([
        kinds.has('topic') ? topicMoments(ctx, k, sessionIds) : [],
        kinds.has('event') ? eventMoments(ctx, k, sessionIds) : [],
        kinds.has('transcript')
          ? transcriptMoments(ctx, k, sessionIds, input.query, input.query ? [] : entityNames, any)
          : { moments: [], capped: false },
      ]);
      if (kinds.has('transcript')) transcriptCapped = lines.capped;
      const free: Moment[] = [...topicRows, ...eventRows, ...lines.moments];
      for (const m of free) m.entities = isNote(m) ? [] : matchNames(m.text);
      found.push(...free);
      if (entityIds.length)
        found = found.filter((m) =>
          entityIds.every((id) => m.entities.some((e) => e.pageId === id)),
        );
      // What a meaning search can credit: every moment looked at, before the words decide.
      if (!any) pool = found;
      if (!input.query) return found;
      const docs = found.map((m) => ({
        head: [m.source?.pageTitle, ...(m.source?.headings ?? []), m.kind === 'topic' && m.title]
          .filter(Boolean)
          .join(' \n '),
        body: m.kind === 'topic' ? m.text : `${m.title} \n ${m.text}`,
        label: (m.source?.headings ?? [])
          .filter((h) => queryWords(h).length <= LABEL_HEADING_WORDS)
          .join(' \n '),
      }));
      // A quoted phrase must be in the moment's own words as written (see quotedPhrases).
      const literal = docs.map((d) => {
        const text = normPhrase(d.body);
        return phrases.every((p) => text.includes(p));
      });
      // … or name the page it is written on: `"outro rant"` (an alias) lists that page's moments.
      const namesPage = found.map((m) => {
        const page = m.source && k.pages.get(m.source.pageId);
        if (!page || !phrases.length) return false;
        const names = [page.title, ...page.aliases].map(normPhrase);
        return phrases.every((p) => names.some((n) => n === p));
      });
      // Only when no moment says the phrase: where some do, those are what was asked for.
      if (literal.some(Boolean)) namesPage.fill(false);
      // Only stop words in the query: the phrases alone decide.
      const { ranks, hits, bodyHits, words } = stopWordsOnly
        ? {
            ranks: literal.map((ok, i) => (ok || namesPage[i] ? 1 : 0)),
            hits: literal.map(() => 0),
            bodyHits: literal.map(() => 1),
            words: 1,
          }
        : await rankTexts(ctx, input.query, docs, any);
      // How much of the query the moment's own words hold. The page title and headings place a
      // moment ("Age" lifts the items under it) but must not stand in for its text: a sentence
      // with none of the words would otherwise outrank the one that says them, on every page
      // whose title happens to hold a query word.
      const own = (i: number) => {
        const share = words ? bodyHits[i]! / words : 1;
        return share === 0 ? HEAD_ONLY : Math.max(OWN_FLOOR, share ** OWN_POWER);
      };
      if (phrases.length)
        for (const [i, ok] of literal.entries()) {
          // A phrase naming the page lists its citations even when none says the phrase.
          if (namesPage[i]) ranks[i] = Math.max(ranks[i]!, NAMED_PAGE_RANK);
          else if (!ok) ranks[i] = 0;
        }
      return found
        .map((m, i) => {
          const rank =
            ranks[i]! *
            KIND_WEIGHT[m.kind] *
            wideFactor(m) *
            (any ? 1 : own(i)) *
            headingFactor(k, m);
          // Partial matches rank by how many of the words they hold first, then by the weighted
          // rank: a page title holding one query word (weight A) must not lift every line of
          // that page above a line that holds four of them.
          const partial = bodyHits[i]! + HEAD_HIT * (hits[i]! - bodyHits[i]!);
          return { ...m, rank: any && rank > 0 ? partial + rank / (1 + rank) : rank };
        })
        .filter((m) => m.rank > 0);
    };
    // Same-range moments merged, then the filters that apply to merged moments.
    const refine = (found: Moment[]): Moment[] => {
      // A page check lists every citation written on the page: a story sentence and its index
      // line citing one range are two citations to check, not one moment.
      let list = pageIds.length ? found : mergeSameRange(found);
      if (pageIds.length) {
        const want = new Set(pageIds);
        list = list.filter(
          (m) =>
            (m.source && want.has(m.source.pageId)) ||
            m.alsoCitedBy?.some((p) => want.has(p.pageId)),
        );
      }
      return filters(list);
    };
    // The filters that apply to every result, whichever search found it.
    const filters = (found: Moment[]): Moment[] => {
      let list = found;
      if (input.minDurationSec !== undefined) {
        const min = input.minDurationSec;
        list = list.filter((m) => m.endSec !== null && m.endSec - m.startSec >= min);
      }
      if (input.fromSec !== undefined || input.toSec !== undefined) {
        const from = input.fromSec ?? 0;
        const to = input.toSec ?? Number.POSITIVE_INFINITY;
        list = list.filter((m) => m.startSec <= to && (m.endSec ?? m.startSec) >= from);
      }
      if (input.exclude?.length) {
        const drop = new Set(input.exclude);
        list = list.filter((m) => !drop.has(m.id));
      }
      return list;
    };
    const full = await collect(false);
    let candidates = refine(full);
    // Natural phrases rarely match on every word: when fewer moments than a page (`limit`) match
    // all of them, moments matching at least half follow, ranked below every full match (a story
    // told in other words — "American Idol" without "comparison" — must not vanish because one
    // other moment happens to use every word). Decided on the results as returned (merged and
    // filtered) and on a fixed count, not `limit` or the offset, so every page of a search, any
    // page size and countOnly agree on total.
    let partial = new Set<string>();
    if (
      input.query &&
      !stopWordsOnly &&
      candidates.length < RELAX_BELOW &&
      (await severalWords(ctx, input.query))
    ) {
      const seen = new Set(full.map((m) => m.id));
      const floor = Math.min(...full.map((m) => m.rank), Number.POSITIVE_INFINITY);
      const extra = (await collect(true)).filter((m) => !seen.has(m.id));
      const top = Math.max(...extra.map((m) => m.rank), 0);
      // Scale the half matches under the weakest full match, keeping their order.
      const scale = full.length && top > 0 ? (floor * 0.99) / top : 1;
      const all = refine([...full, ...extra.map((m) => ({ ...m, rank: m.rank * scale }))]);
      partial = new Set(extra.map((m) => m.id));
      candidates = all;
    }
    const order = (m: Moment) => k.sessions.get(m.sessionId)!.order;
    candidates.sort(
      (a, b) =>
        b.rank - a.rank ||
        order(a) - order(b) ||
        a.startSec - b.startSec ||
        a.kind.localeCompare(b.kind) ||
        a.id.localeCompare(b.id),
    );
    // Near-duplicates fold only in a search: a page check (`pages`) lists every citation of the
    // page, and without a query there is no best copy to keep.
    if (input.query && !pageIds.length) candidates = collapseNear(candidates);
    // Search by meaning (media.embed): transcript windows closest to the query score the moments
    // inside them, and bring in moments (or passages) the words missed; a moment's score is its
    // meaning score plus a bonus for the query's words it holds. Not for quoted phrases (literal
    // by design), page checks, or a query of only stop words.
    let byMeaning = false;
    if (
      input.query &&
      input.meaning &&
      embeddingsConfigured &&
      !pageIds.length &&
      !phrases.length &&
      !stopWordsOnly
    ) {
      const { positive, excluded } = splitExcluded(input.query);
      const meaning = await meaningWindows(ctx, sessionIds, positive.trim());
      if (meaning) {
        byMeaning = true;
        const banned = excluded.map((t) => normPhrase(t.replaceAll(' <-> ', ' ')));
        const keep = (m: Moment) => {
          if (!kinds.has(m.kind)) return false;
          if (m.kind === 'passage') m.entities = matchNames(m.text);
          if (!entityIds.every((id) => m.entities.some((e) => e.pageId === id))) return false;
          const text = normPhrase(`${m.title} ${m.text}`);
          return !banned.some((b) => b && text.includes(b));
        };
        const wordRank = new Map(candidates.map((m, i) => [m.id, i]));
        const extra = filters(
          (await meaningMoments(ctx, k, meaning.strong, pool, keep)).filter(
            (m) => !wordRank.has(m.id) && keep(m),
          ),
        );
        const scoreOf = meaningScorer(meaning.scored);
        // A partial words match counts by the share of the query's words its own text holds
        // (a name and two of three words are worth more than one common word).
        const partials = candidates.filter((m) => partial.has(m.id));
        const shares = await wordShares(
          ctx,
          positive,
          partials.map((m) => `${m.title} ${m.text}`),
        );
        const shareOf = new Map(partials.map((m, i) => [m.id, shares[i] ?? 0]));
        const windowOf = new Map<string, string>();
        const fused = [...candidates, ...extra].map((m) => {
          const w = wordRank.get(m.id);
          const { score: sem, window } = scoreOf(m);
          const share = shareOf.get(m.id) ?? 1;
          const words = w === undefined ? 0 : WORDS_FULL * share ** 2 + WORDS_ORDER / (1 + w);
          if (window) windowOf.set(m.id, window);
          return {
            ...m,
            rank: sem + words,
            matchedBy: (w === undefined
              ? 'meaning'
              : sem >= MEANING_FLOOR
                ? 'both'
                : 'words') as Moment['matchedBy'],
          };
        });
        const byRank = (a: Moment, b: Moment) =>
          b.rank - a.rank ||
          MEANING_KIND_ORDER[a.kind] - MEANING_KIND_ORDER[b.kind] ||
          order(a) - order(b) ||
          a.startSec - b.startSec ||
          a.id.localeCompare(b.id);
        fused.sort(byRank);
        // A window's score is shared by everything said in it: score the best moments on their
        // own text too, so a line that only sits next to the answer drops below it.
        {
          const own = fused.filter((m) => m.kind !== 'passage').slice(0, OWN_SCORED);
          const scores = await ownScores(
            meaning.vector,
            own.map((m) => (m.kind === 'citation' ? m.text : `${m.title}: ${m.text}`)),
          );
          own.forEach((m, i) => {
            const o = scores[i];
            if (o === null || o === undefined) return;
            const { score: sem } = scoreOf(m);
            m.rank += OWN_WEIGHT * (o - sem);
          });
          fused.sort(byRank);
        }
        // One window scores every moment inside it the same: keep its best moment in place and
        // move the others down a step each, so the top results are different stretches.
        const seen = new Map<string, number>();
        for (const m of fused) {
          const win = windowOf.get(m.id);
          if (!win) continue;
          const n = seen.get(win) ?? 0;
          m.rank -= MEANING_SAME_WINDOW * n;
          seen.set(win, n + 1);
        }
        fused.sort(byRank);
        candidates = collapseNear(fused);
      }
    }
    // Decided on what is returned: partial matches that folded into full ones don't count.
    const relaxed = candidates.some((m) => partial.has(m.id));
    const flags = {
      ...(relaxed ? { relaxedQuery: true } : {}),
      ...(byMeaning ? { byMeaning: true } : {}),
      ...(transcriptCapped ? { transcriptCapped: true } : {}),
      ...(unknown.length ? { unknownEntities: unknown } : {}),
    };
    if (input.countOnly)
      return { total: candidates.length, moments: [], nextOffset: null, ...flags };
    let page = candidates.slice(input.offset, input.offset + input.limit);
    // Agents' pages stop at COMPACT_MAX_CHARS of moments; clips are built from what is returned.
    const compactPage =
      input.compact && !input.clipsOnly ? fitCompact(page.map(compactMoment)) : undefined;
    if (compactPage) page = page.slice(0, compactPage.length);
    const next = input.offset + page.length;
    const clips =
      input.mergeGapSec > 0
        ? mergeClips(page, input.mergeGapSec, input.pointSec, input.maxClipSec)
        : undefined;
    const moments = input.clipsOnly && clips ? [] : page;
    const nextOffset = next < candidates.length ? next : null;
    if (input.compact)
      return {
        total: candidates.length,
        moments: compactPage ?? moments.map(compactMoment),
        nextOffset,
        ...(clips
          ? {
              clips: clips.map(({ momentIds, entities: _, ...c }) => ({
                ...c,
                moments: momentIds.length,
              })),
            }
          : {}),
        ...flags,
      };
    return {
      total: candidates.length,
      moments,
      nextOffset,
      ...(clips ? { clips } : {}),
      ...flags,
    };
  },
});

defineOp({
  name: 'graph.entity',
  description:
    "One wiki page seen as a knowledge-graph entity, in a show graph (showId: the show's wiki plus the team's shared wiki, a show page winning a name both use) or the team graph (teamId: every show of the team you can read; moments from all of them, a team page winning a shared name) — (a person, recurring bit, topic, session recap or question): its kind, aliases and summary, how many moments are about it, the sessions it appears in (episode order, with a count and its first moment each), and related pages — pages it links to, pages linking to it, and pages co-cited with it in the same wiki blocks — strongest first. `entity` is a page title, alias or page id; showId / teamId on the result say which wiki holds the page. For a person or bit of the team wiki, the team graph lists every show's sessions they appear in. Use it to orient before moments_search (which takes the same entity names), e.g. \"who is X, where do they appear, who do they come up with\". Moments come from wiki citations, so an entity with no citing pages has momentCount 0.",
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(ctx, input): Promise<GraphEntity> {
    const k = await loadKnowledge(ctx, input);
    const {
      ids: [pageId],
    } = resolveEntities(k, [input.entity]);
    if (!pageId)
      throw notFound(
        `No wiki page titled or aliased "${input.entity}" in this ${k.show ? 'show or its team wiki' : 'team'}.`,
      );
    const page = k.pages.get(pageId)!;
    const about = mergeSameRange(
      k.citations.filter((m) => m.entities.some((e) => e.pageId === pageId)),
    );

    const perSession = new Map<string, Moment[]>();
    for (const m of about) {
      const list = perSession.get(m.sessionId);
      if (list) list.push(m);
      else perSession.set(m.sessionId, [m]);
    }
    const sessionList = [...perSession.entries()]
      .map(([sid, list]) => {
        const s = k.sessions.get(sid)!;
        const first = [...list].sort((a, b) => a.startSec - b.startSec)[0]!;
        return {
          sessionId: sid,
          sessionTitle: s.title,
          sessionDate: s.date,
          moments: list.length,
          first: { startSec: first.startSec, endSec: first.endSec, text: first.text },
          order: s.order,
        };
      })
      .sort((a, b) => a.order - b.order)
      .map(({ order: _, ...rest }) => rest);

    const related = new Map<
      string,
      { weight: number; via: Set<'links' | 'linkedFrom' | 'coCited'> }
    >();
    const bump = (id: string, w: number, via: 'links' | 'linkedFrom' | 'coCited') => {
      if (id === pageId) return;
      const r = related.get(id) ?? { weight: 0, via: new Set() };
      r.weight += w;
      r.via.add(via);
      related.set(id, r);
    };
    const linksOf = (p: PageInfo) =>
      new Set(
        wikiSections(p.bodyMd, p.sessionId)
          .flatMap((s) => s.links)
          .map((t) => k.resolve(p, t))
          .filter((id): id is string => Boolean(id)),
      );
    for (const id of linksOf(page)) bump(id, 3, 'links');
    for (const other of k.pages.values())
      if (other.id !== pageId && linksOf(other).has(pageId)) bump(other.id, 2, 'linkedFrom');
    for (const m of about) for (const e of m.entities) bump(e.pageId, 1, 'coCited');

    return {
      pageId,
      showId: page.showId,
      teamId: page.showId ? null : k.team.id,
      title: page.title,
      kind: page.kind,
      aliases: page.aliases,
      summary: firstParagraph(page.bodyMd),
      sessionId: page.sessionId,
      momentCount: about.length,
      sessions: sessionList,
      related: [...related.entries()]
        .map(([id, r]) => ({ ...entityOf(k.pages.get(id)!), weight: r.weight, via: [...r.via] }))
        .sort((a, b) => b.weight - a.weight || a.title.localeCompare(b.title))
        .slice(0, input.relatedLimit),
    };
  },
});

/** A name matching at least this share of a graph's topics and events (and this many) is broad. */
const BROAD_NAME_SHARE = 0.2;
const BROAD_NAME_MIN = 10;

defineOp({
  name: 'graph.entities',
  description:
    "Counts for many knowledge-graph entities in one call (a verification pass needs no graph_entity / moments_search countOnly call per entity): in a show graph (showId) or the team graph (teamId), as in graph_entity. `entities` are page titles, aliases or page ids (up to 200); without it, every person, bit and topic page of the graph. Per entity, in the order asked (else by title): pageId, title, kind, moments (citation moments about it, the momentCount of graph_entity; citations of the same range count once, so it is not a page's citationCount), topics and events (chapters and logged events whose text names its title or an alias as whole words — names under 3 characters never match, see wiki_lint untaggableNames; \"Note\" events never count), and sessions: [{ sessionId, moments, topics, events }] for each session with any, in episode order (titles are in sessions_list). An entity with moments 0 has no citing page yet; one cited but with topics 0 and events 0 is never named in chapters or the log. broadNames (only when there are some): the entity's names — title or alias (alias: true) — that each match 20% or more of the graph's topics and events (and at least 10): a generic alias (a word every episode says, a crew role, the show's name on a person) files most chapters and the log under this page — remove it with wiki_patch {pageId, aliases}; a host's own name can rightly be that common, so a title is usually fine. unknownEntities lists names matching no page. Paged: total, limit (default 100, max 200), offset / nextOffset. Read-only. Use graph_entity for one entity in depth (related pages, first moments).",
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(ctx, input): Promise<GraphEntityCounts> {
    const k = await loadKnowledge(ctx, input);
    const { ids, unknown } = input.entities
      ? resolveEntities(k, input.entities)
      : {
          ids: [...k.pages.values()]
            .filter((p) => p.kind === 'person' || p.kind === 'bit' || p.kind === 'topic')
            .sort((a, b) => a.title.localeCompare(b.title))
            .map((p) => p.id),
          unknown: [],
        };
    const total = ids.length;
    const pageIds = ids.slice(input.offset, input.offset + input.limit);
    type Row = { moments: number; topics: number; events: number };
    const counts = new Map<string, Map<string, Row>>(pageIds.map((id) => [id, new Map()]));
    const add = (pageId: string, sessionId: string, key: keyof Row) => {
      const per = counts.get(pageId);
      if (!per) return;
      const row = per.get(sessionId) ?? { moments: 0, topics: 0, events: 0 };
      row[key]++;
      per.set(sessionId, row);
    };
    // Citation moments as graph_entity counts them: one per cited range.
    for (const id of pageIds)
      for (const m of mergeSameRange(
        k.citations.filter((c) => c.entities.some((e) => e.pageId === id)),
      ))
        add(id, m.sessionId, 'moments');
    const hits = nameHits(k);
    const [topicRows, eventRows] = await Promise.all([
      topicMoments(ctx, k, k.ownSessionIds),
      eventMoments(ctx, k, k.ownSessionIds),
    ]);
    // Per page asked, how many topics and events each of its names matched.
    const byName = new Map<string, Map<string, number>>(pageIds.map((id) => [id, new Map()]));
    const tag = (text: string, sessionId: string, key: 'topics' | 'events') => {
      for (const [id, names] of hits(text)) {
        add(id, sessionId, key);
        const per = byName.get(id);
        if (per) for (const n of names) per.set(n, (per.get(n) ?? 0) + 1);
      }
    };
    for (const m of topicRows) tag(m.text, m.sessionId, 'topics');
    const tagged = eventRows.filter((m) => !isNote(m));
    for (const m of tagged) tag(m.text, m.sessionId, 'events');
    const texts = topicRows.length + tagged.length;
    const broad = (id: string) =>
      [...byName.get(id)!.entries()]
        .filter(([, n]) => n >= BROAD_NAME_MIN && n / texts >= BROAD_NAME_SHARE)
        .sort((a, b) => b[1] - a[1])
        .map(([name, matches]) => ({
          name,
          alias: normTitle(name) !== normTitle(k.pages.get(id)!.title),
          matches,
          share: Math.round((matches / texts) * 100) / 100,
        }));
    const order = (sid: string) => k.sessions.get(sid)?.order ?? 0;
    return {
      total,
      nextOffset: input.offset + pageIds.length < total ? input.offset + pageIds.length : null,
      entities: pageIds.map((id) => {
        const p = k.pages.get(id)!;
        const per = [...counts.get(id)!.entries()].sort((a, b) => order(a[0]) - order(b[0]));
        const sum = (key: keyof Row) => per.reduce((n, [, r]) => n + r[key], 0);
        const wide = broad(id);
        return {
          pageId: id,
          title: p.title,
          kind: p.kind,
          moments: sum('moments'),
          topics: sum('topics'),
          events: sum('events'),
          sessions: per.map(([sessionId, r]) => ({ sessionId, ...r })),
          ...(wide.length ? { broadNames: wide } : {}),
        };
      }),
      ...(unknown.length ? { unknownEntities: unknown } : {}),
    };
  },
});

// ── export ──────────────────────────────────────────────────

const NODE_LABEL: Record<WikiKind, string> = {
  person: 'Person',
  topic: 'Topic',
  bit: 'Bit',
  session: 'Recap',
  question: 'Question',
  hub: 'Hub',
};

/** Property-graph rows: nodes, edges, moments (citations, topics, events) and wiki chunks. */
async function graphRows(ctx: Ctx, k: Knowledge) {
  const show = k.show!;
  const nodes: Record<string, unknown>[] = [
    { type: 'node', id: show.id, label: 'Show', name: show.name, code: show.code },
  ];
  for (const s of [...k.sessions.values()].sort((a, b) => a.order - b.order))
    nodes.push({
      type: 'node',
      id: s.id,
      label: 'Episode',
      name: s.title,
      episode: s.episode || null,
      date: s.date,
      order: s.order + 1,
      ...(s.showId !== show.id ? { showId: s.showId } : {}),
    });
  for (const p of k.pages.values())
    nodes.push({
      type: 'node',
      id: p.id,
      label: NODE_LABEL[p.kind],
      name: p.title,
      /** "team": a page of the team's shared wiki, which the show's pages link. */
      wiki: p.showId ? 'show' : 'team',
      aliases: p.aliases,
      summary: firstParagraph(p.bodyMd),
      sessionId: p.sessionId,
      revision: p.revision,
      updatedAt: p.updatedAt,
    });

  const edges: Record<string, unknown>[] = [];
  for (const id of k.ownSessionIds)
    edges.push({ type: 'edge', label: 'PART_OF', from: id, to: show.id });
  for (const p of k.pages.values()) {
    if (p.sessionId && k.sessions.has(p.sessionId))
      edges.push({ type: 'edge', label: 'RECAP_OF', from: p.id, to: p.sessionId });
    const targets = new Set(
      wikiSections(p.bodyMd, p.sessionId)
        .flatMap((s) => s.links)
        .map((t) => k.resolve(p, t))
        .filter((id): id is string => Boolean(id) && id !== p.id),
    );
    for (const to of targets) edges.push({ type: 'edge', label: 'LINKS_TO', from: p.id, to });
  }
  const appears = new Map<string, number>();
  for (const m of k.citations)
    for (const e of m.entities) {
      if (k.pages.get(e.pageId)?.kind === 'session') continue;
      const key = `${e.pageId}\u0000${m.sessionId}`;
      appears.set(key, (appears.get(key) ?? 0) + 1);
    }
  for (const [key, moments] of appears) {
    const [from, to] = key.split('\u0000');
    edges.push({ type: 'edge', label: 'APPEARS_IN', from, to, moments });
  }

  const sessionIds = k.ownSessionIds;
  const matchNames = nameMatcher(k);
  const [topicRows, eventRows] = await Promise.all([
    topicMoments(ctx, k, sessionIds),
    eventMoments(ctx, k, sessionIds),
  ]);
  const free = [...topicRows, ...eventRows];
  for (const m of free) m.entities = isNote(m) ? [] : matchNames(m.text);
  const order = (m: Moment) => k.sessions.get(m.sessionId)!.order;
  const moments = [...k.citations, ...free]
    .sort((a, b) => order(a) - order(b) || a.startSec - b.startSec || a.id.localeCompare(b.id))
    .map(({ rank: _, ...m }) => ({ type: 'moment', ...m }));

  const chunks: Record<string, unknown>[] = [];
  for (const p of k.pages.values())
    for (const s of wikiSections(p.bodyMd, p.sessionId)) {
      const path = [p.showId ? show.name : k.team.name, p.title, ...s.headings];
      chunks.push({
        type: 'chunk',
        id: `${p.id}#s${s.ord}`,
        pageId: p.id,
        pageTitle: p.title,
        pageKind: p.kind,
        headings: s.headings,
        /** Prefix for embedding so the chunk says what it is about on its own. */
        context: path.join(' › '),
        text: s.text,
        markdown: s.markdown,
        citations: s.citations
          .filter((c) => k.sessions.has(c.sessionId))
          .map((c) => ({
            sessionId: c.sessionId,
            sessionTitle: k.sessions.get(c.sessionId)!.title,
            startSec: c.startSec,
            endSec: c.endSec ?? null,
            label: c.label,
          })),
        entities: [
          ...new Set(s.links.map((t) => k.resolve(p, t)).filter((id): id is string => Boolean(id))),
        ].map((id) => entityOf(k.pages.get(id)!)),
      });
    }
  return { nodes, edges, moments, chunks };
}

const AL = 'https://autologger.app/ns#';

/** One schema.org JSON-LD document; `al:` terms cover what schema.org has no word for. */
function jsonLd(k: Knowledge, rows: Awaited<ReturnType<typeof graphRows>>) {
  const show = k.show!;
  // Instances are IRIs on this server (relative to @base); `al:` is only for vocabulary terms.
  const iri = (id: string) =>
    id.startsWith('ses_')
      ? `sessions/${id}`
      : id.startsWith('wiki_')
        ? `wiki/${id}`
        : `shows/${encodeURIComponent(id)}`;
  const ref = (id: string) => ({ '@id': iri(id) });
  const graph: Record<string, unknown>[] = [
    {
      '@id': iri(show.id),
      '@type': 'PodcastSeries',
      name: show.name,
      'al:code': show.code,
    },
  ];
  for (const s of [...k.sessions.values()].sort((a, b) => a.order - b.order))
    graph.push({
      '@id': iri(s.id),
      '@type': 'PodcastEpisode',
      name: s.title,
      ...(s.episode ? { episodeNumber: s.episode } : {}),
      ...(s.episodeDate ? { datePublished: s.episodeDate } : {}),
      position: s.order + 1,
      // Another show's episode cited by this show's pages: its series isn't in this document.
      ...(s.showId === show.id ? { partOfSeries: ref(show.id) } : {}),
    });
  const type: Record<WikiKind, string | string[]> = {
    person: 'Person',
    topic: ['DefinedTerm', 'al:Topic'],
    bit: ['CreativeWork', 'al:Bit'],
    session: ['Article', 'al:Recap'],
    question: 'Question',
    hub: ['WebPage', 'al:Hub'],
  };
  const linksFrom = new Map<string, string[]>();
  for (const e of rows.edges)
    if (e.label === 'LINKS_TO')
      linksFrom.set(e.from as string, [...(linksFrom.get(e.from as string) ?? []), e.to as string]);
  for (const p of k.pages.values())
    graph.push({
      '@id': iri(p.id),
      '@type': type[p.kind],
      name: p.title,
      ...(p.aliases.length ? { alternateName: p.aliases } : {}),
      description: firstParagraph(p.bodyMd),
      dateModified: p.updatedAt,
      ...(p.sessionId ? { about: ref(p.sessionId) } : {}),
      ...(linksFrom.get(p.id)?.length ? { mentions: linksFrom.get(p.id)!.map(ref) } : {}),
      ...(p.showId ? { isPartOf: ref(show.id) } : {}),
    });
  for (const m of rows.moments)
    graph.push({
      '@id': `moments/${encodeURIComponent(m.id)}`,
      '@type': [
        'Clip',
        `al:${m.kind === 'citation' ? 'Citation' : m.kind === 'topic' ? 'Chapter' : 'LoggedEvent'}`,
      ],
      name: m.title,
      description: m.text,
      isPartOf: ref(m.sessionId),
      startOffset: m.startSec,
      ...(m.endSec !== null ? { endOffset: m.endSec } : {}),
      ...(m.entities.length ? { about: m.entities.map((e) => ref(e.pageId)) } : {}),
      ...(m.source ? { 'al:citedBy': ref(m.source.pageId), 'al:section': m.source.headings } : {}),
    });
  return {
    '@context': [
      'https://schema.org/',
      {
        '@base': `${env.publicUrl}/`,
        al: AL,
        startOffset: { '@type': 'xsd:decimal' },
        endOffset: { '@type': 'xsd:decimal' },
      },
    ],
    '@graph': graph,
  };
}

defineOp({
  name: 'graph.export',
  description:
    'Export a show\'s knowledge graph, built live from its sessions, wiki pages (the show\'s and the team wiki\'s; nodes carry wiki "show" or "team") ([[links]], aliases, citations), topics and events. format "jsonl" (default) returns property-graph rows, paged with limit/offset: `section` "nodes" (show, episodes — plus other shows\' episodes the show\'s pages cite, with their showId and no PART_OF edge — wiki pages with summaries), "edges" (PART_OF, RECAP_OF, LINKS_TO, APPEARS_IN with a moment count), "moments" (citations, topics and events as clip ranges tagged with entities — what moments_search searches) or "chunks" (each wiki section with its heading path, plain text, citations and entities: ready for a vector index), or "all" (in that order). format "jsonld" returns one schema.org JSON-LD document (PodcastSeries, PodcastEpisode, Person, Clip with startOffset/endOffset and about) — large: prefer the file download GET /api/shows/<showId>/export/graph.jsonld (also graph.jsonl, moments.jsonl, chunks.jsonl) with the same bearer token. To query rather than copy the graph, use moments_search and graph_entity — a "moments" export of a whole show is hundreds of KB; to check one page\'s citations or an entity\'s tags, use moments_search pages / minDurationSec / countOnly instead.',
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(ctx, input) {
    const k = await loadKnowledge(ctx, { showId: input.showId });
    const rows = await graphRows(ctx, k);
    if (input.format === 'jsonld') return { format: 'jsonld' as const, document: jsonLd(k, rows) };
    const all =
      input.section === 'all'
        ? [...rows.nodes, ...rows.edges, ...rows.moments, ...rows.chunks]
        : rows[input.section];
    const page = all.slice(input.offset, input.offset + input.limit);
    const next = input.offset + page.length;
    return {
      format: 'jsonl' as const,
      section: input.section,
      total: all.length,
      nextOffset: next < all.length ? next : null,
      rows: page,
    };
  },
});
