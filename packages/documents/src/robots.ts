// robots.txt (RFC 9309): fetched once per origin through the same guarded fetcher and cached for
// an hour. A missing robots.txt (4xx) allows everything; one that can't be read (5xx, timeout,
// refused) disallows the origin until the cache expires, as the RFC asks.

import robotsParser from 'robots-parser';
import { type FetchPolicy, FetchRefused, guardedFetch } from './net.ts';

const TTL_MS = 60 * 60 * 1000;
type Robots = { isAllowed(url: string, ua?: string): boolean | undefined };
const cache = new Map<string, { at: number; robots: Robots | 'allow' | 'deny' }>();

/** Forget cached robots.txt files (tests). */
export function clearRobotsCache(): void {
  cache.clear();
}

/** Whether `url` may be fetched by `userAgent` under its origin's robots.txt. */
export async function robotsAllows(
  url: string,
  userAgent: string,
  policy: FetchPolicy,
): Promise<boolean> {
  const origin = new URL(url).origin;
  let entry = cache.get(origin);
  if (!entry || Date.now() - entry.at > TTL_MS) {
    let robots: Robots | 'allow' | 'deny';
    try {
      const res = await guardedFetch(`${origin}/robots.txt`, {
        ...policy,
        onHop: undefined, // no robots check for robots.txt itself
        etag: null,
        lastModified: null,
        contentTypes: [],
        maxBytes: 512 * 1024,
      });
      robots = robotsParser(`${origin}/robots.txt`, res.body.toString('utf8'));
    } catch (e) {
      const code = e instanceof FetchRefused ? e.code : '';
      robots = /^http_4\d\d$/.test(code) ? 'allow' : 'deny';
    }
    entry = { at: Date.now(), robots };
    cache.set(origin, entry);
  }
  if (entry.robots === 'allow') return true;
  if (entry.robots === 'deny') return false;
  return entry.robots.isAllowed(url, userAgent) !== false;
}
