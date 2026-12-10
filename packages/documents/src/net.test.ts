import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type FixtureServer,
  fakeResolver,
  fixtureOnly,
  startFixtureServer,
} from '../test/server.ts';
import { type FetchPolicy, FetchRefused, guardedFetch, isPublicAddress } from './net.ts';
import { clearRobotsCache, robotsAllows } from './robots.ts';

let srv: FixtureServer;
beforeAll(async () => {
  srv = await startFixtureServer();
});
afterAll(() => srv.close());
beforeEach(() => {
  srv.routes.clear();
  srv.requests.length = 0;
  clearRobotsCache();
});

const policy = (over: Partial<FetchPolicy> = {}): FetchPolicy => ({
  allowHost: (h) => h.endsWith('docs.test') || h === 'mirror.test',
  resolver: fakeResolver({ 'internal.test': ['10.0.0.5'], 'meta.test': ['169.254.169.254'] }),
  allowAddress: fixtureOnly,
  timeoutMs: 2000,
  ...over,
});

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof FetchRefused) return e.code;
    throw e;
  }
  throw new Error('expected a refusal');
}

describe('isPublicAddress', () => {
  it.each([
    ['10.1.2.3', false],
    ['172.16.0.1', false],
    ['192.168.1.1', false],
    ['127.0.0.1', false],
    ['169.254.169.254', false],
    ['100.64.0.1', false],
    ['0.0.0.0', false],
    ['::1', false],
    ['fd00::1', false],
    ['fe80::1', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:10.0.0.1', false],
    ['224.0.0.1', false],
    // IPv4-compatible IPv6 (::/96) and other embedded-IPv4 forms
    ['::a00:1', false],
    ['::7f00:1', false],
    ['::a9fe:a9fe', false],
    ['::', false],
    ['64:ff9b::a00:1', false],
    ['2002:a00:1::1', false],
    ['2001::a00:1', false],
    ['8.8.8.8', true],
    ['2606:4700:4700::1111', true],
    ['not-an-ip', false],
  ])('%s → %s', (ip, ok) => {
    expect(isPublicAddress(ip)).toBe(ok);
  });
});

describe('guardedFetch', () => {
  it('fetches an allowed page and reports type and validators', async () => {
    srv.routes.set('/ok', () => ({
      body: '<p>hi</p>',
      headers: { 'content-type': 'text/html; charset=utf-8', etag: '"v1"' },
    }));
    const r = await guardedFetch(srv.url('docs.test', '/ok'), policy());
    expect(r).toMatchObject({
      status: 200,
      contentType: 'text/html',
      etag: '"v1"',
      notModified: false,
    });
    expect(r.body.toString()).toBe('<p>hi</p>');
    expect(srv.requests[0]!.headers['user-agent']).toContain('AutoLoggerDocuments');
  });

  it('refuses private, loopback and metadata addresses with the default address rule', async () => {
    srv.routes.set('/ok', () => ({ body: 'x' }));
    const def = policy({ allowAddress: undefined });
    expect(await refused(guardedFetch(srv.url('docs.test', '/ok'), def))).toBe('address');
    expect(srv.requests).toHaveLength(0); // never connected
    expect(
      await refused(
        guardedFetch('http://169.254.169.254/latest/meta-data', {
          ...def,
          allowHost: () => true,
        }),
      ),
    ).toBe('address');
    expect(
      await refused(guardedFetch('http://[::ffff:127.0.0.1]/', { ...def, allowHost: () => true })),
    ).toBe('address');
  });

  it('refuses a host whose DNS answer mixes public and private addresses (rebinding)', async () => {
    const r = policy({
      allowAddress: undefined,
      resolver: async () => ['93.184.216.34', '127.0.0.1'],
    });
    expect(await refused(guardedFetch('http://docs.test/ok', r))).toBe('address');
  });

  it('checks every redirect hop: allowlist, then addresses', async () => {
    srv.routes.set('/to-off-list', () => ({
      status: 302,
      headers: { location: 'http://evil.test/x' },
    }));
    srv.routes.set('/to-internal', () => ({
      status: 301,
      headers: { location: 'http://internal.docs.test/x' },
    }));
    srv.routes.set('/to-meta', () => ({
      status: 307,
      headers: { location: 'http://169.254.169.254/' },
    }));
    srv.routes.set('/to-mirror', () => ({
      status: 302,
      headers: { location: srv.url('mirror.test', '/final') },
    }));
    srv.routes.set('/final', () => ({ body: 'done' }));
    const p = policy({
      resolver: fakeResolver({ 'internal.docs.test': ['10.0.0.5'] }),
    });
    expect(await refused(guardedFetch(srv.url('docs.test', '/to-off-list'), p))).toBe('host');
    expect(await refused(guardedFetch(srv.url('docs.test', '/to-internal'), p))).toBe('address');
    expect(
      await refused(
        guardedFetch(srv.url('docs.test', '/to-meta'), { ...p, allowHost: () => true }),
      ),
    ).toBe('address');
    const ok = await guardedFetch(srv.url('docs.test', '/to-mirror'), p);
    expect(ok.finalUrl).toBe(srv.url('mirror.test', '/final'));
  });

  it('limits redirects, schemes and credentials', async () => {
    srv.routes.set('/loop', () => ({ status: 302, headers: { location: '/loop' } }));
    expect(
      await refused(guardedFetch(srv.url('docs.test', '/loop'), policy({ maxRedirects: 3 }))),
    ).toBe('redirect');
    srv.routes.set('/to-file', () => ({
      status: 302,
      headers: { location: 'file:///etc/passwd' },
    }));
    expect(await refused(guardedFetch(srv.url('docs.test', '/to-file'), policy()))).toBe('scheme');
    expect(await refused(guardedFetch('http://u:p@docs.test/', policy()))).toBe('credentials');
  });

  it('enforces the size limit (declared and streamed) and content types', async () => {
    srv.routes.set('/big', () => ({ body: Buffer.alloc(5000, 'a') }));
    expect(
      await refused(guardedFetch(srv.url('docs.test', '/big'), policy({ maxBytes: 1000 }))),
    ).toBe('too_large');
    srv.routes.set('/png', () => ({ body: 'x', headers: { 'content-type': 'image/png' } }));
    expect(
      await refused(
        guardedFetch(srv.url('docs.test', '/png'), policy({ contentTypes: ['text/html'] })),
      ),
    ).toBe('content_type');
  });

  it('refuses a disallowed content type from the headers, before reading the body', async () => {
    srv.routes.set('/big-png', () => ({
      body: Buffer.alloc(50_000, 'a'),
      headers: { 'content-type': 'image/png' },
    }));
    // The size cap would trip if the body were read: the type is refused first.
    expect(
      await refused(
        guardedFetch(
          srv.url('docs.test', '/big-png'),
          policy({ contentTypes: ['text/html'], maxBytes: 1000 }),
        ),
      ),
    ).toBe('content_type');
  });

  it('calls onHop for the first URL and every redirect hop', async () => {
    srv.routes.set('/hop1', () => ({ status: 302, headers: { location: '/hop2' } }));
    srv.routes.set('/hop2', () => ({ status: 302, headers: { location: '/private/end' } }));
    srv.routes.set('/private/end', () => ({ body: 'secret' }));
    const seen: string[] = [];
    const code = await refused(
      guardedFetch(
        srv.url('docs.test', '/hop1'),
        policy({
          async onHop(url) {
            seen.push(url.pathname);
            if (url.pathname.startsWith('/private'))
              throw new FetchRefused('robots', `disallowed ${url}`);
          },
        }),
      ),
    );
    expect(code).toBe('robots');
    expect(seen).toEqual(['/hop1', '/hop2', '/private/end']);
    expect(srv.requests.some((r) => r.path === '/private/end')).toBe(false);
  });

  it('answers notModified for a conditional request', async () => {
    srv.routes.set('/doc', (req) =>
      req.headers['if-none-match'] === '"v1"'
        ? { status: 304 }
        : { body: 'x', headers: { etag: '"v1"' } },
    );
    const r = await guardedFetch(srv.url('docs.test', '/doc'), policy({ etag: '"v1"' }));
    expect(r.notModified).toBe(true);
  });

  it('times out', async () => {
    srv.routes.set('/slow', () => ({ hang: true }));
    expect(
      await refused(guardedFetch(srv.url('docs.test', '/slow'), policy({ timeoutMs: 200 }))),
    ).toBe('timeout');
  });

  it('turns HTTP errors into coded refusals', async () => {
    expect(await refused(guardedFetch(srv.url('docs.test', '/missing'), policy()))).toBe(
      'http_404',
    );
  });
});

describe('robots.txt', () => {
  it('follows Disallow rules for our user agent', async () => {
    srv.routes.set('docs.test/robots.txt', () => ({
      headers: { 'content-type': 'text/plain' },
      body: 'User-agent: *\nDisallow: /private\n\nUser-agent: AutoLoggerDocuments\nDisallow: /no-bots\n',
    }));
    const ua = 'AutoLoggerDocuments/1.0';
    expect(await robotsAllows(srv.url('docs.test', '/public'), ua, policy())).toBe(true);
    expect(await robotsAllows(srv.url('docs.test', '/no-bots/x'), ua, policy())).toBe(false);
    // Cached: one robots.txt request for both checks.
    expect(srv.requests.filter((r) => r.path === '/robots.txt')).toHaveLength(1);
  });

  it('allows when robots.txt is missing and disallows when it fails', async () => {
    expect(await robotsAllows(srv.url('docs.test', '/x'), 'ua', policy())).toBe(true);
    srv.routes.set('mirror.test/robots.txt', () => ({ status: 503 }));
    expect(await robotsAllows(srv.url('mirror.test', '/x'), 'ua', policy())).toBe(false);
  });
});
