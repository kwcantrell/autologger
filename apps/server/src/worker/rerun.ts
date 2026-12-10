// Nightly accurate re-run: for shows with `accurateRerun`, queue an accurate-mode stt
// transcription of each recording whose active transcript is not accurate yet. The new run
// becomes active and earlier edits re-anchor onto it (conflicts go to transcript_review), so the
// upgrade never loses a correction. Runs in the STT_RERUN_HOUR window, at most STT_RERUN_MAX
// recordings per window, one worker at a time (advisory lock).

import { sql } from 'drizzle-orm';
import { type DbOrTx, db } from '../db/client.ts';
import { env, sttConfigured } from '../env.ts';
import { enqueueJob } from '../media/jobs.ts';

/** Whether `now` falls in the nightly window [rerunHour, rerunHour + rerunHours). */
export function inRerunWindow(now: Date, hour = env.stt.rerunHour, hours = env.stt.rerunHours) {
  if (hours <= 0) return false;
  const h = now.getHours();
  const end = (hour + hours) % 24;
  return hours >= 24 || (hour < end ? h >= hour && h < end : h >= hour || h < end);
}

/** Recordings due for an accurate re-run, oldest session first. */
export async function dueReruns(
  tx: DbOrTx,
  limit: number,
): Promise<{ segmentId: string; sessionId: string; actorId: string | null }[]> {
  if (limit <= 0) return [];
  const rows = await tx.execute(sql`
    select a.id as "segmentId", a.session_id as "sessionId", se.created_by as "actorId"
    from audio_segments a
    join sessions se on se.id = a.session_id
    join shows s on s.id = se.show_id
    join transcripts.stt_runs r on r.audio_segment_id = a.id and r.active
    where s.accurate_rerun
      and coalesce(se.transcription_engine, s.transcription_engine) = 'stt'
      and se.archived_at is null
      and a.status = 'transcribed'
      and r.quality is distinct from 'accurate'
      -- not while a transcription is queued or running for it
      and not exists (
        select 1 from kernel.jobs j
        where j.kind = 'transcribe' and j.status in ('queued', 'running')
          and j.payload->>'segmentId' = a.id)
      -- a re-run that failed in the last week is not retried every night
      and not exists (
        select 1 from kernel.jobs j
        where j.kind = 'transcribe' and j.status = 'failed' and j.payload->>'rerun' = 'true'
          and j.payload->>'segmentId' = a.id and j.created_at > now() - interval '7 days')
    order by se.created_at, a.ordinal
    limit ${limit}`);
  return (Array.isArray(rows) ? rows : (rows as { rows: unknown[] }).rows) as {
    segmentId: string;
    sessionId: string;
    actorId: string | null;
  }[];
}

/** Queue this window's re-runs; returns how many were queued. */
export async function queueAccurateReruns(now = new Date()): Promise<number> {
  if (!sttConfigured || env.stt.rerunMax <= 0 || !inRerunWindow(now)) return 0;
  return db.transaction(async (tx) => {
    const [lock] = (await tx.execute(
      sql`select pg_try_advisory_xact_lock(hashtext('stt:accurate-rerun')) as ok`,
    )) as unknown as { ok: boolean }[];
    if (!lock?.ok) return 0;
    // Re-runs already queued in the last day count against the per-window budget.
    const [done] = (await tx.execute(sql`
      select count(*)::int as n from kernel.jobs
      where kind = 'transcribe' and payload->>'rerun' = 'true'
        and created_at > now() - interval '20 hours'`)) as unknown as { n: number }[];
    const budget = env.stt.rerunMax - (done?.n ?? 0);
    const due = await dueReruns(tx, budget);
    for (const r of due)
      await enqueueJob(tx, {
        kind: 'transcribe',
        sessionId: r.sessionId,
        actorId: r.actorId,
        payload: { segmentId: r.segmentId, engine: 'stt', quality: 'accurate', rerun: true },
      });
    return due.length;
  });
}
