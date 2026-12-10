// Transcripts v2: edits on top of immutable runs, re-anchored across runs, undoable.

import { TRANSCRIPT_RUN_SCHEMA } from '@autologger/contract';
import { activateRun, insertRun } from '@autologger/transcripts';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/client.ts';
import {
  asAgent,
  call,
  failsWith,
  makeUser,
  resetDb,
  seedTranscript,
  setupDb,
  studio,
  turnsOf,
} from './harness.ts';

beforeAll(setupDb);
beforeEach(resetDb);

const texts = async (sessionId: string) => (await turnsOf(sessionId)).map((t) => t.text);

/** An SRT body with one cue per [start, end, text]. */
function srt(cues: [number, number, string][]) {
  const tc = (s: number) =>
    `00:00:${String(Math.floor(s)).padStart(2, '0')},${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`;
  return cues.map(([s, e, t], i) => `${i + 1}\n${tc(s)} --> ${tc(e)}\n${t}\n`).join('\n');
}

describe('transcript.edit', () => {
  it('fixes a phrase by @ref, logs it, and undoes it as a group', async () => {
    const { owner, session } = await studio();
    const agent = asAgent(owner);
    const [first] = await seedTranscript(session.id, [
      { startSec: 0, endSec: 4, speaker: 'Speaker 1', text: 'my guest is doctor ing today' },
      { startSec: 5, endSec: 8, speaker: 'Speaker 2', text: 'thanks for having me' },
    ]);
    const res = await call(agent, 'transcript.edit', {
      sessionId: session.id,
      edits: [{ at: first!, find: 'doctor ing', replace: 'Dr. Ng' }],
    });
    expect(res).toMatchObject({ edits: 1, refs: ['@0.0'] });
    expect(await texts(session.id)).toEqual(['my guest is Dr. Ng today', 'thanks for having me']);
    const log = await call(owner, 'changes.list', {
      sessionId: session.id,
      entity: 'transcript_edit',
    });
    expect(log[0]!.text).toEqual({ before: 'doctor ing', after: 'Dr. Ng' });
    await call(owner, 'changes.revertGroup', { groupId: log[0]!.groupId! });
    expect(await texts(session.id)).toEqual([
      'my guest is doctor ing today',
      'thanks for having me',
    ]);
    // Undoing the undo redoes it.
    const undo = await call(owner, 'changes.list', {
      sessionId: session.id,
      entity: 'transcript_edit',
    });
    await call(owner, 'changes.revert', { changeId: undo[0]!.id });
    expect((await texts(session.id))[0]).toBe('my guest is Dr. Ng today');
  });

  it('refuses ambiguous finds and most-of-the-turn text replacements (nothing changes)', async () => {
    const { owner, session } = await studio();
    const agent = asAgent(owner);
    await seedTranscript(session.id, [
      { startSec: 0, endSec: 9, text: 'one two three four five six seven eight nine the the' },
    ]);
    await failsWith(
      call(agent, 'transcript.edit', {
        sessionId: session.id,
        edits: [{ at: '@0', find: 'the', replace: 'a' }],
      }),
      'bad_request',
    );
    await failsWith(
      call(agent, 'transcript.edit', {
        sessionId: session.id,
        edits: [{ at: 0, text: 'one two' }],
      }),
      'bad_request',
    );
    expect(await texts(session.id)).toEqual([
      'one two three four five six seven eight nine the the',
    ]);
  });

  it('names a speaker for the session and splits a turn at a phrase', async () => {
    const { owner, session } = await studio();
    await seedTranscript(session.id, [
      { startSec: 0, endSec: 6, speaker: 'Speaker 1', text: 'how did you start? well I was ten' },
      { startSec: 7, endSec: 9, speaker: 'Speaker 2', text: 'nice' },
    ]);
    const res = await call(owner, 'transcript.edit', {
      sessionId: session.id,
      compact: false,
      edits: [
        { speakerLabel: 'Speaker 1', speaker: 'Dana Kim' },
        { at: '@0.0', fromText: 'well I was', speaker: 'Sam' },
      ],
    });
    expect('renamed' in res && res.renamed).toBe(1);
    const turns = await turnsOf(session.id);
    expect(turns.map((t) => [t.speaker, t.text])).toEqual([
      ['Dana Kim', 'how did you start?'],
      ['Sam', 'well I was ten'],
      ['Speaker 2', 'nice'],
    ]);
    // Named people join the team's speaker list; turns carry their id.
    expect(turns[0]!.speakerId).toMatch(/^spk_/);
    const review = await call(owner, 'transcript.review', {
      sessionId: session.id,
      kind: 'unknownSpeakers',
    });
    expect(review.speakers?.map((s) => s.label)).toEqual(['Speaker 2']);
  });

  it('is not_found without access', async () => {
    const { session } = await studio();
    const stranger = await makeUser('stranger@example.com');
    await failsWith(
      call(stranger, 'transcript.edit', {
        sessionId: session.id,
        edits: [{ at: 0, text: 'x' }],
      }),
      'not_found',
    );
  });
});

