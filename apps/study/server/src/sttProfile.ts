// The vocabulary profile Study sends to the stt service, one per space (profile id = space id),
// and the per-job session terms. Its terms are the names a space's talks are likely to say: the
// wiki's page titles and aliases (concepts, practices, patterns, people), names in its claims and
// in its documents' titles. Like AutoLogger (apps/stt/docs/profiles.md): weight 2 for page titles
// and aliases of up to four words, 1 for names found in claims and document titles; sent only to
// the self-hosted service at STT_URL, PUT only when its content changed.

import { documents } from '@autologger/documents/schema';
import type { Db, DbOrTx } from '@autologger/kernel';
import { wikiClaims, wikiPages } from '@autologger/knowledge/schema';
import { mergeTerms, profileHash, type SttClient } from '@autologger/transcripts';
import type { SttProfile } from '@autologger/transcripts/contract';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { recordings, sttProfiles } from './schema.ts';

type Term = SttProfile['vocabulary'][number];

/** A capitalized word or run of up to three ("Model Context Protocol", "Claude", "OWASP"). */
const PROPER_RUN =
  /\b([A-Z][\p{L}\p{N}'’.-]*[\p{L}\p{N}](?:\s+[A-Z][\p{L}\p{N}'’.-]*[\p{L}\p{N}]){0,2})/gu;

/** Capitalized words that are not names (sentence starts, common words). */
const COMMON = new Set(
  (
    'a an and are as at be but by can do for from has have how if in into is it its not of on or ' +
    'our the their then there these they this to use uses using was we what when where which who ' +
    'why will with you your always never avoid prefer keep make when each every one two all most ' +
    'more less some many first new best good talk talks lecture part ' +
    'guide overview introduction summary claims notes'
  ).split(/\s+/),
);

/** Names in a text: capitalized runs, without leading common words, at least 2 characters. */
export function namesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PROPER_RUN)) {
    const words = m[1]!.split(/\s+/);
    while (words.length && COMMON.has(words[0]!.toLowerCase())) words.shift();
    const name = words.join(' ').replace(/[.’']+$/, '');
    if (name.length >= 2 && !(words.length === 1 && COMMON.has(name.toLowerCase()))) out.push(name);
  }
  return out;
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** The space's profile: page titles and aliases, names in claims and document titles. */
export async function buildSpaceProfile(db: DbOrTx, spaceId: string): Promise<SttProfile> {
  const terms: Term[] = [];
  const pages = await db
    .select({ id: wikiPages.id, title: wikiPages.title, aliases: wikiPages.aliases })
    .from(wikiPages)
    .where(eq(wikiPages.showId, spaceId))
    .orderBy(wikiPages.id);
  for (const p of pages)
    for (const t of [p.title, ...p.aliases])
      if (words(t) <= 4) terms.push({ term: t, weight: 2 });
      else for (const n of namesIn(t)) terms.push({ term: n, weight: 1 });
  const claims = pages.length
    ? await db
        .select({ text: wikiClaims.text })
        .from(wikiClaims)
        .where(
          inArray(
            wikiClaims.pageId,
            pages.map((p) => p.id),
          ),
        )
        .orderBy(wikiClaims.pageId, wikiClaims.anchor)
    : [];
  for (const c of claims) for (const n of namesIn(c.text)) terms.push({ term: n, weight: 1 });
  const docs = await db
    .select({ title: documents.title })
    .from(documents)
    .where(and(eq(documents.spaceId, spaceId), eq(documents.status, 'approved')))
    .orderBy(documents.id);
  for (const d of docs) for (const n of namesIn(d.title ?? '')) terms.push({ term: n, weight: 1 });
  return { vocabulary: mergeTerms(terms).slice(0, 2000), speakers: [], corrections: [], rules: [] };
}

/** Per job: the recording's key terms (or a one-off list), then names in its title. */
export async function sessionTermsFor(
  db: DbOrTx,
  recordingId: string,
  override?: string[],
): Promise<string[]> {
  const [r] = await db
    .select({ title: recordings.title, keyTerms: recordings.keyTerms })
    .from(recordings)
    .where(eq(recordings.id, recordingId));
  if (!r) return override ?? [];
  const seen = new Set<string>();
  return [...(override ?? r.keyTerms), ...namesIn(r.title)]
    .filter((t) => {
      const k = t.toLowerCase();
      if (!t || t.length > 50 || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 200);
}

/**
 * Make sure the service has the space's current profile; returns its version. Resends only when
 * its content changed since the last sync (or `force`, after profile_not_found/profile_stale).
 */
export async function syncSpaceProfile(
  db: Db,
  client: SttClient,
  spaceId: string,
  force = false,
): Promise<{ version: number; terms: number }> {
  const profile = await db.transaction(async (tx) => {
    await tx.execute(sql.raw(`set local statement_timeout = '30s'`));
    return buildSpaceProfile(tx, spaceId);
  });
  const hash = profileHash(profile);
  const [prev] = await db.select().from(sttProfiles).where(eq(sttProfiles.profileId, spaceId));
  if (prev && prev.hash === hash && !force) return { version: prev.version, terms: prev.terms };
  const version = await client.putProfile(spaceId, profile);
  const terms = profile.vocabulary.length;
  await db
    .insert(sttProfiles)
    .values({ profileId: spaceId, version, hash, terms })
    .onConflictDoUpdate({
      target: sttProfiles.profileId,
      set: { version, hash, terms, syncedAt: new Date() },
    });
  return { version, terms };
}
