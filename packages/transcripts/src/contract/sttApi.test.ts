import { describe, expect, it } from 'vitest';
import {
  STT_ERROR_CODES,
  STT_SIGNATURE_HEADER,
  SttCallback,
  SttJobRequest,
  SttJobStatus,
  SttProfile,
  sttSignedPayload,
} from './sttApi.ts';

describe('stt API contract', () => {
  it('fills job defaults and takes the accepted options', () => {
    const job = SttJobRequest.parse({
      audio: { url: 'https://s3.example/a.m4a?sig=1' },
      result: { putUrl: 'https://s3.example/run.json?sig=2' },
      idempotencyKey: 'aud_1:run_2',
      engine: 'auto',
      quality: 'accurate',
      style: 'verbatim',
    });
    expect(job.mode).toBe('final');
    expect(job.outputs).toEqual(['words', 'speakers', 'spans']);
    expect(job.quality).toBe('accurate');
    expect(SttJobRequest.safeParse({ ...job, quality: 'best' }).success).toBe(false);
  });

  it('takes voiceprints as strings or {v, model}', () => {
    const p = SttProfile.parse({
      speakers: [
        { id: 'spk_tom', model: 'titanet', embeddings: ['AAA=', { v: 'AAA=', model: 'titanet' }] },
      ],
    });
    expect(p.speakers[0]!.embeddings).toHaveLength(2);
    expect(p.vocabulary).toEqual([]);
  });

  it('job status, callback and signature format', () => {
    expect(STT_ERROR_CODES).toContain('engine_unavailable');
    const st = SttJobStatus.parse({
      jobId: 'job_1',
      status: 'failed',
      progress: 0.4,
      error: { code: 'profile_stale', message: 'PUT it again' },
    });
    expect(st.error?.code).toBe('profile_stale');
    expect(SttCallback.safeParse({ jobId: 'job_1', status: 'running' }).success).toBe(false);
    expect(STT_SIGNATURE_HEADER).toBe('X-STT-Signature');
    expect(sttSignedPayload('1700000000', '{"jobId":"j"}')).toBe('1700000000.{"jobId":"j"}');
  });
});
