// STT runs: building TranscriptRun v1 from a transcriber's output or an imported transcript,
// storing a run, and making it the active run of its recording (which re-anchors every edit).

import {
  TRANSCRIPT_RUN_SCHEMA,
  type TranscriptRun,
  type TranscriptRunSpeaker,
  type TranscriptRunWords,
  WORD_FLAGS,
} from '@autologger/contract';
import { newId } from '@autologger/kernel';
import { and, eq, isNull } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.ts';
import { schema } from '../db/client.ts';
import { type DeepgramResponse, speakerRuns } from '../media/deepgram.ts';
import { alignWordTimings } from '../media/words.ts';
import { carrySpeakerMap, type RunRow, reanchorSession, rebuildSpans } from './resolve.ts';

const { sttRuns } = schema;

const r3 = (n: number) => Math.round(n * 1000) / 1000;

function runStats(words: TranscriptRunWords, speakers: TranscriptRunSpeaker[]) {
  const conf = words.conf ?? [];
  return {
    words: words.text.length,
    speakers: new Set(words.spk ?? []).size || speakers.length,
    meanConf: conf.length
      ? Math.round((conf.reduce((n, c) => n + c, 0) / conf.length) * 1000) / 1000
      : null,
    durationSec: words.end.length ? Math.max(...words.end) : 0,
  };
}

/**
 * A Deepgram pre-recorded response as a TranscriptRun (times relative to the audio). Words carry
 * Deepgram's punctuated (smart-formatted) spelling, confidence and speaker; a speaker change of
 * at most two words under 0.3 s takes its neighbours' speaker (see speakerRuns).
 */
