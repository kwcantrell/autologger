// HTTP client for the transcription service (apps/stt): profiles and jobs, typed by the contract
// (contract/sttApi.ts). Shared by every variant that transcribes with apps/stt; each creates one
// client with its own settings (createSttClient). Variants poll job status; with STT_CALLBACK_URL
// set, the service's signed callbacks end a poll's wait early (sttCallback.ts).

import {
  STT_API_ERROR_CODES,
  STT_ERROR_CODES,
  SttJobCreated,
  type SttJobRequest,
  SttJobStatus,
  type SttProfile,
  SttProfilePutResponse,
} from './contract/sttApi.ts';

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
export class SttServiceError extends Error {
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
  if (!(e instanceof SttServiceError)) return true; // fetch failed, DNS, connection refused
  if (e.code.startsWith('http_'))
    return e.status !== null && (e.status >= 500 || e.status === 429 || e.status === 408);
  if (e.code === 'internal') return true;
  if ((STT_ERROR_CODES as readonly string[]).includes(e.code)) return false;
  if ((STT_API_ERROR_CODES as readonly string[]).includes(e.code)) return false;
  return true; // unknown codes count as `internal`
}

/**
 * Poll delay after `polls` polls: 2 s, growing to 15 s; with callbacks (a callback ends the wait
 * when the job does, so polls only back it up), growing to 60 s.
 */
export function sttPollDelayMs(polls: number, opts: { callbacks?: boolean } = {}): number {
  return Math.min(opts.callbacks ? 60_000 : 15_000, 2_000 * 1.4 ** Math.min(polls, 15));
}

/** Where the service is: its base URL (null: not configured) and bearer token. */
export interface SttSettings {
  url: string | null | undefined;
  token: string | null | undefined;
}

export interface SttClient {
  /** PUT a profile; returns the version the service assigned. */
  putProfile(profileId: string, profile: SttProfile): Promise<number>;
  /** Forget a profile on the service. Missing profiles are fine. */
  deleteProfile(profileId: string): Promise<void>;
  submitJob(req: SttJobRequest): Promise<{ jobId: string; etaSec: number }>;
  getJob(jobId: string): Promise<SttJobStatus>;
  /** Best effort: errors are ignored. */
  cancelJob(jobId: string): Promise<void>;
}

const TIMEOUT_MS = 30_000;

/** A client for the service at `settings()` (read on every call, so tests may change it). */
export function createSttClient(settings: () => SttSettings): SttClient {
  async function call(path: string, init: { method: string; body?: unknown }): Promise<unknown> {
    const { url, token } = settings();
    if (!url)
      throw new SttServiceError('no_backend', 'The stt service is not configured (STT_URL).');
    let res: Response;
    try {
      res = await fetch(`${url}${path}`, {
        method: init.method,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(`stt service unreachable at ${url}: ${(e as Error).message}`);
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
          `stt: ${url} answered 401 Unauthorized: STT_TOKEN on this server is wrong or missing (it must equal the service's STT_TOKEN).`,
        );
      throw new SttServiceError(
        code,
        `stt ${init.method} ${path}: ${err?.message ?? (text.slice(0, 300) || res.statusText)}`,
        res.status,
      );
    }
    return body;
  }

  return {
    async putProfile(profileId, profile) {
      const body = await call(`/v1/profiles/${encodeURIComponent(profileId)}`, {
        method: 'PUT',
        body: profile,
      });
      return SttProfilePutResponse.parse(body).version;
    },
    async deleteProfile(profileId) {
      try {
        await call(`/v1/profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' });
      } catch (e) {
        if (e instanceof SttServiceError && (e.code === 'not_found' || e.status === 404)) return;
        throw e;
      }
    },
    async submitJob(req) {
      return SttJobCreated.parse(await call('/v1/jobs', { method: 'POST', body: req }));
    },
    async getJob(jobId) {
      return SttJobStatus.parse(
        await call(`/v1/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }),
      );
    },
    async cancelJob(jobId) {
      await call(`/v1/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).catch(
        () => {},
      );
    },
  };
}
