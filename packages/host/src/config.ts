// What a variant app tells the web host: its public URL, sign-in options and naming. Set once at
// startup with configureHost, before the first request; read lazily by every route.

import type { Tx } from '@autologger/kernel';

export interface HostConfig {
  /** Public origin, no trailing slash (OAuth issuer, redirect URIs, cookie `secure`). */
  publicUrl: string;
  isProd: boolean;
  /** `DEV_LOGIN=1`: the email-only sign-in at /auth/dev-login (never in production). */
  devLogin: boolean;
  /** Google OAuth client, or null when Google sign-in is off. */
  google: { clientId: string; clientSecret: string } | null;
  /** Emails that become active superadmins on sign-in. */
  superadminEmails: string[];
  /**
   * Status of a brand-new account that is neither the first account, a superadmin nor invited
   * to a team. AutoLogger: 'pending' (a superadmin approves sign-ups).
   */
  newUserStatus: 'active' | 'pending';
  /** Runs in the sign-up transaction after a new user row is inserted (e.g. a personal team). */
  onUserCreated?: (tx: Tx, user: { id: string; email: string; name: string }) => Promise<void>;
  /** OAuth scope name advertised to MCP clients. */
  oauthScope: string;
  /**
   * Prefix of every cookie the host sets (session, Google sign-in state, verifier and return
   * path): AutoLogger `al_` (its names must never change, or everyone is signed out), Study
   * `study_`.
   */
  cookiePrefix: string;
}

let config: HostConfig | null = null;

export function configureHost(c: HostConfig): void {
  config = c;
}

export function hostConfig(): HostConfig {
  if (!config) throw new Error('@autologger/host: configureHost() was not called.');
  return config;
}
