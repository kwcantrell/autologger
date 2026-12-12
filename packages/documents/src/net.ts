// Fetching the open web safely. Every request goes through `guardedFetch`:
//
// - SSRF: the host is resolved by our own `lookup`, every address it resolves to is checked
//   (private, loopback, link-local, carrier-grade NAT, multicast, metadata, unspecified and
//   IPv4-mapped forms of them are refused), and the socket connects to the checked address, so a
//   DNS answer that changes between check and connect (rebinding) cannot slip through. Each
//   request opens its own connection (no keep-alive pool), so no socket skips the check.
// - Redirects are followed by hand (at most `maxRedirects`), and each hop is checked again: its
//   scheme, the caller's host policy (the allowlist) and its addresses.
// - Limits: a timeout for the whole request, a byte cap while streaming, and a content-type
//   allowlist checked from the headers before the body is read. Conditional requests
//   (If-None-Match / If-Modified-Since) answer `notModified`.
// - Hosts are matched by name: any port on an allowed host is allowed (the address checks still
//   apply). `onHop` runs before every request (the jobs check robots.txt there).

import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';

export class FetchRefused extends Error {
  readonly code: string;
  /** A redirect refused because of its target (code `host`): the URL it pointed to. */
  readonly redirectedTo: string | null;
  constructor(code: string, message: string, redirectedTo: string | null = null) {
    super(message);
    this.code = code;
    this.redirectedTo = redirectedTo;
  }
}

/** Resolve a host name to its addresses (tests inject a fake one). */
export type Resolver = (host: string) => Promise<string[]>;

export const systemResolver: Resolver = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

const BLOCKED_RANGES = new Set([
  'unspecified',
  'broadcast',
  'multicast',
  'linkLocal',
  'loopback',
  'carrierGradeNat',
  'private',
  'reserved',
  'uniqueLocal',
  'ipv4Mapped',
  'rfc6145',
  'rfc6052',
  '6to4',
  'teredo',
  'benchmarking',
  'amt',
  'as112',
  'as112v6',
  'orchid2',
  'droneRemoteIdProtocolEntityTags',
  'deprecated',
  'discard',
]);

/** True when an address is publicly routable (not private, loopback, link-local, metadata…). */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  let ip = ipaddr.parse(address);
  if (ip.kind() === 'ipv6') {
    const v6 = ip as ipaddr.IPv6;
    // IPv4-compatible (::/96, deprecated) and the unspecified/loopback addresses in it: ipaddr.js
    // reports e.g. ::a00:1 (= 10.0.0.1) as unicast, so refuse the whole /96 outright.
    if (v6.parts.slice(0, 6).every((p) => p === 0)) return false;
    if (v6.isIPv4MappedAddress()) ip = v6.toIPv4Address();
    // Any other IPv6 must be plain global unicast (embedded-IPv4 forms — NAT64, 6to4, Teredo,
    // SIIT — have their own ranges and are refused below).
    else if (v6.range() !== 'unicast') return false;
  }
  const range = ip.range();
  if (BLOCKED_RANGES.has(range)) return false;
  // Cloud metadata endpoints that sit in ordinary-looking ranges.
  if (ip.kind() === 'ipv4' && ['100.100.100.200', '192.0.0.192'].includes(ip.toString()))
    return false;
  return range === 'unicast';
}

export interface FetchPolicy {
  /** Hosts a hop may go to (the allowlist); called for the first URL and every redirect. */
  allowHost(host: string): boolean;
  /** Address check (default: isPublicAddress). Tests allow their loopback fixture server. */
  allowAddress?: (address: string) => boolean;
  resolver?: Resolver;
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  /** Accepted content types (lowercase, no parameters); empty accepts any. */
  contentTypes?: readonly string[];
  userAgent?: string;
  /** Conditional request validators from the previous fetch. */
  etag?: string | null;
  lastModified?: string | null;
  /**
   * Called before every request — the first URL and each redirect hop — after the scheme and
   * host checks; throw (a FetchRefused) to stop. The jobs check robots.txt here, so a redirect
   * cannot lead into a disallowed path.
   */
  onHop?: (url: URL) => Promise<void>;
}

export interface FetchResult {
  notModified: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  etag: string | null;
  lastModified: string | null;
  body: Buffer;
}

export const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_USER_AGENT = 'AutoLoggerDocuments/1.0 (+research wiki fetcher)';

/** A lookup for http(s).request that refuses any disallowed address before connecting. */
function guardedLookup(resolver: Resolver, allow: (a: string) => boolean): LookupFunction {
  return ((
    hostname: string,
    options: { all?: boolean },
    cb: (
      err: NodeJS.ErrnoException | null,
      address: string | { address: string; family: number }[],
      family?: number,
    ) => void,
  ) => {
    resolver(hostname).then(
      (addresses) => {
        if (addresses.length === 0) {
          cb(new FetchRefused('dns', `${hostname} did not resolve`), '', 4);
          return;
        }
        const bad = addresses.find((a) => !allow(a));
        if (bad) {
          cb(
            new FetchRefused('address', `${hostname} resolves to a blocked address (${bad})`),
            '',
            4,
          );
          return;
        }
        const list = addresses.map((a) => ({ address: a, family: a.includes(':') ? 6 : 4 }));
        if (options?.all) cb(null, list);
        else cb(null, list[0]!.address, list[0]!.family);
      },
      (e: Error) => cb(e as NodeJS.ErrnoException, '', 4),
    );
  }) as unknown as LookupFunction;
}

