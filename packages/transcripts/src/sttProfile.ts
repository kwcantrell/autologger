// Profile helpers every variant that sends a vocabulary profile to apps/stt uses: de-duplicating
// terms deterministically and hashing a profile (a variant PUTs it only when the hash changed).
// What goes into a profile is the variant's (AutoLogger: apps/autologger/server/src/transcription/profile.ts;
// apps/stt/docs/profiles.md has the recipe).

import { createHash } from 'node:crypto';
import type { SttProfile } from './contract/sttApi.ts';

type Term = SttProfile['vocabulary'][number];

const MAX_TERM = 50;

const capitals = (s: string) => s.replace(/[^\p{Lu}]/gu, '').length;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Keep terms ≤ 50 characters; de-duplicate case-insensitively, keeping the highest weight. The
 * result does not depend on the input's order (the profile hash must not change when the
 * database returns rows in another order): weight first, then the lower-cased term.
 */
export function mergeTerms(terms: Term[]): Term[] {
  const best = new Map<string, Term>();
  for (const t of terms) {
    const term = t.term.trim().replace(/\s+/g, ' ');
    if (!term || term.length > MAX_TERM) continue;
    const k = term.toLowerCase();
    const weight = t.weight ?? 1;
    const prev = best.get(k);
    const soundsLike = [...new Set([...(prev?.soundsLike ?? []), ...(t.soundsLike ?? [])])];
    // Same weight: keep the more specific casing ("ExpressVPN" over "Expressvpn"), then the
    // first in code-point order, so the choice is the same whatever order the terms came in.
    const wins =
      !prev ||
      weight > (prev.weight ?? 1) ||
      (weight === prev.weight &&
        (capitals(term) > capitals(prev.term) ||
          (capitals(term) === capitals(prev.term) && term < prev.term)));
    const next = wins ? { term, weight } : { term: prev.term, weight: prev.weight ?? 1 };
    best.set(k, soundsLike.length ? { ...next, soundsLike } : next);
  }
  return [...best.values()]
    .map((t) =>
      t.soundsLike ? { ...t, soundsLike: [...t.soundsLike].sort(byText).slice(0, 20) } : t,
    )
    .sort(
      (a, b) =>
        (b.weight ?? 1) - (a.weight ?? 1) || byText(a.term.toLowerCase(), b.term.toLowerCase()),
    );
}

/** The profile's content hash (sha256 of its JSON): same content, same hash. */
export function profileHash(p: SttProfile): string {
  return createHash('sha256').update(JSON.stringify(p)).digest('hex');
}
