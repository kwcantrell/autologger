// Study's settings, read once from the environment (`.env.study` at the repo root; its variables
// are listed in apps/study/docs/study.md).

import { resolve } from 'node:path';

const bool = (v: string | undefined) => v === '1' || v === 'true';
const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export const isProd = process.env.NODE_ENV === 'production';

/** A setting Study cannot guess: refuse to start without it. */
function required(name: string, why: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`${name} is not set: ${why}`);
  return v;
}

/** Total worker slots (≥ 2) and recording slots (1 … total − 1). */
export function workerSlots(total: number, recording: number) {
  const concurrency = Math.max(2, Math.floor(total) || 3);
  const recordingSlots = Math.min(concurrency - 1, Math.max(1, Math.floor(recording) || 1));
  return { concurrency, recordingSlots };
}

export const env = {
  // Never DATABASE_URL: on a shared machine that is AutoLogger's database.
  databaseUrl: required(
    'STUDY_DATABASE_URL',
    'Study needs its own Postgres database (see apps/study/docs/study-variant.md).',
  ),
  port: Number(process.env.STUDY_PORT ?? process.env.PORT ?? 8790),
  publicUrl: (isProd
    ? required(
        'STUDY_PUBLIC_URL',
        'in production Study needs its public origin (OAuth issuer, sign-in redirects, MCP resource).',
      )
    : (process.env.STUDY_PUBLIC_URL ?? 'http://localhost:5183')
  ).replace(/\/$/, ''),
  devLogin: bool(process.env.DEV_LOGIN),
  google:
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET }
      : null,
  superadminEmails: list(process.env.SUPERADMIN_EMAILS),
  /**
   * New accounts wait for a superadmin unless STUDY_REQUIRE_APPROVAL=0 (open sign-up): anyone who
   * can sign in (Google) could otherwise fetch URLs through the server and use its storage.
   */
  requireApproval: process.env.STUDY_REQUIRE_APPROVAL?.trim()
    ? bool(process.env.STUDY_REQUIRE_APPROVAL.trim())
    : true,
  s3: {
    endpoint: process.env.S3_ENDPOINT,
    publicEndpoint: process.env.S3_PUBLIC_ENDPOINT ?? process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'us-east-1',
    bucket: process.env.S3_BUCKET,
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: bool(process.env.S3_FORCE_PATH_STYLE),
  },
  github: {
    appId: process.env.GITHUB_APP_ID ?? null,
    privateKeyPath: process.env.GITHUB_APP_PRIVATE_KEY_PATH ?? null,
    apiUrl: (process.env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/$/, ''),
    /**
     * GitHub accounts (users or orgs) a space may export to, set by the operator. Empty: exports
     * stay local whatever a space says. A space's installation id must belong to that owner.
     */
    exportOwners: list(process.env.STUDY_EXPORT_OWNERS),
  },
  /** Where exports go when a space has no GitHub repository: one bare repo per space. */
  exportDir: resolve(process.env.STUDY_EXPORT_DIR ?? 'data/exports'),
  webDist: process.env.STUDY_WEB_DIST ?? null,
  /**
   * Worker slots (STUDY_WORKER_CONCURRENCY, default 3, at least 2) and how many of them recording
   * jobs (YouTube downloads and stt transcriptions, which can poll stt for hours) may fill
   * (STUDY_TRANSCRIBE_SLOTS, default 1). The rest are kept for document fetches, feed polls and
   * exports, so recordings never starve them.
   */
  worker: workerSlots(
    Number(process.env.STUDY_WORKER_CONCURRENCY ?? 3),
    Number(process.env.STUDY_TRANSCRIBE_SLOTS ?? 1),
  ),
  /** Feed polling: how often the worker asks for due feeds. */
  feedTickSec: Number(process.env.STUDY_FEED_TICK_SEC ?? 60),
  /**
   * The transcription service (apps/stt). Recordings are transcribed only through it (no
   * Deepgram); unset: recordings can be imported but not transcribed.
   */
  stt: {
    url: process.env.STT_URL?.trim().replace(/\/$/, '') || null,
    token: process.env.STT_TOKEN?.trim() || null,
    /**
     * This server's base URL as the stt service reaches it. Set, the service POSTs a signed
     * callback to /hooks/stt/<job id> when a job ends and the worker polls at once (up to 60 s
     * between polls instead of 15 s). Unset: polling only.
     */
    callbackUrl: process.env.STT_CALLBACK_URL?.trim().replace(/\/$/, '') || null,
    /** A service job not finished this long after its first submit is cancelled. */
    jobTimeoutMin: Number(process.env.STT_JOB_TIMEOUT_MIN ?? 360),
  },
  /** YouTube downloads (yt-dlp, run by the worker). YOUTUBE_IMPORT=0 turns them off. */
  youtubeEnabled: process.env.YOUTUBE_IMPORT?.trim() ? bool(process.env.YOUTUBE_IMPORT) : true,
  ytDlpPath: process.env.YTDLP_PATH ?? 'yt-dlp',
  ytDlpCookiesFile: process.env.YTDLP_COOKIES_FILE || undefined,
  ytDlpProxy: process.env.YTDLP_PROXY || undefined,
  /** As AutoLogger: default the Node running this server; YTDLP_JS_RUNTIME=none passes nothing. */
  ytDlpJsRuntime: ((v) => (v === 'none' ? null : v))(
    process.env.YTDLP_JS_RUNTIME?.trim() || `node:${process.execPath}`,
  ),
  ytDlpExtraArgs: (process.env.YTDLP_EXTRA_ARGS ?? '').split(/\s+/).filter(Boolean),
  ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg',
  /**
   * Search by meaning (wiki_search, documents_find): an OpenAI-compatible /embeddings endpoint, as
   * AutoLogger's. Unset: both search by words only.
   */
  embed: {
    url: process.env.EMBED_URL?.trim().replace(/\/$/, '') || null,
    /** Must return 2560 numbers: Qwen3-Embedding-4B (Ollama: qwen3-embedding:4b). */
    model: process.env.EMBED_MODEL?.trim() || 'qwen3-embedding:4b',
    apiKey: process.env.EMBED_API_KEY?.trim() || null,
  },
};

export const storageConfigured = Boolean(env.s3.endpoint && env.s3.bucket);
/** A function, not a constant: tests set env.github to exercise the configured path. */
export const githubConfigured = () => Boolean(env.github.appId && env.github.privateKeyPath);
/** Recordings can be transcribed: the stt service reads and writes through presigned URLs. */
export const sttConfigured = Boolean(env.stt.url) && storageConfigured;
