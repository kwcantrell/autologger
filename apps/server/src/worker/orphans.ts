// Orphan rows (#452): rows that name a session, show or recording that no longer exists. The
// kernel, knowledge, transcripts and media tables hold those ids without foreign keys (modules
// never reference a variant's tables), so the delete ops remove them explicitly
// (deleteScopeRows, deleteRecordings). A write that races a delete — a job queued, a change
// recorded, a wiki page saved or undone, a transcript stored for a session being deleted at that
// moment — can still leave some behind. The media sweep runs this step, in its own short
// transaction, to remove them with the same cleanup the delete ops use. Owned by AutoLogger: it
// spans every module.
//
// Cost: each table is read with a loose index scan (a recursive CTE that hops from one distinct
// id to the next through the table's index on that column), so a sweep reads about one index
// entry per distinct session, show or recording, not every row. At most ORPHAN_BATCH ids of
// each kind are removed per sweep; the next sweep continues.

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.ts';
import { deleteScopeRows } from '../db/scopeRows.ts';
import { removeRecordingTranscripts } from '../media.ts';

/** Ids of each kind removed per sweep at most. */
export const ORPHAN_BATCH = 200;

/**
 * Jobs and change-log rows count as orphans only once they are this old: a job queued or a
 * change recorded by a write that raced the delete commits within seconds, and the delete has
 * already removed everything older.
 */
const KERNEL_ROW_GRACE = '1 hour';

export interface OrphanRows {
  /** Ids of deleted sessions still named by some row (this batch). */
  sessionIds: string[];
  /** Ids of deleted shows still named by some row (this batch). */
  showIds: string[];
  /** Ids of deleted recordings still named by transcript rows (this batch). */
  recordingIds: string[];
  /** Scan time per table and column, in ms. */
  scanMs: Record<string, number>;
}

interface Source {
  table: string;
  column: string;
  /** Only rows matching this (alias t) count, e.g. the kernel's age guard. */
  where?: string;
}

const kernelOld = (col: string) => `t.${col} < now() - interval '${KERNEL_ROW_GRACE}'`;

const SESSION_SOURCES: Source[] = [
  { table: 'kernel.changes', column: 'session_id', where: kernelOld('at') },
  { table: 'kernel.jobs', column: 'session_id', where: kernelOld('created_at') },
  { table: 'knowledge.wiki_pages', column: 'session_id' },
  ...[
    'stt_runs',
    'transcript_edits',
    'transcript_turns',
    'transcript_spans',
    'session_speakers',
    'transcript_segments',
    'transcript_migrations',
  ].map((t) => ({ table: `transcripts.${t}`, column: 'session_id' })),
  ...[
    'audio_segments',
    'youtube_comments',
    'youtube_comment_fetches',
    'youtube_comment_anchors',
    'youtube_comment_vectors',
  ].map((t) => ({ table: `media.${t}`, column: 'session_id' })),
];

const SHOW_SOURCES: Source[] = [
  { table: 'kernel.changes', column: 'show_id', where: kernelOld('at') },
  { table: 'kernel.jobs', column: 'show_id', where: kernelOld('created_at') },
  { table: 'knowledge.wiki_pages', column: 'show_id' },
  { table: 'media.compilations', column: 'show_id' },
];

const RECORDING_SOURCES: Source[] = ['stt_runs', 'transcript_turns', 'transcript_segments'].map(
  (t) => ({ table: `transcripts.${t}`, column: 'audio_segment_id' }),
);

/**
 * Distinct values of `src.column` with no row in `parent`, by a loose index scan: each step
 * fetches the next larger value through the column's index. Up to `limit`.
 */
async function missingIds(
  db: DbOrTx,
  src: Source,
  parent: string,
  limit: number,
): Promise<string[]> {
  const t = sql.raw(src.table);
  const c = sql.raw(src.column);
  const p = sql.raw(parent);
  const extra = src.where
    ? sql.raw(
        `and exists (select 1 from ${src.table} t where t.${src.column} = d.id and ${src.where})`,
      )
    : sql``;
  const rows = await db.execute<{ id: string }>(sql`
    with recursive d(id) as (
      (select ${c} from ${t} where ${c} is not null order by ${c} limit 1)
      union all
      select (select ${c} from ${t} where ${c} > d.id order by ${c} limit 1) from d where d.id is not null
    )
    select d.id from d
    where d.id is not null and not exists (select 1 from ${p} x where x.id = d.id) ${extra}
    limit ${limit}`);
  return rows.map((r) => r.id);
}

async function scan(
  db: DbOrTx,
  sources: Source[],
  parent: string,
  scanMs: Record<string, number>,
): Promise<string[]> {
  const found = new Set<string>();
  for (const src of sources) {
    if (found.size >= ORPHAN_BATCH) break;
    const started = Date.now();
    for (const id of await missingIds(db, src, parent, ORPHAN_BATCH - found.size)) found.add(id);
    scanMs[`${src.table}.${src.column}`] = Date.now() - started;
  }
  return [...found].sort();
}

/** Find orphans (one batch of each kind); unless dryRun, delete them as the delete ops would. */
export async function sweepOrphanRows(db: DbOrTx, dryRun: boolean): Promise<OrphanRows> {
  const scanMs: Record<string, number> = {};
  const sessionIds = await scan(db, SESSION_SOURCES, 'public.sessions', scanMs);
  const showIds = await scan(db, SHOW_SOURCES, 'public.shows', scanMs);
  const recordingIds = await scan(db, RECORDING_SOURCES, 'media.audio_segments', scanMs);
  if (!dryRun) {
    await deleteScopeRows(db, { sessionIds, showIds });
    await removeRecordingTranscripts(db, recordingIds);
  }
  return { sessionIds, showIds, recordingIds, scanMs };
}
