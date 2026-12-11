// The transcripts module's ops: input schemas and output types of transcript.*, plus the
// transcription limits (key terms) the variant's session and show inputs reuse. The variant
// composes them into its op catalog (@autologger/contract spreads transcriptOpInputs).

import { z } from 'zod';
import {
  MAX_TRANSCRIPT_RULES,
  type TranscriptRule,
  TranscriptRuleInput,
} from './transcriptRules.ts';
import type {
  TranscriptEditInfo,
  TranscriptFindLine,
  TranscriptFindRef,
  TranscriptLine,
  TranscriptReplaceCompactResult,
  TranscriptReplaceResult,
  TranscriptRunInfo,
  TranscriptStatus,
  TranscriptTurn,
} from './types.ts';

const id = z.string().min(1).max(64);
const sec = z
  .number()
  .min(0)
  .max(7 * 24 * 3600);
const compact = z.boolean().default(false);

/** transcript.import limits: content characters and segments per call. */
export const MAX_TRANSCRIPT_IMPORT_CHARS = 5_000_000;
export const MAX_TRANSCRIPT_IMPORT_SEGMENTS = 10_000;
export const MAX_KEY_TERMS = 50;
export const MAX_KEY_TERM_LENGTH = 50;
/** Budget for all key terms together (trimmed characters), keeping a request under ~500 tokens. */
export const MAX_KEY_TERMS_TOTAL_CHARS = 1000;
/** Characters a key term list spends of MAX_KEY_TERMS_TOTAL_CHARS. */
export const keyTermsChars = (terms: string[]): number =>
  terms.reduce((n, t) => n + t.trim().length, 0);
/** A key term list for one session or one re-transcription (same limits as the show's list). */
export const KeyTermList = z
  .array(z.string().trim().min(1).max(MAX_KEY_TERM_LENGTH))
  .max(MAX_KEY_TERMS)
  .refine((terms) => keyTermsChars(terms) <= MAX_KEY_TERMS_TOTAL_CHARS, {
    message: `Key terms may total at most ${MAX_KEY_TERMS_TOTAL_CHARS} characters (Deepgram limits key terms to about 500 tokens per request).`,
  });
/**
 * One transcript.edit item. Where: `at` (a moment, as transcript.text prints it: "@183.4" or
 * seconds — the turn containing it), `fromSec`+`toSec` (a time range), or `speakerLabel` (every
 * word of that speaker, or those in fromSec/toSec). What: `text` (replace every word there),
 * `find`+`replace` (one exact phrase there), and/or `speaker` (who says those words; with
 * `fromText` only from that phrase on, the split case).
 */
const TranscriptEditItem = z
  .object({
    at: z
      .union([
        z.string().regex(/^@?\d+(\.\d+)?$/, 'at is "@<seconds>" or seconds'),
        z.number().min(0),
      ])
      .optional(),
    fromSec: z.number().min(0).optional(),
    toSec: z.number().min(0).optional(),
    speakerLabel: z.string().trim().min(1).max(80).optional(),
    text: z.string().max(20000).optional(),
    find: z.string().min(1).max(2000).optional(),
    replace: z.string().max(2000).optional(),
    speaker: z.string().trim().min(1).max(80).optional(),
    fromText: z.string().trim().min(1).max(500).optional(),
    force: z.boolean().optional(),
    /** With speakerLabel + a person's name: also enroll the voice (consent recorded). */
    enrollVoice: z.boolean().optional(),
  })
  .refine((v) => (v.find === undefined) === (v.replace === undefined), {
    message: 'Pass find together with replace',
  })
  .refine((v) => !(v.find !== undefined && v.text !== undefined), {
    message: 'Pass text, or find with replace (not both)',
  })
  .refine((v) => v.text !== undefined || v.find !== undefined || v.speaker !== undefined, {
    message: 'Pass text, find/replace or speaker',
  })
  .refine(
    (v) => {
      const at = v.at !== undefined;
      const range = v.fromSec !== undefined || v.toSec !== undefined;
      return v.speakerLabel !== undefined ? !at : at !== range;
    },
    { message: 'Say where with exactly one of at, fromSec+toSec or speakerLabel' },
  )
  .refine((v) => (v.fromSec === undefined) === (v.toSec === undefined), {
    message: 'Pass fromSec together with toSec',
  })
  .refine((v) => v.fromSec === undefined || v.toSec === undefined || v.fromSec <= v.toSec, {
    message: 'fromSec must not be after toSec',
  })
  .refine(
    (v) =>
      v.speakerLabel === undefined ||
      (v.speaker !== undefined && v.text === undefined && v.find === undefined),
    {
      message: 'speakerLabel renames a speaker: pass speaker, without text or find',
    },
  )
  .refine((v) => v.fromText === undefined || v.speaker !== undefined, {
    message: 'fromText goes with speaker',
  })
  .refine((v) => !v.enrollVoice || (v.speakerLabel !== undefined && v.fromSec === undefined), {
    message:
      'enrollVoice goes with a session-wide rename: speakerLabel + speaker, no fromSec/toSec',
  });

