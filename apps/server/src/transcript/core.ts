// The pure heart of transcripts v2 (docs/developers/transcripts-v2.md): applying time-anchored
// edits to a run's words, re-anchoring them onto a new run, diffing word lists into edits, and
// cutting the resolved words into speaker turns. No database here; resolve.ts loads and stores.
//
// Words are kept in "midpoint order" ((s + e) / 2 ascending, stable). An edit covers the words
// whose midpoint lies in [startSec, endSec], so its words are always one contiguous stretch of
// that order, whatever the overlap of neighbouring timings.

import { createHash } from 'node:crypto';
import { alignWordTimings } from '../media/words.ts';

/** One word of the resolved transcript, in session seconds. */
export interface RWord {
  w: string;
  s: number;
  e: number;
  /** Confidence 0–1, when the run gave one. */
  c?: number;
  /** Speaker key: `r:<runId>:<cluster>` from a run, `s:<speakerId>` or `l:<label>` from an edit. */
  k: string;
  lane: number;
  /** The recording (audio segment) the word belongs to; null for a session-level import. */
  a: string | null;
  /** Written or relabelled by an edit. */
  ed?: boolean;
  /** From a provisional (chunk) run. */
  prov?: boolean;
  /** A turn starts here (the transcriber's or an imported file's own segment start). */
  b?: boolean;
}

export interface EditLike {
  id: string;
  kind: 'text' | 'speaker';
  startSec: number;
  endSec: number;
  fromText: string;
  toText: string | null;
  /** Speaker key the words get (speaker edits). */
  key?: string;
  /** The overlap lane whose words it changes (0: the main one). */
  lane?: number;
  /** A machine correction (the show's rules at transcription): its words don't count as edited. */
  quiet?: boolean;
}

const EPS = 1e-6;
/** Re-anchoring: an edit re-applies when the words under it differ by at most this share. */
export const REANCHOR_MAX_DISTANCE = 0.25;
/** Re-anchoring: how far (seconds) to look for an edit's words when they moved. */
export const REANCHOR_SEARCH_SEC = 5;
/** Turns: a pause this long starts a new turn. */
export const TURN_GAP_SEC = 2;
/** Turns: past this length a turn ends at the next sentence end… */
export const TURN_SOFT_SEC = 60;
/** …and past this length at the next word. */
export const TURN_HARD_SEC = 120;

export const mid = (w: { s: number; e: number }) => (w.s + w.e) / 2;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Lowercase word tokens without punctuation: what fingerprints and comparisons use. */
export function normTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}'’]+/gu, '').replace(/^['’]+|['’]+$/g, ''))
    .filter(Boolean);
}

export const tokens = (text: string) => text.split(/\s+/).filter(Boolean);

/** Word-level edit distance of two token lists over the longer length (0 equal … 1 disjoint). */
export function distance(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0 || b.length === 0) return 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    prev = cur;
  }
  return prev[b.length]! / Math.max(a.length, b.length);
}

/** Stable sort into midpoint order. */
export function sortWords<T extends { s: number; e: number }>(words: T[]): T[] {
  return words
    .map((w, i) => ({ w, i, m: mid(w) }))
    .sort((x, y) => x.m - y.m || x.i - y.i)
    .map((x) => x.w);
}

