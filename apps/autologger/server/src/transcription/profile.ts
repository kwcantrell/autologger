// The team profile AutoLogger sends to the stt service (PUT /v1/profiles/{teamId}) and the
// per-job session terms. AutoLogger owns this data; the service only caches it. The recipe and
// weights follow apps/stt/docs/profiles.md (measured on the YMH import base), plus sponsors and
// their spoken URLs from ad reads, which the listen-check showed every transcriber missing
// (hims.com/yannis, shopify.com/trippin, expressvpn.com/cave).

import { mergeTerms, profileHash, profileSpeakers } from '@nrvo/transcripts';
import type { SttProfile } from '@nrvo/transcripts/contract';
import { eq, sql } from 'drizzle-orm';
import { type DbOrTx as Db, schema } from '../db/client.ts';
import { deleteSttProfile, putSttProfile } from '../media/stt.ts';

type Term = SttProfile['vocabulary'][number];

// Shared with other variants (packages/transcripts/src/sttProfile.ts).
export { mergeTerms, profileHash } from '@nrvo/transcripts';

const MAX_TERM = 50;
/** Correction pairs looked at per profile build, kept or rejected (bounds the ordinary check). */
const MAX_CORRECTION_CANDIDATES = 1000;
/** Latest sessions whose turns are scanned for spoken web addresses (no index for the regex). */
const URL_SCAN_SESSIONS = 300;
/** Distinct words (and doubtful terms) checked against the team's speech per build, one indexed
 * lookup each; a big team's guessed terms have a few thousand. Words past the cap count as not
 * ordinary; doubtful terms past it are left out. */
const MAX_CHECKED_WORDS = 10_000;
/** Each profile query gives up after this long (the job then retries). */
const PROFILE_STATEMENT_TIMEOUT = '30s';
/** A built profile is reused this long per team, so a batch of jobs builds it once. */
const PROFILE_CACHE_MS = 5 * 60_000;
/** Labels that are roles, not names ("Speaker 3", "Crew"). */
const ROLE_LABEL =
  /^(speaker\s*\d*|unknown|crew|clip|music|producer|host|guest|audience|caller|announcer|narrator|video|ad|sponsor)$/i;
/**
 * Event categories that mark ad reads ("Ad", "Ad Read", "Sponsor", "Promo", "Plug"), as a
 * Postgres regex (`~*`, \m and \M are word boundaries), filtered in SQL before the limit.
 */
const AD_CATEGORY_RE =
  '\\m(ads?|sponsors?|sponsored|sponsorship|promos?|ad[[:space:]-]?reads?|plugs?)\\M';
/** Domains as they appear in ad reads, optionally with a path ("hims.com/yannis"). */
const URL_RE =
  /\b((?:[a-z0-9][a-z0-9-]{0,62}\.)+(?:com|net|org|co|io|tv|app|ly|fm|me|us|shop|store|ai))(\/[a-z0-9][a-z0-9_-]{0,40})?\b/gi;
/** A capitalized word or run of them ("Michael Rapino", "M. Night Shyamalan", "LeeAnn"). */
const PROPER_RUN = /\b([A-Z][\p{L}'’.-]*[\p{L}](?:\s+[A-Z][\p{L}'’.-]*[\p{L}]){0,3})/gu;

/** Words too common to be names even when capitalized, or to be a correction's `heard`. */
const COMMON = new Set(
  (
    'a an and are as at be but by for from had has have he her his i if in is it its me my no not of ' +
    'on or our she so that the their them then there they this to up us was we were what when where ' +
    'which who will with you your yes yeah okay ok oh well like just right now one two three all can ' +
    'do does did get got go going know think thing things good great really very more much people man ' +
    'guy guys dude god jesus mom dad monday tuesday wednesday thursday friday saturday sunday january ' +
    'february march april may june july august september october november december english american ' +
    'and but because also how why who whatever anyway honestly look listen dude bro hey hi hello thank ' +
    'thanks sorry please wow damn shit fuck fucking holy mister mr mrs ms dr doctor sir ' +
    "i'm i'll i've i'd you're you've we're they're"
  ).split(/\s+/),
);

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Candidate corrections from transcript edits: the same short fix (≤ 3 words each side, `meant`
 * a name, number or address) made at least twice. Most frequent first, then by text, so a cap
 * keeps the same subset whatever order the edits came in. `limit` counts every pair it looked
 * at, kept or not, so a team with a huge edit history costs bounded work.
 */