/** transcript.find over a show or team: lines returned at most (default 50). */
export const FIND_ACROSS_LIMIT_MAX = 200;

export const transcriptOpInputs = {
  // ── transcript ────────────────────────────────────────────
  'transcript.get': z.object({ sessionId: id, fromSec: sec.optional(), toSec: sec.optional() }),
  'transcript.text': z
    .object({
      sessionId: id,
      fromSec: sec.optional(),
      toSec: sec.optional(),
      /** Instead of fromSec/toSec: several ranges, each read as its own block (turns overlapping it). */
      ranges: z
        .array(
          z
            .object({ fromSec: sec, toSec: sec })
            .refine((r) => r.toSec > r.fromSec, { message: 'toSec must be greater than fromSec' })
            .refine((r) => r.toSec - r.fromSec <= 1800, {
              message: 'A range spans at most 1800 s; page longer stretches with fromSec/toSec',
            }),
        )
        .min(1)
        .max(20)
        .optional(),
      /** Seconds of context added before and after each of `ranges`. */
      contextSec: z.number().min(0).max(300).default(0),
      format: z.enum(['lines', 'compact']).default('lines'),
      /** compact only: seconds between inline `[@…]` stamps; 0 stamps every sentence. */
      stampEverySec: z.number().min(0).max(3600).default(60),
      /** Print each printed turn start with its end: `@183.4–191.2`. */
      ends: z.boolean().default(false),
      /** Mark words the transcriber was unsure of (confidence under this) as ⟨word?⟩. */
      markBelow: z.number().min(0).max(1).optional(),
      /** The page stops before passing this many characters of text (at a turn start). */
      maxChars: z.number().int().min(1000).max(500_000).default(40_000),
    })
    .refine((v) => !v.ranges || (v.fromSec === undefined && v.toSec === undefined), {
      message: 'Pass ranges or fromSec/toSec, not both.',
    }),
  'transcript.find': z
    .object({
      /** One session; or every session of a show (showId) or team (teamId). */
      sessionId: id.optional(),
      showId: id.optional(),
      teamId: id.optional(),
      pattern: z.string().min(1).max(500).optional(),
      patterns: z.array(z.string().min(1).max(500)).min(1).max(20).optional(),
      regex: z.boolean().default(false),
      /** Matches only whole words: not "Bert" inside "liberty" (#426). */
      wholeWord: z.boolean().default(false),
      fromSec: sec.optional(),
      toSec: sec.optional(),
      /** Default 500 in one session; 50 (at most 200) over a show or team. */
      limit: z.number().int().min(1).max(2000).optional(),
      context: z.number().int().min(0).max(3).default(0),
      countOnly: z.boolean().default(false),
      refsOnly: z.boolean().default(false),
      /** Instead of a pattern: turns likely to hold two speakers (see SUSPECT_TURN_REASONS). */
      suspect: z.boolean().default(false),
      /** Only turns with one of these speaker labels (exact); alone, every turn of them. */
      speakers: z.array(z.string().max(80)).min(1).max(20).optional(),
    })
    .refine(
      (v) => {
        const n = [v.pattern !== undefined, v.patterns !== undefined, v.suspect].filter(
          Boolean,
        ).length;
        return n === 1 || (n === 0 && v.speakers !== undefined);
      },
      { message: 'Pass exactly one of pattern, patterns or suspect: true (or only speakers)' },
    )
    .refine((v) => !(v.suspect && v.regex), {
      message: 'regex applies to pattern or patterns, not to suspect',
    })
    .refine((v) => !(v.countOnly && v.refsOnly), {
      message: 'Pass at most one of countOnly or refsOnly',
    })
    .refine((v) => [v.sessionId, v.showId, v.teamId].filter((x) => x !== undefined).length === 1, {
      message: 'Pass exactly one of sessionId, showId or teamId',
    })
    .refine((v) => v.sessionId !== undefined || (!v.refsOnly && !v.context), {
      message: 'refsOnly and context need sessionId',
    })
    .refine((v) => v.sessionId !== undefined || (v.limit ?? 0) <= FIND_ACROSS_LIMIT_MAX, {
      message: `Over a show or team, limit is at most ${FIND_ACROSS_LIMIT_MAX} lines`,
    }),
  'transcript.edit': z.object({
    sessionId: id,
    edits: z.array(TranscriptEditItem).min(1).max(500),
    compact,
  }),
  'transcript.review': z.object({
    sessionId: id,
    kind: z.enum(['conflicts', 'lowConfidence', 'unknownSpeakers', 'suggestedSpeakers']),
    /** lowConfidence: words under this confidence count as doubtful. */
    below: z.number().min(0).max(1).default(0.6),
    fromSec: sec.optional(),
    toSec: sec.optional(),
    limit: z.number().int().min(1).max(500).default(100),
  }),
  'transcript.runs': z.object({ sessionId: id }),
  'transcript.voices': z.object({ sessionId: id }),
  'transcript.forgetVoice': z.object({
    sessionId: id,
    /** A team speaker's name as transcripts show it. */
    speaker: z.string().trim().min(1).max(80),
  }),
  'transcript.setActiveRun': z.object({ runId: id }),
  'transcript.promote': z
    .object({
      sessionId: id,
      rules: z.array(TranscriptRuleInput).min(1).max(50).optional(),
      keyTerms: z.array(z.string().trim().min(1).max(100)).min(1).max(50).optional(),
    })
    .refine((v) => v.rules !== undefined || v.keyTerms !== undefined, {
      message: 'Pass rules and/or keyTerms',
    }),
  'transcript.replace': z.object({
    sessionId: id,
    rules: z.array(TranscriptRuleInput).min(1).max(MAX_TRANSCRIPT_RULES).optional(),
    fromSec: sec.optional(),
    toSec: sec.optional(),
    dryRun: z.boolean().default(false),
    compact,
  }),
  'transcript.import': z.object({
    sessionId: id,
    /** Audio segment (media.list) the transcript belongs to; omitted: session-level. */
    audioSegmentId: id.optional(),
    format: z.enum(['json', 'srt', 'vtt']),
    content: z.string().min(1).max(MAX_TRANSCRIPT_IMPORT_CHARS),
    mode: z.enum(['replace', 'append']),
  }),
};

