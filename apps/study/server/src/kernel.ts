// Study as a kernel variant: its types (op inputs and outputs, database, change entities, job
// kinds) and the hooks it gives the kernel at startup. Mirrors apps/server/src/kernel.ts.

import { configureEmbeddings, configureKernel, scopeTopic } from '@autologger/kernel';
import { configureStorage } from '@autologger/kernel/storage';
import type { Sql } from 'postgres';
import { type StudyCompactOpOutputs, type StudyOpOutputs, studyOpInputs } from './contract.ts';
import type { Db } from './db.ts';
import { env, storageConfigured } from './env.ts';

/** Background job kinds (handlers in worker.ts). */
export const JOB_KINDS = [
  'doc_fetch',
  'doc_extract',
  'feed_poll',
  'knowledge_export',
  'youtube_import',
  'transcribe',
  // The media module's kind (its activeTranscribeJob helper names it); Study never queues it.
  'waveform',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export type ChangeEntity =
  | 'space'
  | 'space_proposals'
  | 'document'
  | 'doc_source'
  | 'wiki_page'
  | 'wiki_gate_result'
  | 'wiki_approval'
  | 'recording'
  // The transcripts module's entities (transcript.* edits; show_transcription is never written:
  // Study does not mount transcript.promote).
  | 'transcript_edit'
  | 'session_speaker'
  | 'stt_run'
  | 'transcript_segment'
  | 'show_transcription';

/** Realtime messages: Study's web app refetches on these (no socket yet; in-process only). */
export type StudyBusMessage = { type: 'invalidate'; entity: string; id?: string };

declare module '@autologger/kernel' {
  interface Names {
    changeEntity: ChangeEntity;
    jobKind: JobKind;
  }
  interface Register {
    inputs: typeof studyOpInputs;
    outputs: StudyOpOutputs;
    compactOutputs: StudyCompactOpOutputs;
    db: Db;
    busMessage: StudyBusMessage;
    device: { id: string };
  }
}

/** Called once by db.ts when the database client exists. */
export function setupKernel(db: Db, sqlClient: Sql): void {
  configureKernel({
    db,
    sqlClient,
    opInputs: studyOpInputs,
    // A space's changes invalidate its change list.
    changeHint: (c) =>
      c.showId ? [scopeTopic('space', c.showId), { type: 'invalidate', entity: 'change' }] : null,
  });
  configureEmbeddings(() => null);
  // Object storage (raw document bytes, wiki uploads): off until S3 is configured.
  configureStorage(() =>
    storageConfigured
      ? {
          endpoint: env.s3.endpoint!,
          publicEndpoint: env.s3.publicEndpoint!,
          region: env.s3.region,
          bucket: env.s3.bucket!,
          accessKeyId: env.s3.accessKeyId ?? '',
          secretAccessKey: env.s3.secretAccessKey ?? '',
          forcePathStyle: env.s3.forcePathStyle,
        }
      : null,
  );
}
