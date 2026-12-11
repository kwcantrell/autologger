// What changed in sources' transcripts after a time: applied edits (with their range) and runs
// that became the transcript (re-transcription: the whole transcript). The knowledge module asks
// for it, through its host, to tell a page whose citations a later edit touched.

import type { DbOrTx } from '@nrvo/kernel';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { sttRuns, transcriptEdits } from './schema.ts';

export interface TranscriptChange {
  sourceId: string;
  /** `edit`: words or a speaker in [startSec, endSec]; `retranscribed`: the whole transcript. */
  kind: 'edit' | 'retranscribed';
  startSec: number | null;
  endSec: number | null;
  at: Date;
}

/**
 * Applied edits and active runs of these sources made after `since`, oldest first. A run counts
 * by when it was made (stt_runs keep no activation time), so switching back to an older run is
 * not reported.
 */
export async function transcriptChangesSince(
  db: DbOrTx,
  sourceIds: string[],
  since: Date,
): Promise<TranscriptChange[]> {
  if (!sourceIds.length) return [];
  const edits = await db
    .select({
      sourceId: transcriptEdits.sessionId,
      startSec: transcriptEdits.startSec,
      endSec: transcriptEdits.endSec,
      at: transcriptEdits.createdAt,
    })
    .from(transcriptEdits)
    .where(
      and(
        inArray(transcriptEdits.sessionId, sourceIds),
        gt(transcriptEdits.createdAt, since),
        // Applied only: a conflict changed nothing, a satisfied edit found the words already so.
        eq(transcriptEdits.status, 'applied'),
      ),
    );
  const runs = await db
    .select({ sourceId: sttRuns.sessionId, at: sttRuns.createdAt })
    .from(sttRuns)
    .where(
      and(
        inArray(sttRuns.sessionId, sourceIds),
        gt(sttRuns.createdAt, since),
        eq(sttRuns.active, true),
        eq(sttRuns.status, 'done'),
      ),
    );
  return [
    ...edits.map((e) => ({ ...e, kind: 'edit' as const })),
    ...runs.map((r) => ({ ...r, kind: 'retranscribed' as const, startSec: null, endSec: null })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
}