/** First index whose midpoint is >= x (or > x with `after`). */
function lowerBound(words: RWord[], x: number, after = false): number {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    const v = mid(words[m]!);
    if (after ? v <= x + EPS : v < x - EPS) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** [i0, i1): the words whose midpoint lies in [s, e]. */
export function wordsIn(words: RWord[], s: number, e: number): [number, number] {
  return [lowerBound(words, s), lowerBound(words, e, true)];
}

const textOf = (ws: { w: string }[]) => ws.map((w) => w.w).join(' ');

/** Put words back in midpoint order if a splice broke it near `at` (rare: overlapping timings). */
function keepOrder(words: RWord[], from: number, to: number): RWord[] {
  const lo = Math.max(0, from - 1);
  const hi = Math.min(words.length - 1, to);
  for (let i = lo; i < hi; i++)
    if (mid(words[i]!) > mid(words[i + 1]!) + EPS) return sortWords(words);
  return words;
}

/**
 * Apply one edit at its stored span (no checks). Returns the new word list (the input array is
 * modified in place when possible).
 */
export function applyEdit(words: RWord[], edit: EditLike): RWord[] {
  const [i0, i1] = wordsIn(words, edit.startSec, edit.endSec);
  if (edit.kind === 'speaker') {
    for (let i = i0; i < i1; i++)
      words[i] = { ...words[i]!, k: edit.key ?? words[i]!.k, ed: !edit.quiet || words[i]!.ed };
    return words;
  }
  const to = edit.toText ?? '';
  if (i0 < i1) {
    const removed = words.slice(i0, i1);
    const first = removed[0]!;
    const aligned = alignWordTimings(
      removed.map((w) => ({ ...w })),
      to,
      first.s,
      Math.max(...removed.map((w) => w.e)),
    ) as (Partial<RWord> & { w: string; s: number; e: number })[];
    const added: RWord[] = aligned.map((w) =>
      'k' in w && w.k !== undefined
        ? (w as RWord)
        : {
            w: w.w,
            s: r3(w.s),
            e: r3(w.e),
            k: first.k,
            lane: first.lane,
            a: first.a,
            ed: !edit.quiet,
          },
    );
    // The stretch keeps a turn start it had.
    if (first.b && added[0] && !added[0].b) added[0] = { ...added[0], b: true };
    // Words whose text changed are edited even when they kept an old word's timing.
    const kept = new Set(removed.map((w) => `${w.w}|${w.s}`));
    for (const [j, w] of added.entries())
      if (!kept.has(`${w.w}|${w.s}`)) added[j] = { ...w, ed: !edit.quiet || w.ed };
    words.splice(i0, i1 - i0, ...added);
    return keepOrder(words, i0, i0 + added.length);
  }
  // Its words are gone (e.g. the recording was deleted): nothing to replace.
  if (edit.fromText.trim()) return words;
  // An insertion before the first word whose midpoint is after startSec.
  const at = lowerBound(words, edit.startSec, true);
  const toks = tokens(to);
  if (toks.length === 0) return words;
  const prev = words[at - 1];
  const next = words[at];
  const from = prev ? prev.e : Math.min(edit.startSec, next?.s ?? edit.startSec);
  const until = Math.max(from, next ? next.s : from + 0.3 * toks.length);
  const step = (until - from) / toks.length;
  const near = prev ?? next;
  const added = toks.map(
    (w, j): RWord => ({
      w,
      s: r3(from + j * step),
      e: r3(from + (j + 1) * step),
      k: near?.k ?? '',
      lane: near?.lane ?? 0,
      a: near?.a ?? null,
      ed: !edit.quiet,
    }),
  );
  words.splice(at, 0, ...added);
  return keepOrder(words, at, at + added.length);
}

/** Apply edits in order at their stored spans. */
export function applyEdits(words: RWord[], edits: EditLike[]): RWord[] {
  let out = words;
  for (const e of edits) out = applyEdit(out, e);
  return out;
}

export interface Anchored {
  status: 'applied' | 'conflict' | 'satisfied';
  startSec: number;
  endSec: number;
}

/**
 * Re-anchor edits onto new base words (a new run became active): each edit, in order, against
 * the words as the edits before it left them.
 *
 * Text edits: words under the span already reading `toText` → satisfied (not applied). Words
 * matching `fromText` within REANCHOR_MAX_DISTANCE → applied there. Otherwise the best-matching
 * stretch of about the same length starting within ±REANCHOR_SEARCH_SEC → applied there (the
 * span moves). Otherwise conflict (never applied silently). Insertions (no fromText) are
 * satisfied when their words already appear around the point, else applied.
 * Speaker edits apply to whatever words are under the span; none → conflict.
 */
export function reanchor(
  base: RWord[],
  edits: EditLike[],
): { words: RWord[]; result: Map<string, Anchored> } {
  let words = base;
  const result = new Map<string, Anchored>();
  for (const edit of edits) {
    const [i0, i1] = wordsIn(words, edit.startSec, edit.endSec);
    const cur = normTokens(textOf(words.slice(i0, i1)));
    const span = { startSec: edit.startSec, endSec: edit.endSec };
    if (edit.kind === 'speaker') {
      if (i1 > i0) {
        words = applyEdit(words, edit);
        result.set(edit.id, { status: 'applied', ...span });
      } else result.set(edit.id, { status: 'conflict', ...span });
      continue;
    }
    const from = normTokens(edit.fromText);
    const to = normTokens(edit.toText ?? '');
    if (from.length === 0) {
      // Insertion: already there?
      const [j0, j1] = wordsIn(words, edit.startSec - 1, edit.endSec + 1);
      const around = ` ${normTokens(textOf(words.slice(j0, j1))).join(' ')} `;
      const [n0, n1] = wordsIn(
        words,
        edit.startSec - REANCHOR_SEARCH_SEC,
        edit.endSec + REANCHOR_SEARCH_SEC,
      );
      if (to.length && around.includes(` ${to.join(' ')} `))
        result.set(edit.id, { status: 'satisfied', ...span });
      // No speech anywhere near any more (its recording was removed): don't insert into silence.
      else if (n1 === n0) result.set(edit.id, { status: 'conflict', ...span });
      else {
        words = applyEdit(words, edit);
        result.set(edit.id, { status: 'applied', ...span });
      }
      continue;
    }
    if (i1 > i0 && cur.join(' ') === to.join(' ')) {
      result.set(edit.id, { status: 'satisfied', ...span });
      continue;
    }
    if (i1 > i0 && distance(cur, from) <= REANCHOR_MAX_DISTANCE) {
      words = applyEdit(words, edit);
      result.set(edit.id, { status: 'applied', ...span });
      continue;
    }
    // Look nearby for the words (timings shift between models).
    const n = from.length;
    let best: { d: number; shift: number; a: number; b: number; done: boolean } | undefined;
    const [c0, c1] = wordsIn(
      words,
      edit.startSec - REANCHOR_SEARCH_SEC,
      edit.startSec + REANCHOR_SEARCH_SEC,
    );
    for (let i = c0; i < c1; i++) {
      for (const len of [n, n - 1, n + 1]) {
        if (len < 1 || i + len > words.length) continue;
        const win = normTokens(textOf(words.slice(i, i + len)));
        const done = win.join(' ') === to.join(' ');
        const d = done ? 0 : distance(win, from);
        const shift = Math.abs(mid(words[i]!) - edit.startSec);
        if (
          d <= REANCHOR_MAX_DISTANCE &&
          (!best || d < best.d || (d === best.d && shift < best.shift))
        )
          best = { d, shift, a: i, b: i + len, done };
      }
    }
    if (!best) {
      result.set(edit.id, { status: 'conflict', ...span });
      continue;
    }
    const moved = { startSec: mid(words[best.a]!), endSec: mid(words[best.b - 1]!) };
    if (best.done) {
      result.set(edit.id, { status: 'satisfied', ...moved });
      continue;
    }
    words = applyEdit(words, { ...edit, ...moved });
    result.set(edit.id, { status: 'applied', ...moved });
  }
  return { words, result };
}

/** Words by overlap lane, each in midpoint order. Edits change the words of one lane. */
export type Lanes = Map<number, RWord[]>;

export function toLanes(words: RWord[]): Lanes {
  const out: Lanes = new Map();
  for (const w of words) {
    const list = out.get(w.lane);
    if (list) list.push(w);
    else out.set(w.lane, [w]);
  }
  return out;
}

export const flatLanes = (lanes: Lanes): RWord[] => [...lanes.values()].flat();

const byLane = (edits: EditLike[]) => {
  const out = new Map<number, EditLike[]>();
  for (const e of edits) out.set(e.lane ?? 0, [...(out.get(e.lane ?? 0) ?? []), e]);
  return out;
};

/** applyEdits over lanes (edits of different lanes never touch each other's words). */
export function applyEditsLanes(lanes: Lanes, edits: EditLike[]): Lanes {
  for (const [lane, list] of byLane(edits))
    lanes.set(lane, applyEdits(lanes.get(lane) ?? [], list));
  return lanes;
}

/** reanchor over lanes. */
export function reanchorLanes(
  lanes: Lanes,
  edits: EditLike[],
): { lanes: Lanes; result: Map<string, Anchored> } {
  const result = new Map<string, Anchored>();
  for (const [lane, list] of byLane(edits)) {
    const r = reanchor(lanes.get(lane) ?? [], list);
    lanes.set(lane, r.words);
    for (const [k, v] of r.result) result.set(k, v);
  }
  return { lanes, result };
}

export interface Hunk {
  /** Removed words: [i0, i1) of the old list (i0 === i1 for an insertion before i0). */
  i0: number;
  i1: number;
  /** Tokens put in their place. */
  added: string[];
}

/** Longest common subsequence hunks of two short lists; null when too big to align. */
function lcsHunks(a: string[], b: string[], offA: number, offB: number): [number, number][] | null {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return [];
  if (n * m > 250_000) return myersPairs(a, b, offA, offB);
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pairs.push([i + offA, j + offB]);
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/** Myers' O((N+M)·D) diff for long lists with few differences; null past MYERS_MAX_D edits. */
const MYERS_MAX_D = 3000;
function myersPairs(
  a: string[],
  b: string[],
  offA: number,
  offB: number,
): [number, number][] | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const off = max;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= Math.min(max, MYERS_MAX_D); d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!)
          ? v[off + k + 1]!
          : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return null;
  // Walk back through the saved V arrays (trace[d] holds k in [-d-1, d+1]).
  const pairs: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const tv = trace[d]!;
    const at = (k: number) => tv[k + d + 1]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      pairs.push([x + offA, y + offB]);
    }
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    pairs.push([x + offA, y + offB]);
  }
  return pairs.reverse();
}

