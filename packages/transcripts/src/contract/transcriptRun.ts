// TranscriptRun v1: the output of one transcription (an STT "run") of one recording, as the
// transcription service (apps/stt) writes it and AutoLogger stores it (docs/developers/
// transcripts-v2.md). Runs are immutable: corrections live in AutoLogger's edit layer.
//
// All times are seconds from the start of the submitted audio (AutoLogger adds the recording's
// session start). Large arrays are columnar: index i of every `words` array is one word.
// `schema/transcript-run.v1.json` is generated from this file (`npm run schema -w
// @autologger/transcripts`); the transcription service validates its output against it.

import { z } from 'zod';

export const TRANSCRIPT_RUN_SCHEMA = 'transcript-run/1';

/** Bits of `words.flags`. */
export const WORD_FLAGS = {
  filler: 1,
  falseStart: 2,
  profanity: 4,
  sentenceEnd: 8,
  keyTerm: 16,
  /** The transcriber (or an imported file) starts a new segment here: a turn starts with it. */
  turnStart: 32,
} as const;

const sec = z.number().finite().min(0);
const b64 = z.string().max(1_000_000);

export const TranscriptRunWords = z
  .object({
    text: z.array(z.string().max(200)),
    start: z.array(sec),
    end: z.array(sec),
    /** Confidence 0–1 per word; omitted when the model gives none. */
    conf: z.array(z.number().min(0).max(1)).optional(),
    /** Speaker cluster per word: an index into `speakers` (`cluster`); -1 when the word belongs
     * to no cluster (it fell outside every diarized turn). */
    spk: z.array(z.number().int().min(-1)).optional(),
    /** Overlap lane per word: 0 = main, 1+ = simultaneous speech. Omitted: all 0. */
    lane: z.array(z.number().int().min(0).max(7)).optional(),
    /** Bitset per word, see WORD_FLAGS. */
    flags: z.array(z.number().int().min(0)).optional(),
  })
  .refine(
    (w) =>
      w.start.length === w.text.length &&
      w.end.length === w.text.length &&
      [w.conf, w.spk, w.lane, w.flags].every((a) => a === undefined || a.length === w.text.length),
    { message: 'Every words array must have one entry per word' },
  );
export type TranscriptRunWords = z.infer<typeof TranscriptRunWords>;

export const TranscriptRunSpeaker = z.object({
  cluster: z.number().int().min(0),
  /** A label the source gave the cluster ("Speaker 1", or a name from an imported transcript). */
  label: z.string().max(80).optional(),
  /** Voice embedding (base64 float16), for matching against enrolled voiceprints. */
  embedding: b64.optional(),
  talkSec: z.number().min(0).optional(),
  /** Best match among the profile's voiceprints. */
  match: z.object({ speakerId: z.string().max(64), score: z.number().min(0).max(1) }).optional(),
});
export type TranscriptRunSpeaker = z.infer<typeof TranscriptRunSpeaker>;

export const TRANSCRIPT_SPAN_KINDS = [
  'laughter',
  'applause',
  'music',
  'silence',
  'crosstalk',
  'noise',
  'clipping',
  'level_drop',
  'dead_air',
  'shot_change',
  'face',
  'on_screen_text',
  'language',
  'emotion',
] as const;

export const TranscriptRunSpan = z.object({
  kind: z.enum(TRANSCRIPT_SPAN_KINDS),
  start: sec,
  end: sec,
  conf: z.number().min(0).max(1).optional(),
  /** Speaker cluster, when the span belongs to one (who laughed). */
  spk: z.number().int().min(0).optional(),
  /** Kind-specific value: a language code, an emotion, on-screen text. */
  value: z.string().max(500).optional(),
});
export type TranscriptRunSpan = z.infer<typeof TranscriptRunSpan>;

const EmbeddingWindows = z.object({
  model: z.string().max(200),
  windows: z.array(z.object({ start: sec, end: sec, v: b64 })),
});

/** Processing stats of the job that made the run (what `stt_runs.stats` can be filled from). */
export const TranscriptRunStats = z.object({
  durationSec: z.number().min(0).optional(),
  processSec: z.number().min(0).optional(),
  /** Processing seconds per audio second. */
  rtf: z.number().min(0).optional(),
  words: z.number().int().min(0).optional(),
  meanConf: z.number().min(0).max(1).optional(),
  speakers: z.number().int().min(0).optional(),
  /** Which backend ran: "local" (stt's own models) or "deepgram" (the vendor fallback). */
  backend: z.string().max(40).optional(),
  /** Seconds per pipeline stage ("asr", "diarize", …). */
  timings: z.record(z.string().max(40), z.number().min(0)).optional(),
});
export type TranscriptRunStats = z.infer<typeof TranscriptRunStats>;

export const TranscriptRun = z.object({
  schema: z.literal(TRANSCRIPT_RUN_SCHEMA),
  /** Model family ("stt-v1", "deepgram/nova-3", "import/srt"). */
  model: z.string().min(1).max(200),
  modelVersion: z.string().max(200).optional(),
  /** Version of the team profile (vocabulary, voiceprints) the run used. */
  profileVersion: z.number().int().min(0).optional(),
  durationSec: sec.optional(),
  language: z.string().max(20).optional(),
  words: TranscriptRunWords,
  /** Alternatives for low-confidence words: `i` indexes `words`. */
  alternatives: z
    .array(
      z.object({
        i: z.number().int().min(0),
        alts: z.array(z.tuple([z.string().max(200), z.number().min(0).max(1)])).max(10),
      }),
    )
    .optional(),
  speakers: z.array(TranscriptRunSpeaker).default([]),
  /** The speaker-embedding model `speakers[].embedding` comes from; voiceprints only compare
   * within one model (e.g. "nvidia/speakerverification_en_titanet_large"). */
  speakerModel: z.string().max(200).optional(),
  spans: z.array(TranscriptRunSpan).default([]),
  /** Clean edit points between words or breaths, with the gap length there. */
  cutPoints: z.object({ at: z.array(sec), gapSec: z.array(z.number().min(0)) }).optional(),
  /** Loudness/arousal curve sampled every hopSec. */
  energy: z.object({ hopSec: z.number().positive(), values: z.array(z.number()) }).optional(),
  embeddings: z
    .object({ text: EmbeddingWindows.optional(), audio: EmbeddingWindows.optional() })
    .optional(),
  /** Chunk runs only: opaque state to pass to the next chunk for consistent clusters. */
  chunkState: z.string().max(1_000_000).optional(),
  stats: TranscriptRunStats.optional(),
});
export type TranscriptRun = z.infer<typeof TranscriptRun>;

/** The JSON Schema of TranscriptRun v1 (what schema/transcript-run.v1.json holds). */
export function transcriptRunJsonSchema(): Record<string, unknown> {
  return {
    $id: 'https://autologger.dev/schema/transcript-run.v1.json',
    title: 'TranscriptRun v1',
    ...z.toJSONSchema(TranscriptRun, { io: 'input' }),
  } as Record<string, unknown>;
}
