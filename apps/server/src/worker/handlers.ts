// Job handlers. The worker writes directly through `db` (no executeOp): these are machine
// writes attributed to the job's actor and are not recorded in the change log.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { TranscriptRule } from '@autologger/contract';
import { newId, PermanentError, setProgress } from '@autologger/kernel';
import {
  deleteObject,
  getObjectBytes,
  getObjectStream,
  presignServerGet,
  presignServerPut,
  putObjectBody,
  putObjectFromFile,
  requireStorage,
} from '@autologger/kernel/storage';
import {
  type ClipSource,
  commentsUnchanged,
  compilationKeyFor,
  compilationMessage,
  computePeaks,
  concatClips,
  downloadAudio,
  downloadSection,
  encodePeaks,
  fetchComments,
  ffmpegAvailable,
  HELPER_HINT,
  nextSegmentSlot,
  normalizeClip,
  peaksKeyFor,
  probeDuration,
  recordingKeyFor,
  resolveClipSources,
  STORED,
  toCommentRows,
  videoCommentCount,
  YoutubeAuthError,
  youtubeCookiesForShow,
} from '@autologger/media';
import {
  activateRun,
  describeRuleCounts,
  EditWriter,
  ensureMigrated,
  insertRun,
  JOB_RULES_BUDGET_MS,
  lockTranscript,
  recordingTurns,
  recordWorkerEdits,
  resolvedWords,
  resolveTranscript,
  ruleCounts,
  runBlobKey,
  runRules,
} from '@autologger/transcripts';
import { SttJobRequest, type SttJobStatus, TranscriptRun } from '@autologger/transcripts/contract';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { changeMessage, publish } from '../core/bus.ts';
import { db, schema } from '../db/client.ts';
import {
  embeddingsConfigured,
  env,
  storageConfigured,
  sttConfigured,
  transcriptionConfigured,
} from '../env.ts';
import {
  countKeyTerms,
  DEFAULT_TRANSCRIPTION_OPTIONS,
  deepgramToRun,
  describeGluedKeyTerms,
  describeKeyTermCounts,
  describeTranscriber,
  gluedKeyTerms,
  selectKeyTerms,
  type TranscriptionOptions,
  transcribeAudio,
} from '../media/deepgram.ts';
import {
  enqueueCommentsJob,
  enqueueEmbedJob,
  enqueueJob,
  type JobRow,
  toJob,
} from '../media/jobs.ts';
import {
  cancelSttJob,
  getSttJob,
  SttError,
  sttPollDelayMs,
  sttRetryable,
  submitSttJob,
} from '../media/stt.ts';
import { lockSession } from '../media.ts';
import { toAudioSegment } from '../ops/map.ts';
import { sessionTermsFor, syncTeamProfile } from '../transcription/profile.ts';
import { runEmbed } from './embed.ts';

const {
  audioSegments,
  compilations,
  jobs,
  sessions,
  shows,
  youtubeComments: commentsTable,
  youtubeCommentAnchors,
  youtubeCommentFetches,
} = schema;
type SegmentRow = typeof audioSegments.$inferSelect;

export interface Handler {
  run(job: JobRow): Promise<string | undefined>;
  /** Called once the job has failed for good. */
  onFinalFailure?(job: JobRow, message: string): Promise<void>;
}

function publishSegment(seg: SegmentRow): void {
  publish(
    `scope:session:${seg.sessionId}`,
    changeMessage('audio_segment', 'upsert', seg.id, toAudioSegment(seg)),
  );
}

async function updateSegment(
  id: string,
  set: Partial<typeof audioSegments.$inferInsert>,
): Promise<SegmentRow | null> {
  const [row] = await db.update(audioSegments).set(set).where(eq(audioSegments.id, id)).returning();
  if (row) publishSegment(row);
  return row ?? null;
}

/**
 * The transcription settings for a session, read when the job runs (not when it is queued) so
 * `media.retranscribe` picks up edits made since. Key terms are the session's (or a one-off list
 * given to `media.retranscribe`) followed by the show's; `deepgramUrl` keeps the first that fit.
 */
export async function transcriptionOptionsFor(
  sessionId: string,
  sessionTermsOverride?: string[],
): Promise<TranscriptionOptions> {
  const [row] = await db
    .select({
      smartFormat: shows.smartFormat,
      showTerms: shows.keyTerms,
      sessionTerms: sessions.keyTerms,
    })
    .from(sessions)
    .innerJoin(shows, eq(shows.id, sessions.showId))
    .where(eq(sessions.id, sessionId));
  if (!row) return DEFAULT_TRANSCRIPTION_OPTIONS;
  const sessionTerms = sessionTermsOverride ?? row.sessionTerms;
  return { smartFormat: row.smartFormat, keyTerms: [...sessionTerms, ...row.showTerms] };
}

