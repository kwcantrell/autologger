// Transcripts v2: undo rules, access to the new ops, and concurrent edits.

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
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

describe('undo of transcript changes', () => {
  it('refuses undoing an edit under a later one, and a redo under a later one', async () => {
    const { owner, session } = await studio();
    await seedTranscript(session.id, [{ startSec: 0, endSec: 4, text: 'one two three four' }]);
    const edit = (find: string, replace: string) =>
      call(owner, 'transcript.edit', { sessionId: session.id, edits: [{ at: 0, find, replace }] });
    const latest = async () =>
      (await call(owner, 'changes.list', { sessionId: session.id, entity: 'transcript_edit' }))[0]!;
    await edit('two', '2');
    const first = await latest();
    await edit('2 three', 'II III');
    const second = await latest();
    await failsWith(call(owner, 'changes.revert', { changeId: first.id }), 'conflict');
    // Undo the later one, then the first: back to the start.
    const undoSecond = await call(owner, 'changes.revert', { changeId: second.id });
    await call(owner, 'changes.revert', { changeId: first.id });
    expect(await texts(session.id)).toEqual(['one two three four']);
    // A new edit over the same words blocks redoing the undone one.
    await edit('two', 'deux');
    await failsWith(call(owner, 'changes.revert', { changeId: undoSecond.id }), 'conflict');
    expect(await texts(session.id)).toEqual(['one deux three four']);
  });

  it('undoes a session speaker name and a run switch with changes.revert', async () => {
    const { owner, session } = await studio();
    await seedTranscript(session.id, [{ startSec: 0, endSec: 2, text: 'hi' }]);
    const first = (await call(owner, 'transcript.runs', { sessionId: session.id }))[0]!;
    await call(owner, 'transcript.edit', {
      sessionId: session.id,
      edits: [{ speakerLabel: 'Speaker 1', speaker: 'Dana' }],
    });
    const [named] = await call(owner, 'changes.list', {
      sessionId: session.id,
      entity: 'session_speaker',
    });
    await call(owner, 'changes.revert', { changeId: named!.id });
    expect((await turnsOf(session.id))[0]!.speaker).toBe('Speaker 1');

    await call(owner, 'transcript.import', {
      sessionId: session.id,
      format: 'json',
      mode: 'replace',
      content: JSON.stringify([{ startSec: 0, endSec: 2, text: 'hello' }]),
    });
    await call(owner, 'transcript.setActiveRun', { runId: first.id });
    expect(await texts(session.id)).toEqual(['hi']);
    const [switched] = await call(owner, 'changes.list', {
      sessionId: session.id,
      entity: 'stt_run',
    });
    await call(owner, 'changes.revert', { changeId: switched!.id });
    expect(await texts(session.id)).toEqual(['hello']);
  });
});

describe('access to the transcript ops', () => {
  it('answers not_found to strangers, and promote needs show management (undoable)', async () => {
    const { owner, team, show, session } = await studio();
    await seedTranscript(session.id, [{ startSec: 0, endSec: 2, text: 'hi' }]);
    const run = (await call(owner, 'transcript.runs', { sessionId: session.id }))[0]!;
    const stranger = await makeUser('stranger@example.com');
    await failsWith(
      call(stranger, 'transcript.review', { sessionId: session.id, kind: 'conflicts' }),
      'not_found',
    );
    await failsWith(call(stranger, 'transcript.runs', { sessionId: session.id }), 'not_found');
    await failsWith(call(stranger, 'transcript.setActiveRun', { runId: run.id }), 'not_found');
    const promote = { sessionId: session.id, keyTerms: ['Kreischer'] };
    await failsWith(call(stranger, 'transcript.promote', promote), 'not_found');

    const reader = await makeUser('reader@example.com');
    await call(owner, 'teams.invite', { teamId: team.id, email: reader.user.email });
    await call(owner, 'teams.setGrant', {
      teamId: team.id,
      userId: reader.user.id,
      showId: show.id,
      access: 'read',
    });
    await failsWith(call(reader, 'transcript.promote', promote), 'forbidden');

    await call(owner, 'transcript.promote', promote);
    expect((await call(owner, 'shows.get', { showId: show.id })).keyTerms).toEqual(['Kreischer']);
    const [change] = await call(owner, 'changes.list', {
      showId: show.id,
      entity: 'show_transcription',
    });
    await call(owner, 'changes.revert', { changeId: change!.id });
    expect((await call(owner, 'shows.get', { showId: show.id })).keyTerms).toEqual([]);
  });
});

describe('concurrent edits', () => {
  it('serializes two edits of one session in parallel transactions', async () => {
    const { owner, session } = await studio();
    await seedTranscript(session.id, [
      { startSec: 0, endSec: 2, text: 'alpha beta' },
      { startSec: 5, endSec: 7, text: 'gamma delta' },
    ]);
    await Promise.all([
      call(owner, 'transcript.edit', {
        sessionId: session.id,
        edits: [{ at: 0, find: 'beta', replace: 'B' }],
      }),
      call(owner, 'transcript.edit', {
        sessionId: session.id,
        edits: [{ at: 5, find: 'delta', replace: 'D' }],
      }),
    ]);
    expect(await texts(session.id)).toEqual(['alpha B', 'gamma D']);
  });
});