export function correctionCandidates(
  edits: { from_text: string; to_text: string }[],
  limit = 2000,
): { heard: string; meant: string; n: number }[] {
  const pairs = new Map<string, { heard: string; meant: string; n: number }>();
  for (const e of edits) {
    const heard = e.from_text.trim();
    const meant = e.to_text.trim();
    if (!heard || !meant || heard.toLowerCase() === meant.toLowerCase()) continue;
    if (heard.split(/\s+/).length > 3 || meant.split(/\s+/).length > 3) continue;
    if (!/[A-Z0-9./]/.test(meant)) continue; // a name, number or address, not a reworded phrase
    const k = `${heard.toLowerCase()}\u0000${meant}`;
    const p = pairs.get(k);
    if (p) {
      p.n++;
      if (heard < p.heard) p.heard = heard;
    } else pairs.set(k, { heard, meant, n: 1 });
  }
  return [...pairs.values()]
    .filter((p) => p.n >= 2)
    .sort(
      (a, b) =>
        b.n - a.n ||
        byText(a.heard.toLowerCase(), b.heard.toLowerCase()) ||
        byText(a.meant, b.meant) ||
        byText(a.heard, b.heard),
    )
    .slice(0, limit);
}

/** Capitalized spans of an episode title, minus the show's own name and filler words. */
export function titleSpans(title: string, showName = ''): string[] {
  const show = new Set(
    showName
      .toLowerCase()
      .split(/\W+/)
      .filter((w) => w.length > 2),
  );
  const out: string[] = [];
  for (const m of title.matchAll(PROPER_RUN)) {
    const words = m[1]!.split(/\s+/).filter((w) => !COMMON.has(w.toLowerCase().replace(/\W/g, '')));
    const span = words.filter((w) => !show.has(w.toLowerCase().replace(/\W/g, ''))).join(' ');
    if (span.replace(/\W/g, '').length >= 3) out.push(span);
  }
  return [...new Set(out)];
}

/** Proper-noun runs seen at least `min` times, not sentence-initial-only, not common words. */
export function properNouns(texts: string[], min: number): string[] {
  const counts = new Map<string, { term: string; n: number }>();
  for (const text of texts) {
    for (const m of text.matchAll(PROPER_RUN)) {
      const start = m.index ?? 0;
      const before = text.slice(Math.max(0, start - 2), start);
      // Sentence-initial words are capitalized anyway: count them only as part of a longer run.
      const run = m[1]!;
      const single = !/\s/.test(run);
      if (single && (start === 0 || /[.!?]\s*$/.test(before))) continue;
      const words = run.split(/\s+/);
      if (words.every((w) => COMMON.has(w.toLowerCase().replace(/[^\p{L}]/gu, '')))) continue;
      if (single && run.replace(/[^\p{L}]/gu, '').length < 3) continue;
      const k = run.toLowerCase();
      const c = counts.get(k);
      if (c) c.n++;
      else counts.set(k, { term: run, n: 1 });
    }
  }
  return [...counts.values()].filter((c) => c.n >= min).map((c) => c.term);
}

/** Web addresses in text, lower-cased ("Hims.com/Yannis" → "hims.com/yannis"). */
export function urlsIn(text: string): string[] {
  return [...text.matchAll(URL_RE)].map((m) => (m[1]! + (m[2] ?? '')).toLowerCase());
}