/** The show's transcript replacement rules for a session, read when the job runs. */
export async function transcriptRulesFor(sessionId: string): Promise<TranscriptRule[]> {
  const [row] = await db
    .select({ rules: shows.transcriptRules })
    .from(sessions)
    .innerJoin(shows, eq(shows.id, sessions.showId))
    .where(eq(sessions.id, sessionId));
  return row?.rules ?? [];
}

const segmentIdOf = (job: JobRow) => (job.payload as { segmentId?: string }).segmentId;
/** One-off session key terms passed to `media.retranscribe`. */
const keyTermsOf = (job: JobRow) => (job.payload as { keyTerms?: string[] }).keyTerms;

/** What a transcribe job runs with: the job's overrides, else the session's, else the show's. */
export async function transcriptionSettingsFor(
  sessionId: string,
  payload: TranscribePayload = {},
): Promise<TranscriptionSettings | null> {
  const [row] = await db
    .select({
      teamId: shows.teamId,
      showEngine: shows.transcriptionEngine,
      showQuality: shows.transcriptionQuality,
      showStyle: shows.transcriptionStyle,
      engine: sessions.transcriptionEngine,
      quality: sessions.transcriptionQuality,
      style: sessions.transcriptionStyle,
    })
    .from(sessions)
    .innerJoin(shows, eq(shows.id, sessions.showId))
    .where(eq(sessions.id, sessionId));
  if (!row) return null;
  return {
    teamId: row.teamId,
    engine: payload.engine ?? row.engine ?? row.showEngine,
    quality: payload.quality ?? row.quality ?? row.showQuality,
    style: payload.style ?? row.style ?? row.showStyle ?? null,
  };
}

export interface TranscribePayload {
  segmentId?: string;
  keyTerms?: string[];
  engine?: 'deepgram' | 'stt';
  quality?: 'fast' | 'accurate';
  style?: 'verbatim' | 'clean';
  /** Set by the nightly accurate re-run. */
  rerun?: boolean;
  /**
   * stt: the service's job, kept so a recovered or retried job resumes polling it (and a run
   * already stored is not stored twice). `resubmits` and `submittedAt` (ms, first submit of this
   * run) survive restarts: they make the idempotency key and the STT_JOB_TIMEOUT_MIN deadline.
   */
  stt?: {
    jobId?: string;
    runId: string;
    profileVersion?: number;
    resubmits?: number;
    submittedAt?: number;
  };
}
export interface TranscriptionSettings {
  teamId: string;
  engine: 'deepgram' | 'stt';
  quality: 'fast' | 'accurate';
  style: 'verbatim' | 'clean' | null;
}

const payloadOf = (job: JobRow) => (job.payload ?? {}) as TranscribePayload;

async function savePayload(job: JobRow, patch: Partial<TranscribePayload>): Promise<void> {
  const payload = { ...payloadOf(job), ...patch };
  (job as { payload: unknown }).payload = payload;
  await db.update(jobs).set({ payload }).where(eq(jobs.id, job.id));
}

const STT_OUTPUTS: string[] = ['words', 'alternatives', 'speakers', 'spans', 'cutPoints', 'energy'];
/**
 * The audio and result URLs must outlive the service's queue wait and an accurate run of a long
 * episode. The service downloads the audio when it starts the job (and again if it restarts
 * mid-job and re-queues it), at most STT_JOB_TIMEOUT_MIN after the first submit, when AutoLogger
 * cancels it; every resubmit signs fresh URLs. So: the job timeout plus an hour, at least 12 h.
 */
const sttUrlTtlSec = () => Math.max(12 * 3600, Math.ceil(env.stt.jobTimeoutMin * 60) + 3600);

/**
 * Transcribe one recording with the stt service: sync the team profile, submit (or resume) the
 * service's job, poll it with backoff, then read and validate the run it PUT next to the audio.
 * Errors follow the contract: every job error code but `internal` is permanent; `profile_*`
 * re-sends the profile and resubmits (twice at most); `internal` and unknown codes are retried by
 * the job queue with a fresh service job; transport errors resume the same service job on the
 * next attempt. The deadline runs from the run's first submit (persisted). See transcripts-v2.md,
 * "Resume vs retry".
 */