function oneRequest(
  url: URL,
  policy: FetchPolicy,
  deadline: number,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  const allow = policy.allowAddress ?? isPublicAddress;
  const resolver = policy.resolver ?? systemResolver;
  const maxBytes = policy.maxBytes ?? DEFAULT_MAX_BYTES;
  // A literal IP in the URL never reaches lookup: check it here.
  const literal = url.hostname.replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(literal) && !allow(literal))
    return Promise.reject(new FetchRefused('address', `${literal} is a blocked address`));
  const headers: Record<string, string> = {
    'user-agent': policy.userAgent ?? DEFAULT_USER_AGENT,
    accept:
      'text/html,application/xhtml+xml,application/pdf,application/rss+xml,application/atom+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.1',
    'accept-encoding': 'identity',
  };
  if (policy.etag) headers['if-none-match'] = policy.etag;
  if (policy.lastModified) headers['if-modified-since'] = policy.lastModified;
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new FetchRefused('timeout', 'Request timed out'));
      return;
    }
    const req = lib.request(
      url,
      {
        method: 'GET',
        headers,
        lookup: guardedLookup(resolver, allow),
        timeout: remaining,
        // A fresh connection per request: a pooled socket would skip the address check.
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // Only a 2xx body is ever used: answer redirects, 304s and errors from the headers.
        if (status < 200 || status >= 300) {
          res.destroy();
          resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
          return;
        }
        // Refuse an unwanted type before reading a byte of the body.
        const type = contentTypeOf(res.headers);
        if (policy.contentTypes?.length && !policy.contentTypes.includes(type)) {
          res.destroy();
          reject(new FetchRefused('content_type', `Content type ${type} is not accepted`));
          return;
        }
        const declared = Number(res.headers['content-length'] ?? 0);
        if (declared > maxBytes) {
          res.destroy();
          reject(
            new FetchRefused('too_large', `Response is ${declared} bytes (limit ${maxBytes})`),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            res.destroy();
            reject(new FetchRefused('too_large', `Response exceeds ${maxBytes} bytes`));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on('error', reject);
      },
    );
    const timer = setTimeout(
      () => req.destroy(new FetchRefused('timeout', 'Request timed out')),
      remaining,
    );
    req.on('close', () => clearTimeout(timer));
    req.on('timeout', () => req.destroy(new FetchRefused('timeout', 'Request timed out')));
    req.on('error', reject);
    req.end();
  });
}

function header(h: http.IncomingHttpHeaders, name: string): string | null {
  const v = h[name];
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

/** The response's media type: lowercase, without parameters. */
function contentTypeOf(h: http.IncomingHttpHeaders): string {
  return (header(h, 'content-type') ?? 'application/octet-stream')
    .split(';')[0]!
    .trim()
    .toLowerCase();
}

/** GET a URL under the policy (see the file comment). Throws FetchRefused or an HTTP error. */
export async function guardedFetch(rawUrl: string, policy: FetchPolicy): Promise<FetchResult> {
  const deadline = Date.now() + (policy.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxRedirects = policy.maxRedirects ?? 5;
  let url = new URL(rawUrl);
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:')
      throw new FetchRefused('scheme', `Only http(s) URLs can be fetched (${url.protocol})`);
    if (url.username || url.password)
      throw new FetchRefused('credentials', 'URLs with credentials are refused');
    if (!policy.allowHost(url.hostname)) {
      if (hop === 0)
        throw new FetchRefused('host', `${url.hostname} is not on the space's allowlist`);
      // Name the target without its query and fragment (they may carry tokens).
      const target = `${url.origin}${url.pathname}`;
      throw new FetchRefused(
        'host',
        `Redirected to ${target} (${url.hostname} is not on the space's allowlist)`,
        target,
      );
    }
    await policy.onHop?.(url);
    const res = await oneRequest(url, policy, deadline);
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = header(res.headers, 'location');
      if (!location) throw new FetchRefused('redirect', `Redirect without a Location (${url})`);
      if (hop >= maxRedirects) throw new FetchRefused('redirect', 'Too many redirects');
      url = new URL(location, url);
      continue;
    }
    const base = {
      status: res.status,
      finalUrl: url.toString(),
      etag: header(res.headers, 'etag'),
      lastModified: header(res.headers, 'last-modified'),
    };
    if (res.status === 304)
      return { ...base, notModified: true, contentType: '', body: Buffer.alloc(0) };
    if (res.status < 200 || res.status >= 300)
      throw new FetchRefused(`http_${res.status}`, `HTTP ${res.status} from ${url}`);
    // (The content type was checked from the headers before the body was read.)
    return { ...base, notModified: false, contentType: contentTypeOf(res.headers), body: res.body };
  }
}
