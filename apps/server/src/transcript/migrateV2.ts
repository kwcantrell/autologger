// One-time move of pre-v2 transcripts (transcript_segments + their change-log history) to
// transcripts v2 (docs/developers/transcripts-v2.md, "Migration"):
//
// 1. Rebuild each recording's transcript as first transcribed: per segment, the `before` of its
//    first logged change (or the segment as it is, when never edited). Segments created by a split
//    are not originals; segments deleted by a merge are.
// 2. Store those as runs (one per recording; session-level transcripts as an imported run).
// 3. Turn the difference between that and the current transcript into edits: text edits per
//    changed stretch, a session speaker name per relabelled transcriber speaker, speaker edits for
//    the rest. The edits are not in the change log (the old entries stay as history).
// 4. Resolve, and compare word by word (text and speaker) with the current transcript. When they
//    differ, fall back: the current transcript becomes the run, with no edits ("baked").
//
// Idempotent: sessions that already have a run are skipped. transcript_segments is left alone.
// The worker runs it at startup. To check a database first, run this file:
//
//   node --env-file-if-exists=../../.env src/transcript/migrateV2.ts [--dry-run] [--session <id>…]
//
// It prints one line per session and a summary; --dry-run rolls every session back.

import { and, asc, eq, inArray, notExists, sql } from 'drizzle-orm';
import { newId } from '../core/ids.ts';
import type { DbOrTx } from '../db/client.ts';
import { db as rootDb, schema, sqlClient } from '../db/client.ts';
import { flatLanes, type RWord, toLanes } from './core.ts';
import { EditWriter, GENERIC_SPEAKER, speakerTarget } from './edits.ts';
import {
  loadBase,
  parseRunKey,
  resolvedWords,
  resolveTranscript,
  speakerResolver,
} from './resolve.ts';
import { activateRun, insertRun, type LineInput, linesToRun } from './runs.ts';

const { transcriptSegments: segs, changes, audioSegments, sessions, shows, sttRuns } = schema;

type SegRow = typeof segs.$inferSelect;
type Snap = Partial<SegRow> & { id: string };

export interface MigrateResult {
  sessionId: string;
  outcome: 'edits' | 'unchanged' | 'baked' | 'empty';
  segments: number;
  words: number;
  textEdits: number;
  speakerEdits: number;
  speakerNames: number;
  /** Baked: why the rebuilt history did not reproduce the transcript. */
  reason?: string;
}

const toLine = (s: Snap): LineInput => ({
  startSec: Number(s.startSec),
  endSec: Number(s.endSec),
  speaker: s.speaker ?? '',
  text: s.text ?? '',
  words: (s.words ?? []) as LineInput['words'],
});

/** The segments as first transcribed (see the file comment). */
async function originals(db: DbOrTx, sessionId: string, current: SegRow[]): Promise<Snap[]> {
  const log = await db
    .select({
      entityId: changes.entityId,
      kind: changes.kind,
      op: changes.op,
      before: changes.before,
      after: changes.after,
      revertedAt: changes.revertedAt,
    })
    .from(changes)
    .where(and(eq(changes.sessionId, sessionId), eq(changes.entity, 'transcript_segment')))
    .orderBy(asc(changes.at), asc(changes.id));
  const byId = new Map<string, typeof log>();
  for (const c of log) byId.set(c.entityId, [...(byId.get(c.entityId) ?? []), c]);
  const out: Snap[] = [];
  const now = new Set(current.map((s) => s.id));
  for (const s of current) {
    const history = byId.get(s.id);
    if (!history?.length) {
      out.push(s);
      continue;
    }
    const first = history[0]!;
    if (first.kind === 'create') {
      // Imported lines are originals; lines a split made are not.
      if (first.op === 'transcript.import') out.push({ ...(first.after as Snap), id: s.id });
      continue;
    }
    out.push({ ...(first.before as Snap), id: s.id });
  }
  // Segments gone now that a merge (not an import or the worker) removed: their words live on.
  for (const [id, history] of byId) {
    if (now.has(id)) continue;
    const last = history.at(-1)!;
    const first = history[0]!;
    if (last.kind !== 'delete' || last.op === 'transcript.import' || first.kind === 'create')
      continue;
    out.push({ ...(first.before as Snap), id });
  }
  return out;
}