describe('re-anchoring across runs', () => {
  it('keeps edits through a re-transcription, flags the ones whose words changed, and switches back', async () => {
    const { owner, session } = await studio();
    await seedTranscript(session.id, [
      { startSec: 0, endSec: 4, text: 'welcome to the show doctor ing' },
      { startSec: 5, endSec: 9, text: 'today we talk about baking' },
    ]);
    await call(owner, 'transcript.edit', {
      sessionId: session.id,
      edits: [
        { at: 0, find: 'doctor ing', replace: 'Dr. Ng' },
        { at: 5, find: 'baking', replace: 'bread' },
      ],
    });
    const first = (await call(owner, 'transcript.runs', { sessionId: session.id }))[0]!;
    // A new transcription: timings shifted by 1.2 s, the second sentence heard differently.
    const imported = await call(owner, 'transcript.import', {
      sessionId: session.id,
      format: 'srt',
      mode: 'replace',
      content: srt([
        [1.2, 5.2, 'welcome to the show doctor ing'],
        [6.2, 9.9, 'today we walk a bout making'],
      ]),
    });
    expect(await texts(session.id)).toEqual([
      'welcome to the show Dr. Ng',
      'today we walk a bout making',
    ]);
    const review = await call(owner, 'transcript.review', {
      sessionId: session.id,
      kind: 'conflicts',
    });
    expect(review.conflicts?.map((c) => [c.fromText, c.toText, c.now])).toEqual([
      ['baking', 'bread', expect.stringContaining('making')],
    ]);
    // Back to the first run: both edits apply again.
    const back = await call(owner, 'transcript.setActiveRun', { runId: first.id });
    expect(back).toMatchObject({ previousRunId: imported.runId, applied: 2, conflict: 0 });
    expect(await texts(session.id)).toEqual([
      'welcome to the show Dr. Ng',
      'today we talk about bread',
    ]);
  });

  it('marks an edit satisfied when the new run already says it, and undoes an import', async () => {
    const { owner, session } = await studio();
    await seedTranscript(session.id, [{ startSec: 0, endSec: 4, text: 'hello doctor ing' }]);
    await call(owner, 'transcript.edit', {
      sessionId: session.id,
      edits: [{ at: 0, find: 'doctor ing', replace: 'Dr. Ng' }],
    });
    const imp = await call(owner, 'transcript.import', {
      sessionId: session.id,
      format: 'srt',
      mode: 'replace',
      content: srt([[0, 4, 'hello Dr. Ng']]),
    });
    const runs = await call(owner, 'transcript.runs', { sessionId: session.id });
    expect(runs.filter((r) => r.active).map((r) => r.id)).toEqual([imp.runId]);
    expect(await texts(session.id)).toEqual(['hello Dr. Ng']);
    await call(owner, 'changes.revertGroup', { groupId: imp.groupId });
    expect(await texts(session.id)).toEqual(['hello Dr. Ng']);
    // The undone import's run stays (inactive), so a redo can switch back to it.
    const after = await call(owner, 'transcript.runs', { sessionId: session.id });
    expect(after.map((r) => [r.kind, r.active])).toEqual([
      ['imported', false],
      ['imported', true],
    ]);
  });
});

