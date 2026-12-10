// YouTube comments as agent source data: the video timestamps people write in them ("12:34",
// "1:02:03", "12:34-13:10") and "hotspots", the moments many comments point at. Deterministic;
// the app never calls an LLM.

export interface Anchor {
  startSec: number;
  /** Set when the comment wrote a range. */
  endSec: number | null;
}

// h:mm:ss or m:ss (minutes up to 3 digits for long streams). Not part of a longer number or
// clock run ("12:34:56:78", "1.2:30"), not a ratio or score with a one-digit tail ("3:2"), not
// a clock time ("3:30 pm", "6:30 in the morning", the second hour of "5-6:30").
const TIME = String.raw`(?:(\d{1,2}):([0-5]\d):([0-5]\d)|(\d{1,3}):([0-5]\d))`;
const CLOCK = String.raw`\s?(?:[ap]\.?m\b|o'?clock|in the (?:morning|afternoon|evening|night)|at night|tonight)`;
const STAMP = new RegExp(
  String.raw`(?<![\d:.]|\d\s?-\s?)${TIME}(?:\s*(?:-|–|—|~|to)\s*${TIME})?(?![\d:])(?!${CLOCK})`,
  'gi',
);

const seconds = (m: RegExpExecArray, at: number): number | null => {
  if (m[at] !== undefined) return Number(m[at]) * 3600 + Number(m[at + 1]) * 60 + Number(m[at + 2]);
  if (m[at + 3] !== undefined) return Number(m[at + 3]) * 60 + Number(m[at + 4]);
  return null;
};

/**
 * The video timestamps in a comment, in order, one anchor per timestamp (a range is one anchor
 * with endSec). Timestamps past `durationSec` (when known) are dropped, as are duplicates. Clock
 * times ("3:30 pm") and spelled-out times ("at 12 mins") are ignored.
 */
export function parseTimestamps(text: string, durationSec: number | null): Anchor[] {
  const out: Anchor[] = [];
  const seen = new Set<number>();
  for (const m of text.matchAll(STAMP)) {
    const start = seconds(m, 1);
    if (start === null) continue;
    if (durationSec !== null && start > durationSec) continue;
    let end = seconds(m, 6);
    if (end !== null && (end <= start || (durationSec !== null && end > durationSec))) end = null;
    if (seen.has(start)) continue;
    seen.add(start);
    out.push({ startSec: start, endSec: end });
  }
  return out;
}

/** One comment as yt-dlp reports it (the fields we read). */
export interface YtDlpComment {
  id?: unknown;
  parent?: unknown;
  text?: unknown;
  like_count?: unknown;
  is_pinned?: unknown;
  is_favorited?: unknown;
  author_is_uploader?: unknown;
  author?: unknown;
  timestamp?: unknown;
}

export interface CommentRow {
  commentId: string;
  parentId: string | null;
  ordinal: number;
  text: string;
  likeCount: number;
  pinned: boolean;
  hearted: boolean;
  byUploader: boolean;
  uploaderName: string | null;
  postedAt: Date | null;
  anchors: Anchor[];
}

/** Text Postgres can store (no NUL), capped so one comment cannot bloat the table. */
const clean = (s: string) => s.replaceAll('\u0000', '').slice(0, 10_000);

/**
 * yt-dlp's comments as rows to store, in fetched order. Drops commenter ids and avatars, and the
 * display name of anyone but the uploader. Comments without id or text are skipped; a repeated id
 * is kept once.
 */
export function toCommentRows(raw: unknown, durationSec: number | null): CommentRow[] {
  const rows: CommentRow[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(raw) ? (raw as YtDlpComment[]) : []) {
    if (typeof c?.id !== 'string' || typeof c.text !== 'string' || seen.has(c.id)) continue;
    seen.add(c.id);
    const byUploader = c.author_is_uploader === true;
    const text = clean(c.text);
    const likes = typeof c.like_count === 'number' && c.like_count > 0 ? c.like_count : 0;
    rows.push({
      commentId: c.id,
      parentId: typeof c.parent === 'string' && c.parent !== 'root' ? c.parent : null,
      ordinal: rows.length,
      text,
      likeCount: Math.min(Math.round(likes), 2 ** 31 - 1),
      pinned: c.is_pinned === true,
      hearted: c.is_favorited === true,
      byUploader,
      uploaderName: byUploader && typeof c.author === 'string' ? c.author.slice(0, 200) : null,
      postedAt: typeof c.timestamp === 'number' ? new Date(c.timestamp * 1000) : null,
      anchors: parseTimestamps(text, durationSec),
    });
  }
  return rows;
}