export interface TranscriptOpOutputs {
  'transcript.get': TranscriptTurn[];
  'transcript.text': {
    text: string;
    /** Turns in this page. */
    segments: number;
    /** Characters in `text`. */
    chars: number;
    /**
     * Set when the page stopped at maxChars: the start (seconds) of the first turn left out —
     * pass it as fromSec (with the same toSec) to read on. Null when the range was read in full.
     */
    nextFromSec: number | null;
    /** Turns in the whole session, regardless of fromSec/toSec. */
    totalSegments: number;
    /** End of the last turn in the session, seconds from session start. */
    durationSec: number;
    /** As Session.transcriptStatus: done with 0 totalSegments means no speech was found. */
    transcriptStatus: TranscriptStatus;
    /**
     * With toSec (no ranges): what is left after it — the start of the first turn at or after
     * toSec (null when none) and how many turns start there or later.
     */
    afterToSec?: { fromSec: number | null; segments: number };
    /** With ranges: how many of them (from the first) this page holds; read the rest in another call. */
    rangesRead?: number;
  };
  'transcript.find':
    | { total: number; lines: TranscriptFindLine[] }
    | {
        total: number;
        counts: number[];
        /** With speakers: matching lines per speaker label given (0 included). */
        bySpeaker?: Record<string, number>;
        /**
         * With showId / teamId: the sessions with at least one match, most matches first, each
         * with its own total and counts.
         */
        sessions?: {
          sessionId: string;
          title: string;
          show: string;
          total: number;
          counts: number[];
        }[];
        /** With showId / teamId: sessions that matched (sessions lists at most 100). */
        sessionsTotal?: number;
      }
    | { total: number; lines: TranscriptFindRef[] }
    | {
        /** showId / teamId without countOnly: matching lines over every session. */
        total: number;
        /** Sessions with a match, most first (at most 100), each with up to `limit` lines in all. */
        sessions: {
          sessionId: string;
          title: string;
          show: string;
          total: number;
          lines: TranscriptFindLine[];
        }[];
        sessionsTotal: number;
        /** Lines returned over all sessions (less than total: narrow with sessionId). */
        returned: number;
      };
  'transcript.edit': {
    /** The edits stored, in order (one item can store several: one per changed stretch). */
    edits: TranscriptEditInfo[];
    /** Speaker clusters renamed for the whole session (speakerLabel items). */
    renamed: number;
    /** Voiceprints stored (enrollVoice items). */
    enrolled: number;
    /** The turns the call touched, after it. */
    lines: TranscriptLine[];
  };
  'transcript.review': {
    kind: 'conflicts' | 'lowConfidence' | 'unknownSpeakers' | 'suggestedSpeakers';
    /** How many items match (items lists at most `limit`). */
    total: number;
    /** conflicts: edits that no longer fit the active run, with what the words there say now. */
    conflicts?: (TranscriptEditInfo & { now: string })[];
    /** lowConfidence: turns with doubtful words, marked ⟨word?⟩ in text. */
    lines?: (TranscriptLine & { doubtful: number })[];
    /** unknownSpeakers: speaker clusters not linked to a team speaker or named. */
    speakers?: {
      label: string;
      turns: number;
      talkSec: number;
      firstRef: string;
      sample: string;
      /** suggestedSpeakers: the enrolled voice it sounds like, and how closely (0–1). */
      suggested?: { speaker: string; score: number };
    }[];
  };
  'transcript.runs': TranscriptRunInfo[];
  'transcript.voices': {
    /** Team speakers with an enrolled voice, by name. */
    voices: {
      speaker: string;
      /** Voiceprints stored (one per transcription speaker named with enrollVoice). */
      prints: number;
      /** Sessions the prints were heard in. */
      sessions: number;
      /** When the newest print was enrolled (ISO). */
      lastEnrolledAt: string;
      /** Who consented, newest first: a user's name (null: account gone or unnamed) and when (ISO). */
      consents: { by: string | null; at: string }[];
    }[];
  };
  'transcript.forgetVoice': {
    speaker: string;
    /** Voiceprints deleted. */
    forgotten: number;
    /** Transcription speakers (run clusters) whose stored voice vector was erased. */
    erased: number;
  };
  'transcript.setActiveRun': {
    run: TranscriptRunInfo;
    previousRunId: string | null;
    /** Edits re-applied, conflicting and already satisfied by the run. */
    applied: number;
    conflict: number;
    satisfied: number;
  };
  'transcript.promote': { keyTerms: string[]; transcriptRules: TranscriptRule[] };
  'transcript.replace': TranscriptReplaceResult;
  'transcript.import': {
    mode: 'replace' | 'append';
    /** Lines (cues) imported. */
    imported: number;
    /** Words of the transcript the import replaced (replace mode). */
    removed: number;
    /** The new run (now the active transcript of the recording or session). */
    runId: string;
    /** Seconds from session start spanned by the imported segments. */
    startSec: number;
    endSec: number;
    speakers: string[];
    /** changes.revertGroup(groupId) undoes the whole import. */
    groupId: string;
    transcriptStatus: TranscriptStatus;
  };
}

/** What transcript ops that take `compact` return with `compact: true`. */
export interface TranscriptCompactOpOutputs {
  'transcript.edit': {
    edits: number;
    renamed: number;
    enrolled?: number;
    refs: string[];
    conflicts?: number;
  };
  'transcript.replace': TranscriptReplaceCompactResult;
}
