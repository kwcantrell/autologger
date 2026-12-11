// All configuration comes from the environment. Optional integrations stay off when unset,
// and the ops that need them answer `unavailable`.

import { fileURLToPath } from 'node:url';

const str = (k: string, d?: string): string | undefined => {
  const v = process.env[k]?.trim();
  return v ? v : d;
};

const list = (k: string): string[] =>
  (str(k) ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

const workerConcurrency = Math.max(1, Math.floor(Number(str('WORKER_CONCURRENCY', '2'))) || 1);
const kindConcurrency = (k: string, fallback = workerConcurrency): number =>
  Math.min(workerConcurrency, Math.max(1, Math.floor(Number(str(k)))) || fallback);

const nonNegative = (k: string, d: number): number => {
  const n = Number(str(k, String(d)));
  return Number.isFinite(n) && n >= 0 ? n : d;
};

export const env = {
  nodeEnv: str('NODE_ENV', 'development')!,
  port: Number(str('PORT', '8080')),
  databaseUrl: str('DATABASE_URL', 'postgres://autologger:autologger@localhost:5432/autologger')!,
  /** Origin users and agents reach the app at (OAuth redirects, MCP resource id). */
  publicUrl: str('PUBLIC_URL', 'http://localhost:8080')!.replace(/\/$/, ''),
  /** Built SPA to serve; unset in dev (Vite serves the web app and proxies /api). */
  webDist: str('WEB_DIST'),
  /** The local import helper served at /api/importer/autologger-import.mjs (apps/autologger/importer). */
  importerFile:
    str('IMPORTER_FILE') ??
    fileURLToPath(new URL('../../importer/autologger-import.mjs', import.meta.url)),

  google: {
    clientId: str('GOOGLE_CLIENT_ID'),
    clientSecret: str('GOOGLE_CLIENT_SECRET'),
  },
  /** Dev-only email login without Google. Never enable in production. */
  devLogin: str('DEV_LOGIN') === '1',
  /**
   * Public landing page for signed-out visitors at `/` (default on). LANDING_PAGE=0 sends them
   * straight to sign-in instead, e.g. for a private self-hosted instance.
   */
  landingPage: str('LANDING_PAGE', '1') === '1',
  /**
   * Base URL of an external copy of the docs (DOCS_URL, http(s) only, trailing slash dropped).
   * The web app's doc links become `<docsUrl>/<section>/<slug>` (the docs home `<docsUrl>`)
   * instead of its built-in pages at `/docs/<section>/<slug>`; null keeps the built-in pages,
   * which stay reachable either way.
   */
  docsUrl: /^https?:\/\//i.test(str('DOCS_URL') ?? '')
    ? str('DOCS_URL')!.replace(/\/+$/, '')
    : null,
  /** Emails that become active superadmins on first sign-in. */
  superadminEmails: list('SUPERADMIN_EMAILS'),

  s3: {
    endpoint: str('S3_ENDPOINT'),
    /** Endpoint browsers use for presigned URLs, when different from the server's. */
    publicEndpoint: str('S3_PUBLIC_ENDPOINT'),
    region: str('S3_REGION', 'us-east-1')!,
    bucket: str('S3_BUCKET'),
    accessKeyId: str('S3_ACCESS_KEY_ID'),
    secretAccessKey: str('S3_SECRET_ACCESS_KEY'),
    forcePathStyle: str('S3_FORCE_PATH_STYLE', '1') === '1',
  },
  deepgramApiKey: str('DEEPGRAM_API_KEY'),
  /**
   * The transcription service (apps/stt), used by shows whose transcriptionEngine is `stt`.
   * STT_URL is its base URL (e.g. http://localhost:8090), STT_TOKEN its bearer token. The worker
   * hands it presigned S3 URLs on the server's endpoint (S3_ENDPOINT), so the service must reach
   * that endpoint too. Unset: `stt` is unavailable and Deepgram works as before.
   */
  stt: {
    url: str('STT_URL')?.replace(/\/$/, ''),
    token: str('STT_TOKEN'),
    /**
     * This server's base URL as the stt service reaches it (e.g. http://api:8787). Set, the
     * service POSTs a signed callback to /hooks/stt/<job id> when a job ends and the worker polls
     * at once instead of waiting out its backoff (up to 60 s between polls instead of 15 s).
     * Unset: polling only.
     */
    callbackUrl: str('STT_CALLBACK_URL')?.replace(/\/$/, ''),
    /**
     * Voiceprint matches (cosine, 0–1): a transcriber's speaker matched to an enrolled voice at
     * STT_MATCH_AUTO or above is named that person; from STT_MATCH_SUGGEST it is only suggested
     * (transcript.review suggestedSpeakers). The service reports matches from its own
     * STT_MATCH_SUGGEST up, so keep the two in step.
     */
    match: {
      auto: Number(str('STT_MATCH_AUTO') ?? 0.65),
      suggest: Number(str('STT_MATCH_SUGGEST') ?? 0.45),
    },
    /** Give up on a job the service hasn't finished after this many minutes (default 6 h). */
    jobTimeoutMin: nonNegative('STT_JOB_TIMEOUT_MIN', 360),
    /**
     * Nightly accurate re-run (shows with accurateRerun): the hour (0–23, server local time) the
     * window opens, how many hours it lasts and how many recordings it queues per window.
     * STT_RERUN_MAX=0 turns it off for this worker.
     */
    rerunHour: nonNegative('STT_RERUN_HOUR', 2),
    rerunHours: nonNegative('STT_RERUN_HOURS', 4),
    rerunMax: nonNegative('STT_RERUN_MAX', 20),
    /**
     * Re-runs that may run at once across all workers (STT_RERUN_CONCURRENCY), default one less
     * than a worker's transcribe slots (at least 1): each holds its slot for the whole stt job,
     * and the rest stay free for user transcriptions. They are also claimed after user jobs.
     */
    rerunConcurrency: Math.max(
      1,
      Math.floor(
        nonNegative('STT_RERUN_CONCURRENCY', kindConcurrency('WORKER_CONCURRENCY_TRANSCRIBE') - 1),
      ),
    ),
  },
  /**
   * Embeddings (transcript windows and comments, for moments.search by meaning and comment
   * matching): an OpenAI-compatible embeddings endpoint's base URL, e.g. Ollama's
   * http://localhost:11434/v1. Unset: the feature is off. Not an LLM: it only turns text into
   * vectors (apps/autologger/ARCHITECTURE.md, "Search by meaning").
   */
  embed: {
    url: str('EMBED_URL')?.replace(/\/$/, ''),
    /** Must return EMBED_DIMS (2560) numbers: Qwen3-Embedding-4B (Ollama: qwen3-embedding:4b). */
    model: str('EMBED_MODEL', 'qwen3-embedding:4b')!,
    apiKey: str('EMBED_API_KEY'),
  },
  ytDlpPath: str('YTDLP_PATH', 'yt-dlp')!,
  /**
   * Netscape cookies.txt from a signed-in YouTube session, for when YouTube asks the server to
   * "sign in to confirm you're not a bot". Each yt-dlp run gets its own copy (`--cookies`):
   * yt-dlp writes cookies back on exit and the file may be mounted read-only.
   */
  ytDlpCookiesFile: str('YTDLP_COOKIES_FILE'),
  /** Proxy URL for every yt-dlp run (`--proxy`), e.g. for a datacenter IP YouTube blocks. */
  ytDlpProxy: str('YTDLP_PROXY'),
  /**
   * JS runtime yt-dlp solves YouTube's challenges with (`--js-runtimes`). yt-dlp only enables
   * Deno by default; without a runtime YouTube serves few or no formats. Default: the Node running
   * this server. YTDLP_JS_RUNTIME=none passes nothing (yt-dlp's own default).
   */
  ytDlpJsRuntime: ((v) => (v === 'none' ? null : v))(
    str('YTDLP_JS_RUNTIME', `node:${process.execPath}`)!,
  ),
  /** Extra yt-dlp arguments for every run, split on whitespace (no shell, no quoting). */
  ytDlpExtraArgs: (str('YTDLP_EXTRA_ARGS') ?? '').split(/\s+/).filter(Boolean),
  youtubeEnabled: str('YOUTUBE_IMPORT', '1') === '1',
  /** ffmpeg for waveform peaks (worker). Missing → waveform jobs are skipped with a note. */
  ffmpegPath: str('FFMPEG_PATH', 'ffmpeg')!,
  /**
   * Jobs a worker process runs in parallel. Workers report it in their `workers` heartbeat row;
   * the API uses its own value for etaSec only when no worker row is live.
   */
  workerConcurrency,
  /**
   * Per job kind, how many of a worker's slots it may fill at once (WORKER_CONCURRENCY_<KIND>,
   * 1 up to workerConcurrency, which is also the default; waveform and compile default to 1,
   * youtube_comments to 3, all capped at workerConcurrency).
   */
  /**
   * Comment fetches that may run at once for a team with a stored YouTube sign-in
   * (YOUTUBE_COMMENTS_PER_TEAM, default 1): each makes many requests on that account. Teams
   * without one are limited only by WORKER_CONCURRENCY_YOUTUBE_COMMENTS.
   */
  youtubeCommentsPerTeam: Math.max(
    1,
    Math.floor(Number(str('YOUTUBE_COMMENTS_PER_TEAM', '1'))) || 1,
  ),
  workerKindConcurrency: {
    transcribe: kindConcurrency('WORKER_CONCURRENCY_TRANSCRIBE'),
    youtube_import: kindConcurrency('WORKER_CONCURRENCY_YOUTUBE_IMPORT'),
    // Cosmetic work: one slot by default, so it never crowds out imports and transcriptions.
    waveform: kindConcurrency('WORKER_CONCURRENCY_WAVEFORM', 1),
    // Video compilations download and re-encode video: heavy, one at a time by default.
    compile: kindConcurrency('WORKER_CONCURRENCY_COMPILE', 1),
    // YouTube comment fetches: many small requests, one after another (network-bound); claimJob
    // also limits teams with a stored sign-in (youtubeCommentsPerTeam).
    youtube_comments: kindConcurrency('WORKER_CONCURRENCY_YOUTUBE_COMMENTS', 3),
    // Embeddings: one at a time by default (one GPU behind EMBED_URL).
    embed: kindConcurrency('WORKER_CONCURRENCY_EMBED', 1),
  },
  /**
   * Media sweep (worker, src/worker/sweep.ts): removes uploads stuck in `uploading` and stored
   * objects whose session, show or compilation no longer exists. MEDIA_SWEEP_INTERVAL_MIN=0 turns
   * it off; MEDIA_SWEEP_DRY_RUN=1 only logs what it would remove.
   */
  mediaSweep: {
    intervalMin: nonNegative('MEDIA_SWEEP_INTERVAL_MIN', 60),
    /** Age after which an upload still `uploading` is abandoned (its PUT URL lasts 15 min). */
    uploadAgeHours: nonNegative('MEDIA_SWEEP_UPLOAD_AGE_HOURS', 24),
    /** Orphan objects are removed only when the newest one under the prefix is this old. */
    orphanGraceHours: nonNegative('MEDIA_SWEEP_ORPHAN_GRACE_HOURS', 24),
    /**
     * Live sessions per run whose objects are checked against their segment rows (one listing
     * each; the sweep rotates through all of them over successive runs). 0 turns that part off.
     */
    liveSessionsPerRun: nonNegative('MEDIA_SWEEP_LIVE_SESSIONS', 50),
    dryRun: str('MEDIA_SWEEP_DRY_RUN') === '1',
  },
};

export const isProd = env.nodeEnv === 'production';
export const googleConfigured = Boolean(env.google.clientId && env.google.clientSecret);
export const storageConfigured = Boolean(
  env.s3.bucket && env.s3.accessKeyId && env.s3.secretAccessKey,
);
export const embeddingsConfigured = Boolean(env.embed.url);
/** Deepgram can transcribe (key + storage). */
export const deepgramConfigured = Boolean(env.deepgramApiKey) && storageConfigured;
/** The stt service can transcribe (URL + storage: it reads and writes through presigned URLs). */
export const sttConfigured = Boolean(env.stt.url) && storageConfigured;
/** Some engine can transcribe; which one a session uses is its show's (or its own) setting. */
export const transcriptionConfigured = deepgramConfigured || sttConfigured;
