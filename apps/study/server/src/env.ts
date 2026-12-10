// Study's settings, read once from the environment (see .env.study.example at the repo root).

import { resolve } from 'node:path';

const bool = (v: string | undefined) => v === '1' || v === 'true';
const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export const isProd = process.env.NODE_ENV === 'production';

export const env = {
  databaseUrl:
    process.env.STUDY_DATABASE_URL ??
    process.env.DATABASE_URL ??
    'postgres://autologger:autologger@localhost:54339/study',
  port: Number(process.env.STUDY_PORT ?? process.env.PORT ?? 8790),
  publicUrl: (process.env.STUDY_PUBLIC_URL ?? 'http://localhost:5183').replace(/\/$/, ''),
  devLogin: bool(process.env.DEV_LOGIN),
  google:
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET }
      : null,
  superadminEmails: list(process.env.SUPERADMIN_EMAILS),
  /** STUDY_REQUIRE_APPROVAL=1: new accounts wait for a superadmin (default: active at once). */
  requireApproval: bool(process.env.STUDY_REQUIRE_APPROVAL),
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
  /** Feed polling: how often the worker asks for due feeds. */
  feedTickSec: Number(process.env.STUDY_FEED_TICK_SEC ?? 60),
};

export const storageConfigured = Boolean(env.s3.endpoint && env.s3.bucket);
export const githubConfigured = Boolean(env.github.appId && env.github.privateKeyPath);
