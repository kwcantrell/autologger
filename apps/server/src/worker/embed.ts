// The `embed` job: a session's transcript windows and YouTube comments as vectors, and comments
// without a timestamp matched to the window they describe (`meaning` anchors). Incremental: an
// unchanged window or an already embedded comment is not sent again.

import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { newId } from '../core/ids.ts';
import { db, schema } from '../db/client.ts';
import { env } from '../env.ts';
import {
  buildWindows,
  classifyReactions,
  embedTexts,
  MATCH_MIN_MARGIN,
  MATCH_MIN_SCORE,
  MATCH_SKIP_START_SEC,
} from '../media/embeddings.ts';
import type { JobRow } from '../media/jobs.ts';
import { ensureMigrated } from '../transcript/migrateV2.ts';
import { setProgress } from './queue.ts';

const {
  transcriptTurns,
  transcriptWindows,
  youtubeComments,
  youtubeCommentAnchors,
  youtubeCommentVectors,
  youtubeCommentFetches,
  sessionEmbeddings,
  sessions,
} = schema;

/** Comments shorter than this (letters) say too little to place ("lol", "🔥🔥"). */
const COMMENT_MIN_LETTERS = 12;
/** Windows each comment is compared against at most when finding its best and runner-up. */
const MATCH_CANDIDATES = 12;
const INSERT_CHUNK = 200;

