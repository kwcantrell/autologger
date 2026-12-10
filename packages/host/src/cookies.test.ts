import { describe, expect, it } from 'vitest';
import { authRoutes, hostCookie, sessionCookie, sessionTokenFromCookieHeader } from './auth.ts';
import { configureHost } from './config.ts';

const configure = (cookiePrefix: string) =>
  configureHost({
    publicUrl: 'http://localhost:5173',
    isProd: false,
    devLogin: false,
    google: { clientId: 'client', clientSecret: 'secret' },
    superadminEmails: [],
    newUserStatus: 'pending',
    oauthScope: 'test',
    cookiePrefix,
  });

/** Cookie names the Google sign-in start sets, plus the session cookie's name. */
async function cookieNames(): Promise<string[]> {
  const res = await authRoutes.request('/auth/google/start?return=/x');
  const names = res.headers.getSetCookie().map((c) => c.split('=')[0]!);
  return [sessionCookie(), ...names].sort();
}

describe('cookie names', () => {
  it('keeps AutoLogger’s names byte-identical (al_)', async () => {
    configure('al_');
    expect(await cookieNames()).toEqual([
      'al_oauth_state',
      'al_oauth_verifier',
      'al_return',
      'al_session',
    ]);
    expect(sessionTokenFromCookieHeader('study_session=s; al_session=a%3Db')).toBe('a=b');
  });

  it('gives Study its own names (study_), so neither reads the other’s session', async () => {
    configure('study_');
    expect(await cookieNames()).toEqual([
      'study_oauth_state',
      'study_oauth_verifier',
      'study_return',
      'study_session',
    ]);
    expect(hostCookie('return')).toBe('study_return');
    expect(sessionTokenFromCookieHeader('al_session=a')).toBeUndefined();
    expect(sessionTokenFromCookieHeader('al_session=a; study_session=s')).toBe('s');
  });
});
