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
});