export async function runEmbed(job: JobRow): Promise<string> {
  const sessionId = job.sessionId!;
  // A session still on its pre-v2 transcript is moved first (its windows come from turns).
  await db.transaction((tx) => ensureMigrated(tx, sessionId));
  const model = env.embed.model;
  const [alive] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!alive) return 'Session was deleted';

  // 1. Windows. Read the newest edit first: an edit landing while this runs makes the session
  // stale again, and the sweep embeds it once more.
  const segs = await db
    .select({
      startSec: transcriptTurns.startSec,
      endSec: transcriptTurns.endSec,
      speaker: transcriptTurns.speaker,
      text: transcriptTurns.text,
      updatedAt: transcriptTurns.updatedAt,
    })
    .from(transcriptTurns)
    .where(eq(transcriptTurns.sessionId, sessionId))
    .orderBy(transcriptTurns.startSec);
  const transcriptAt = segs.reduce<Date | null>(
    (m, s) => (!m || s.updatedAt > m ? s.updatedAt : m),
    null,
  );
  const windows = buildWindows(segs, model);
  const have = await db
    .select({ id: transcriptWindows.id, hash: transcriptWindows.hash })
    .from(transcriptWindows)
    .where(eq(transcriptWindows.sessionId, sessionId));
  const kept = new Map(have.map((w) => [w.hash, w.id]));
  const fresh = windows.filter((w) => !kept.has(w.hash));
  await setProgress(job, `Embedding ${fresh.length} of ${windows.length} transcript windows`);
  const vectors = fresh.length
    ? await embedTexts(
        'passage',
        fresh.map((w) => w.text),
      )
    : [];
  const wanted = new Set(windows.map((w) => w.hash));
  await db.transaction(async (tx) => {
    const stale = have.filter((w) => !wanted.has(w.hash)).map((w) => w.id);
    if (stale.length)
      await tx.delete(transcriptWindows).where(inArray(transcriptWindows.id, stale));
    // Unchanged text can move (a split or merge shifts a boundary): keep its times current.
    for (const w of windows) {
      const id = kept.get(w.hash);
      if (id)
        await tx
          .update(transcriptWindows)
          .set({ startSec: w.startSec, endSec: w.endSec })
          .where(eq(transcriptWindows.id, id));
    }
    const rows = fresh.map((w, i) => ({
      id: newId('twn'),
      sessionId,
      startSec: w.startSec,
      endSec: w.endSec,
      text: w.text,
      hash: w.hash,
      model,
      embedding: vectors[i]!,
    }));
    for (let i = 0; i < rows.length; i += INSERT_CHUNK)
      await tx.insert(transcriptWindows).values(rows.slice(i, i + INSERT_CHUNK));
  });

  // 2. Comments: top-level ones not embedded yet (a refetch replaces comments, so their vectors
  // cascade away with them).
  const [fetch] = await db
    .select({ fetchedAt: youtubeCommentFetches.fetchedAt })
    .from(youtubeCommentFetches)
    .where(eq(youtubeCommentFetches.sessionId, sessionId));
  const todo = await db
    .select({ id: youtubeComments.id, text: youtubeComments.text })
    .from(youtubeComments)
    .leftJoin(youtubeCommentVectors, eq(youtubeCommentVectors.commentRowId, youtubeComments.id))
    .where(
      and(
        eq(youtubeComments.sessionId, sessionId),
        isNull(youtubeComments.parentId),
        isNull(youtubeCommentVectors.commentRowId),
        sql`length(regexp_replace(${youtubeComments.text}, '[^[:alpha:]]', '', 'g')) >= ${COMMENT_MIN_LETTERS}`,
      ),
    );
  if (todo.length) {
    await setProgress(job, `Embedding ${todo.length} comments`);
    const cv = await embedTexts(
      'comment',
      todo.map((c) => c.text),
    );
    const rows = todo.map((c, i) => ({ commentRowId: c.id, sessionId, model, embedding: cv[i]! }));
    for (let i = 0; i < rows.length; i += INSERT_CHUNK)
      await db
        .insert(youtubeCommentVectors)
        .values(rows.slice(i, i + INSERT_CHUNK))
        .onConflictDoNothing();
  }
  // Reactions (enjoyed, complaint, other) of comments not classified yet: the ones embedded
  // above and every comment with a written timestamp (replies and short ones too, "33:55 brooo
  // ew"). Highlights leave complaints out.
  const unclassified = await db
    .select({ id: youtubeComments.id, text: youtubeComments.text })
    .from(youtubeComments)
    .where(
      and(
        eq(youtubeComments.sessionId, sessionId),
        isNull(youtubeComments.reaction),
        or(
          sql`exists (select 1 from youtube_comment_vectors v where v.comment_row_id = ${youtubeComments.id})`,
          sql`exists (select 1 from youtube_comment_anchors a where a.comment_row_id = ${youtubeComments.id} and a.source = 'timestamp')`,
        ),
      ),
    );
  if (unclassified.length) {
    await setProgress(job, `Classifying ${unclassified.length} comments`);
    const reactions = await classifyReactions(unclassified.map((c) => c.text));
    await db.transaction(async (tx) => {
      for (const reaction of ['enjoyed', 'complaint', 'other'] as const) {
        const ids = unclassified.filter((_, i) => reactions[i] === reaction).map((c) => c.id);
        for (let i = 0; i < ids.length; i += INSERT_CHUNK)
          await tx
            .update(youtubeComments)
            .set({ reaction })
            .where(inArray(youtubeComments.id, ids.slice(i, i + INSERT_CHUNK)));
      }
    });
  }
  // Vectors of another model can't be compared with this one's windows: drop and redo later.
  await db
    .delete(youtubeCommentVectors)
    .where(
      and(
        eq(youtubeCommentVectors.sessionId, sessionId),
        sql`${youtubeCommentVectors.model} <> ${model}`,
      ),
    );

  // 3. Match comments without a timestamp to their best window.
  await setProgress(job, 'Matching comments to the transcript');
  const candidates = await db.execute<{
    comment_row_id: string;
    start_sec: number;
    end_sec: number;
    score: number;
  }>(sql`select v.comment_row_id, w.start_sec, w.end_sec, w.score
    from youtube_comment_vectors v
    cross join lateral (
      select tw.start_sec, tw.end_sec, 1 - (tw.embedding <=> v.embedding) as score
      from transcript_windows tw
      where tw.session_id = v.session_id and tw.model = ${model}
        and tw.start_sec >= ${MATCH_SKIP_START_SEC}
      order by tw.embedding <=> v.embedding
      limit ${MATCH_CANDIDATES}
    ) w
    where v.session_id = ${sessionId} and v.model = ${model}
      and not exists (select 1 from youtube_comment_anchors a
        where a.comment_row_id = v.comment_row_id and a.source = 'timestamp')
    order by v.comment_row_id, w.score desc`);
  const byComment = new Map<string, { start_sec: number; end_sec: number; score: number }[]>();
  for (const r of candidates) {
    const list = byComment.get(r.comment_row_id) ?? [];
    list.push({
      start_sec: Number(r.start_sec),
      end_sec: Number(r.end_sec),
      score: Number(r.score),
    });
    byComment.set(r.comment_row_id, list);
  }
  const anchors: (typeof youtubeCommentAnchors.$inferInsert)[] = [];
  for (const [commentRowId, list] of byComment) {
    const best = list[0]!;
    // The runner-up must be somewhere else in the episode; none among the candidates: margin is
    // at least the gap to the last candidate.
    const other = list.find((w) => w.start_sec >= best.end_sec || w.end_sec <= best.start_sec);
    const margin = best.score - (other ?? list.at(-1)!).score;
    if (best.score >= MATCH_MIN_SCORE && margin >= MATCH_MIN_MARGIN)
      anchors.push({
        id: newId('yca'),
        commentRowId,
        sessionId,
        startSec: best.start_sec,
        endSec: best.end_sec,
        source: 'meaning',
        score: best.score,
      });
  }
  await db.transaction(async (tx) => {
    await tx
      .delete(youtubeCommentAnchors)
      .where(
        and(
          eq(youtubeCommentAnchors.sessionId, sessionId),
          eq(youtubeCommentAnchors.source, 'meaning'),
        ),
      );
    for (let i = 0; i < anchors.length; i += INSERT_CHUNK)
      await tx.insert(youtubeCommentAnchors).values(anchors.slice(i, i + INSERT_CHUNK));
    const [{ n } = { n: 0 }] = await tx.execute<{ n: number }>(
      sql`select count(*)::int as n from youtube_comment_vectors where session_id = ${sessionId}`,
    );
    const state = {
      model,
      transcriptAt,
      commentsAt: fetch?.fetchedAt ?? null,
      windows: windows.length,
      comments: Number(n),
      matched: anchors.length,
      updatedAt: new Date(),
    };
    await tx
      .insert(sessionEmbeddings)
      .values({ sessionId, ...state })
      .onConflictDoUpdate({ target: sessionEmbeddings.sessionId, set: state });
  });
  return `${windows.length} windows (${fresh.length} embedded), ${todo.length} comments embedded, ${unclassified.length} classified, ${anchors.length} comments without a timestamp matched to the transcript`;
}