/**
 * Matched index pairs of two token lists: patience diff (unique common keys as anchors, then
 * recursion into the gaps), with an LCS for small gaps. Linear-ish on long, mostly-equal lists.
 */
function matchPairs(a: string[], b: string[], offA = 0, offB = 0): [number, number][] {
  // Equal prefix and suffix first.
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  const out: [number, number][] = [];
  for (let i = 0; i < p; i++) out.push([offA + i, offB + i]);
  const ma = a.slice(p, a.length - q);
  const mb = b.slice(p, b.length - q);
  if (ma.length && mb.length) {
    const count = (xs: string[]) => {
      const c = new Map<string, number>();
      for (const [i, x] of xs.entries()) c.set(x, c.has(x) ? -1 : i);
      return c;
    };
    const ua = count(ma);
    const ub = count(mb);
    const anchors: [number, number][] = [];
    for (const [k, i] of ua) {
      const j = ub.get(k);
      if (i >= 0 && j !== undefined && j >= 0) anchors.push([i, j]);
    }
    anchors.sort((x, y) => x[0] - y[0]);
    // Longest increasing subsequence on j.
    const tails: number[] = [];
    const prevIdx: number[] = [];
    for (const [n, [, j]] of anchors.entries()) {
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (anchors[tails[m]!]![1] < j) lo = m + 1;
        else hi = m;
      }
      prevIdx[n] = lo > 0 ? tails[lo - 1]! : -1;
      tails[lo] = n;
    }
    const chain: [number, number][] = [];
    for (let n = tails.length ? tails[tails.length - 1]! : -1; n >= 0; n = prevIdx[n]!)
      chain.unshift(anchors[n]!);
    if (chain.length === 0) {
      const pairs = lcsHunks(ma, mb, offA + p, offB + p);
      if (pairs) out.push(...pairs);
    } else {
      let ai = 0;
      let bj = 0;
      for (const [i, j] of chain) {
        out.push(...matchPairs(ma.slice(ai, i), mb.slice(bj, j), offA + p + ai, offB + p + bj));
        out.push([offA + p + i, offB + p + j]);
        ai = i + 1;
        bj = j + 1;
      }
      out.push(...matchPairs(ma.slice(ai), mb.slice(bj), offA + p + ai, offB + p + bj));
    }
  }
  for (let i = 0; i < q; i++) out.push([offA + a.length - q + i, offB + b.length - q + i]);
  return out;
}

