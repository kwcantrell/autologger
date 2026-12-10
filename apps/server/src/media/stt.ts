// HTTP client for the transcription service (apps/stt): profiles and jobs, typed by the contract
// in packages/transcripts (sttApi.ts). AutoLogger polls job status; it does not receive the
// service's callbacks (that would need a non-op HTTP route; see transcripts-v2.md, phase 2).

import { unavailable } from '@autologger/kernel';
import {
  STT_API_ERROR_CODES,
  STT_ERROR_CODES,
  SttJobCreated,
  type SttJobRequest,
  SttJobStatus,
  type SttProfile,
  SttProfilePutResponse,
} from '@autologger/transcripts/contract';
import { env, sttConfigured } from '../env.ts';

/** Ops that pick the stt engine: fail with `unavailable` when this server has no stt service. */
export function requireStt(): void {
  if (!sttConfigured)
    throw unavailable(
      'The stt transcription service is not configured on this server (STT_URL and storage). Use transcriptionEngine "deepgram".',
    );
}

/**
 * Text without URL query strings or signature parameters. The service's errors may echo the
 * presigned audio/result URLs it was given; their signatures must not reach logs or `jobs.error`.
 */
export function scrubSecrets(text: string): string {
  return text
    .replace(/\b(https?:\/\/[^\s"'<>?#]+)\?[^\s"'<>]*/gi, '$1?[redacted]')
    .replace(
      /\b(X-Amz-[A-Za-z-]+|X-Goog-[A-Za-z-]+|Signature|AWSAccessKeyId|Expires|sig|se|sp|sv)(=|%3D)[^&\s"'<>\\]+/gi,
      '$1$2[redacted]',
    );
}

/**
 * An error from the service, with its code (`STT_ERROR_CODES`, API codes, or `http_<status>`).
 * Its message is scrubbed of presigned URLs' query strings (`scrubSecrets`).
 */
export class SttError extends Error {
  code: string;
  status: number | null;
  constructor(code: string, message: string, status: number | null = null) {
    super(scrubSecrets(message));
    this.code = code;
    this.status = status;
  }
}

/**
 * Whether a failure is worth retrying. The contract: every job error code except `internal` is
 * permanent (resubmitting fails the same way); unknown codes count as `internal`. Network errors,
 * timeouts and 5xx/429 answers of the HTTP API are transient. `profile_not_found` and
 * `profile_stale` are handled by the caller (re-PUT the profile, submit again).
 */
export function sttRetryable(e: unknown): boolean {
  if (!(e instanceof SttError)) return true; // fetch failed, DNS, connection refused
  if (e.code.startsWith('http_'))
    return e.status !== null && (e.status >= 500 || e.status === 429 || e.status === 408);
  if (e.code === 'internal') return true;
  if ((STT_ERROR_CODES as readonly string[]).includes(e.code)) return false;
  if ((STT_API_ERROR_CODES as readonly string[]).includes(e.code)) return false;
  return true; // unknown codes count as `internal`
}

const TIMEOUT_MS = 30_000;

async function call(path: string, init: { method: string; body?: unknown }): Promise<unknown> {
  if (!env.stt.url)
    throw new SttError('no_backend', 'The stt service is not configured (STT_URL).');
  let res: Response;
  try {
    res = await fetch(`${env.stt.url}${path}`, {
      method: init.method,
      headers: {
        ...(env.stt.token ? { authorization: `Bearer ${env.stt.token}` } : {}),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(`stt service unreachable at ${env.stt.url}: ${(e as Error).message}`);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string }; detail?: unknown } | null)
      ?.error;
    const code = res.status === 401 ? 'unauthorized' : (err?.code ?? `http_${res.status}`);
    if (res.status === 401)
      console.error(
        `stt: ${env.stt.url} answered 401 Unauthorized: STT_TOKEN on this server is wrong or missing (it must equal the service's STT_TOKEN).`,
      );
    throw new SttError(
      code,
      `stt ${init.method} ${path}: ${err?.message ?? (text.slice(0, 300) || res.statusText)}`,
      res.status,
    );
  }
  return body;
}

/** PUT the team's profile; returns the version the service assigned. */
export async function putSttProfile(profileId: string, profile: SttProfile): Promise<number> {
  const body = await call(`/v1/profiles/${encodeURIComponent(profileId)}`, {
    method: 'PUT',
    body: profile,
  });
  return SttProfilePutResponse.parse(body).version;
}

/** Forget a team's profile on the service (team deleted). Missing profiles are fine. */
export async function deleteSttProfile(profileId: string): Promise<void> {
  try {
    await call(`/v1/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' });
  } catch (e) {
    if (e instanceof SttError && (e.code === 'not_found' || e.status === 404)) return;
    throw e;
  }
}

export async function submitSttJob(req: SttJobRequest): Promise<{ jobId: string; etaSec: number }> {
  return SttJobCreated.parse(await call('/v1/jobs', { method: 'POST', body: req }));
}

export async function getSttJob(jobId: string): Promise<SttJobStatus> {
  return SttJobStatus.parse(await call(`/v1/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }));
}

export async function cancelSttJob(jobId: string): Promise<void> {
  await call(`/v1/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).catch(() => {});
}

/** Poll delay after `polls` polls: 2 s, growing to 15 s. */
export function sttPollDelayMs(polls: number): number {
  return Math.min(15_000, 2_000 * 1.4 ** Math.min(polls, 10));
}