export function deepgramToRun(resp: DeepgramResponse): TranscriptRun {
  const utterances = resp.results?.utterances ?? [];
  const raw =
    utterances.length > 0
      ? [...utterances]
          .filter((u) => u.transcript.trim().length > 0)
          .sort((a, b) => a.start - b.start)
          .map((u) => ({ speaker: u.speaker, words: u.words ?? [] }))
      : [
          {
            speaker: undefined,
            words: resp.results?.channels?.[0]?.alternatives?.[0]?.words ?? [],
          },
        ];
  const words: Required<Pick<TranscriptRunWords, 'text' | 'start' | 'end' | 'conf' | 'spk'>> & {
    flags: number[];
  } = { text: [], start: [], end: [], conf: [], spk: [], flags: [] };
  let confKnown = true;
  for (const u of raw)
    for (const run of speakerRuns(u.words, u.speaker)) {
      // Each utterance (and each speaker change inside one) starts a turn.
      let first = true;
      for (const w of run.words) {
        const text = (w.punctuated_word ?? w.word).trim();
        if (!text) continue;
        words.text.push(text);
        words.start.push(r3(w.start));
        words.end.push(r3(Math.max(w.start, w.end)));
        if (typeof w.confidence !== 'number') confKnown = false;
        words.conf.push(Math.min(1, Math.max(0, w.confidence ?? 1)));
        words.spk.push(run.speaker ?? 0);
        words.flags.push(
          (/[.?!]["'”’)]*$/.test(text) ? WORD_FLAGS.sentenceEnd : 0) |
            (first ? WORD_FLAGS.turnStart : 0),
        );
        first = false;
      }
    }
  // Confidence only when Deepgram gave it for every word.
  if (!confKnown) delete (words as { conf?: number[] }).conf;
  const clusters = [...new Set(words.spk)].sort((a, b) => a - b);
  const info = Object.values(resp.metadata?.model_info ?? {})[0];
  return {
    schema: TRANSCRIPT_RUN_SCHEMA,
    model: 'deepgram/nova-3',
    ...(info?.version ? { modelVersion: `${info.name ?? 'nova-3'} ${info.version}` } : {}),
    ...(typeof resp.metadata?.duration === 'number' ? { durationSec: resp.metadata.duration } : {}),
    words,
    speakers: clusters.map((c) => ({ cluster: c, label: `Speaker ${c + 1}` })),
    spans: [],
  };
}

/** Lines overlapping less than this stay in one lane (subtitle cues often touch). */
const OVERLAP_SLACK_SEC = 0.25;

/** A transcript given as lines (an import, or a pre-v2 transcript), as run words. */
export interface LineInput {
  startSec: number;
  endSec: number;
  speaker: string;
  text: string;
  /** Known word timings (pre-v2 segments); else interpolated across the line. */
  words?: { w: string; s: number; e: number }[];
}

/**
 * Lines as a TranscriptRun, times relative to `offsetSec` (subtracted). Each distinct speaker
 * label becomes a cluster keeping that label ("" → no label: "Speaker <n>").
 */
export function linesToRun(model: string, lines: LineInput[], offsetSec = 0): TranscriptRun {
  const labels: string[] = [];
  const clusterOf = (label: string) => {
    let i = labels.indexOf(label);
    if (i < 0) i = labels.push(label) - 1;
    return i;
  };
  const words = {
    text: [] as string[],
    start: [] as number[],
    end: [] as number[],
    spk: [] as number[],
    flags: [] as number[],
    lane: [] as number[],
  };
  const sorted = [...lines].sort((a, b) => a.startSec - b.startSec);
  // Lines that overlap an earlier one (two people at once) go to the next free overlap lane.
  const laneEnds: number[] = [];
  for (const l of sorted) {
    const cluster = clusterOf(l.speaker);
    let lane = laneEnds.findIndex((end) => l.startSec >= end - OVERLAP_SLACK_SEC);
    if (lane < 0 || lane > 7) lane = Math.min(laneEnds.length, 7);
    laneEnds[lane] = Math.max(laneEnds[lane] ?? 0, l.endSec);
    const timed = alignWordTimings(l.words ?? [], l.text, l.startSec, l.endSec);
    for (const [i, w] of timed.entries()) {
      words.text.push(w.w);
      words.start.push(r3(Math.max(0, w.s - offsetSec)));
      words.end.push(r3(Math.max(0, Math.max(w.s, w.e) - offsetSec)));
      words.spk.push(cluster);
      // Each line starts a turn.
      words.flags.push(i === 0 ? WORD_FLAGS.turnStart : 0);
      words.lane.push(lane);
    }
  }
  if (words.lane.every((l) => l === 0)) delete (words as { lane?: number[] }).lane;
  return {
    schema: TRANSCRIPT_RUN_SCHEMA,
    model,
    words,
    // An empty label stays empty (the line had no speaker).
    speakers: labels.map((label, cluster) => ({ cluster, label })),
    spans: [],
  };
}

/**
 * A run holding `base`'s words followed by `add`'s (transcript.import mode "append"): clusters
 * with the same label merge, the rest of `add`'s get new cluster numbers.
 */
export function appendRun(base: RunRow, add: TranscriptRun): TranscriptRun {
  const speakers = [...base.speakers];
  const labelOf = (cluster: number) =>
    base.speakers.find((s) => s.cluster === cluster)?.label ?? `Speaker ${cluster + 1}`;
  let nextCluster =
    Math.max(-1, ...(base.words.spk ?? [0]), ...base.speakers.map((s) => s.cluster)) + 1;
  const mapAdd = new Map<number, number>();
  for (const s of add.speakers) {
    const label = s.label ?? `Speaker ${s.cluster + 1}`;
    const same = [
      ...new Set([...(base.words.spk ?? []), ...base.speakers.map((x) => x.cluster)]),
    ].find((c) => labelOf(c) === label);
    if (same !== undefined) mapAdd.set(s.cluster, same);
    else {
      mapAdd.set(s.cluster, nextCluster);
      speakers.push({ cluster: nextCluster, ...(s.label ? { label: s.label } : {}) });
      nextCluster++;
    }
  }
  const bw = base.words;
  const aw = add.words;
  // Appended lines that overlap the existing ones in time go to lanes of their own.
  const span = (w: TranscriptRunWords) =>
    w.text.length ? [Math.min(...w.start), Math.max(...w.end)] : [0, 0];
  const [b0, b1] = span(bw);
  const [a0, a1] = span(aw);
  const baseLanes = bw.lane ?? bw.text.map(() => 0);
  const shift =
    bw.text.length && aw.text.length && a0! < b1! && a1! > b0! ? Math.max(0, ...baseLanes) + 1 : 0;
  const addLanes = (aw.lane ?? aw.text.map(() => 0)).map((l) => Math.min(7, l + shift));
  return {
    schema: TRANSCRIPT_RUN_SCHEMA,
    model: add.model,
    words: {
      text: [...bw.text, ...aw.text],
      start: [...bw.start, ...aw.start],
      end: [...bw.end, ...aw.end],
      spk: [
        ...(bw.spk ?? bw.text.map(() => 0)),
        ...(aw.spk ?? aw.text.map(() => 0)).map((c) => mapAdd.get(c) ?? c),
      ],
      flags: [...(bw.flags ?? bw.text.map(() => 0)), ...(aw.flags ?? aw.text.map(() => 0))],
      ...(baseLanes.some(Boolean) || addLanes.some(Boolean)
        ? { lane: [...baseLanes, ...addLanes] }
        : {}),
    },
    speakers,
    spans: [...base.spans],
  };
}

/** Store a run (inactive). */
export async function insertRun(
  db: DbOrTx,
  input: {
    sessionId: string;
    audioSegmentId: string | null;
    kind: RunRow['kind'];
    run: TranscriptRun;
    blobKey?: string | null;
    createdBy?: string | null;
    id?: string;
  },
): Promise<RunRow> {
  const { run } = input;
  const [row] = await db
    .insert(sttRuns)
    .values({
      id: input.id ?? newId('run'),
      sessionId: input.sessionId,
      audioSegmentId: input.audioSegmentId,
      kind: input.kind,
      model: run.model,
      modelVersion: run.modelVersion ?? null,
      profileVersion: run.profileVersion ?? null,
      words: run.words,
      speakers: run.speakers,
      spans: run.spans,
      stats: runStats(run.words, run.speakers),
      blobKey: input.blobKey ?? null,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  return row!;
}

/** The active run of a recording (audioSegmentId null: the session-level transcript). */
export async function activeRun(
  db: DbOrTx,
  sessionId: string,
  audioSegmentId: string | null,
): Promise<RunRow | undefined> {
  const [row] = await db
    .select()
    .from(sttRuns)
    .where(
      and(
        eq(sttRuns.sessionId, sessionId),
        audioSegmentId
          ? eq(sttRuns.audioSegmentId, audioSegmentId)
          : isNull(sttRuns.audioSegmentId),
        eq(sttRuns.active, true),
      ),
    );
  return row;
}

/**
 * Make `run` the active run of its recording: the previous one is deactivated (and kept), its
 * speaker map carried over, every edit of the session re-anchored and the read model rebuilt.
 * Returns the previous run id and the re-anchoring counts.
 */
export async function activateRun(
  db: DbOrTx,
  run: RunRow,
): Promise<{ previousRunId: string | null; applied: number; conflict: number; satisfied: number }> {
  const prev = await activeRun(db, run.sessionId, run.audioSegmentId);
  if (prev?.id === run.id) {
    const counts = await reanchorSession(db, run.sessionId);
    return { previousRunId: prev.id, ...counts };
  }
  if (prev) await db.update(sttRuns).set({ active: false }).where(eq(sttRuns.id, prev.id));
  await db.update(sttRuns).set({ active: true }).where(eq(sttRuns.id, run.id));
  if (prev) await carrySpeakerMap(db, run.sessionId, prev, { ...run, active: true });
  await rebuildSpans(db, run.sessionId);
  const counts = await reanchorSession(db, run.sessionId);
  return { previousRunId: prev?.id ?? null, ...counts };
}

/** Deactivate a recording's run (no transcript for it), re-anchor and rebuild. */
export async function deactivateRun(db: DbOrTx, run: RunRow): Promise<void> {
  await db.update(sttRuns).set({ active: false }).where(eq(sttRuns.id, run.id));
  await rebuildSpans(db, run.sessionId);
  await reanchorSession(db, run.sessionId);
}

/** The S3 key of a stored run (under the session prefix, so it goes with the session). */
export const runBlobKey = (sessionId: string, runId: string) =>
  `sessions/${sessionId}/runs/${runId}.json.gz`;
