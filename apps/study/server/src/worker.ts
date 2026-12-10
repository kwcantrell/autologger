// Study's background worker: document fetches and extraction, feed polls (scheduled here from
// documents' dueFeeds, which also spaces arXiv API calls), exports, and recordings (YouTube
// downloads and stt transcriptions, recordingJobs.ts). One job at a time. Run it beside main.ts.

import { dueFeeds, runDocExtract, runDocFetch, runFeedPoll } from '@autologger/documents';
import {
  claimJob,
  completeJob,
  failJob,
  type JobRow,
  jobs,
  PermanentError,
  recoverStuckJobs,
} from '@autologger/kernel';
import type { ExportJob } from '@autologger/knowledge';
import { runKnowledgeExport } from '@autologger/knowledge/ops/study';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, sqlClient } from './db.ts';
import { env } from './env.ts';
import { enqueueJob } from './hosts.ts';
import type { JobKind } from './kernel.ts';
import { runMigrations } from './migrate.ts';
import { runTranscribe, runYoutubeImport, transcribeFailed } from './recordingJobs.ts';

const handlers: Record<JobKind, (job: JobRow) => Promise<string>> = {
  doc_fetch: (job) => runDocFetch(job.payload as { documentId?: string }),
  doc_extract: (job) => runDocExtract(job.payload as { snapshotId?: string }),
  feed_poll: (job) => runFeedPoll(job.payload as { sourceId?: string }),
  async knowledge_export(job) {
    const r = await runKnowledgeExport(job.payload as ExportJob);
    // jobs.list shows it as the job's `release` (the web app's export history).
    const result = { branch: r.branch, tag: r.tag, commit: r.commit };
    await db
      .update(jobs)
      .set({ payload: sql`${jobs.payload} || ${JSON.stringify({ result })}::jsonb` })
      .where(eq(jobs.id, job.id));
    return `Pushed ${r.branch} and ${r.tag}`;
  },
  youtube_import: runYoutubeImport,
  transcribe: runTranscribe,
  // Waveform peaks are not drawn in Study (the media module's kind; never queued).
  waveform: async () => 'Skipped: Study draws no waveforms',
};

/** Called once a job has failed for good. */
const onFinalFailure: Partial<Record<JobKind, (job: JobRow, message: string) => Promise<void>>> = {
  transcribe: transcribeFailed,
};

/** Run one job to completion, recording success or failure (retried unless permanent). */
export async function runJob(job: JobRow): Promise<void> {
  try {
    const handler = handlers[job.kind as JobKind];
    if (!handler) throw new PermanentError(`Unknown job kind ${job.kind}.`);
    await completeJob(job, (await handler(job)) || 'Done');
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const retried = await failJob(job, message, e instanceof PermanentError).catch(() => true);
    if (!retried) await onFinalFailure[job.kind as JobKind]?.(job, message).catch(() => {});
    console.warn(`job ${job.id} (${job.kind}) failed: ${message}`);
  }
}

/** Queue a feed_poll for every due feed that has none queued or running. */
export async function scheduleFeeds(): Promise<number> {
  let queued = 0;
  for (const source of await dueFeeds()) {
    const [busy] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.kind, 'feed_poll'),
          inArray(jobs.status, ['queued', 'running']),
          sql`${jobs.payload}->>'sourceId' = ${source.id}`,
        ),
      )
      .limit(1);
    if (busy) continue;
    await enqueueJob(db, {
      kind: 'feed_poll',
      spaceId: source.spaceId,
      payload: { sourceId: source.id },
      actorId: null,
    });
    queued++;
  }
  return queued;
}

async function main(): Promise<void> {
  await runMigrations();
  await import('./ops/index.ts');
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.on(sig, () => {
      stopping = true;
    });
  let lastFeeds = 0;
  let lastRecover = 0;
  console.log('study worker started');
  while (!stopping) {
    const now = Date.now();
    if (now - lastRecover > 60_000) {
      lastRecover = now;
      await recoverStuckJobs().catch((e) => console.error('recover failed', e));
    }
    if (now - lastFeeds > env.feedTickSec * 1000) {
      lastFeeds = now;
      await scheduleFeeds().catch((e) => console.error('feed scheduling failed', e));
    }
    const job = await claimJob().catch((e) => {
      console.error('claim failed', e);
      return null;
    });
    if (job) await runJob(job);
    else await new Promise((r) => setTimeout(r, 2000));
  }
  await sqlClient.end();
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