/** Group lines by recording, as runs, with the recording offsets. */
async function runsOf(
  db: DbOrTx,
  model: (audio: string | null) => string,
  lines: Snap[],
): Promise<{ audioSegmentId: string | null; run: ReturnType<typeof linesToRun> }[]> {
  const groups = new Map<string | null, Snap[]>();
  for (const l of lines) {
    const k = l.audioSegmentId ?? null;
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  const ids = [...groups.keys()].filter((k): k is string => k !== null);
  const offsets = new Map(
    ids.length
      ? (
          await db
            .select({ id: audioSegments.id, startSec: audioSegments.startSec })
            .from(audioSegments)
            .where(inArray(audioSegments.id, ids))
        ).map((a) => [a.id, a.startSec] as const)
      : [],
  );
  return [...groups].map(([audioSegmentId, list]) => ({
    audioSegmentId,
    run: linesToRun(
      model(audioSegmentId),
      list.map(toLine),
      audioSegmentId ? (offsets.get(audioSegmentId) ?? 0) : 0,
    ),
  }));
}

/** Words (by lane, midpoint order) and labels of the current transcript, as v2 would hold it. */
async function currentWords(db: DbOrTx, current: SegRow[]) {
  const runs = await runsOf(db, () => 'current', current);
  const words: { w: string; label: string; lane: number; mid: number }[] = [];
  for (const { audioSegmentId, run } of runs) {
    const [a] = audioSegmentId
      ? await db
          .select({ startSec: audioSegments.startSec })
          .from(audioSegments)
          .where(eq(audioSegments.id, audioSegmentId))
      : [];
    const off = a?.startSec ?? 0;
    run.words.text.forEach((w, i) => {
      const cluster = run.words.spk?.[i] ?? 0;
      words.push({
        w,
        label: run.speakers.find((s) => s.cluster === cluster)?.label ?? '',
        lane: run.words.lane?.[i] ?? 0,
        mid: (run.words.start[i]! + run.words.end[i]!) / 2 + off,
      });
    });
  }
  const byLane = new Map<number, typeof words>();
  for (const w of words.map((w, i) => ({ ...w, i })).sort((x, y) => x.mid - y.mid || x.i - y.i))
    byLane.set(w.lane, [...(byLane.get(w.lane) ?? []), w]);
  return byLane;
}

/** Move one session. Runs in the caller's transaction. */
export async function migrateSession(db: DbOrTx, sessionId: string): Promise<MigrateResult> {
  const current = await db
    .select()
    .from(segs)
    .where(eq(segs.sessionId, sessionId))
    .orderBy(asc(segs.startSec), asc(segs.id));
  const result: MigrateResult = {
    sessionId,
    outcome: 'unchanged',
    segments: current.length,
    words: 0,
    textEdits: 0,
    speakerEdits: 0,
    speakerNames: 0,
  };
  if (!current.length) return { ...result, outcome: 'empty' };
  const [{ teamId } = { teamId: '' }] = await db
    .select({ teamId: shows.teamId })
    .from(sessions)
    .innerJoin(shows, eq(shows.id, sessions.showId))
    .where(eq(sessions.id, sessionId));
  const model = (audio: string | null) => (audio ? 'deepgram/nova-3' : 'import/legacy');
  const kindOf = (audio: string | null) => (audio ? ('final' as const) : ('imported' as const));

  // 1–2. The original transcription as runs.
  const orig = await originals(db, sessionId, current);
  for (const { audioSegmentId, run } of await runsOf(db, model, orig)) {
    const row = await insertRun(db, {
      sessionId,
      audioSegmentId,
      kind: kindOf(audioSegmentId),
      run,
    });
    await activateRun(db, row);
  }

  // 3. The difference as edits.
  const want = await currentWords(db, current);
  const { runs, words: base } = await loadBase(db, sessionId);
  const labelOf = async () => speakerResolver(db, sessionId, runs, []);
  let speakerOf = await labelOf();
  const writer = new EditWriter(
    db,
    sessionId,
    toLanes(base),
    { userId: null, via: 'system' },
    (k) => speakerOf(k).label,
  );
  for (const [lane, list] of want) {
    const have = writer.words(lane);
    const before = writer.rows.length;
    await writer.text(
      lane,
      0,
      have.length,
      list.map((w) => w.w),
    );
    result.textEdits += writer.rows.length - before;
  }
  for (const lane of writer.lanes.keys())
    if (!want.has(lane) && writer.words(lane).length)
      result.textEdits += (await writer.text(lane, 0, writer.words(lane).length, [])).length;

  // Speakers: a transcriber's speaker relabelled everywhere becomes a session speaker name.
  const labelsOfCluster = new Map<string, Set<string>>();
  for (const [lane, list] of want) {
    const have = writer.words(lane);
    if (have.length !== list.length) continue;
    have.forEach((w, i) => {
      if (!w.k.startsWith('r:')) return;
      const set = labelsOfCluster.get(w.k) ?? new Set<string>();
      set.add(list[i]!.label);
      labelsOfCluster.set(w.k, set);
    });
  }
  for (const [key, labels] of labelsOfCluster) {
    if (labels.size !== 1) continue;
    const [label] = [...labels];
    if (label === undefined || label === speakerOf(key).label) continue;
    const rk = parseRunKey(key)!;
    const target =
      label === '' || GENERIC_SPEAKER.test(label)
        ? { speakerId: null, label }
        : await speakerTarget(db, teamId, label, null);
    await db.insert(schema.sessionSpeakers).values({
      id: newId('ssp'),
      sessionId,
      runId: rk.runId,
      cluster: rk.cluster,
      speakerId: target.speakerId,
      label: target.speakerId ? null : target.label,
      source: 'confirmed',
    });
    result.speakerNames++;
  }
  speakerOf = await labelOf();
  // The rest word by word, in stretches.
  for (const [lane, list] of want) {
    const have = writer.words(lane);
    if (have.length !== list.length) continue;
    let i = 0;
    while (i < have.length) {
      if (speakerOf(have[i]!.k).label === list[i]!.label) {
        i++;
        continue;
      }
      const label = list[i]!.label;
      let j = i;
      while (j < have.length && list[j]!.label === label && speakerOf(have[j]!.k).label !== label)
        j++;
      const target =
        label === '' || GENERIC_SPEAKER.test(label)
          ? { speakerId: null, label }
          : await speakerTarget(db, teamId, label, null);
      if (await writer.speaker(lane, i, j, target)) result.speakerEdits++;
      i = j;
    }
  }

  // 4. Check, or fall back to the current transcript as it is.
  await resolveTranscript(db, sessionId);
  const mismatch = await compare(db, sessionId, want);
  result.words = [...want.values()].reduce((n, l) => n + l.length, 0);
  if (!mismatch) {
    result.outcome =
      result.textEdits + result.speakerEdits + result.speakerNames ? 'edits' : 'unchanged';
    return result;
  }
  await db.delete(schema.transcriptEdits).where(eq(schema.transcriptEdits.sessionId, sessionId));
  await db.delete(sttRuns).where(eq(sttRuns.sessionId, sessionId));
  for (const { audioSegmentId, run } of await runsOf(db, (a) => `${model(a)}+edits`, current)) {
    const row = await insertRun(db, { sessionId, audioSegmentId, kind: 'imported', run });
    await activateRun(db, row);
  }
  const still = await compare(db, sessionId, want);
  return {
    ...result,
    outcome: 'baked',
    textEdits: 0,
    speakerEdits: 0,
    speakerNames: 0,
    reason: still ? `${mismatch}; even baked: ${still}` : mismatch,
  };
}

/** Null when the resolved transcript has the wanted words and speakers; else the first difference. */
async function compare(
  db: DbOrTx,
  sessionId: string,
  want: Map<number, { w: string; label: string }[]>,
): Promise<string | null> {
  const { runs, edits, lanes } = await resolvedWords(db, sessionId);
  const speakerOf = await speakerResolver(db, sessionId, runs, edits);
  for (const [lane, list] of want) {
    const have: RWord[] = lanes.get(lane) ?? [];
    if (have.length !== list.length)
      return `lane ${lane}: ${have.length} words, expected ${list.length}`;
    for (const [i, w] of list.entries()) {
      const h = have[i]!;
      if (h.w !== w.w) return `word ${i} at ${h.s.toFixed(1)}s: "${h.w}", expected "${w.w}"`;
      const label = speakerOf(h.k).label;
      if (label !== w.label)
        return `speaker of word ${i} at ${h.s.toFixed(1)}s: "${label}", expected "${w.label}"`;
    }
  }
  if (flatLanes(lanes).length !== [...want.values()].reduce((n, l) => n + l.length, 0))
    return 'extra words in another lane';
  return null;
}

/** Sessions with pre-v2 segments and no run yet. */
export async function sessionsToMigrate(db: DbOrTx = rootDb, limit = 100_000): Promise<string[]> {
  const rows = await db
    .selectDistinct({ id: segs.sessionId })
    .from(segs)
    .where(
      notExists(
        db.select({ one: sql`1` }).from(sttRuns).where(eq(sttRuns.sessionId, segs.sessionId)),
      ),
    )
    .limit(limit);
  return rows.map((r) => r.id).sort();
}

/**
 * Migrate every session still on pre-v2 segments, one transaction each. `dryRun` rolls each
 * one back after checking it.
 */
export async function migrateAll(
  opts: { dryRun?: boolean; sessionIds?: string[]; log?: (r: MigrateResult) => void } = {},
): Promise<MigrateResult[]> {
  const ids = opts.sessionIds ?? (await sessionsToMigrate());
  const out: MigrateResult[] = [];
  for (const id of ids) {
    let result: MigrateResult | undefined;
    try {
      await rootDb.transaction(async (tx) => {
        // One worker per session; one that another worker (or an earlier pass) did is skipped.
        const [lock] = await tx.execute<{ ok: boolean }>(
          sql`select pg_try_advisory_xact_lock(hashtext(${`transcripts-v2:${id}`})) as ok`,
        );
        if (!lock?.ok) return;
        const [done] = await tx
          .select({ id: sttRuns.id })
          .from(sttRuns)
          .where(eq(sttRuns.sessionId, id))
          .limit(1);
        if (done) return;
        result = await migrateSession(tx, id);
        if (opts.dryRun) throw new DryRun();
      });
    } catch (e) {
      if (!(e instanceof DryRun)) throw e;
    }
    if (!result) continue;
    out.push(result);
    opts.log?.(result);
  }
  return out;
}

class DryRun extends Error {}

/** Count words in a list of results, for summaries. */
export function summarize(results: MigrateResult[]) {
  const by = (o: MigrateResult['outcome']) => results.filter((r) => r.outcome === o).length;
  return {
    sessions: results.length,
    unchanged: by('unchanged'),
    withEdits: by('edits'),
    baked: by('baked'),
    empty: by('empty'),
    textEdits: results.reduce((n, r) => n + r.textEdits, 0),
    speakerEdits: results.reduce((n, r) => n + r.speakerEdits, 0),
    speakerNames: results.reduce((n, r) => n + r.speakerNames, 0),
    words: results.reduce((n, r) => n + r.words, 0),
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const sessionIds = args.flatMap((a, i) => (args[i - 1] === '--session' ? [a] : []));
  const started = Date.now();
  const results = await migrateAll({
    dryRun,
    ...(sessionIds.length ? { sessionIds } : {}),
    log: (r) =>
      console.log(
        `${r.sessionId}\t${r.outcome}\t${r.segments} segments\t${r.words} words\t${r.textEdits} text edits\t${r.speakerEdits} speaker edits\t${r.speakerNames} names${r.reason ? `\t${r.reason}` : ''}`,
      ),
  });
  console.log(
    JSON.stringify({ dryRun, ...summarize(results), seconds: (Date.now() - started) / 1000 }),
  );
  await sqlClient.end();
}