async function transcribeWithStt(
  job: JobRow,
  seg: SegmentRow,
  settings: TranscriptionSettings,
  sessionTerms: string[],
): Promise<{ run: TranscriptRun; runId: string; blobKey: string; note: string }> {
  if (!sttConfigured)
    throw new PermanentError(
      'This show transcribes with stt, but the stt service is not configured on the worker (STT_URL).',
    );
  let state = payloadOf(job).stt;
  if (!state?.runId) {
    state = { runId: newId('run') };
    await savePayload(job, { stt: state });
  }
  const runId = state.runId;
  const resultKey = runBlobKey(seg.sessionId, runId);
  let profile = await syncTeamProfile(db, settings.teamId);
  const submit = async (): Promise<string> => {
    const resubmits = state!.resubmits ?? 0;
    const req = SttJobRequest.parse({
      mode: 'final',
      audio: {
        url: await presignServerGet(seg.objectKey, { ttlSec: sttUrlTtlSec() }),
        mimeType: seg.mimeType,
      },
      profile: { id: settings.teamId, version: profile.version },
      sessionTerms,
      outputs: STT_OUTPUTS,
      result: {
        putUrl: await presignServerPut(resultKey, {
          contentType: 'application/json',
          contentEncoding: 'gzip',
          ttlSec: sttUrlTtlSec(),
        }),
      },
      idempotencyKey: `${job.id}:${runId}:${resubmits}`,
      quality: settings.quality,
      ...(settings.style ? { style: settings.style } : {}),
    });
    const created = await submitSttJob(req).catch((e) => {
      throw sttFailure(e);
    });
    state = {
      ...state!,
      jobId: created.jobId,
      profileVersion: profile.version,
      submittedAt: state!.submittedAt ?? Date.now(),
    };
    await savePayload(job, { stt: state });
    return created.jobId;
  };
  /** Submit again (lost job, stale profile): a new idempotency key, the same deadline. */
  const resubmit = async (): Promise<string> => {
    state = { ...state!, resubmits: (state!.resubmits ?? 0) + 1 };
    return submit();
  };
  let sttJobId = state.jobId ?? (await submit());
  // From the run's first submit (persisted), so a resumed job does not get a fresh 6 h.
  const deadline = (state.submittedAt ?? Date.now()) + env.stt.jobTimeoutMin * 60_000;
  let polls = 0;
  let transportErrors = 0;
  let lastProgress = '';
  for (;;) {
    // Deleted while the service works on it (media.delete, or its session): stop the service job.
    const [still] = await db
      .select({ id: audioSegments.id })
      .from(audioSegments)
      .where(eq(audioSegments.id, seg.id));
    if (!still) {
      await cancelSttJob(sttJobId);
      throw new SegmentGone();
    }
    if (Date.now() > deadline) {
      await cancelSttJob(sttJobId);
      await savePayload(job, { stt: { runId: newId('run') } });
      throw new PermanentError(
        `stt did not finish within ${env.stt.jobTimeoutMin} min (STT_JOB_TIMEOUT_MIN); cancelled.`,
      );
    }
    let st: SttJobStatus;
    try {
      st = await getSttJob(sttJobId);
      transportErrors = 0;
    } catch (e) {
      if (e instanceof SttError && e.code === 'not_found' && (state.resubmits ?? 0) < 2) {
        // The service lost the job (restarted with a fresh store): submit it again.
        sttJobId = await resubmit();
        continue;
      }
      if (sttRetryable(e) && ++transportErrors <= 10) {
        await sleep(sttPollDelayMs(polls++));
        continue;
      }
      throw sttFailure(e);
    }
    if (st.status === 'done') break;
    if (st.status === 'failed' || st.status === 'cancelled') {
      const code = st.error?.code ?? (st.status === 'cancelled' ? 'cancelled' : 'internal');
      if (
        (code === 'profile_not_found' || code === 'profile_stale') &&
        (state.resubmits ?? 0) < 2
      ) {
        profile = await syncTeamProfile(db, settings.teamId, { force: true });
        sttJobId = await resubmit();
        continue;
      }
      // A retry must not resume this finished service job: start from a fresh run next time.
      await savePayload(job, { stt: { runId: newId('run') } });
      if (st.status === 'cancelled')
        throw new PermanentError('The stt job was cancelled on the service.');
      throw sttFailure(new SttError(code, `stt ${code}: ${st.error?.message ?? code}`));
    }
    const pct = Math.round(st.progress * 100);
    const progress = `stt ${settings.quality}: ${st.stage ?? st.status} ${pct}%${st.etaSec ? `, about ${Math.ceil(st.etaSec / 60)} min left` : ''}`;
    if (progress !== lastProgress) {
      lastProgress = progress;
      await setProgress(job, progress);
    }
    await sleep(sttPollDelayMs(polls++));
  }
  await setProgress(job, 'Reading the stt result');
  const bytes = await getObjectBytes(resultKey);
  if (!bytes) throw new Error(`stt finished but its result ${resultKey} is not in storage.`);
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : Buffer.from(bytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new PermanentError('The stt result is not valid JSON.');
  }
  const checked = TranscriptRun.safeParse(parsed);
  if (!checked.success) {
    await deleteObject(resultKey).catch(() => {});
    await savePayload(job, { stt: { runId: newId('run') } });
    const issue = checked.error.issues[0];
    throw new PermanentError(
      `The stt result does not match TranscriptRun v1 (${issue?.path.join('.') || 'root'}: ${issue?.message ?? 'invalid'}).`,
    );
  }
  const run = checked.data;
  const note = `transcriber: stt ${run.model}${run.modelVersion ? `@${run.modelVersion}` : ''} (${settings.quality}${settings.style ? `, ${settings.style}` : ''}), profile v${profile.version} with ${profile.terms} terms`;
  return { run, runId, blobKey: resultKey, note };
}

/** The recording was deleted while its stt job ran (the service job is cancelled). */
class SegmentGone extends Error {}

