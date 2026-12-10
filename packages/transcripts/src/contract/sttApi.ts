// The HTTP API of the transcription service (apps/stt), as AutoLogger will call it in transcripts
// v2 phase 2: team profiles, jobs, callbacks and query embeddings. Contract types only (zod, web-safe);
// apps/stt's pydantic models (apps/stt/src/stt/schemas.py) mirror them. Decisions behind these
// shapes: apps/stt/CONTRACT-NOTES.md; the design: docs/developers/transcripts-v2.md, "`~/stt` API".

import { z } from 'zod';
import { TranscriptRuleInput } from './transcriptRules.ts';
import { TranscriptRunStats } from './transcriptRun.ts';

// ---------------------------------------------------------------------------------------------
// Profiles: PUT/GET/DELETE /v1/profiles/{profileId} (one per team; AutoLogger is the source)

/**
 * One enrolled voiceprint: base64 little-endian float16, L2-normalized. A plain string takes the
 * model from `speakers[].model`; prints from a model other than the service's own
 * (`GET /healthz` → `speakerModel`) are skipped.
 */
export const SttVoiceprint = z.union([
  z.string().max(10_000),
  z.object({ v: z.string().max(10_000), model: z.string().max(200).optional() }),
]);
export type SttVoiceprint = z.infer<typeof SttVoiceprint>;

export const SttProfile = z.object({
  /** Names and jargon, highest `weight` first matters: the fast model boosts the first 500
   * phrases, the accurate model reads the first 150 as context. See apps/stt/docs/profiles.md. */
  vocabulary: z
    .array(
      z.object({
        term: z.string().min(1).max(200),
        soundsLike: z.array(z.string().max(200)).max(20).optional(),
        weight: z.number().optional(),
      }),
    )
    .max(5000)
    .default([]),
  speakers: z
    .array(
      z.object({
        /** The team speaker id (`speakers.id`); comes back as `match.speakerId` in runs. */
        id: z.string().min(1).max(128),
        embeddings: z.array(SttVoiceprint).max(50).default([]),
        /** Model of the plain-string prints. */
        model: z.string().max(200).optional(),
      }),
    )
    .max(1000)
    .default([]),
  /** Promoted edits: `heard` (as the model writes it) → `meant`. Applied word by word. */
  corrections: z
    .array(
      z.object({
        heard: z.string().min(1).max(200),
        meant: z.string().max(200),
        context: z.string().max(500).optional(),
      }),
    )
    .max(5000)
    .default([]),
  /** Show rules. AutoLogger applies them itself (as edits); the service only uses the
   * replacement text of literal rules as biasing phrases. */
  rules: z.array(TranscriptRuleInput).max(500).default([]),
});
export type SttProfile = z.infer<typeof SttProfile>;

/** PUT → the version the service assigned (an identical re-PUT keeps it). */
export const SttProfilePutResponse = z.object({ version: z.number().int().min(1) });
export const SttProfileGetResponse = z.object({
  version: z.number().int().min(1),
  adapterStatus: z.enum(['none', 'training', 'ready']),
  counts: z.record(z.string(), z.number().int()).optional(),
});

// ---------------------------------------------------------------------------------------------
// Jobs: POST /v1/jobs, GET /v1/jobs/{jobId}, POST /v1/jobs/{jobId}/cancel

export const STT_JOB_STATUSES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
export const SttJobStatusName = z.enum(STT_JOB_STATUSES);

/**
 * Failure codes. Every code except `internal` is permanent: resubmitting the same job fails the
 * same way. `internal` is an unexpected failure and may or may not be transient (the Deepgram
 * backend also uses it for a permanent misconfiguration), so retry it a bounded number of times.
 * `profile_not_found` and `profile_stale` mean "PUT the profile, then submit again".
 * `engine_unavailable` and `unsupported_mode` are also returned synchronously by POST /v1/jobs
 * (HTTP 422).
 */
export const STT_ERROR_CODES = [
  'audio_fetch_failed',
  'audio_too_large',
  'audio_unreadable',
  'audio_empty',
  'profile_not_found',
  'profile_stale',
  'result_upload_rejected',
  'deepgram_rejected',
  'unsupported_mode',
  'engine_unavailable',
  'no_backend',
  'internal',
] as const;
export const SttErrorCode = z.enum(STT_ERROR_CODES);
/** Codes only the HTTP API answers with (besides `engine_unavailable` and `unsupported_mode`). */
export const STT_API_ERROR_CODES = [
  'unauthorized',
  'not_found',
  'embedding_space_unavailable',
] as const;
/** Error body of API responses and failed jobs. Unknown codes may appear: treat them as `internal`. */
export const SttError = z.object({ code: z.string().max(64), message: z.string().max(2000) });

/** Outputs a job may ask for; unknown ones are ignored, unfilled ones are omitted from the run. */
export const STT_OUTPUTS = [
  'words',
  'alternatives',
  'speakers',
  'spans',
  'cutPoints',
  'energy',
  'textEmbeddings',
  'audioEmbeddings',
] as const;