describe('transcript.review lowConfidence and transcript.promote', () => {
  async function sttRun(sessionId: string, text: string[], spk: number[]) {
    await db.transaction(async (tx) => {
      const row = await insertRun(tx, {
        sessionId,
        audioSegmentId: null,
        kind: 'final',
        run: {
          schema: TRANSCRIPT_RUN_SCHEMA,
          model: 'stt-v1',
          words: {
            text,
            start: text.map((_, i) => i * 0.4),
            end: text.map((_, i) => i * 0.4 + 0.35),
            spk,
          },
          speakers: [
            { cluster: 0, talkSec: 1 },
            { cluster: 1, talkSec: 1 },
          ],
          speakerModel: 'nvidia/speakerverification_en_titanet_large',
          stats: { words: text.length, backend: 'local' },
          spans: [],
        },
      });
      await activateRun(tx, row);
    });
  }

  it('keeps a turn whole when an stt word mid-turn has spk -1', async () => {
    const { owner, session } = await studio();
    await sttRun(session.id, ['so', 'welcome', 'mhmm', 'back', 'everyone'], [0, 0, -1, 0, 0]);
    const turns = await turnsOf(session.id);
    expect(turns.map((t) => t.text)).toEqual(['so welcome mhmm back everyone']);
    expect(turns[0]!.speakerKey).not.toBe('');
    const text = await call(owner, 'transcript.text', { sessionId: session.id });
    expect(text.text).toContain('mhmm');
  });

  it('gives a spk -1 word at a speaker change the previous speaker', async () => {
    const { session } = await studio();
    await sttRun(session.id, ['welcome', 'back', 'uh', 'thanks', 'man'], [0, 0, -1, 1, 1]);
    const turns = await turnsOf(session.id);
    expect(turns.map((t) => t.text)).toEqual(['welcome back uh', 'thanks man']);
    expect(turns.every((t) => t.speakerKey !== '')).toBe(true);
    // a run that assigns nothing has no speaker at all
    const other = await studio();
    await sttRun(other.session.id, ['just', 'words'], [-1, -1]);
    expect((await turnsOf(other.session.id)).map((t) => t.speakerKey)).toEqual(['']);
  });

  it('lists doubtful words and teaches the show a correction', async () => {
    const { owner, show, session } = await studio();
    await db.transaction(async (tx) => {
      const row = await insertRun(tx, {
        sessionId: session.id,
        audioSegmentId: null,
        kind: 'final',
        run: {
          schema: TRANSCRIPT_RUN_SCHEMA,
          model: 'stt-test',
          words: {
            text: ['we', 'met', 'Kreisher', 'today'],
            start: [0, 0.3, 0.6, 1.2],
            end: [0.3, 0.6, 1.1, 1.6],
            conf: [0.99, 0.98, 0.31, 0.97],
            spk: [0, 0, 0, 0],
          },
          speakers: [],
          spans: [],
        },
      });
      await activateRun(tx, row);
    });
    const review = await call(owner, 'transcript.review', {
      sessionId: session.id,
      kind: 'lowConfidence',
    });
    expect(review.lines?.map((l) => [l.text, l.doubtful])).toEqual([
      ['we met ⟨Kreisher?⟩ today', 1],
    ]);
    const text = await call(owner, 'transcript.text', { sessionId: session.id, markBelow: 0.5 });
    expect(text.text).toContain('⟨Kreisher?⟩');
    const out = await call(owner, 'transcript.promote', {
      sessionId: session.id,
      keyTerms: ['Kreischer'],
      rules: [{ find: 'Kreisher', replace: 'Kreischer', wholeWord: true }],
    });
    expect(out.keyTerms).toEqual(['Kreischer']);
    expect((await call(owner, 'shows.get', { showId: show.id })).transcriptRules).toHaveLength(1);
  });
});