/** A run is already stored (an earlier attempt stored it, then failed after the commit). */
async function runStored(runId: string): Promise<boolean> {
  const [r] = await db
    .select({ id: schema.sttRuns.id })
    .from(schema.sttRuns)
    .where(eq(schema.sttRuns.id, runId));
  return Boolean(r);
}

const isUniqueViolation = (e: unknown) =>
  ((e as { cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code) === '23505';

/** What follows a stored run outside its transaction: embedding, and telling the clients. */
async function afterRunStored(job: JobRow, sessionId: string): Promise<void> {
  if (embeddingsConfigured) await enqueueEmbedJob(db, sessionId, job.actorId);
  const topic = `scope:session:${sessionId}` as const;
  publish(topic, { type: 'invalidate', entity: 'transcript' });
  publish(topic, { type: 'invalidate', entity: 'session' });
  publish(topic, { type: 'invalidate', entity: 'change' });
}

/** A service error as the queue should treat it: retried, or failed for good. */
function sttFailure(e: unknown): Error {
  if (sttRetryable(e)) return e instanceof Error ? e : new Error(String(e));
  return new PermanentError((e as Error).message ?? String(e));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const transcribe: Handler = {
  async run(job) {
    if (!transcriptionConfigured)
      throw new PermanentError(
        'Transcription is not configured on the worker (DEEPGRAM_API_KEY or STT_URL, and storage).',
      );
    const segmentId = segmentIdOf(job);
    if (!segmentId) throw new PermanentError('Job payload has no segmentId.');
    const [seg] = await db.select().from(audioSegments).where(eq(audioSegments.id, segmentId));
    if (!seg) return 'Audio segment was deleted';
    if (seg.status === 'uploading')
      throw new PermanentError('The audio segment has not finished uploading.');
    const settings = await transcriptionSettingsFor(seg.sessionId, payloadOf(job));
    if (!settings) return 'Session was deleted';

    await updateSegment(seg.id, { status: 'transcribing', error: null });
    await setProgress(job, 'Transcribing');
    let run: TranscriptRun;
    let runId: string;
    let blobKey: string | null;
    let transcriberNote: string | null;
    let keyTerms: string[];
    let quality: 'fast' | 'accurate' | null = null;
    if (settings.engine === 'stt') {
      // A retry after the run was stored (the job failed later, e.g. queueing the embed job):
      // the work is done, only what follows the commit is left.
      const storedId = payloadOf(job).stt?.runId;
      if (storedId && (await runStored(storedId))) {
        await afterRunStored(job, seg.sessionId);
        return `Run ${storedId} was already stored by an earlier attempt`;
      }
      keyTerms = await sessionTermsFor(db, seg.sessionId, keyTermsOf(job));
      try {
        ({
          run,
          runId,
          blobKey,
          note: transcriberNote,
        } = await transcribeWithStt(job, seg, settings, keyTerms));
      } catch (e) {
        if (e instanceof SegmentGone) return 'Audio segment was deleted';
        throw e;
      }
      quality = settings.quality;
    } else {
      if (!env.deepgramApiKey)
        throw new PermanentError('Deepgram is not configured on the worker (DEEPGRAM_API_KEY).');
      const opts = await transcriptionOptionsFor(seg.sessionId, keyTermsOf(job));
      keyTerms = opts.keyTerms;
      const { body, size } = await getObjectStream(seg.objectKey);
      const resp = await transcribeAudio(env.deepgramApiKey!, body, seg.mimeType, size, opts);
      runId = newId('run');
      run = deepgramToRun(resp);
      transcriberNote = describeTranscriber(resp);
      // The full run (all it says, beyond the words the database keeps) next to the audio. Losing
      // it only loses what the database does not keep, so a failed upload doesn't fail the job.
      blobKey = storageConfigured ? runBlobKey(seg.sessionId, runId) : null;
      if (blobKey)
        await putObjectBody(blobKey, gzipSync(JSON.stringify(run)), 'application/gzip').catch(
          (e) => {
            console.warn(`transcribe: could not store run ${runId}: ${(e as Error).message}`);
            blobKey = null;
          },
        );
    }
    const rules = await transcriptRulesFor(seg.sessionId);
    if (rules.length) await setProgress(job, 'Applying replacement rules');

    const done = await db
      .transaction(async (tx) => {
        // A pre-v2 transcript becomes runs + edits first, so its edits re-anchor onto this run.
        await ensureMigrated(tx, seg.sessionId);
        await lockTranscript(tx, seg.sessionId);
        const [still] = await tx
          .select()
          .from(audioSegments)
          .where(eq(audioSegments.id, seg.id))
          .for('update');
        if (!still) return null;
        const row = await insertRun(tx, {
          id: runId,
          sessionId: seg.sessionId,
          audioSegmentId: seg.id,
          kind: 'final',
          run,
          blobKey,
          createdBy: job.actorId,
          quality,
        });
        // Becomes the recording's transcript; earlier edits are re-anchored onto it (never lost).
        const anchored = await activateRun(tx, row);
        // The show's replacement rules, as edits on this recording's turns (undoable one by one).
        const turns = await recordingTurns(tx, seg.id);
        let counts = ruleCounts(rules, []);
        let skipped: TranscriptRule[] = [];
        if (rules.length && turns.length) {
          const ran = await runRules(
            tx,
            turns.map((t) => t.text),
            rules,
            { budgetMs: JOB_RULES_BUDGET_MS, onError: 'skip' },
          );
          counts = ruleCounts(rules, ran.counts);
          skipped = ran.skipped.map((x) => rules[x.index]!);
          const { lanes } = await resolvedWords(tx, seg.sessionId);
          const writer = new EditWriter(
            tx,
            seg.sessionId,
            lanes,
            { userId: job.actorId, via: 'worker' },
            () => '',
          );
          for (const [i, t] of turns.entries()) {
            const text = ran.texts[i]!.trim();
            if (!text || text === t.text || !t.words.length) continue;
            const [i0, i1] = writer.range(
              t.lane,
              (t.words[0]!.s + t.words[0]!.e) / 2,
              (t.words.at(-1)!.s + t.words.at(-1)!.e) / 2,
            );
            await writer.text(t.lane, i0, i1, text.split(/\s+/).filter(Boolean));
          }
          if (writer.rows.length) {
            await resolveTranscript(tx, seg.sessionId);
            // In the change log as the worker's (one group per job), so each can be undone.
            await recordWorkerEdits(tx, writer.rows, {
              sessionId: seg.sessionId,
              actorId: job.actorId,
            });
          }
        }
        const texts = (await recordingTurns(tx, seg.id)).map((t) => t.text);
        const duration = run.durationSec;
        const [updated] = await tx
          .update(audioSegments)
          .set({
            status: 'transcribed',
            error: null,
            ...(seg.durationSec === null && typeof duration === 'number'
              ? { durationSec: duration }
              : {}),
          })
          .where(eq(audioSegments.id, seg.id))
          .returning();
        return { updated: updated!, anchored, counts, skipped, texts, words: row.stats.words };
      })
      .catch(async (e) => {
        // Another attempt stored this run first (same run id): it is done, not failed.
        if (isUniqueViolation(e) && (await runStored(runId))) return 'stored' as const;
        throw e;
      });
    if (done === 'stored') {
      await afterRunStored(job, seg.sessionId);
      return `Run ${runId} was already stored by an earlier attempt`;
    }
    if (!done) {
      if (blobKey) await deleteObject(blobKey).catch(() => {});
      return 'Audio segment was deleted';
    }
    publishSegment(done.updated);
    // New words to search by meaning (and comments to match against them); clients refetch.
    await afterRunStored(job, seg.sessionId);
    const { applied, conflict, satisfied } = done.anchored;
    const notes = [
      describeRuleCounts(done.counts, done.skipped),
      applied + conflict + satisfied
        ? `edits kept: ${applied} re-applied, ${satisfied} already right${conflict ? `, ${conflict} in conflict (transcript_review)` : ''}`
        : null,
      describeKeyTermCounts(countKeyTerms(done.texts, selectKeyTerms(keyTerms))),
      describeGluedKeyTerms(gluedKeyTerms(done.texts, selectKeyTerms(keyTerms))),
      transcriberNote,
    ].filter(Boolean);
    return `Transcribed ${done.words} word${done.words === 1 ? '' : 's'} in ${done.texts.length} turn${done.texts.length === 1 ? '' : 's'}${notes.map((n) => `; ${n}`).join('')}`;
  },
  async onFinalFailure(job, message) {
    const segmentId = segmentIdOf(job);
    if (!segmentId) return;
    const row = await updateSegment(segmentId, { status: 'failed', error: message.slice(0, 1000) });
    if (row) publish(`scope:session:${row.sessionId}`, { type: 'invalidate', entity: 'session' });
  },
};

const youtubeImport: Handler = {
  async run(job) {
    requireStorage();
    const url = (job.payload as { url?: string }).url;
    if (!url || !job.sessionId) throw new PermanentError('Job payload has no url or session.');
    const sessionId = job.sessionId;
    const [session] = await db
      .select({
        id: sessions.id,
        episodeDate: sessions.episodeDate,
        createdAt: sessions.createdAt,
        showId: sessions.showId,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (!session) return 'Session was deleted';

    await setProgress(job, 'Downloading from YouTube');
    const dl = await downloadAudio(env.ytDlpPath, url, await youtubeCookiesForShow(session.showId));
    try {
      const segmentId = newId('aud');
      const objectKey = recordingKeyFor(sessionId, segmentId, dl.ext);
      await setProgress(job, 'Storing audio');
      const size = await putObjectFromFile(objectKey, dl.path, dl.mimeType);

      const { seg, transcribeJob, waveformJob, commentsJob } = await db.transaction(async (tx) => {
        await lockSession(tx, sessionId);
        const slot = await nextSegmentSlot(tx, sessionId);
        const [seg] = await tx
          .insert(audioSegments)
          .values({
            id: segmentId,
            sessionId,
            ordinal: slot.ordinal,
            startSec: 0,
            durationSec: dl.durationSec,
            mimeType: dl.mimeType,
            origin: 'youtube',
            fileName: dl.title,
            sourceUrl: url,
            objectKey,
            sizeBytes: size,
            status: 'ready',
            createdBy: job.actorId,
          })
          .returning();
        // The upload date replaces the date only while it is still the default (creation day).
        const defaultDate =
          !session.episodeDate ||
          session.episodeDate === session.createdAt.toISOString().slice(0, 10);
        await tx
          .update(sessions)
          .set({
            sourceKind: 'youtube',
            sourceUrl: url,
            ...(dl.uploadDate && defaultDate ? { episodeDate: dl.uploadDate } : {}),
            updatedAt: sql`now()`,
          })
          .where(eq(sessions.id, sessionId));
        const transcribeJob =
          transcriptionConfigured && (job.payload as { transcribe?: boolean }).transcribe !== false
            ? await enqueueJob(
                tx,
                { kind: 'transcribe', sessionId, actorId: job.actorId, payload: { segmentId } },
                { after: job },
              )
            : null;
        const waveformJob = await enqueueJob(
          tx,
          { kind: 'waveform', sessionId, actorId: job.actorId, payload: { segmentId } },
          { after: job },
        );
        const maxComments = (job.payload as { comments?: number }).comments;
        // Reuses a fetch already queued for the session (media.importComments meanwhile).
        const commentsJob = maxComments
          ? (
              await enqueueCommentsJob(tx, {
                kind: 'youtube_comments',
                sessionId,
                actorId: job.actorId,
                payload: { url, maxComments },
              })
            ).job
          : null;
        return { seg: seg!, transcribeJob, waveformJob, commentsJob };
      });
      const topic = `scope:session:${sessionId}` as const;
      publishSegment(seg);
      for (const j of [transcribeJob, waveformJob, commentsJob])
        if (j) publish(topic, changeMessage('job', 'upsert', j.id, toJob(j)));
      publish(topic, { type: 'invalidate', entity: 'session' });
      return transcribeJob ? 'Imported; transcription queued' : 'Imported';
    } finally {
      await dl.cleanup();
    }
  },
};

/** yt-dlp time allowed per comment fetch: YouTube serves about 20 comments per request. */
const commentsTimeoutMs = (max: number) => 120_000 + max * 150;
/** Rows per insert statement (Postgres caps bind parameters at 65535). */
const INSERT_CHUNK = 500;

/** The import helper downloads videos, not comments: a comment job's error doesn't point there. */
function withoutHelperHint(e: YoutubeAuthError): YoutubeAuthError {
  e.message = e.message.replace(` ${HELPER_HINT}`, '');
  return e;
}

const youtubeComments: Handler = {
  async run(job) {
    const { url, maxComments, force } = job.payload as {
      url?: string;
      maxComments?: number;
      force?: boolean;
    };
    if (!url || !job.sessionId || !maxComments)
      throw new PermanentError('Job payload has no url, maxComments or session.');
    const sessionId = job.sessionId;
    const [session] = await db
      .select({ showId: sessions.showId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (!session) return 'Session was deleted';

    const cookies = await youtubeCookiesForShow(session.showId);
    // A refresh of a video whose comment count hasn't moved changes nothing: one cheap request
    // instead of every comment page.
    const [last] = await db
      .select()
      .from(youtubeCommentFetches)
      .where(eq(youtubeCommentFetches.sessionId, sessionId));
    // Read on the first fetch too, as the baseline for later refreshes. A sign-in error here is
    // the same one the fetch would hit, so it fails the job; anything else just means unknown.
    await setProgress(job, 'Checking the comment count');
    const count = await videoCommentCount(env.ytDlpPath, url, { timeoutMs: 60_000, cookies }).catch(
      (e: unknown) => {
        if (e instanceof YoutubeAuthError) throw withoutHelperHint(e);
        return null;
      },
    );
    if (last && !force && commentsUnchanged(last.videoCommentCount, count))
      return `Unchanged: ${count} comments on YouTube, ${last.storedCount} stored ${last.fetchedAt.toISOString().slice(0, 10)}`;

    await setProgress(job, `Fetching up to ${maxComments} comments from YouTube`);
    const fetched = await fetchComments(env.ytDlpPath, url, {
      max: maxComments,
      timeoutMs: commentsTimeoutMs(maxComments),
      cookies,
    }).catch((e: unknown) => {
      throw e instanceof YoutubeAuthError ? withoutHelperHint(e) : e;
    });
    // Video time is session time for YouTube imports; drop timestamps past the video's end.
    let durationSec = fetched.durationSec;
    if (durationSec === null) {
      const [seg] = await db
        .select({ d: sql<number | null>`max(${audioSegments.durationSec})` })
        .from(audioSegments)
        .where(eq(audioSegments.sessionId, sessionId));
      durationSec = seg?.d ?? null;
    }
    const rows = toCommentRows(fetched.comments, durationSec);

    await setProgress(job, `Storing ${rows.length} comments`);
    const fetchedAt = new Date();
    const stored = await db.transaction(async (tx) => {
      const [alive] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .for('update');
      if (!alive) return false;
      // A refetch replaces the snapshot (anchors cascade).
      await tx.delete(commentsTable).where(eq(commentsTable.sessionId, sessionId));
      const anchors: (typeof youtubeCommentAnchors.$inferInsert)[] = [];
      const values = rows.map(({ anchors: a, ...r }) => {
        const id = newId('ycm');
        for (const x of a) anchors.push({ id: newId('yca'), commentRowId: id, sessionId, ...x });
        return { id, sessionId, fetchedAt, ...r };
      });
      for (let i = 0; i < values.length; i += INSERT_CHUNK)
        await tx.insert(commentsTable).values(values.slice(i, i + INSERT_CHUNK));
      for (let i = 0; i < anchors.length; i += INSERT_CHUNK)
        await tx.insert(youtubeCommentAnchors).values(anchors.slice(i, i + INSERT_CHUNK));
      const fetch = { videoCommentCount: count, storedCount: rows.length, fetchedAt };
      await tx
        .insert(youtubeCommentFetches)
        .values({ sessionId, ...fetch })
        .onConflictDoUpdate({ target: youtubeCommentFetches.sessionId, set: fetch });
      return anchors.length;
    });
    if (stored === false) return 'Session was deleted';
    const timestamped = rows.filter((r) => r.anchors.length).length;
    return `Stored ${rows.length} comment${rows.length === 1 ? '' : 's'}; ${timestamped} with timestamps (${stored} timestamp${stored === 1 ? '' : 's'})`;
  },
};

const waveform: Handler = {
  async run(job) {
    requireStorage();
    const segmentId = segmentIdOf(job);
    if (!segmentId) throw new PermanentError('Job payload has no segmentId.');
    const [seg] = await db.select().from(audioSegments).where(eq(audioSegments.id, segmentId));
    if (!seg) return 'Audio segment was deleted';
    if (!(STORED as readonly string[]).includes(seg.status))
      throw new PermanentError(`The audio segment is ${seg.status}, not stored audio.`);
    if (!(await ffmpegAvailable(env.ffmpegPath))) {
      // Not a failure of the audio: done with a note, and a worker that has ffmpeg picks the
      // segment up again at startup (backfillWaveforms).
      const note = `Skipped: ffmpeg not found on the worker (FFMPEG_PATH=${env.ffmpegPath})`;
      console.warn(`job ${job.id} (waveform): ${note}`);
      return note;
    }

    await setProgress(job, 'Computing waveform');
    const { peaks, durationSec } = await computePeaks(
      env.ffmpegPath,
      await presignServerGet(seg.objectKey),
    );
    const key = peaksKeyFor(seg.sessionId, seg.id);
    await putObjectBody(key, encodePeaks(peaks, durationSec), 'application/json');
    const row = await updateSegment(seg.id, {
      peaksKey: key,
      ...(seg.durationSec === null && durationSec > 0 ? { durationSec } : {}),
    });
    if (!row) {
      await deleteObject(key).catch(() => {});
      return 'Audio segment was deleted';
    }
    return `Waveform: ${peaks.length} peaks over ${Math.round(durationSec)} s`;
  },
};

/**
 * Queue a waveform job for stored audio without peaks: segments from before waveforms existed,
 * and ones whose job was skipped on a worker without ffmpeg. Segments with a queued, running or
 * failed waveform job are left alone (a failed one is not retried on every restart; users retry it
 * with media.rewaveform). Runs at
 * worker startup when ffmpeg is available; an advisory lock keeps simultaneous starts from
 * queueing twice. Queues at most BACKFILL_MAX per run. Returns the number of jobs queued.
 */
/** Waveform jobs one backfill queues at most; the next worker start continues. */
export const BACKFILL_MAX = 200;

export async function backfillWaveforms(): Promise<number> {
  const queued = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('autologger:waveform-backfill'))`);
    const rows = await tx
      .select({ id: audioSegments.id, sessionId: audioSegments.sessionId })
      .from(audioSegments)
      .where(
        and(
          isNull(audioSegments.peaksKey),
          inArray(audioSegments.status, [...STORED]),
          sql`not exists (select 1 from ${jobs} j where j.kind = 'waveform'
            and j.status in ('queued', 'running', 'failed')
            and j.payload->>'segmentId' = ${audioSegments.id})`,
        ),
      )
      .orderBy(audioSegments.createdAt)
      .limit(BACKFILL_MAX);
    const base = Date.now();
    const out: JobRow[] = [];
    for (const [i, r] of rows.entries()) {
      out.push(
        await enqueueJob(
          tx,
          { kind: 'waveform', sessionId: r.sessionId, actorId: null, payload: { segmentId: r.id } },
          { at: new Date(base + i) },
        ),
      );
    }
    return out;
  });
  for (const j of queued)
    publish(`scope:session:${j.sessionId}`, changeMessage('job', 'upsert', j.id, toJob(j)));
  return queued.length;
}

const compilationIdOf = (job: JobRow) => (job.payload as { compilationId?: string }).compilationId;

type CompilationRow = typeof compilations.$inferSelect;

/** Update a compilation and tell the show (web list, compilations.get waiters). Null: deleted. */
async function updateCompilation(
  id: string,
  set: Partial<typeof compilations.$inferInsert>,
): Promise<CompilationRow | null> {
  const [row] = await db
    .update(compilations)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(compilations.id, id))
    .returning();
  if (row) publish(`scope:show:${row.showId}`, compilationMessage(row.showId, row.id, row.status));
  return row ?? null;
}

/** Thrown between steps when the compilation was deleted meanwhile; ends the job quietly. */
class CompilationGone extends Error {}

const compile: Handler = {
  async run(job) {
    requireStorage();
    const compilationId = compilationIdOf(job);
    if (!compilationId) throw new PermanentError('Job payload has no compilationId.');
    const [found] = await db.select().from(compilations).where(eq(compilations.id, compilationId));
    if (!found) return 'Compilation was deleted';
    if (!env.youtubeEnabled)
      throw new PermanentError('YouTube downloads are disabled on the worker (YOUTUBE_IMPORT).');
    if (!(await ffmpegAvailable(env.ffmpegPath)))
      throw new PermanentError(`ffmpeg not found on the worker (FFMPEG_PATH=${env.ffmpegPath}).`);

    const clips = found.clips;
    const n = clips.length;
    const step = async (progress: string) => {
      await setProgress(job, progress);
      const row = await updateCompilation(compilationId, {
        status: 'running',
        progress,
        error: null,
      });
      if (!row) throw new CompilationGone();
    };

    const dir = await mkdtemp(join(tmpdir(), 'autologger-compile-'));
    try {
      await step(`clip 0/${n}: starting`);
      // Sessions may have been re-imported or deleted since the compilation was created.
      const sources = await resolveClipSources(db, clips, found.showId);
      const bad = sources.findIndex((s) => 'error' in s);
      if (bad !== -1)
        throw new PermanentError(
          `Clip ${bad + 1} cannot be compiled any more: ${(sources[bad] as { error: string }).error}.`,
        );
      const parts: string[] = [];
      for (const [i, src] of (sources as ClipSource[]).entries()) {
        await step(`clip ${i + 1}/${n}: downloading`);
        const raw = await downloadSection(
          env.ytDlpPath,
          env.ffmpegPath,
          src.url,
          src.fromSec,
          src.toSec,
          dir,
          `raw-${i}`,
          await youtubeCookiesForShow(found.showId),
        );
        await step(`clip ${i + 1}/${n}: encoding`);
        const part = join(dir, `part-${String(i).padStart(3, '0')}.mp4`);
        await normalizeClip(env.ffmpegPath, raw, part, src.toSec - src.fromSec);
        await rm(raw, { force: true });
        parts.push(part);
      }
      await step(`clip ${n}/${n}: joining`);
      const out = join(dir, 'compilation.mp4');
      await concatClips(env.ffmpegPath, parts, join(dir, 'parts.txt'), out);
      const measured = await probeDuration(env.ffmpegPath, out);
      await step('Storing video');
      const key = compilationKeyFor(found.showId, compilationId);
      const size = await putObjectFromFile(key, out, 'video/mp4');
      const row = await updateCompilation(compilationId, {
        status: 'ready',
        progress: null,
        error: null,
        objectKey: key,
        sizeBytes: size,
        ...(measured ? { durationSec: measured } : {}),
      });
      if (!row) {
        await deleteObject(key).catch(() => {});
        return 'Compilation was deleted';
      }
      return `Compiled ${n} clip${n === 1 ? '' : 's'}, ${Math.round(row.durationSec)} s, ${Math.round(size / 1024 / 1024)} MB`;
    } catch (e) {
      if (e instanceof CompilationGone) return 'Compilation was deleted';
      // Retried unless permanent or out of attempts (then onFinalFailure marks it failed).
      await updateCompilation(compilationId, {
        status: 'queued',
        progress: `Retrying after an error: ${(e as Error).message}`.slice(0, 1000),
      }).catch(() => {});
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  },
  async onFinalFailure(job, message) {
    const compilationId = compilationIdOf(job);
    if (!compilationId) return;
    await updateCompilation(compilationId, {
      status: 'failed',
      progress: null,
      error: message.slice(0, 1000),
    });
  },
};

export const handlers: Record<JobRow['kind'], Handler> = {
  transcribe,
  youtube_import: youtubeImport,
  waveform,
  compile,
  youtube_comments: youtubeComments,
  embed: { run: runEmbed },
};