export const SttJobRequest = z.object({
  mode: z.enum(['final', 'chunk']).default('final'),
  audio: z.object({
    /** Presigned GET URL; the service never holds AutoLogger credentials. */
    url: z.string().url(),
    mimeType: z.string().max(100).optional(),
    /** Multitrack hints (optional extra). */
    channels: z
      .array(
        z.object({ index: z.number().int().min(0), speakerId: z.string().max(128).optional() }),
      )
      .optional(),
  }),
  video: z.object({ url: z.string().url() }).optional(),
  /** `version` is a minimum: an older profile on the service fails the job with `profile_stale`. */
  profile: z
    .object({ id: z.string().max(128), version: z.number().int().min(1).optional() })
    .optional(),
  sessionTerms: z.array(z.string().max(200)).max(200).default([]),
  /** Chunk mode only (phase 4). */
  chunk: z
    .object({
      index: z.number().int().min(0),
      offsetSec: z.number().min(0).default(0),
      prevState: z.string().max(1_000_000).optional(),
    })
    .optional(),
  outputs: z.array(z.string().max(40)).default(['words', 'speakers', 'spans']),
  /** Presigned PUT URL for the run. The service PUTs gzip JSON with `Content-Type:
   * application/json` and `Content-Encoding: gzip`: presign so those headers are allowed. */
  result: z.object({ putUrl: z.string().url() }),
  callback: z.object({ url: z.string().url(), secret: z.string().min(1).max(200) }).optional(),
  /** `auto` (default): the service's own models, falling back to Deepgram when they fail. */
  engine: z.enum(['auto', 'local', 'deepgram']).optional(),
  /** A retried POST with the same key returns the same job instead of transcribing twice. */
  idempotencyKey: z.string().max(200).optional(),
  /** `fast` (default; ~80× real time) or `accurate` (a speech LLM; ~7× real time, opt-in). */
  quality: z.enum(['fast', 'accurate']).default('fast'),
  /** `verbatim` keeps fillers, repetitions and false starts (quotes, citations); `clean` drops
   * them. The fast model writes clean text and ignores it; the accurate model defaults to verbatim. */
  style: z.enum(['verbatim', 'clean']).optional(),
});
export type SttJobRequest = z.infer<typeof SttJobRequest>;

/** POST /v1/jobs → 202. */
export const SttJobCreated = z.object({ jobId: z.string(), etaSec: z.number().min(0) });

/** GET /v1/jobs/{jobId} and POST …/cancel. */
export const SttJobStatus = z.object({
  jobId: z.string(),
  status: SttJobStatusName,
  progress: z.number().min(0).max(1),
  etaSec: z.number().min(0).optional(),
  /** What a running job is doing ("transcribing", "diarizing", …). */
  stage: z.string().optional(),
  error: SttError.optional(),
  /** `<model>@<modelVersion>` once done. */
  model: z.string().optional(),
  /** On success: the run's stats plus `totalSec` (wall time including download and upload). */
  stats: TranscriptRunStats.extend({ totalSec: z.number().min(0).optional() }).optional(),
});
export type SttJobStatus = z.infer<typeof SttJobStatus>;

// ---------------------------------------------------------------------------------------------
// Callbacks: POST to `callback.url` when a job ends (AutoLogger also polls GET /v1/jobs/{id})
//
// Verifying one: take the raw request body bytes exactly as received (never re-serialised JSON),
// reject a timestamp more than STT_SIGNATURE_MAX_AGE_SEC from now, compute
// `sha256=` + hex HMAC-SHA256(secret, sttSignedPayload(timestamp, rawBody)) and compare it with
// the header in constant time (`crypto.timingSafeEqual` on equal-length buffers).
// Handlers must be idempotent: the service retries callbacks, a replay inside the age window
// verifies, and the worker polls the job status anyway, so the same `{ jobId, status }` can
// arrive more than once and must not store a run twice.

export const SttCallback = z.object({
  jobId: z.string(),
  status: z.enum(['done', 'failed', 'cancelled']),
  error: SttError.optional(),
});
export type SttCallback = z.infer<typeof SttCallback>;

/** Unix seconds when the callback was sent. */
export const STT_TIMESTAMP_HEADER = 'X-STT-Timestamp';
/** `sha256=<hex HMAC-SHA256(callback.secret, "<timestamp>." + raw body)>`. */
export const STT_SIGNATURE_HEADER = 'X-STT-Signature';
/** Reject callbacks whose timestamp is further than this from now (replay protection). */
export const STT_SIGNATURE_MAX_AGE_SEC = 300;
/** The string the signature covers: the header timestamp, a dot, and the raw request body exactly
 * as received (do not parse and re-serialise it; whitespace and key order matter). */
export const sttSignedPayload = (timestamp: string, rawBody: string) => `${timestamp}.${rawBody}`;

// ---------------------------------------------------------------------------------------------
// Query embeddings and health

export const SttEmbedRequest = z.object({
  texts: z.array(z.string().max(2000)).min(1).max(256),
  /** `audio` embeds text into the joint audio-text space, to search audio windows. */
  space: z.enum(['text', 'audio']).default('text'),
});
export const SttEmbedResponse = z.object({ model: z.string(), vectors: z.array(z.string()) });

/** GET /healthz. */
export const SttHealth = z.object({
  ok: z.boolean(),
  version: z.string(),
  backends: z.array(z.string()),
  /** The speaker-embedding model of runs and voiceprints. */
  speakerModel: z.string().optional(),
  /** Voiceprint match scores (cosine, 0–1): `match` is reported from `suggest` up; AutoLogger
   * auto-applies from `auto` (defaults 0.70 / 0.50; tuned in phase 3). */
  matchThresholds: z.object({ auto: z.number(), suggest: z.number() }).optional(),
});