/** Edits must have been quiet this long before a re-embed (a cleanup pass makes many). */
const QUIET_SEC = 120;

/**
 * Sessions embedded before whose transcript or comments changed since (or whose model is not
 * the configured one, or with comments not classified yet), with no embed job queued or
 * running: the worker queues one for each.
 */
export async function staleEmbeddedSessions(limit = 20): Promise<string[]> {
  const rows = await db.execute<{ session_id: string }>(sql`
    select e.session_id from session_embeddings e
    where not exists (select 1 from jobs j where j.session_id = e.session_id and j.kind = 'embed'
        and j.status in ('queued', 'running'))
      and (e.model <> ${env.embed.model}
        or exists (select 1 from youtube_comments c where c.session_id = e.session_id
          and c.reaction is null and (
            exists (select 1 from youtube_comment_vectors v where v.comment_row_id = c.id)
            or exists (select 1 from youtube_comment_anchors a where a.comment_row_id = c.id
              and a.source = 'timestamp')))
        or exists (select 1 from youtube_comment_fetches f where f.session_id = e.session_id
          and f.fetched_at is distinct from e.comments_at)
        or (select max(s.updated_at) from transcript_turns s where s.session_id = e.session_id)
          is distinct from e.transcript_at)
      and coalesce((select max(s.updated_at) from transcript_turns s
          where s.session_id = e.session_id), '-infinity') < now() - make_interval(secs => ${QUIET_SEC})
    limit ${limit}`);
  return rows.map((r) => r.session_id);
}