/** The changes turning token list `a` into `b`, as hunks over `a`. */
export function diffTokens(a: string[], b: string[]): Hunk[] {
  const pairs = matchPairs(a, b);
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [a.length, b.length] as [number, number]]) {
    if (pi > i || pj > j) hunks.push({ i0: i, i1: pi, added: b.slice(j, pj) });
    i = pi + 1;
    j = pj + 1;
  }
  return hunks;
}

/**
 * Text edits that turn words [s0, s1) of `words` (midpoint order) into `newTokens`: one edit per
 * changed stretch, spanning the midpoints of the words it replaces (insertions: a point between
 * their neighbours' midpoints), with the replaced words as fingerprint.
 */
export function textEdits(
  words: RWord[],
  s0: number,
  s1: number,
  newTokens: string[],
): Omit<EditLike, 'id'>[] {
  const old = words.slice(s0, s1);
  return diffTokens(
    old.map((w) => w.w),
    newTokens,
  ).map((h) => {
    const i0 = s0 + h.i0;
    const i1 = s0 + h.i1;
    if (i1 > i0)
      return {
        kind: 'text' as const,
        startSec: mid(words[i0]!),
        endSec: mid(words[i1 - 1]!),
        fromText: textOf(words.slice(i0, i1)),
        toText: h.added.join(' '),
      };
    const prev = words[i0 - 1];
    const next = words[i0];
    const at = prev && next ? (mid(prev) + mid(next)) / 2 : prev ? prev.e : (next?.s ?? 0);
    return {
      kind: 'text' as const,
      startSec: at,
      endSec: at,
      fromText: '',
      toText: h.added.join(' '),
    };
  });
}

