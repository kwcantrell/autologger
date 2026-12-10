// Human sign-in: Google OAuth (or dev email login) → DB-backed session cookie. The routes are
// @autologger/host's; AutoLogger configures them here (new accounts wait for a superadmin).

import { configureHost } from '@autologger/host';
import { env, googleConfigured, isProd } from '../env.ts';

configureHost({
  publicUrl: env.publicUrl,
  isProd,
  devLogin: env.devLogin,
  google: googleConfigured
    ? { clientId: env.google.clientId!, clientSecret: env.google.clientSecret! }
    : null,
  superadminEmails: env.superadminEmails,
  newUserStatus: 'pending',
  oauthScope: 'autologger',
});

export {
  actorFromSessionToken,
  authRoutes,
  createAuthSession,
  SESSION_COOKIE,
  safeReturn,
  sessionTokenFromCookieHeader,
  upsertUser,
} from '@autologger/host';
