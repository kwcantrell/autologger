import { describe, expect, it } from 'vitest';
import { createSttWakeups, sttSignature, verifySttCallback } from './sttCallback.ts';

const secret = 'per-job-secret';
const body = '{"jobId":"j1","status":"done"}';
const now = 1_800_000_000;
const signed = (ts: number, raw = body, key = secret) => ({
  secret,
  timestamp: String(ts),
  signature: sttSignature(key, String(ts), raw),
  rawBody: raw,
  nowSec: now,
});

describe('stt callbacks', () => {
  it('accepts a callback signed with the job secret within the age window', () => {
    expect(verifySttCallback(signed(now))).toEqual({ jobId: 'j1', status: 'done' });
    expect(verifySttCallback(signed(now - 299))).not.toBeNull();
  });

  it('rejects a wrong key, a changed body, an old timestamp and missing headers', () => {
    expect(verifySttCallback(signed(now, body, 'other'))).toBeNull();
    expect(
      verifySttCallback({ ...signed(now), rawBody: body.replace('done', 'failed') }),
    ).toBeNull();
    expect(verifySttCallback(signed(now - 301))).toBeNull();
    expect(verifySttCallback(signed(now + 301))).toBeNull();
    expect(verifySttCallback({ ...signed(now), signature: undefined })).toBeNull();
    expect(verifySttCallback({ ...signed(now), timestamp: 'soon' })).toBeNull();
    // Signed, but not a callback body.
    expect(verifySttCallback(signed(now, '{"jobId":"j1","status":"running"}'))).toBeNull();
  });

  it('wakes a waiting job early, and keeps a wake that came between waits', async () => {
    const w = createSttWakeups();
    const t0 = Date.now();
    const waiting = w.wait('job_a', 10_000);
    w.wake('job_a');
    await waiting;
    expect(Date.now() - t0).toBeLessThan(1000);
    w.wake('job_b'); // mid-poll: nobody waits yet
    const t1 = Date.now();
    await w.wait('job_b', 10_000);
    expect(Date.now() - t1).toBeLessThan(1000);
    // A wake is used once, and a finished job's leftover wake is dropped.
    w.wake('job_c');
    w.forget('job_c');
    const t2 = Date.now();
    await w.wait('job_c', 60);
    expect(Date.now() - t2).toBeGreaterThanOrEqual(50);
  });
});