/** A word that ends a sentence. */
const SENTENCE_END = /[.?!…]["'”’)\]]*$/;

export interface Turn {
  id: string;
  audioSegmentId: string | null;
  startSec: number;
  endSec: number;
  lane: number;
  speaker: string;
  speakerId: string | null;
  speakerKey: string;
  text: string;
  words: { w: string; s: number; e: number; c?: number }[];
  edited: boolean;
  provisional: boolean;
}

export interface SpeakerOf {
  label: string;
  speakerId: string | null;
  /** The identity words are grouped by (keys mapped to one speaker group together). */
  identity: string;
}

/**
 * Cut resolved words into speaker turns: a new turn at a speaker change (by label), a new
 * recording or lane, where the transcriber started a segment (`b`), at a pause of TURN_GAP_SEC,
 * after TURN_SOFT_SEC at a sentence end, or after TURN_HARD_SEC. Turn ids derive from the session, lane and start, so they are stable across
 * rebuilds that leave the turn's start alone.
 */
export function buildTurns(
  sessionId: string,
  words: RWord[],
  speakerOf: (key: string) => SpeakerOf,
): Turn[] {
  const byLane = new Map<number, RWord[]>();
  for (const w of words) byLane.set(w.lane, [...(byLane.get(w.lane) ?? []), w]);
  const turns: Turn[] = [];
  for (const [lane, list] of byLane) {
    let cur: { words: RWord[]; who: SpeakerOf } | undefined;
    const flush = () => {
      if (!cur) return;
      const ws = cur.words;
      turns.push({
        id: '',
        audioSegmentId: ws[0]!.a,
        startSec: ws[0]!.s,
        endSec: Math.max(...ws.map((w) => w.e)),
        lane,
        speaker: cur.who.label,
        speakerId: cur.who.speakerId,
        speakerKey: cur.who.identity,
        text: textOf(ws),
        words: ws.map((w) =>
          w.c === undefined ? { w: w.w, s: w.s, e: w.e } : { w: w.w, s: w.s, e: w.e, c: w.c },
        ),
        edited: ws.some((w) => w.ed),
        provisional: ws.some((w) => w.prov),
      });
      cur = undefined;
    };
    for (const w of list) {
      const who = speakerOf(w.k);
      if (cur) {
        const first = cur.words[0]!;
        const last = cur.words[cur.words.length - 1]!;
        const dur = w.e - first.s;
        if (
          who.label !== cur.who.label ||
          w.a !== first.a ||
          w.b ||
          w.s - last.e >= TURN_GAP_SEC ||
          (dur >= TURN_SOFT_SEC && SENTENCE_END.test(last.w)) ||
          dur >= TURN_HARD_SEC
        )
          flush();
      }
      if (cur) cur.words.push(w);
      else cur = { words: [w], who };
    }
    flush();
  }
  turns.sort((x, y) => x.startSec - y.startSec || x.lane - y.lane);
  const seen = new Set<string>();
  for (const t of turns) {
    let n = 0;
    let id: string;
    do {
      id = `trn_${createHash('sha1')
        .update(`${sessionId}:${t.lane}:${t.startSec.toFixed(3)}:${n++}`)
        .digest('hex')
        .slice(0, 20)}`;
    } while (seen.has(id));
    seen.add(id);
    t.id = id;
  }
  return turns;
}
