// The one-time move of pre-v2 transcripts (segments + change-log history) to runs + edits.

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../core/ids.ts';
import { db, schema } from '../db/client.ts';
import { migrateAll } from '../transcript/migrateV2.ts';
import { call, resetDb, setupDb, studio, turnsOf } from './harness.ts';

beforeAll(setupDb);
beforeEach(resetDb);

type Seg = typeof schema.transcriptSegments.$inferInsert;

const words = (text: string, s: number, e: number) => {
  const ws = text.split(' ');
  const step = (e - s) / ws.length;
  return ws.map((w, i) => ({ w, s: s + i * step, e: s + (i + 1) * step }));
};

describe('transcripts v2 migration', () => {
  it('turns segment history into a run plus edits that reproduce the transcript', async () => {
    const { owner, show, session } = await studio();
    const seg = (startSec: number, endSec: number, speaker: string, text: string): Seg => ({
      id: newId('seg'),
      sessionId: session.id,
      startSec,
      endSec,
      speaker,
      text,
      words: words(text, startSec, endSec),
    });
    // As transcribed.
    const a = seg(0, 4, 'Speaker 1', 'welcome to the show doctor ing');
    const b = seg(5, 9, 'Speaker 2', 'thanks for having me here');
    const c = seg(10, 14, 'Speaker 1', 'so how did you start? well I was ten');
    // Now: a fixed, Speaker 2 renamed, c split into question and answer.
    const now = [
      { ...a, text: 'welcome to the show Dr. Ng', edited: true },
      { ...b, speaker: 'Dana Kim', edited: true },
      {
        ...c,
        endSec: 12,
        text: 'so how did you start?',
        words: words('so how did you start?', 10, 12),
      },
      seg(12, 14, 'Dana Kim', 'well I was ten'),
    ];
    await db.insert(schema.transcriptSegments).values(now);
    const log = (entityId: string, kind: 'update' | 'create', op: string, before: unknown) => ({
      id: newId('chg'),
      via: 'mcp' as const,
      op,
      entity: 'transcript_segment' as const,
      entityId,
      kind,
      summary: 'test',
      sessionId: session.id,
      showId: show.id,
      before,
      after: {},
    });
    await db
      .insert(schema.changes)
      .values([
        log(a.id!, 'update', 'transcript.updateSegments', a),
        log(b.id!, 'update', 'transcript.renameSpeaker', b),
        log(c.id!, 'update', 'transcript.splitSegment', c),
        log(now[3]!.id!, 'create', 'transcript.splitSegment', null),
      ]);

    const dry = await migrateAll({ dryRun: true });
    expect(dry.map((r) => r.outcome)).toEqual(['edits']);
    expect(await turnsOf(session.id)).toEqual([]);

    const [res] = await migrateAll();
    expect(res).toMatchObject({ outcome: 'edits', textEdits: 1, speakerNames: 1, speakerEdits: 1 });
    expect((await turnsOf(session.id)).map((t) => [t.speaker, t.text])).toEqual([
      ['Speaker 1', 'welcome to the show Dr. Ng'],
      ['Dana Kim', 'thanks for having me here'],
      ['Speaker 1', 'so how did you start?'],
      ['Dana Kim', 'well I was ten'],
    ]);
    // Done once: a second pass finds nothing to move.
    expect(await migrateAll()).toEqual([]);

    // The edits survive a new transcription with shifted timings.
    await call(owner, 'transcript.import', {
      sessionId: session.id,
      format: 'json',
      mode: 'replace',
      content: JSON.stringify([
        {
          startSec: 0.5,
          endSec: 4.5,
          speaker: 'Speaker 1',
          text: 'welcome to the show doctor ing',
        },
      ]),
    });
    expect((await turnsOf(session.id))[0]!.text).toBe('welcome to the show Dr. Ng');
  });
});
