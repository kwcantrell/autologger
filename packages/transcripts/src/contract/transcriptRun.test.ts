import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TranscriptRun, transcriptRunJsonSchema } from './transcriptRun.ts';

describe('TranscriptRun v1', () => {
  it('schema/transcript-run.v1.json is up to date (npm run schema)', () => {
    const file = JSON.parse(
      readFileSync(new URL('../../schema/transcript-run.v1.json', import.meta.url), 'utf8'),
    );
    expect(file).toEqual(JSON.parse(JSON.stringify(transcriptRunJsonSchema())));
  });

  it('accepts a minimal run and refuses ragged word arrays', () => {
    const run = {
      schema: 'transcript-run/1',
      model: 'stt-v1',
      words: { text: ['Hi', 'there'], start: [0, 0.3], end: [0.3, 0.6], spk: [0, 0] },
    };
    expect(TranscriptRun.parse(run).speakers).toEqual([]);
    expect(TranscriptRun.safeParse({ ...run, words: { ...run.words, end: [0.3] } }).success).toBe(
      false,
    );
  });

  it('accepts spk -1 (no cluster), speakerModel and stats, as apps/stt writes them', () => {
    const run = TranscriptRun.parse({
      schema: 'transcript-run/1',
      model: 'stt-v1',
      words: {
        text: ['Hi', 'um', 'there'],
        start: [0, 0.3, 0.5],
        end: [0.3, 0.5, 0.8],
        spk: [0, -1, 0],
      },
      speakers: [{ cluster: 0, talkSec: 0.6 }],
      speakerModel: 'nvidia/speakerverification_en_titanet_large',
      stats: {
        durationSec: 1,
        processSec: 0.1,
        rtf: 0.1,
        words: 3,
        backend: 'local',
        timings: { asr: 0.05 },
      },
    });
    expect(run.words.spk).toEqual([0, -1, 0]);
    expect(run.stats?.backend).toBe('local');
    const bad = {
      schema: 'transcript-run/1',
      model: 'x',
      words: { text: ['a'], start: [0], end: [1], spk: [-2] },
    };
    expect(TranscriptRun.safeParse(bad).success).toBe(false);
  });
});
