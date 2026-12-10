// Orphan rows (#452): rows that name a session, show or recording that no longer exists. The
// kernel, knowledge, transcripts and media tables hold those ids without foreign keys (modules
// never reference a variant's tables), so the delete ops remove them explicitly
// (deleteScopeRows, deleteRecordings). A write that races a delete — a job queued, a change
// recorded, a wiki page saved or undone, a transcript stored for a session being deleted at that
// moment — can still leave some behind. The media sweep runs this step to remove them, with the
// same cleanup the delete ops use. Owned by AutoLogger: it spans every module.

import { deleteRecordingTranscripts } from '@autologger/transcripts';
import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.ts';
import { deleteScopeRows } from '../db/scopeRows.ts';

/** Kernel rows (jobs, changes) must be this old before they count as orphans. */
const KERNEL_ROW_GRACE = '1 hour';

export interface OrphanRows {
  /** Ids of deleted sessions still named by some row. */
  sessionIds: string[];
  /** Ids of deleted shows still named by some row. */
  showIds: string[];
  /** Ids of deleted recordings still named by transcript rows. */
  recordingIds: string[];
}

async function ids(db: DbOrTx, query: ReturnType<typeof sql>): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(query);
  return rows.map((r) => r.id).sort();
}

/** Find orphans; unless dryRun, delete them as the delete ops would have. */
export async function sweepOrphanRows(db: DbOrTx, dryRun: boolean): Promise<OrphanRows> {
  const sessionIds = await ids(
    db,
    sql`select distinct id from (
      select session_id as id from kernel.changes
        where session_id is not null and at < now() - ${KERNEL_ROW_GRACE}::interval
      union select session_id from kernel.jobs
        where session_id is not null and created_at < now() - ${KERNEL_ROW_GRACE}::interval
      union select session_id from knowledge.wiki_pages where session_id is not null
      union select session_id from transcripts.stt_runs
      union select session_id from transcripts.transcript_edits
      union select session_id from transcripts.transcript_turns
      union select session_id from transcripts.transcript_spans
      union select session_id from transcripts.session_speakers
      union select session_id from transcripts.transcript_segments
      union select session_id from transcripts.transcript_migrations
      union select session_id from media.audio_segments
      union select session_id from media.youtube_comments
      union select session_id from media.youtube_comment_fetches
      union select session_id from media.youtube_comment_anchors
      union select session_id from media.youtube_comment_vectors
    ) r where not exists (select 1 from public.sessions s where s.id = r.id)`,
  );
  const showIds = await ids(
    db,
    sql`select distinct id from (
      select show_id as id from kernel.changes
        where show_id is not null and at < now() - ${KERNEL_ROW_GRACE}::interval
      union select show_id from kernel.jobs
        where show_id is not null and created_at < now() - ${KERNEL_ROW_GRACE}::interval
      union select show_id from knowledge.wiki_pages where show_id is not null
      union select show_id from media.compilations
    ) r where not exists (select 1 from public.shows s where s.id = r.id)`,
  );
  const recordingIds = await ids(
    db,
    sql`select distinct id from (
      select audio_segment_id as id from transcripts.stt_runs where audio_segment_id is not null
      union select audio_segment_id from transcripts.transcript_turns
        where audio_segment_id is not null
      union select audio_segment_id from transcripts.transcript_segments
        where audio_segment_id is not null
    ) r where not exists (select 1 from media.audio_segments a where a.id = r.id)`,
  );
  if (!dryRun) {
    await deleteScopeRows(db, { sessionIds, showIds });
    await deleteRecordingTranscripts(db, recordingIds);
  }
  return { sessionIds, showIds, recordingIds };
}