/** Seconds of video one hotspot spans at most from its first timestamp. */
export const HOTSPOT_WINDOW_SEC = 30;
/**
 * Comments with more timestamps than this are timestamp lists (chapter outlines, often
 * generated), not votes for a moment: hotspots leave them out.
 */
export const HOTSPOT_MAX_STAMPS = 3;
/** Each comment in a hotspot counts as this many likes in its score. */
export const HOTSPOT_COMMENT_WEIGHT = 5;

export interface AnchoredComment {
  sessionId: string;
  commentId: string;
  text: string;
  likeCount: number;
  startSec: number;
  endSec: number | null;
  /** How many timestamps the comment has in all: its weight is split between them. */
  stamps?: number;
  /** Placed by meaning (no time written; worker/embed.ts). */
  byMeaning?: boolean;
}

export interface Hotspot {
  sessionId: string;
  startSec: number;
  endSec: number;
  /** Distinct comments pointing into the window. */
  comments: number;
  /** Their likes, each comment's split evenly between its timestamps (rounded). */
  likes: number;
  score: number;
  byMeaning?: number;
  top: { id: string; text: string; likes: number; atSec: number; byMeaning?: true }[];
}

/**
 * Group timestamps into hotspots per session: sorted by time, a hotspot starts at a timestamp and
 * takes every later one within HOTSPOT_WINDOW_SEC. endSec is the latest timestamp or range end in
 * it (at least startSec). Each distinct comment adds (likes + HOTSPOT_COMMENT_WEIGHT) / its number
 * of timestamps to the score, so a comment listing two moments votes half for each. Sorted best
 * score first (ties: session, time).
 */
export function hotspots(anchors: AnchoredComment[], topN = 3): Hotspot[] {
  const bySession = new Map<string, AnchoredComment[]>();
  for (const a of anchors) {
    const list = bySession.get(a.sessionId) ?? [];
    list.push(a);
    bySession.set(a.sessionId, list);
  }
  const out: Hotspot[] = [];
  for (const [sessionId, list] of bySession) {
    list.sort((a, b) => a.startSec - b.startSec);
    for (let i = 0; i < list.length; ) {
      const startSec = list[i]!.startSec;
      const group: AnchoredComment[] = [];
      while (i < list.length && list[i]!.startSec <= startSec + HOTSPOT_WINDOW_SEC)
        group.push(list[i++]!);
      const distinct = new Map<string, AnchoredComment>();
      for (const a of group) if (!distinct.has(a.commentId)) distinct.set(a.commentId, a);
      const comments = [...distinct.values()];
      const share = (c: AnchoredComment) => 1 / Math.max(1, c.stamps ?? 1);
      const likes = comments.reduce((n, c) => n + c.likeCount * share(c), 0);
      const weight = comments.reduce((n, c) => n + HOTSPOT_COMMENT_WEIGHT * share(c), 0);
      const placed = comments.filter((c) => c.byMeaning).length;
      out.push({
        sessionId,
        startSec,
        endSec: Math.max(startSec, ...group.map((a) => a.endSec ?? a.startSec)),
        comments: comments.length,
        likes: Math.round(likes),
        score: Math.round(likes + weight),
        ...(placed ? { byMeaning: placed } : {}),
        top: comments
          .sort((a, b) => b.likeCount - a.likeCount)
          .slice(0, topN)
          .map((c) => ({
            id: c.commentId,
            text: c.text.slice(0, 300),
            likes: c.likeCount,
            atSec: c.startSec,
            ...(c.byMeaning ? { byMeaning: true as const } : {}),
          })),
      });
    }
  }
  return out.sort(
    (a, b) =>
      b.score - a.score || a.sessionId.localeCompare(b.sessionId) || a.startSec - b.startSec,
  );
}

/**
 * Whether a refresh can skip the fetch: the video's comment count moved by at most
 * max(5, 1%) since the last fetch. Unknown counts never skip.
 */
export function commentsUnchanged(before: number | null, now: number | null): boolean {
  if (before === null || now === null) return false;
  return Math.abs(now - before) <= Math.max(5, Math.round(before * 0.01));
}