/** How an ad read says a URL: "hims.com/yannis" → "hims dot com slash yannis". */
export function spokenUrl(url: string): string {
  return url.replace(/\./g, ' dot ').replace(/\//g, ' slash ').replace(/\s+/g, ' ').trim();
}

/** A URL as vocabulary terms: the URL (with its spoken form) and the brand ("Hims"). */
export function urlTerms(url: string, weight: number): Term[] {
  const brand = url.split('.')[0]!;
  const out: Term[] = [{ term: url, weight, soundsLike: [spokenUrl(url)] }];
  if (brand.length >= 3 && !COMMON.has(brand))
    out.push({ term: brand[0]!.toUpperCase() + brand.slice(1), weight });
  return out;
}

export function isRoleLabel(label: string): boolean {
  return ROLE_LABEL.test(label.trim());
}

/** "Guest: Sam Tripoli" → "Sam Tripoli"; role labels → null. */
export function speakerName(label: string): string | null {
  const name = label.replace(/^\s*(guest|host|co-?host|producer)\s*:\s*/i, '').trim();
  if (!name || isRoleLabel(name) || name.replace(/\W/g, '').length < 2) return null;
  return name.replace(/\s*\(.*\)\s*$/, '');
}

const rowsOf = <T>(r: unknown): T[] =>
  (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];

/**
 * The team's profile from AutoLogger data (apps/stt/docs/profiles.md, plus sponsors).
 * Bounded queries (limits, a statement timeout); built at most every few minutes per team (see
 * `cachedTeamProfile`), and resent only when it changed.
 */
export async function buildTeamProfile(db: Db, teamId: string): Promise<SttProfile> {
  const terms: Term[] = [];

  // Weight 3: show key terms (session terms go with each job).
  const shows = rowsOf<{ name: string; key_terms: string[] }>(
    await db.execute(sql`select name, key_terms from shows where team_id = ${teamId} order by id`),
  );
  for (const s of shows) for (const t of s.key_terms ?? []) terms.push({ term: t, weight: 3 });

  // Weight 2: wiki people (team and show layers) and their aliases.
  const people = rowsOf<{ title: string; aliases: string[] }>(
    await db.execute(sql`
      select p.title, p.aliases from knowledge.wiki_pages p
      left join shows s on s.id = p.show_id
      where p.deleted_at is null and p.kind = 'person' and (p.team_id = ${teamId} or s.team_id = ${teamId})
      order by p.title, p.id
      limit 2000`),
  );
  for (const p of people) {
    const name = p.title.replace(/\s*\(.*\)\s*$/, '');
    terms.push({ term: name, weight: 2 });
    for (const a of p.aliases ?? []) terms.push({ term: a, weight: 2 });
  }

  // Weight 2: team speakers and named speaker labels in the team's transcripts.
  const labels = rowsOf<{ label: string }>(
    await db.execute(sql`
      select name as label from transcripts.speakers where team_id = ${teamId}
      union
      select distinct t.speaker as label from transcripts.transcript_turns t
      join sessions se on se.id = t.session_id join shows s on s.id = se.show_id
      where s.team_id = ${teamId} and t.speaker <> ''
      order by label
      limit 2000`),
  );
  for (const l of labels) {
    const n = speakerName(l.label);
    if (n) terms.push({ term: n, weight: 2 });
  }

  // Guessed names (proper nouns in corrections, ad reads, chapter titles, wiki bits/topics) are
  // checked against the team's own speech before they go in: see `ordinaryWords` below. `loose`
  // marks the weakest sources (chapter titles, wiki bits and topics), title-cased throughout.
  const guessed: (Term & { loose?: boolean })[] = [];

  // Weight 2: what agents and people corrected: proper nouns and web addresses in edits.
  const edits = rowsOf<{ from_text: string; to_text: string }>(
    await db.execute(sql`
      select e.from_text, e.to_text from transcripts.transcript_edits e
      join sessions se on se.id = e.session_id join shows s on s.id = se.show_id
      where s.team_id = ${teamId} and e.kind = 'text' and e.to_text is not null
      order by e.seq desc, e.id limit 20000`),
  );
  for (const n of properNouns(
    edits.map((e) => e.to_text),
    2,
  ))
    guessed.push({ term: n, weight: 2 });

  // Weight 2: sponsors. Web addresses said in the team's transcripts (corrected or not) at least
  // twice, and anything logged on ad-read events: their messages' URLs and names. The regex has
  // no index, so the scan covers the team's latest URL_SCAN_SESSIONS sessions only (through the
  // turns' session index); sponsors read on air recur, so recent episodes find them.
  const urlCounts = new Map<string, number>();
  const urlRows = rowsOf<{ text: string }>(
    await db.execute(sql`
      select t.text from transcripts.transcript_turns t
      where t.session_id in (
          select se.id from sessions se join shows s on s.id = se.show_id
          where s.team_id = ${teamId}
          order by se.created_at desc, se.id limit ${URL_SCAN_SESSIONS})
        and t.text ~* '[a-z0-9-]+\\.(com|net|org|co|io|tv|app|ly|fm|me|us|shop|store|ai)\\M'
      order by t.session_id, t.start_sec limit 5000`),
  );
  for (const r of [...urlRows.map((x) => x.text), ...edits.map((e) => e.to_text)])
    for (const u of urlsIn(r)) urlCounts.set(u, (urlCounts.get(u) ?? 0) + 1);
  for (const [u, n] of urlCounts) if (n >= 2) terms.push(...urlTerms(u, 2));
  const ads = rowsOf<{ message: string; value: string | null }>(
    await db.execute(sql`
      select e.message, e.value from events e
      join sessions se on se.id = e.session_id join shows s on s.id = se.show_id
      where s.team_id = ${teamId} and e.category ~* ${AD_CATEGORY_RE}
      order by e.created_at desc, e.id limit 5000`),
  );
  for (const e of ads) {
    const text = `${e.message} ${e.value ?? ''}`;
    for (const u of urlsIn(text)) terms.push(...urlTerms(u, 2));
    for (const n of properNouns([` ${text}`], 1)) guessed.push({ term: n, weight: 2 });
  }

  // Weight 1: wiki bits and topics of ≤ 3 words, and proper nouns in chapter titles.
  const bits = rowsOf<{ title: string; aliases: string[] }>(
    await db.execute(sql`
      select p.title, p.aliases from knowledge.wiki_pages p
      left join shows s on s.id = p.show_id
      where p.deleted_at is null and p.kind in ('bit', 'topic')
        and (p.team_id = ${teamId} or s.team_id = ${teamId})
      order by p.title, p.id
      limit 2000`),
  );
  for (const b of bits)
    for (const t of [b.title, ...(b.aliases ?? [])])
      if (t.split(/\s+/).length <= 3) guessed.push({ term: t, weight: 1, loose: true });
  const chapters = rowsOf<{ title: string }>(
    await db.execute(sql`
      select tp.title from topics tp
      join sessions se on se.id = tp.session_id join shows s on s.id = se.show_id
      where s.team_id = ${teamId}
      order by tp.id limit 5000`),
  );
  for (const n of properNouns(
    chapters.map((c) => ` ${c.title}`),
    1,
  ))
    guessed.push({ term: n, weight: 1, loose: true });

  // A guessed term must look like a name to the team's own transcripts. One whose every word the
  // team says in lower case ("News", "Move", "Good News": title-case chapter titles and ad-read
  // notes), or a single plain word from a title-cased source the team rarely says ("Holidays",
  // "Coughing", "Nail-clipper"), would otherwise be boosted, and stt's name snapping would
  // capitalize it in every transcript. Such a term goes in only when written like a name (a
  // capital after a lower-case letter: "YouTube") or when the transcripts capitalize it
  // mid-sentence at least as often as they write it in lower case ("at the Comedy Store", "flew
  // to Zurich"; a possessive by its name). An acronym ("NASA") is doubtful only if its letters are
  // said as a word. On the dev teams this kept names said once or twice (Putin, Zurich) and
  // multi-word names of ordinary words (Key West, Mint Mobile) and dropped the ordinary words.
  const ordinary = await ordinaryWords(
    db,
    teamId,
    guessed.flatMap((t) => wordsOf(t.term)),
  );
  const nameLike = guessed.filter((t) => {
    const ws = wordsOf(t.term);
    return !(ws.length && ws.every((w) => COMMON.has(w)));
  });
  const doubtful = (t: { term: string; loose?: boolean }) => {
    const ws = wordsOf(t.term);
    if (/\p{Ll}\p{Lu}/u.test(t.term)) return false; // "YouTube", "McDonald's"
    if (ws.length && ws.every((w) => ordinary.has(w) || COMMON.has(w))) return true;
    return !!t.loose && /^\p{Lu}[\p{Ll}'’]+(-[\p{Ll}'’]+)*$/u.test(t.term.trim());
  };
  const base = (term: string) => term.trim().replace(/['’]s$/, '');
  const named = await capitalizedTerms(
    db,
    teamId,
    nameLike.filter(doubtful).map((t) => base(t.term)),
  );
  for (const t of nameLike)
    if (!doubtful(t) || named.has(base(t.term))) terms.push({ term: t.term, weight: t.weight });

  const vocabulary = mergeTerms(terms);
  const known = new Set(vocabulary.map((t) => t.term.toLowerCase()));

  // Corrections: the same short fix made at least twice, whose `heard` is not an ordinary word
  // (it would rewrite correct text) and not itself a vocabulary term.
  // At most MAX_CORRECTION_CANDIDATES pairs are looked at, kept or rejected, and the "ordinary
  // for this team" check is one query for all of them.
  const candidates = correctionCandidates(edits, MAX_CORRECTION_CANDIDATES).filter((p) => {
    const hl = p.heard.toLowerCase();
    return !known.has(hl) && !hl.split(/\s+/).every((w) => COMMON.has(w.replace(/\W/g, '')));
  });
  const ordinaryPhrases = await ordinaryPhrasesOf(
    db,
    teamId,
    candidates.map((p) => p.heard.toLowerCase()),
  );
  const corrections: SttProfile['corrections'] = candidates
    .filter((p) => !ordinaryPhrases.has(p.heard.toLowerCase()))
    .slice(0, 500)
    .map((p) => ({ heard: p.heard, meant: p.meant }));
  corrections.sort(
    (a, b) => byText(a.heard.toLowerCase(), b.heard.toLowerCase()) || byText(a.meant, b.meant),
  );
  // The team's enrolled voices (transcript.edit enrollVoice), newest prints per speaker.
  return { vocabulary, speakers: await profileSpeakers(db, teamId), corrections, rules: [] };
}

/** The lower-case letter words of a term ("Joe's Pub" → ["joe's", "pub"]); others are skipped. */
function wordsOf(term: string): string[] {
  return term
    .split(/[\s-]+/)
    .map((w) => w.toLowerCase().replace(/[.,!?:;"“”()]+/g, ''))
    .filter((w) => /^[a-z][a-z']{1,40}$/.test(w));
}

/** Words or terms checked per statement, so a big team's check is several short statements. */
const CHECK_BATCH = 250;

/** `check` over `items` in batches of CHECK_BATCH, the results merged. */
async function inBatches(
  items: string[],
  check: (batch: string[]) => Promise<string[]>,
): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < items.length; i += CHECK_BATCH)
    for (const x of await check(items.slice(i, i + CHECK_BATCH))) out.add(x);
  return out;
}

/** The team's sessions, as a subquery the turn lookups below filter on (`session_id in …`). */
const teamSessions = (teamId: string) =>
  sql`(select se.id from sessions se join shows s on s.id = se.show_id where s.team_id = ${teamId})`;

/**
 * Words the team's transcripts use in lower case in at least 2 turns: ordinary words, not names.
 * A few statements (CHECK_BATCH words each); each word is looked up through the turns' full-text index (a case-sensitive match
 * confirms), so a rare word costs a few index hits, not a scan of the team's turns. Stop words
 * (an empty full-text query) are ordinary.
 */
async function ordinaryWords(db: Db, teamId: string, words: string[]): Promise<Set<string>> {
  const unique = [...new Set(words)].sort().slice(0, MAX_CHECKED_WORDS);
  return inBatches(unique, async (batch) =>
    rowsOf<{ w: string }>(
      await db.execute(sql`
      select w from unnest(string_to_array(${batch.join(',')}, ',')) as w
      where numnode(plainto_tsquery('english', w)) = 0 or (
        select count(*) from (
          select 1 from transcripts.transcript_turns t
          where t.search @@ plainto_tsquery('english', w)
            and t.text ~ ('\\m' || w || '\\M')
            and t.session_id in ${teamSessions(teamId)}
          limit 2) x) >= 2`),
    ).map((r) => r.w),
  );
}

/**
 * Terms ("Zurich", "Comedy Store") the team's transcripts write like a name: capitalized as here
 * and mid-sentence (after a word or a comma, not a full stop) in at least one turn, and in at
 * least as many turns as they write the term in lower case ("Holidays" has a stray capital or
 * two among a hundred "holidays"), which must be fewer than 20 ("News" has its "Fox News").
 * Each count goes through the turns' full-text index and stops at 20.
 */
async function capitalizedTerms(db: Db, teamId: string, terms: string[]): Promise<Set<string>> {
  const unique = [...new Set(terms)].sort().slice(0, MAX_CHECKED_WORDS);
  const pattern = (t: string) =>
    t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[[:space:]]+');
  const pairs = (batch: string[]) =>
    batch.map((t) => ({
      t,
      cap: `[[:alnum:],;]["”’')]?[[:space:]]+${pattern(t)}\\M`,
      low: `\\m${pattern(t.toLowerCase())}\\M`,
    }));
  // `low` is counted only for terms with a capitalized use (most have none).
  return inBatches(unique, async (batch) =>
    rowsOf<{ t: string }>(
      await db.execute(sql`
      with n as materialized (
        select p->>'t' as t, p->>'low' as low_re,
          (select count(*) from (
            select 1 from transcripts.transcript_turns x
            where x.search @@ plainto_tsquery('english', p->>'t') and x.text ~ (p->>'cap')
              and x.session_id in ${teamSessions(teamId)}
            limit 20) c) as cap
        from jsonb_array_elements(${JSON.stringify(pairs(batch))}::jsonb) as p
        where numnode(plainto_tsquery('english', p->>'t')) > 0)
      select n.t from n cross join lateral (
        select count(*) as low from (
          select 1 from transcripts.transcript_turns x
          where n.cap >= 1
            and x.search @@ plainto_tsquery('english', n.t) and x.text ~ n.low_re
            and x.session_id in ${teamSessions(teamId)}
          limit 20) c) l
      where n.cap >= 1 and n.cap >= l.low and l.low < 20`),
    ).map((r) => r.t),
  );
}

/**
 * Phrases that are ordinary for this team: its transcripts say them in at least 30 turns. One
 * query for all of them (each count stops at 30, through the turns' full-text index).
 */
async function ordinaryPhrasesOf(db: Db, teamId: string, phrases: string[]): Promise<Set<string>> {
  const unique = [...new Set(phrases)];
  if (!unique.length) return new Set();
  const rows = rowsOf<{ p: string }>(
    await db.execute(sql`
      select p from jsonb_array_elements_text(${JSON.stringify(unique)}::jsonb) as p
      where (
        select count(*) from (
          select 1 from transcripts.transcript_turns t
          where t.search @@ phraseto_tsquery('english', p)
            and t.session_id in ${teamSessions(teamId)}
          limit 30) x) >= 30`),
  );
  return new Set(rows.map((r) => r.p));
}

/**
 * Terms for one job (`sessionTerms`): the session's key terms, then the show's, then capitalized
 * spans of the episode title and proper nouns its YouTube comments name at least 3 times.
 */
export async function sessionTermsFor(
  db: Db,
  sessionId: string,
  override?: string[],
): Promise<string[]> {
  const [row] = await db
    .select({
      title: schema.sessions.title,
      sessionTerms: schema.sessions.keyTerms,
      showTerms: schema.shows.keyTerms,
      showName: schema.shows.name,
    })
    .from(schema.sessions)
    .innerJoin(schema.shows, eq(schema.shows.id, schema.sessions.showId))
    .where(eq(schema.sessions.id, sessionId));
  if (!row) return override ?? [];
  const comments = rowsOf<{ text: string }>(
    await db.execute(
      sql`select text from youtube_comments where session_id = ${sessionId} order by like_count desc limit 2000`,
    ),
  );
  const out = [
    ...(override ?? row.sessionTerms),
    ...row.showTerms,
    ...titleSpans(row.title, row.showName),
    ...properNouns(
      comments.map((c) => ` ${c.text}`),
      3,
    ),
  ];
  const seen = new Set<string>();
  return out
    .map((t) => t.trim())
    .filter((t) => {
      const k = t.toLowerCase();
      if (!t || t.length > MAX_TERM || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 200);
}

const profileCache = new Map<string, { at: number; profile: SttProfile }>();

/** Drop the cached profiles (tests; a team's data changed and must show up at once). */
export function forgetCachedProfiles(): void {
  profileCache.clear();
}

/**
 * The team's profile, rebuilt at most every PROFILE_CACHE_MS per worker process (a nightly batch
 * of re-runs builds it once), with a statement timeout on its queries and its build time logged.
 */
async function cachedTeamProfile(db: Db, teamId: string): Promise<SttProfile> {
  const hit = profileCache.get(teamId);
  if (hit && Date.now() - hit.at < PROFILE_CACHE_MS) return hit.profile;
  const t0 = Date.now();
  const profile = await db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local statement_timeout = '${PROFILE_STATEMENT_TIMEOUT}'`));
    return buildTeamProfile(tx, teamId);
  });
  console.log(
    `stt: built the profile of team ${teamId} in ${Date.now() - t0} ms (${profile.vocabulary.length} terms, ${profile.corrections.length} corrections)`,
  );
  profileCache.set(teamId, { at: Date.now(), profile });
  for (const [k, v] of profileCache)
    if (Date.now() - v.at >= PROFILE_CACHE_MS) profileCache.delete(k);
  return profile;
}

/**
 * Make sure the service has the team's current profile; returns its version. Resends only when
 * the content changed since the last sync (or `force`, after `profile_not_found`/`profile_stale`),
 * so a burst of jobs costs one PUT: the debounce is "at most once per change".
 */
export async function syncTeamProfile(
  db: Db,
  teamId: string,
  opts: { force?: boolean } = {},
): Promise<{ version: number; terms: number; sent: boolean }> {
  // Voiceprints are read fresh, never from the cache: a voice forgotten in another process must
  // not come back with a profile this worker built before.
  const profile = {
    ...(await cachedTeamProfile(db, teamId)),
    speakers: await profileSpeakers(db, teamId),
  };
  const hash = profileHash(profile);
  const [prev] = await db
    .select()
    .from(schema.sttProfiles)
    .where(eq(schema.sttProfiles.teamId, teamId));
  if (prev && prev.hash === hash && !opts.force)
    return { version: prev.version, terms: prev.terms, sent: false };
  const version = await putSttProfile(teamId, profile);
  const terms = profile.vocabulary.length;
  await db
    .insert(schema.sttProfiles)
    .values({ teamId, version, hash, terms })
    .onConflictDoUpdate({
      target: schema.sttProfiles.teamId,
      set: { version, hash, terms, syncedAt: new Date() },
    });
  return { version, terms, sent: true };
}

/** Forget the team's profile on the service (team deleted). Best effort. */
export async function forgetTeamProfile(teamId: string): Promise<void> {
  await deleteSttProfile(teamId).catch((e) =>
    console.warn(`stt: could not delete profile ${teamId}: ${(e as Error).message}`),
  );
}
