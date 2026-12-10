// Transcript entities as agents and the web read them (transcripts v2): resolved turns, lines,
// runs, edits, find and replace results.

import type { TranscriptRuleCount } from './transcriptRules.ts';

/** A session's transcription progress (sessions.get transcriptStatus). */
export type TranscriptStatus = 'none' | 'pending' | 'partial' | 'done' | 'failed';

export interface TranscriptWord {
  w: string;
  s: number;
  e: number;
  /** Confidence 0–1, when the transcriber gave one. */
  c?: number;
}

/**
 * A speaker turn of the resolved transcript (transcripts v2): the active STT runs with the edits
 * on top. Turns are derived (rebuilt after every edit); address transcript text by time, not by
 * turn id.
 */
export interface TranscriptTurn {
  id: string;
  sessionId: string;
  audioSegmentId: string | null;
  startSec: number;
  endSec: number;
  speaker: string;
  /** The team speaker, when the turn's speaker is one. */
  speakerId: string | null;
  text: string;
  words: TranscriptWord[];
  /** Some words were written or relabelled by an edit. */
  edited: boolean;
  /** From a near-live chunk transcription, until the final pass replaces it. */
  provisional: boolean;
}

/** A transcript turn without word timings: the compact shape agents search and read. */
export interface TranscriptLine {
  /** The turn's start as an edit ref, e.g. "@183.4" (transcript.edit `at`). */
  ref: string;
  startSec: number;
  endSec: number;
  speaker: string;
  text: string;
  edited: boolean;
}

/** One STT run of a recording (transcript.runs). */
export interface TranscriptRunInfo {
  id: string;
  audioSegmentId: string | null;
  kind: 'final' | 'chunk' | 'imported';
  model: string;
  modelVersion: string | null;
  status: 'queued' | 'running' | 'done' | 'failed';
  active: boolean;
  createdAt: string;
  stats: { words: number; speakers: number; meanConf: number | null; durationSec: number };
}

/** One transcript edit (transcript.review, transcript.edit). */
export interface TranscriptEditInfo {
  id: string;
  kind: 'text' | 'speaker';
  startSec: number;
  endSec: number;
  /** The words the edit replaced (or relabelled) when it was made. */
  fromText: string;
  /** Text edits: what they read now (empty: deleted). */
  toText: string | null;
  /** Speaker edits: the speaker the words were given. */
  speaker: string | null;
  status: 'applied' | 'conflict' | 'satisfied';
  createdAt: string;
}

/** One segment a transcript.replace call changes (or would change, in a dry run). */
export interface TranscriptReplaceChange {
  /** The turn's start, "@183.4". */
  ref: string;
  startSec: number;
  endSec: number;
  speaker: string;
  before: string;
  after: string;
}

export interface TranscriptReplaceResult {
  dryRun: boolean;
  /** Segments changed (or that would change). */
  changed: number;
  /** Matches per rule, in rule order. */
  rules: TranscriptRuleCount[];
  /** The changed segments in time order, at most TRANSCRIPT_REPLACE_LIST_LIMIT of them. */
  segments: TranscriptReplaceChange[];
  /** True when more segments changed than `segments` lists. */
  truncated: boolean;
  /**
   * dryRun only, for caseSensitive rules (#430): matches that differ from `find` only in case,
   * which the rule leaves alone (e.g. "no CD" for `No CD`), with up to 3 sample lines.
   */
  caseNearMisses?: {
    find: string;
    count: number;
    samples: { ref: string; startSec: number; text: string }[];
  }[];
}

/** transcript.replace with `compact: true`: counts instead of every before/after text. */
export interface TranscriptReplaceCompactResult {
  dryRun: boolean;
  /** Segments changed (or that would change). */
  changed: number;
  /** Matches over all rules. */
  replacements: number;
  /** The rules that matched, in rule order. */
  rules: { find: string; count: number }[];
  /** dryRun only: the first few changes, each cut to the changed words plus a little context. */
  samples?: { ref: string; startSec: number; before: string; after: string }[];
  /**
   * dryRun only, for caseSensitive rules (#430): matches that differ from `find` only in case,
   * which the rule leaves alone (e.g. "no CD" for `No CD`), with up to 3 sample lines.
   */
  caseNearMisses?: {
    find: string;
    count: number;
    samples: { ref: string; startSec: number; text: string }[];
  }[];
}

/**
 * A transcript.find result line. Matched lines carry the matched substrings and the indexes of the
 * patterns that hit; neighbouring lines requested with `context` carry `context: true` instead.
 */
export interface TranscriptFindLine extends TranscriptLine {
  matches?: string[];
  patternIndexes?: number[];
  /** With `suspect: true`: why this turn may hold two speakers (see SUSPECT_TURN_REASONS). */
  reasons?: SuspectTurnReason[];
  context?: true;
}

/**
 * transcript.find `suspect: true` heuristics, in `counts` order: `question` — a question followed
 * by at least SUSPECT_QUESTION_WORDS more words in the same turn (a question and its answer);
 * `long` — a turn longer than SUSPECT_LONG_SEC seconds.
 */
export const SUSPECT_TURN_REASONS = ['question', 'long'] as const;
export type SuspectTurnReason = (typeof SUSPECT_TURN_REASONS)[number];
export const SUSPECT_QUESTION_WORDS = 20;
export const SUSPECT_LONG_SEC = 60;

/** A transcript.find line with `refsOnly: true`: enough to target an edit, no text. */
export interface TranscriptFindRef {
  ref: string;
  startSec: number;
  speaker: string;
}
