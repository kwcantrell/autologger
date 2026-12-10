// AutoLogger as the media module's host: a source is a session, a space is a show. Media owns
// recordings (audio segments), YouTube comments and sign-ins and compilations; AutoLogger tells
// it which team a show belongs to and what video a session was imported from, and forwards
// "recordings deleted" to the transcripts module (modules never import each other).

import { configureMedia, type MediaHost, type MediaSettings } from '@autologger/media';
import {
  deleteRecordingTranscripts,
  ensureMigrated,
  lockTranscript,
  reanchorSession,
} from '@autologger/transcripts';
import { sttRuns, transcriptSegments, transcriptTurns } from '@autologger/transcripts/schema';
import { eq, inArray, sql } from 'drizzle-orm';
import { type DbOrTx, schema } from './db/client.ts';
import { env } from './env.ts';

const { sessions, shows } = schema;

export const autologgerMediaHost: MediaHost = {
  async spaceTeam(db, showId) {
    const [row] = await db.select({ teamId: shows.teamId }).from(shows).where(eq(shows.id, showId));
    return row?.teamId ?? null;
  },

  async sourceVideos(db, ids) {
    if (!ids.length) return [];
    const rows = await db
      .select({
        id: sessions.id,
        spaceId: sessions.showId,
        title: sessions.title,
        kind: sessions.sourceKind,
        url: sessions.sourceUrl,
      })
      .from(sessions)
      .where(inArray(sessions.id, ids));
    return rows;
  },

  recordingsDeleted: (db, recordingIds) => removeRecordingTranscripts(db, recordingIds),
};

const settings = (): MediaSettings => ({
  ytDlpPath: env.ytDlpPath,
  ytDlpCookiesFile: env.ytDlpCookiesFile,
  ytDlpProxy: env.ytDlpProxy,
  ytDlpJsRuntime: env.ytDlpJsRuntime,
  ytDlpExtraArgs: env.ytDlpExtraArgs,
  youtubeEnabled: env.youtubeEnabled,
  ffmpegPath: env.ffmpegPath,
});

configureMedia(autologgerMediaHost, settings);

/**
 * Recordings are gone: delete their transcript rows (runs, turns, pre-v2 segments) and re-anchor
 * each live session that had some, so edits over the lost words become conflicts — what
 * media.delete always did. Used by every recording delete (host.recordingsDeleted) and by the
 * orphan sweep for transcript rows whose recording was deleted without them.
 */
export async function removeRecordingTranscripts(
  db: DbOrTx,
  recordingIds: string[],
): Promise<void> {
  if (!recordingIds.length) return;
  const touched = new Set<string>();
  for (let i = 0; i < recordingIds.length; i += 1000) {
    const ids = recordingIds.slice(i, i + 1000);
    for (const t of [sttRuns, transcriptTurns, transcriptSegments] as const) {
      const rows = await db
        .selectDistinct({ sessionId: t.sessionId })
        .from(t)
        .where(inArray(t.audioSegmentId, ids));
      for (const r of rows) touched.add(r.sessionId);
    }
  }
  const live = touched.size
    ? (
        await db
          .select({ id: sessions.id })
          .from(sessions)
          .where(inArray(sessions.id, [...touched]))
      )
        .map((r) => r.id)
        .sort()
    : [];
  for (const id of live) {
    await ensureMigrated(db, id);
    await lockTranscript(db, id);
  }
  for (let i = 0; i < recordingIds.length; i += 1000)
    await deleteRecordingTranscripts(db, recordingIds.slice(i, i + 1000));
  for (const id of live) await reanchorSession(db, id);
}

/** Lock the session row so concurrent uploads get distinct ordinals. */
export async function lockSession(tx: DbOrTx, sessionId: string): Promise<void> {
  await tx.execute(sql`select 1 from sessions where id = ${sessionId} for update`);
}
