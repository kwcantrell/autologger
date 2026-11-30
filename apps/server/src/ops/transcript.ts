import {
  SUSPECT_LONG_SEC,
  SUSPECT_QUESTION_WORDS,
  SUSPECT_TURN_REASONS,
  secondsToClock,
  TRANSCRIPT_REPLACE_LIST_LIMIT,
  type TranscriptFindLine,
  type TranscriptLine,
  type TranscriptReplaceChange,
  type TranscriptReplaceResult,
  type TranscriptRule,
} from '@autologger/contract';
import {
  and,
  asc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import {
  readableShowCondition,
  requireSession,
  requireShow,
  requireTeamRole,
} from '../core/authz.ts';
import { changeMessage } from '../core/bus.ts';
import { badRequest, conflict, notFound } from '../core/errors.ts';
import { newId } from '../core/ids.ts';
import { type Ctx, defineOp, snapshot } from '../core/op.ts';
import { schema } from '../db/client.ts';
import { checkRules, ruleCounts, ruleSql, runRules } from '../media/rules.ts';
import { parseTranscript } from '../media/transcriptImport.ts';
import { alignWordTimings } from '../media/words.ts';
import { toAudioSegment, toTranscriptSegment } from './map.ts';
import { publishSession, sessionTranscriptStatus } from './sessions.ts';

const { transcriptSegments: ts, sessions, shows } = schema;

function rangeWhere(sessionId: string, fromSec?: number, toSec?: number) {
  return and(
    eq(ts.sessionId, sessionId),
    fromSec !== undefined ? gte(ts.endSec, fromSec) : undefined,
    toSec !== undefined ? lte(ts.startSec, toSec) : undefined,
  );
}

/**
 * Segments that START in [fromSec, toSec): the paging rule of the read ops (get, text, find), so
 * consecutive windows never return the same segment twice.
 */
function startWhere(sessionId: string, fromSec?: number, toSec?: number) {
  return and(
    eq(ts.sessionId, sessionId),
    fromSec !== undefined ? gte(ts.startSec, fromSec) : undefined,
    toSec !== undefined ? lt(ts.startSec, toSec) : undefined,
  );
}

defineOp({
  name: 'transcript.get',
  description:
    'Transcript segments (speaker turns) with word timings. Times are seconds from session start. Optional fromSec/toSec select the segments that START in [fromSec, toSec) (the same rule as transcript.text and transcript.find). Prefer transcript.text for reading.',
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(ctx, { sessionId, fromSec, toSec }) {
    await requireSession(ctx, sessionId, 'read');
    const rows = await ctx.db
      .select()
      .from(ts)
      .where(startWhere(sessionId, fromSec, toSec))
      .orderBy(asc(ts.startSec));
    return rows.map(toTranscriptSegment);
  },
});

const isRef = (ref: string) => ref.startsWith('@');

/**
 * Segment ids for `refs`, in order: ids pass through; an `@<seconds>` ref is the one segment of
 * `sessionId` whose start transcript.text prints as those seconds (one decimal). Unknown or
 * ambiguous refs fail the call. Ids are not checked here; the callers load and authorize them.
 */
async function resolveSegmentRefs(
  ctx: Ctx,
  sessionId: string | undefined,
  refs: string[],
): Promise<string[]> {
  const secs = [...new Set(refs.filter(isRef).map((r) => Number(r.slice(1)).toFixed(1)))];
  if (secs.length === 0) return refs;
  if (!sessionId) throw badRequest('Pass sessionId with "@<seconds>" segment refs.');
  await requireSession(ctx, sessionId, 'read');
  // Within ±0.06 s, then exactly what transcript.text prints (toFixed), so floats round alike.
  const rows = await ctx.db
    .select({ id: ts.id, startSec: ts.startSec })
    .from(ts)
    .where(
      and(
        eq(ts.sessionId, sessionId),
        or(
          ...secs.map((v) =>
            and(gte(ts.startSec, Number(v) - 0.06), lt(ts.startSec, Number(v) + 0.06)),
          ),
        ),
      ),
    );
  const byStart = new Map<string, string[]>();
  for (const r of rows) {
    const at = r.startSec.toFixed(1);
    byStart.set(at, [...(byStart.get(at) ?? []), r.id]);
  }
  return refs.map((ref) => {
    if (!isRef(ref)) return ref;
    const at = Number(ref.slice(1)).toFixed(1);
    const ids = byStart.get(at) ?? [];
    if (ids.length === 0) throw notFound(`Transcript segment starting at @${at}`);
    if (ids.length > 1)
      throw badRequest(
        `@${at} matches ${ids.length} segments (${ids.join(', ')}); use one of their ids.`,
      );
    return ids[0]!;
  });
}

type TextRow = { id: string; startSec: number; endSec: number; speaker: string; text: string };

/** A segment's printed start, `123.4`, or with `ends` its range, `123.4–130.0`. */
const at = (r: TextRow, ends: boolean) =>
  ends ? `${r.startSec.toFixed(1)}–${r.endSec.toFixed(1)}` : r.startSec.toFixed(1);

/** One line per segment: `[HH:MM:SS @123.4s] Speaker: text`, optionally prefixed with the id. */
function linesText(rows: TextRow[], ids: boolean, ends = false): string {
  return rows
    .map(
      (r) =>
        `${ids ? `${r.id} ` : ''}[${secondsToClock(r.startSec)} @${at(r, ends)}s] ${r.speaker || 'Speaker'}: ${r.text}`,
    )
    .join('\n');
}

/**
 * One paragraph per run of consecutive segments by the same speaker: `@123.4 Speaker: text text`,
 * with an inline `[@183.4]` stamp at the first segment starting `stampEverySec` or more after the
 * last stamp (0: at every segment). With `ids`, each segment's text is preceded by `{segmentId}`,
 * or `{segmentId@183.4}` where a stamp is due.
 */
function compactText(rows: TextRow[], ids: boolean, stampEverySec: number, ends = false): string {
  const out: string[] = [];
  let line = '';
  let speaker: string | undefined;
  let stampSec = 0;
  // With ends, a paragraph whose last segment was printed without its range closes with its end.
  let open: TextRow | undefined;
  const close = () => (ends && open ? ` [–@${open.endSec.toFixed(1)}]` : '');
  for (const r of rows) {
    const id = ids ? `{${r.id}} ` : '';
    if (r.speaker !== speaker) {
      if (speaker !== undefined) out.push(line + close());
      speaker = r.speaker;
      stampSec = r.startSec;
      line = `@${at(r, ends)} ${r.speaker || 'Speaker'}: ${id}${r.text}`;
      open = undefined;
    } else if (r.startSec - stampSec >= stampEverySec) {
      stampSec = r.startSec;
      line += ids ? ` {${r.id}@${at(r, ends)}} ${r.text}` : ` [@${at(r, ends)}] ${r.text}`;
      open = undefined;
    } else {
      line += ` ${id}${r.text}`;
      open = r;
    }
  }
  if (speaker !== undefined) out.push(line + close());
  return out.join('\n');
}

defineOp({
  name: 'transcript.text',
  description:
    'The transcript as text for reading. Default `format: "lines"`: one segment (speaker turn) per line, `[HH:MM:SS @123.4s] Speaker: text`. ' +
    '`format: "compact"` is much shorter (use it to read long sessions): consecutive segments by the same speaker are merged into one paragraph `@123.4 Speaker: text text ...`, with an inline `[@183.4]` stamp inside long paragraphs at the first segment starting `stampEverySec` (default 60) or more after the previous stamp. ' +
    '`stampEverySec: 0` stamps every segment start (`... text [@183.4] text [@185.2] text`) — still far shorter than lines (no clock, no speaker per line). Use it, in one read, when you need exact start times for topics, events or wiki citations; the default 60 is enough to skim. ' +
    'The @seconds values are what atSec / startSec fields in events.create and topics.create expect, and the start of a citation range. ' +
    'Every @seconds value printed at a segment start (`@123.4` or `[@183.4]` in compact, `@123.4s` in lines) is also a segment ref: the edit tools (transcript.updateSegment, updateSegments, mergeSegments, splitSegment) accept "@183.4" in place of a segment id, with the sessionId. So to read and fix a transcript in one pass, read it with `format: "compact", stampEverySec: 0` (every segment stamped) and edit by those refs — no ids needed. A ref matching two segments (both starting in the same tenth of a second) fails with bad_request listing their ids. ' +
    "`ids: true` adds segment ids, which cost far more output (use pages of ~10 minutes with them; prefer the @seconds refs above): the lines format prefixes each line with its id (`seg_… [HH:MM:SS @123.4s] Speaker: text`), the compact format puts `{seg_…}` before each segment's text, `{seg_…@183.4}` where a stamp is due. " +
    'Paging: fromSec/toSec (seconds from session start) select the segments that START in [fromSec, toSec), so consecutive pages (0-1500, 1500-3000, ...) never repeat a line. A page also stops before its text passes `maxChars` (default 40000, about 10k tokens; at a segment start): `nextFromSec` is then the start of the first segment left out — call again with fromSec = nextFromSec (same toSec) to read on; it is null when the range was read in full (that is the end of the range, not of the session: with toSec, `afterToSec` { fromSec, segments } says what is left after it — fromSec null and 0 segments at the end of the transcript). ' +
    '`ranges: [{ fromSec, toSec }, …]` (up to 20; instead of fromSec/toSec) reads several separate stretches in one call, e.g. to check every range you are about to cite: one block per range, headed `## <fromSec>–<toSec>`, with every segment that overlaps the range (so a long segment that starts before it is included), widened by `contextSec` (default 0) on both sides. Each range may span at most 1800 s. Blocks stop before the text passes maxChars; `rangesRead` says how many ranges, from the first, the page holds — call again with the rest (when the first range alone is too long, the page holds its first segments, rangesRead is 0 and nextFromSec says where to read on with fromSec/toSec). ' +
    '`ends: true` prints each printed segment start with its end, `@183.4–191.2` (lines: `[HH:MM:SS @183.4–191.2s]`; compact: stamps `[@183.4–191.2]`, and a paragraph whose last segment has no stamp ends with ` [–@191.2]`), so a citation `to` can be the end of a segment instead of a guess. A ref for the edit tools is still just the start (`@183.4`). ' +
    'Returns `{ text, segments, chars, nextFromSec, totalSegments, durationSec, transcriptStatus, afterToSec?, rangesRead? }`: segments and chars describe this page; totalSegments and durationSec (end of the last segment) describe the whole session, so the first call tells you how to page; transcriptStatus is as in sessions.get. Over MCP the text comes first, then the numbers as JSON. ' +
    'When the page has no segments, the MCP text says why instead: "(transcript is empty: no speech detected)" when transcription finished (status done) but found no speech, e.g. a music-only video — final, do not wait or retranscribe; "(no transcript yet: …)" while it is pending or there is no audio yet; "(no transcript: transcription failed …)" when it failed; "(no segments start in this range …)" for an empty fromSec/toSec page of a non-empty transcript.',
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(
    ctx,
    { sessionId, fromSec, toSec, ranges, contextSec, format, ids, stampEverySec, ends, maxChars },
  ) {
    await requireSession(ctx, sessionId, 'read');
    const columns = {
      id: ts.id,
      startSec: ts.startSec,
      endSec: ts.endSec,
      speaker: ts.speaker,
      text: ts.text,
    };
    const [whole] = await ctx.db
      .select({
        totalSegments: sql<number>`count(*)::int`,
        durationSec: sql<number>`coalesce(max(${ts.endSec}), 0)::float8`,
      })
      .from(ts)
      .where(eq(ts.sessionId, sessionId));
    const counts = {
      totalSegments: whole?.totalSegments ?? 0,
      durationSec: Math.round((whole?.durationSec ?? 0) * 10) / 10,
      transcriptStatus: await sessionTranscriptStatus(ctx, sessionId),
    };
    const renderRows = (list: TextRow[]) =>
      format === 'compact'
        ? compactText(list, ids, stampEverySec, ends)
        : linesText(list, ids, ends);
    if (ranges) {
      // One block per range: the segments overlapping it (widened by contextSec), whole blocks
      // until maxChars (at least one).
      const wide = ranges.map((r) => ({
        fromSec: Math.max(0, r.fromSec - contextSec),
        toSec: r.toSec + contextSec,
      }));
      const all = await ctx.db
        .select(columns)
        .from(ts)
        .where(
          and(
            eq(ts.sessionId, sessionId),
            or(...wide.map((r) => and(gt(ts.endSec, r.fromSec), lt(ts.startSec, r.toSec)))),
          ),
        )
        .orderBy(asc(ts.startSec), asc(ts.id));
      const blocks: string[] = [];
      let chars = 0;
      let segmentCount = 0;
      const head = (i: number) => `## ${ranges[i]!.fromSec}–${ranges[i]!.toSec}\n`;
      for (const [i, r] of wide.entries()) {
        const list = all.filter((s) => s.endSec > r.fromSec && s.startSec < r.toSec);
        const block = `${head(i)}${list.length ? renderRows(list) : '(no segments in this range)'}`;
        if (blocks.length && chars + block.length + 2 > maxChars) break;
        if (!blocks.length && block.length > maxChars) {
          // The first range alone is too long: its first segments that fit (at least one), and
          // where to read on with fromSec / toSec.
          let n = 1;
          while (
            n < list.length &&
            head(0).length + renderRows(list.slice(0, n + 1)).length <= maxChars
          )
            n++;
          const text = head(0) + renderRows(list.slice(0, n));
          return {
            text,
            segments: n,
            chars: text.length,
            nextFromSec: n < list.length ? list[n]!.startSec : null,
            ...counts,
            rangesRead: n < list.length ? 0 : 1,
          };
        }
        blocks.push(block);
        chars += block.length + (blocks.length > 1 ? 2 : 0);
        segmentCount += list.length;
      }
      const text = blocks.join('\n\n');
      return {
        text,
        segments: segmentCount,
        chars: text.length,
        nextFromSec: null,
        ...counts,
        rangesRead: blocks.length,
      };
    }
    const rows = await ctx.db
      .select(columns)
      .from(ts)
      .where(startWhere(sessionId, fromSec, toSec))
      // The same order as transcript.splitSegment's paragraph lookup.
      .orderBy(asc(ts.startSec), asc(ts.id));
    const render = (n: number) => renderRows(rows.slice(0, n));
    // The most segments whose text fits in maxChars (at least one), by binary search.
    let n = rows.length;
    let text = render(n);
    if (text.length > maxChars && n > 1) {
      let lo = 1;
      let hi = n - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (render(mid).length <= maxChars) lo = mid;
        else hi = mid - 1;
      }
      n = lo;
      // fromSec is inclusive: never stop between segments that start at the same time, or the
      // next page would repeat them. Step back before them (or past them, when they open the page).
      const at = rows[n]!.startSec;
      let m = n;
      while (m > 0 && rows[m - 1]!.startSec === at) m--;
      if (m === 0) while (n < rows.length && rows[n]!.startSec === at) n++;
      else n = m;
      text = render(n);
    }
    let afterToSec: { fromSec: number | null; segments: number } | undefined;
    if (toSec !== undefined) {
      const [rest] = await ctx.db
        .select({
          fromSec: sql<number | null>`min(${ts.startSec})::float8`,
          segments: sql<number>`count(*)::int`,
        })
        .from(ts)
        .where(and(eq(ts.sessionId, sessionId), gte(ts.startSec, toSec)));
      afterToSec = { fromSec: rest?.fromSec ?? null, segments: rest?.segments ?? 0 };
    }
    return {
      text,
      segments: n,
      chars: text.length,
      nextFromSec: n < rows.length ? rows[n]!.startSec : null,
      ...counts,
      ...(afterToSec ? { afterToSec } : {}),
    };
  },
});

type SegmentRow = typeof ts.$inferSelect;
type SessionRow = Awaited<ReturnType<typeof requireSession>>['session'];

function toTranscriptLine(r: SegmentRow): TranscriptLine {
  return {
    id: r.id,
    startSec: r.startSec,
    endSec: r.endSec,
    speaker: r.speaker,
    text: r.text,
    edited: r.edited,
  };
}

/** Word timings for a segment whose text was edited. */
function wordsForEditedText(row: SegmentRow, text: string): SegmentRow['words'] {
  // Keep real timings for unchanged words; only inserted or replaced words get interpolated ones.
  return alignWordTimings(row.words, text, row.startSec, row.endSec);
}

/** Old segments of at least this many words are guarded against losing most of them. */
const SHRINK_MIN_WORDS = 8;

/**
 * The new text of a segment edit: `text` as sent, or the segment's text with its one `find`
 * replaced. Fails when `find` does not occur exactly once, and — for agents, unless `force` — when
 * a whole `text` keeps under half of the old words (an agent sending only the sentence it fixed
 * would silently drop the rest of the segment).
 */
function editedText(
  ctx: Ctx,
  row: SegmentRow,
  edit: { text?: string; find?: string; replace?: string; force?: boolean },
  where: string,
): string | undefined {
  if (edit.find !== undefined) {
    const n = row.text.split(edit.find).length - 1;
    if (n !== 1)
      throw badRequest(
        `${where}: find ${n ? `occurs ${n} times` : 'was not found'} in the segment at @${row.startSec.toFixed(1)} (exact, case-sensitive; it must occur once — add surrounding words).`,
      );
    return row.text.replace(edit.find, () => edit.replace ?? '');
  }
  if (edit.text === undefined || edit.force || ctx.actor.via !== 'mcp') return edit.text;
  const old = row.text.split(/\s+/).map(normWord).filter(Boolean);
  if (old.length < SHRINK_MIN_WORDS) return edit.text;
  const left = new Map<string, number>();
  for (const w of edit.text.split(/\s+/).map(normWord).filter(Boolean))
    left.set(w, (left.get(w) ?? 0) + 1);
  let kept = 0;
  for (const w of old) {
    const n = left.get(w) ?? 0;
    if (n > 0) {
      kept++;
      left.set(w, n - 1);
    }
  }
  if (kept * 2 < old.length)
    throw badRequest(
      `${where}: the new text keeps ${kept} of the ${old.length} words of the segment at @${row.startSec.toFixed(1)} — text replaces the WHOLE segment. To fix part of it, send find/replace instead; to really replace it, pass force: true. Nothing was changed.`,
    );
  return edit.text;
}

/**
 * Apply one text/speaker correction to a loaded segment: update the row, record the change
 * (undoable per segment) and publish it. Shared by transcript.updateSegment and
 * transcript.updateSegments. The caller has already authorized write access to `session`.
 */
async function editSegment(
  ctx: Ctx,
  session: SessionRow,
  row: SegmentRow,
  edit: { text?: string; speaker?: string },
  /** false: the caller publishes one `invalidate` for its whole batch instead. */
  publish = true,
): Promise<SegmentRow> {
  const set: Partial<typeof ts.$inferInsert> = { updatedAt: new Date(), edited: true };
  if (edit.speaker !== undefined) set.speaker = edit.speaker;
  if (edit.text !== undefined && edit.text !== row.text) {
    set.text = edit.text;
    set.words = wordsForEditedText(row, edit.text);
  }
  const [after] = await ctx.db.update(ts).set(set).where(eq(ts.id, row.id)).returning();
  await ctx.record({
    entity: 'transcript_segment',
    entityId: row.id,
    kind: 'update',
    summary: `Edited transcript at ${secondsToClock(row.startSec)}`,
    showId: session.showId,
    sessionId: session.id,
    before: snapshot(row),
    after: snapshot(after),
  });
  if (publish) {
    const out = toTranscriptSegment(after!);
    ctx.publish(
      `session:${session.id}`,
      changeMessage('transcript_segment', 'upsert', out.id, out),
    );
  }
  return after!;
}

defineOp({
  name: 'transcript.updateSegment',
  description:
    'Correct the text or speaker of one transcript segment (segmentId from transcript.find or transcript.get, or an "@<seconds>" ref from transcript.text with sessionId). `text` replaces the segment\'s WHOLE text; to fix a word or phrase send `find` (exact, case-sensitive, must occur once in the segment) and `replace` instead. A `text` that keeps under half the words of a segment of 8+ words is refused (bad_request, nothing changed) unless you pass force: true. ' +
    'Unchanged words keep their recorded word timings; only inserted or replaced words get ' +
    'interpolated timings, so prefer small targeted edits over rewriting a whole segment. ' +
    'Returns the segment with word timings. To fix many lines, use transcript.updateSegments instead.',
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, { segmentId: ref, sessionId, speaker, ...edit }) {
    const [segmentId] = await resolveSegmentRefs(ctx, sessionId, [ref]);
    const [row] = await ctx.db.select().from(ts).where(eq(ts.id, segmentId!));
    if (!row || (sessionId && row.sessionId !== sessionId)) throw notFound('Transcript segment');
    const { session } = await requireSession(ctx, row.sessionId, 'write');
    const text = editedText(ctx, row, edit, 'segmentId');
    return toTranscriptSegment(await editSegment(ctx, session, row, { text, speaker }));
  },
});

/** A plain-text pattern as a regular expression matching it literally. */
const regexLiteral = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, (c) => `\\${c}`);

/**
 * The regular expression a find pattern stands for: plain text (`***=` makes the rest literal) or a
 * regex, and with wholeWord only where no letter, digit or _ touches either end (#426).
 */
function patternRegex(pattern: string, regex: boolean, wholeWord: boolean) {
  if (!wholeWord) return regex ? pattern : `***=${pattern}`;
  const body = regex ? `(?:${pattern})` : regexLiteral(pattern);
  return `(?<![[:alnum:]_])${body}(?![[:alnum:]_])`;
}

/** Regex syntax in a plain pattern: it would be searched literally and (almost) never match. */
const REGEX_SYNTAX = /\\[mMyYwWdDsSbB]|\(\?/;

/** The non-empty substrings of a segment's text that `re` (from patternRegex) matches, in order. */
function matchArray(re: string) {
  // Patterns like `x*` also match the empty string everywhere; those hits are dropped.
  return sql`array(select m from (select regexp_substr(${ts.text}, ${re}, 1, n, 'i') as m from generate_series(1, regexp_count(${ts.text}, ${re}, 1, 'i')) as n) as hits where m <> '')`;
}

function findCondition(pattern: string, regex: boolean, wholeWord: boolean) {
  if (!regex && !wholeWord)
    return ilike(ts.text, `%${pattern.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const re = patternRegex(pattern, regex, wholeWord);
  return sql`(${ts.text} ~* ${re} and cardinality(${matchArray(re)}) > 0)`;
}

function findMatches(pattern: string, regex: boolean, wholeWord = false) {
  return sql`to_jsonb(${matchArray(patternRegex(pattern, regex, wholeWord))})`;
}

/** A question mark followed by SUSPECT_QUESTION_WORDS more words in the same turn. */
const QUESTION_THEN_MORE = `\\?(\\s+\\S+){${SUSPECT_QUESTION_WORDS}}`;
/** The question sentences of such a turn (the split point is right after one of them). */
const QUESTION_SENTENCE = `[^.?!]*\\?(?=(\\s+\\S+){${SUSPECT_QUESTION_WORDS}})`;

/** transcript.find `suspect: true`: one condition per SUSPECT_TURN_REASONS entry, in order. */
function suspectConditions() {
  return [
    sql`(${ts.text} ~ ${QUESTION_THEN_MORE})`,
    sql`(${ts.endSec} - ${ts.startSec} > ${SUSPECT_LONG_SEC})`,
  ];
}

/** Segments within `context` positions (session time order) of the given ones, excluding them. */
async function findContext(ctx: Ctx, sessionId: string, ids: string[], context: number) {
  if (context === 0 || ids.length === 0) return [];
  const near = await ctx.db.execute<{ id: string }>(sql`
    with o as (
      select ${ts.id} as id, row_number() over (order by ${ts.startSec}, ${ts.id}) as rn
      from ${ts} where ${ts.sessionId} = ${sessionId}
    )
    select distinct o.id from o join o hit
      on hit.id in (${sql.join(
        ids.map((i) => sql`${i}`),
        sql`, `,
      )}) and abs(o.rn - hit.rn) <= ${context}`);
  const hit = new Set(ids);
  const want = near.map((r) => r.id).filter((i) => !hit.has(i));
  if (want.length === 0) return [];
  return ctx.db.select().from(ts).where(inArray(ts.id, want));
}

defineOp({
  name: 'transcript.find',
  description:
    'Find transcript segments (speaker turns) in one session (sessionId) — or across a show (showId) or team (teamId), see below — whose text matches `pattern`, or any of `patterns` (up to 20, OR-ed; pass exactly one of the two, or `suspect: true` below), case-insensitive. `speakers` (exact labels, e.g. ["Speaker 3", "Producer"]) keeps only those speakers\' turns; alone (no pattern) it lists every turn of them — e.g. to find the generic labels left after a cleanup. By default patterns are plain text matched as SUBSTRINGS, so a name also matches inside words ("Bert" in "liberty", "AI" in every "said") — pass `wholeWord: true` for names and short words: a match then needs no letter, digit or _ right before or after it ("Bert\'s" still matches). Set `regex: true` to use PostgreSQL regular expressions (POSIX style, e.g. `x ?2`; wholeWord works with it too). A plain pattern containing regex syntax (\\m, \\M, \\y, \\w, (?) is refused with bad_request, since it would be searched literally. Optional fromSec/toSec (seconds from session start) narrow the search to segments that START in [fromSec, toSec), the same rule as transcript.text, so consecutive windows never return a line twice. Regex searches time out after 2 seconds (bad_request). ' +
    'Returns `{ total, lines }`: `total` is the number of matching lines in the range before `limit` is applied; `lines` holds `{ id, startSec, endSec, speaker, text, edited, matches, patternIndexes }` per matching line in time order, without word timings: `matches` lists the distinct matched substrings as written in the text, `patternIndexes` the 0-based indexes into `patterns` that matched (always `[0]` with `pattern`). At most `limit` matching lines (default 500); if total > lines returned, page with fromSec = the startSec of the last line returned (that line comes back again). ' +
    'Optional `context` (0-3, default 0) also returns up to that many neighbouring lines before and after each match (from the whole session, ignoring fromSec/toSec), flagged `context: true` and without matches or patternIndexes; use it when an error may span two segments. Pass the ids to transcript.updateSegments to fix them. ' +
    'Many sessions at once: showId (from shows_list) or teamId (every show of the team you can read) instead of sessionId returns `{ total, sessions: [{ sessionId, title, show, total, lines }], sessionsTotal, returned }` — the sessions with a match, most matches first (at most 100), each with its matching lines (as above) in time order, up to `limit` lines in all (default 50, at most 200; `returned` = lines given, total = all matches: read the rest per session with sessionId). context and idsOnly need sessionId (bad_request otherwise). A search over a show or team times out after 2 seconds (bad_request) — narrow it then. ' +
    'Cheaper modes (context is ignored): `countOnly: true` returns only `{ total, counts }`, where counts[i] is the number of lines matching patterns[i] (use it to size a pattern before fetching lines) — plus, with `speakers`, `bySpeaker`: matching lines per speaker label given; and over a show or team it adds `sessions`: [{ sessionId, title, show, total, counts }] for each session with a match, most first (at most 100; sessionsTotal = how many sessions matched) — e.g. every spelling of a name across a team in one call (patterns: ["Kreischer", "Krisher"]); `idsOnly: true` returns `{ total, lines }` with only `{ id, startSec, speaker }` per line, up to `limit` (use it to collect ids to edit, e.g. regex `.` over a time range to relabel every line in it). For every line of a speaker, pass `speakers` alone (with idsOnly or countOnly as needed), not a regex like `.` with speakers: a pattern is checked against every line and can time out. ' +
    `\`suspect: true\` (instead of pattern/patterns; not with regex) lists turns that may hold two speakers, for checking speaker labels after diarization: each line has \`reasons\` — "question" (a question followed by ${SUSPECT_QUESTION_WORDS}+ more words in the same turn, often the interviewer's question and the guest's answer under one label; \`matches\` holds those question sentences) and/or "long" (longer than ${SUSPECT_LONG_SEC} s). Heuristic: many hits are one speaker asking a rhetorical question, so read each and fix real ones with transcript.splitSegment (atText = first words after the question, speaker = the other speaker); countOnly gives counts [question, long]. Combine with fromSec/toSec, limit and context as above.`,
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(ctx, input) {
    const {
      sessionId,
      showId,
      teamId,
      regex,
      wholeWord,
      fromSec,
      toSec,
      context,
      countOnly,
      idsOnly,
      suspect,
      speakers,
    } = input;
    const bySpeakerOnly = !suspect && input.pattern === undefined && !input.patterns;
    const patterns = suspect || bySpeakerOnly ? [] : (input.patterns ?? [input.pattern ?? '']);
    const limit = input.limit ?? (sessionId ? 500 : FIND_ACROSS_LIMIT_DEFAULT);
    if (!regex) {
      const odd = patterns.find((p) => REGEX_SYNTAX.test(p));
      if (odd !== undefined)
        throw badRequest(
          `Pattern "${odd}" contains regular-expression syntax (\\m, \\M, \\y, \\w, (?) but regex is false, so it would be searched as literal text. Pass regex: true — or, for whole words, plain text with wholeWord: true.`,
        );
    }
    // The sessions searched: one, or (countOnly) every session of a show or of a team's readable shows.
    let scope: SQL;
    if (sessionId) {
      await requireSession(ctx, sessionId, 'read');
      scope = eq(ts.sessionId, sessionId);
    } else if (showId) {
      await requireShow(ctx, showId, 'read');
      scope = inArray(
        ts.sessionId,
        ctx.db.select({ id: sessions.id }).from(sessions).where(eq(sessions.showId, showId)),
      );
    } else {
      await requireTeamRole(ctx, teamId!, 'member');
      scope = inArray(
        ts.sessionId,
        ctx.db
          .select({ id: sessions.id })
          .from(sessions)
          .innerJoin(shows, eq(shows.id, sessions.showId))
          .where(and(eq(shows.teamId, teamId!), readableShowCondition(ctx, shows.id))),
      );
    }
    try {
      // Bound regex cost: this op's transaction is read-only, so a local timeout is safe.
      // A count over a whole show or team is bounded the same way.
      if (regex || wholeWord || suspect || !sessionId)
        await ctx.db.execute(sql`set local statement_timeout = '2s'`);
      const conditions = suspect
        ? suspectConditions()
        : bySpeakerOnly
          ? [sql`true`]
          : patterns.map((p) => findCondition(p, regex, wholeWord));
      const where = and(
        scope,
        fromSec !== undefined ? gte(ts.startSec, fromSec) : undefined,
        toSec !== undefined ? lt(ts.startSec, toSec) : undefined,
        speakers ? inArray(ts.speaker, speakers) : undefined,
        or(...conditions),
      );
      const countsOf = sql<number[]>`jsonb_build_array(${sql.join(
        conditions.map((cond) => sql`count(*) filter (where ${cond})`),
        sql`, `,
      )})`;
      const countAll = async () => {
        const [c] = await ctx.db
          .select({ total: sql<number>`count(*)::int`, counts: countsOf })
          .from(ts)
          .where(where);
        return { total: c?.total ?? 0, counts: c?.counts ?? patterns.map(() => 0) };
      };
      if (countOnly) {
        const all = await countAll();
        let bySpeaker: Record<string, number> | undefined;
        if (speakers) {
          bySpeaker = Object.fromEntries(speakers.map((sp) => [sp, 0]));
          for (const r of await ctx.db
            .select({ speaker: ts.speaker, n: sql<number>`count(*)::int` })
            .from(ts)
            .where(where)
            .groupBy(ts.speaker))
            bySpeaker[r.speaker] = r.n;
        }
        if (sessionId) return { ...all, ...(bySpeaker ? { bySpeaker } : {}) };
        const perSession = await ctx.db
          .select({
            sessionId: ts.sessionId,
            title: sessions.title,
            show: shows.name,
            total: sql<number>`count(*)::int`,
            counts: countsOf,
          })
          .from(ts)
          .innerJoin(sessions, eq(sessions.id, ts.sessionId))
          .innerJoin(shows, eq(shows.id, sessions.showId))
          .where(where)
          .groupBy(ts.sessionId, sessions.title, shows.name)
          .orderBy(sql`count(*) desc`, asc(sessions.title));
        return {
          ...all,
          ...(bySpeaker ? { bySpeaker } : {}),
          sessions: perSession.slice(0, FIND_SESSIONS_MAX),
          sessionsTotal: perSession.length,
        };
      }
      if (!sessionId) {
        // Lines over a show or team (#426), grouped by session, most matches first.
        const perSession = await ctx.db
          .select({
            sessionId: ts.sessionId,
            title: sessions.title,
            show: shows.name,
            total: sql<number>`count(*)::int`,
          })
          .from(ts)
          .innerJoin(sessions, eq(sessions.id, ts.sessionId))
          .innerJoin(shows, eq(shows.id, sessions.showId))
          .where(where)
          .groupBy(ts.sessionId, sessions.title, shows.name)
          .orderBy(sql`count(*) desc`, asc(sessions.title));
        const listed = perSession.slice(0, FIND_SESSIONS_MAX);
        const order = listed.map((r) => r.sessionId);
        const rows = order.length
          ? await ctx.db
              .select({
                row: ts,
                hits: sql<string[][]>`jsonb_build_array(${sql.join(
                  suspect
                    ? [findMatches(QUESTION_SENTENCE, true)]
                    : patterns.map((p) => findMatches(p, regex, wholeWord)),
                  sql`, `,
                )})`,
              })
              .from(ts)
              .where(and(where, inArray(ts.sessionId, order)))
              .orderBy(
                sql`array_position(array[${sql.join(
                  order.map((i) => sql`${i}`),
                  sql`, `,
                )}]::text[], ${ts.sessionId})`,
                asc(ts.startSec),
                asc(ts.id),
              )
              .limit(limit)
          : [];
        const linesOf = new Map<string, TranscriptFindLine[]>();
        for (const { row, hits } of rows) {
          const line: TranscriptFindLine = {
            ...toTranscriptLine(row),
            matches: [...new Set(hits.flat().map((m) => (suspect ? m.trim() : m)))],
            ...(suspect ? {} : { patternIndexes: hits.flatMap((h, i) => (h.length ? [i] : [])) }),
          };
          linesOf.set(row.sessionId, [...(linesOf.get(row.sessionId) ?? []), line]);
        }
        return {
          total: perSession.reduce((n, r) => n + r.total, 0),
          sessions: listed.map((r) => ({ ...r, lines: linesOf.get(r.sessionId) ?? [] })),
          sessionsTotal: perSession.length,
          returned: rows.length,
        };
      }
      if (idsOnly) {
        const lines = await ctx.db
          .select({ id: ts.id, startSec: ts.startSec, speaker: ts.speaker })
          .from(ts)
          .where(where)
          .orderBy(asc(ts.startSec), asc(ts.id))
          .limit(limit);
        const total = lines.length < limit ? lines.length : (await countAll()).total;
        return { total, lines };
      }
      const rows = await ctx.db
        .select({
          row: ts,
          hits: sql<string[][]>`jsonb_build_array(${sql.join(
            suspect
              ? [findMatches(QUESTION_SENTENCE, true)]
              : patterns.map((p) => findMatches(p, regex, wholeWord)),
            sql`, `,
          )})`,
          flags: suspect
            ? sql<boolean[]>`jsonb_build_array(${sql.join(conditions, sql`, `)})`
            : sql<null>`null`,
        })
        .from(ts)
        .where(where)
        .orderBy(asc(ts.startSec), asc(ts.id))
        .limit(limit);
      const lines: TranscriptFindLine[] = rows.map(({ row, hits, flags }) =>
        suspect
          ? {
              ...toTranscriptLine(row),
              matches: [...new Set(hits.flat().map((m) => m.trim()))],
              reasons: SUSPECT_TURN_REASONS.filter((_, i) => flags?.[i]),
            }
          : {
              ...toTranscriptLine(row),
              matches: [...new Set(hits.flat())],
              patternIndexes: hits.flatMap((h, i) => (h.length > 0 ? [i] : [])),
            },
      );
      const total = rows.length < limit ? rows.length : (await countAll()).total;
      const around = await findContext(
        ctx,
        sessionId,
        lines.map((l) => l.id),
        context,
      );
      if (around.length === 0) return { total, lines };
      return {
        total,
        lines: [
          ...lines,
          ...around.map((r): TranscriptFindLine => ({ ...toTranscriptLine(r), context: true })),
        ].sort((a, b) => a.startSec - b.startSec || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      };
    } catch (e) {
      const err = e as { code?: string; cause?: { code?: string; message?: string } };
      const code = err.code ?? err.cause?.code;
      // 2201B invalid_regular_expression
      if (code === '2201B') {
        throw badRequest(
          `Invalid regular expression: ${err.cause?.message ?? patterns.join(' | ')}`,
        );
      }
      // 57014 query_canceled (statement_timeout)
      if (code === '57014') {
        throw badRequest(
          'Pattern too slow: simplify the regular expression or narrow fromSec/toSec. (For every line of a speaker, pass speakers alone, without a pattern.)',
        );
      }
      throw e;
    }
  },
});

defineOp({
  name: 'transcript.updateSegments',
  description:
    'Correct the text and/or speaker of up to 500 transcript segments of one session in a single call: `updates: [{ segmentId, text?, find?, replace?, speaker?, force? }]` — `text` replaces the segment\'s WHOLE text (send all of it, not just the sentence you fixed); `find` + `replace` instead change one exact, case-sensitive substring that must occur once in that segment (safer for a word or name). A `text` that keeps under half the words of a segment of 8+ words is refused unless that update has force: true (bad_request naming it; nothing changes). segmentId from transcript.find or transcript.get, or an "@<seconds>" ref — a segment start as transcript.text prints it, e.g. "@183.4" (see transcript_text). All edits apply in one transaction: if any segmentId or ref is unknown or belongs to another session, nothing changes. Each changed segment is its own entry in the change log (undoable one by one); all entries of one call share a groupId, so changes_revertGroup undoes the whole call at once (the Agents tab shows it as one row with "Undo all"). Entries that change nothing are skipped. Unchanged words keep their recorded word timings; only inserted or replaced words get interpolated ones. Returns `{ updated, segments }` with `{ id, startSec, endSec, speaker, text, edited }` lines (no word timings), in the order given. Agents get only `{ updated, ids }` (the segment ids actually changed, in the order given) by default (compact); pass `compact: false` for the updated segments.',
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, { sessionId, updates, compact }) {
    const { session } = await requireSession(ctx, sessionId, 'write');
    const ids = await resolveSegmentRefs(
      ctx,
      sessionId,
      updates.map((u) => u.segmentId),
    );
    if (new Set(ids).size !== ids.length) throw badRequest('Each segment may appear only once.');
    const rows = await ctx.db
      .select()
      .from(ts)
      .where(and(eq(ts.sessionId, sessionId), inArray(ts.id, ids)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const missing = ids.filter((i) => !byId.has(i));
    if (missing.length) throw notFound(`Transcript segment ${missing.slice(0, 5).join(', ')}`);

    const changed: string[] = [];
    const segments: TranscriptLine[] = [];
    // Check every edit before writing any.
    const texts = updates.map((u, i) => editedText(ctx, byId.get(ids[i]!)!, u, `updates[${i}]`));
    for (const [i, u] of updates.entries()) {
      const row = byId.get(ids[i]!)!;
      const text = texts[i];
      const changes =
        (text !== undefined && text !== row.text) ||
        (u.speaker !== undefined && u.speaker !== row.speaker);
      if (!changes) {
        segments.push(toTranscriptLine(row));
        continue;
      }
      segments.push(
        toTranscriptLine(await editSegment(ctx, session, row, { text, speaker: u.speaker })),
      );
      changed.push(row.id);
    }
    if (compact) return { updated: changed.length, ids: changed };
    return { updated: changed.length, segments };
  },
});

defineOp({
  name: 'transcript.renameSpeaker',
  description:
    'Rename a speaker label in a session transcript (e.g. "Speaker 1" → "Dana"): every segment labelled `from` gets the label `to`. ' +
    'Optional fromSec/toSec (seconds from session start, as in transcript_text `@seconds`) limit it to segments that START in [fromSec, toSec) — read as the stamps transcript_text prints, so fromSec 7.8 includes a segment starting at 7.76 (printed @7.8), toSec 47 excludes one at 46.96 (printed @47.0), and a range from one printed stamp to the next takes exactly that segment — e.g. `{ fromSec: 0, toSec: 47, to: "Promo" }` for an intro. With a range, `from` may be omitted to relabel every segment in it whatever its speaker; without a range `from` is required and the whole session is renamed. ' +
    'A segment that starts inside the range but runs past it is renamed whole: split it first with transcript.splitSegment (atSec or atText). ' +
    'Undo: each renamed segment is its own change-log entry (op transcript.renameSpeaker) and all entries of one call share a groupId: changes_revertGroup(groupId) undoes the whole rename in one call (groupId from changes_list, e.g. with grouped: true; the Agents tab offers "Undo all"). Do not rename back instead: that also relabels segments that already had the new label before. Prefer a narrow fromSec/toSec when only part of the session is wrong. ' +
    'When diarization merged voices, relabel many stretches in one call with `ranges: [{ fromSec, toSec, to, from? }]` (up to 200, applied in order, so where ranges overlap the later one wins; instead of the top-level from/to/fromSec/toSec): e.g. `[{ fromSec: 0, toSec: 1004, to: "Chris" }, { fromSec: 1004, toSec: 1430, to: "Yannis" }]`. All renames of one call share a groupId. ' +
    '`dryRun: true` changes nothing and returns what the call would do: `{ dryRun: true, updated, perRange?, segments }`, segments = [{ id, startSec, speaker (now), to (the label it would end with), text (first 80 characters) }] for the first 200 segments it would rename, in transcript order — check a wide range rename with it first. ' +
    'Returns `{ updated }`, the number of distinct segments renamed, plus `perRange` (renamed per range, in order; a segment two ranges rename counts in both, and a range whose segments an earlier range already gave that label shows 0) with ranges.',
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, input) {
    const { sessionId, from, to, dryRun } = input;
    const { session } = await requireSession(ctx, sessionId, 'write');
    const { fromSec, toSec, ranges } = input;
    if (dryRun)
      return renamePreview(
        ctx,
        sessionId,
        ranges ?? [{ from, to: to!, fromSec, toSec }],
        Boolean(ranges),
      );
    if (!ranges)
      return {
        updated: (await renameSpeaker(ctx, session, { from, to: to!, fromSec, toSec })).length,
      };
    const perRange: number[] = [];
    const renamed = new Set<string>();
    for (const r of ranges) {
      const ids = await renameSpeaker(ctx, session, r);
      perRange.push(ids.length);
      for (const id of ids) renamed.add(id);
    }
    return { updated: renamed.size, perRange };
  },
});

/** Most sessions a show- or team-wide transcript.find count lists. */
const FIND_SESSIONS_MAX = 100;
/** transcript.find lines over a show or team when no limit is given. */
const FIND_ACROSS_LIMIT_DEFAULT = 50;

/** Half the 0.1 s step of the @seconds stamps transcript.text prints. */
const STAMP_ROUNDING_SEC = 0.05;

/**
 * Whether a segment starting at `startSec` is in [fromSec, toSec), reading its start as the stamp
 * transcript.text prints for it (#430): `@7.8` for a start of 7.76, so fromSec 7.8 takes it and
 * toSec 7.8 leaves it out. The stamp is taken as printed (toFixed), not by arithmetic on the
 * bounds: 2360.85 prints as @2360.8 and belongs to 2360.8–2360.9.
 */
function inStampRange(startSec: number, fromSec?: number, toSec?: number): boolean {
  const stamp = Number(startSec.toFixed(1));
  return (fromSec === undefined || stamp >= fromSec) && (toSec === undefined || stamp < toSec);
}

/** Most segments a renameSpeaker dry run lists. */
const RENAME_PREVIEW_MAX = 200;

/** What renameSpeaker would do for these renames, applied in order, without changing anything. */
async function renamePreview(
  ctx: Ctx,
  sessionId: string,
  renames: { from?: string; to: string; fromSec?: number; toSec?: number }[],
  several: boolean,
) {
  const rows = await ctx.db
    .select({ id: ts.id, startSec: ts.startSec, speaker: ts.speaker, text: ts.text })
    .from(ts)
    .where(eq(ts.sessionId, sessionId))
    .orderBy(asc(ts.startSec), asc(ts.id));
  const label = new Map(rows.map((r) => [r.id, r.speaker]));
  const touched = new Set<string>();
  const perRange: number[] = [];
  for (const r of renames) {
    let n = 0;
    for (const s of rows) {
      const now = label.get(s.id)!;
      if (r.from !== undefined && now !== r.from) continue;
      if (!inStampRange(s.startSec, r.fromSec, r.toSec)) continue;
      if (now === r.to) continue;
      label.set(s.id, r.to);
      touched.add(s.id);
      n++;
    }
    perRange.push(n);
  }
  const segments = rows
    .filter((s) => touched.has(s.id) && label.get(s.id) !== s.speaker)
    .slice(0, RENAME_PREVIEW_MAX)
    .map((s) => ({
      id: s.id,
      startSec: s.startSec,
      speaker: s.speaker,
      to: label.get(s.id)!,
      text: s.text.length > 80 ? `${s.text.slice(0, 79)}…` : s.text,
    }));
  return {
    dryRun: true as const,
    updated: touched.size,
    ...(several ? { perRange } : {}),
    segments,
  };
}

/** Relabel the segments of `session` matching `from` and starting in [fromSec, toSec) as `to`. */
async function renameSpeaker(
  ctx: Ctx,
  session: SessionRow,
  { from, to, fromSec, toSec }: { from?: string; to: string; fromSec?: number; toSec?: number },
): Promise<string[]> {
  const sessionId = session.id;
  // A little wider in SQL, then exactly as stamps are printed.
  const where = and(
    eq(ts.sessionId, sessionId),
    from !== undefined ? eq(ts.speaker, from) : undefined,
    fromSec !== undefined ? gte(ts.startSec, fromSec - 2 * STAMP_ROUNDING_SEC) : undefined,
    toSec !== undefined ? lt(ts.startSec, toSec + 2 * STAMP_ROUNDING_SEC) : undefined,
    sql`${ts.speaker} <> ${to}`,
  );
  const before = (await ctx.db.select().from(ts).where(where).orderBy(asc(ts.startSec))).filter(
    (r) => inStampRange(r.startSec, fromSec, toSec),
  );
  if (before.length === 0) return [];
  const rows = await ctx.db
    .update(ts)
    .set({ speaker: to, updatedAt: new Date() })
    .where(
      inArray(
        ts.id,
        before.map((r) => r.id),
      ),
    )
    .returning();
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of before) {
    await ctx.record({
      entity: 'transcript_segment',
      entityId: r.id,
      kind: 'update',
      summary: `Renamed speaker "${r.speaker}" to "${to}" at ${secondsToClock(r.startSec)}`,
      showId: session.showId,
      sessionId,
      before: snapshot(r),
      after: snapshot(byId.get(r.id)),
    });
  }
  ctx.publish(`session:${sessionId}`, { type: 'invalidate', entity: 'transcript_segment' });
  return rows.map((r) => r.id);
}

// ── Segment structure: merge and split ───────────────────────────────────────
// Each row change is its own change-log entry (update / create / delete of a
// transcript_segment). They touch different rows, so undoing all entries of one merge or split,
// in any order, restores the original segments exactly (same ids, text, words and timestamps).

/** Word timings for a segment, spreading its text evenly when it has none recorded. */
function timedWords(row: SegmentRow): SegmentRow['words'] {
  return row.words.length ? row.words : alignWordTimings([], row.text, row.startSec, row.endSec);
}

const wordsText = (words: SegmentRow['words']) => words.map((w) => w.w).join(' ');

/** Lower-case a word and drop punctuation, so "Okay." matches "okay". */
const normWord = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * atText and atSec look in the segment named and in the rest of its paragraph as
 * transcript.text's compact format prints it: up to this many following segments by the same
 * speaker, with no other speaker between.
 */
const SPLIT_LOOKAHEAD = 50;

/** `row` and the segments after it, in transcript order, until the speaker changes. */
async function paragraphFrom(ctx: Ctx, row: SegmentRow): Promise<SegmentRow[]> {
  const next = await ctx.db
    .select()
    .from(ts)
    .where(
      and(
        eq(ts.sessionId, row.sessionId),
        or(gt(ts.startSec, row.startSec), and(eq(ts.startSec, row.startSec), gt(ts.id, row.id))),
      ),
    )
    .orderBy(asc(ts.startSec), asc(ts.id))
    .limit(SPLIT_LOOKAHEAD);
  const run = [row];
  for (const r of next) {
    if (r.speaker !== row.speaker) break;
    run.push(r);
  }
  return run;
}

/** Segments after the paragraph that a refused atText is looked for in, to say where it is. */
const SPLIT_HINT_SEGMENTS = 5;

/** The few segments right after `rows` (past the speaker change), in transcript order. */
async function segmentsAfter(ctx: Ctx, rows: SegmentRow[]): Promise<SegmentRow[]> {
  const last = rows[rows.length - 1]!;
  return ctx.db
    .select()
    .from(ts)
    .where(
      and(
        eq(ts.sessionId, last.sessionId),
        or(gt(ts.startSec, last.startSec), and(eq(ts.startSec, last.startSec), gt(ts.id, last.id))),
      ),
    )
    .orderBy(asc(ts.startSec), asc(ts.id))
    .limit(SPLIT_HINT_SEGMENTS);
}

const at1 = (sec: number) => `@${sec.toFixed(1)}`;

/** Where the words of segment `row` say so: "in this segment" or "in this segment and the N after it". */
const lookedIn = (rows: SegmentRow[]) =>
  rows.length > 1
    ? `this segment or the ${rows.length - 1} after it by the same speaker`
    : 'this segment';

/** A split point that is already a segment start: say so, and how to change its speaker. */
function alreadyBoundary(what: string, row: SegmentRow) {
  return badRequest(
    `${what} is where segment ${at1(row.startSec)} (${row.id}) starts: it already is a segment boundary, so there is nothing to split. To change who speaks from there, use transcript_updateSegment { segmentId: "${at1(row.startSec)}", sessionId, speaker }.`,
  );
}

/**
 * The segment of `rows` (the named one, then its paragraph) holding `phrase`, and the word index
 * to split before: the one match in the named segment, else the one match in the paragraph.
 */
function splitAtText(
  rows: SegmentRow[],
  phrase: string,
  after: SegmentRow[] = [],
): { row: SegmentRow; at: number } {
  const want = phrase.split(/\s+/).map(normWord).filter(Boolean);
  if (want.length === 0) throw badRequest('atText has no words to look for.');
  const matches = (row: SegmentRow) => {
    const have = timedWords(row).map((w) => normWord(w.w));
    const found: { row: SegmentRow; at: number }[] = [];
    for (let i = 0; i + want.length <= have.length; i++)
      if (want.every((t, k) => have[i + k] === t)) found.push({ row, at: i });
    return found;
  };
  const own = matches(rows[0]!);
  const hits = own.length > 0 ? own : rows.slice(1).flatMap(matches);
  if (hits.length === 0) {
    // The phrase often starts in the next speaker's turn, which a split never reaches: say where.
    const [next] = after.flatMap(matches);
    throw badRequest(
      next
        ? `atText "${phrase}" is not in ${lookedIn(rows)}: it is in the next turn, segment ${at1(next.row.startSec)} (${next.row.id}, speaker "${next.row.speaker}")${next.at === 0 ? ', which starts with it — that already is a segment boundary: to change who speaks from there, use transcript_updateSegment on that segment' : '; name that segment to split there'}.`
        : `atText "${phrase}" is not in ${lookedIn(rows)} (matched word by word, ignoring case and punctuation; a split never looks past a speaker change); copy the words from transcript_text, or use atSec.`,
    );
  }
  if (hits.length > 1)
    throw badRequest(
      `atText "${phrase}" occurs ${hits.length} times in ${own.length > 0 ? 'this segment' : lookedIn(rows)}; give more words or use atSec.`,
    );
  const hit = hits[0]!;
  if (hit.at === 0)
    throw hit.row === rows[0]
      ? badRequest(
          `atText "${phrase}" starts the segment; there is nothing to split off before it.`,
        )
      : alreadyBoundary(`atText "${phrase}"`, hit.row);
  return hit;
}

/**
 * The segment of `rows` holding `atSec`, and the index of its first word starting at or after
 * it; it must leave words on both sides.
 */
function splitAtSec(rows: SegmentRow[], atSec: number): { row: SegmentRow; at: number } {
  // A time read from a `[@…]` stamp is that segment's start (one decimal).
  const starting = rows.find((r) => Math.abs(r.startSec - atSec) < 0.06);
  if (starting) throw alreadyBoundary(`atSec ${atSec}`, starting);
  const k = Math.max(
    0,
    rows.findLastIndex((r) => r.startSec < atSec),
  );
  const row = rows[k]!;
  const words = timedWords(row);
  const i = words.findIndex((w) => w.s >= atSec);
  const last = words.at(-1);
  if (i === -1 && last && atSec > row.startSec)
    throw badRequest(
      `atSec ${atSec} is after the last word of segment ${at1(row.startSec)} (it starts at ${last.s}s)${rows[k + 1] ? ` and before segment ${at1(rows[k + 1]!.startSec)} starts` : ''}, so there is no word to split before there. Pick a time inside a segment, at or before its last word's start.`,
    );
  if (i < 1)
    throw badRequest(
      `atSec ${atSec} must fall after the first word (${words[0]?.s ?? '?'}s) and at or before the last word's start (${words.at(-1)?.s ?? '?'}s) of ${rows.length > 1 ? `segment ${at1(row.startSec)}, the one of ${lookedIn(rows)} it falls in` : 'this segment'}.`,
    );
  return { row, at: i };
}

defineOp({
  name: 'transcript.mergeSegments',
  description:
    'Merge 2 to 50 transcript segments (ids from transcript.find or transcript.get, or "@<seconds>" refs from transcript.text with sessionId) into one, e.g. to rejoin a phrase split mid-sentence or two overlapping segments that read in the wrong order. The segments must belong to the same session and audio recording and be adjacent in time order (no other segment starts between them) or overlap. The merged segment keeps the id of the earliest-starting segment and spans the earliest start to the latest end (seconds from session start); its words are all words sorted by start time and its text is rebuilt from those words, so make text fixes after merging. Because words are interleaved by start time, merging overlapping segments from different speakers mixes their words into one line: do not merge overlaps from different speakers. Speaker comes from the earliest segment unless `speaker` is given. The other segments are deleted. Change log: one entry per row (an update for the kept segment and a delete per removed segment), not one entry for the merge; to undo the merge, revert all of them together (Agents tab or changes.revert, any order) to restore the originals exactly. Reverting only some leaves duplicate or missing lines. Returns the merged segment with word timings.',
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, { segmentIds: refs, sessionId: givenSession, speaker }) {
    const segmentIds = await resolveSegmentRefs(ctx, givenSession, refs);
    if (new Set(segmentIds).size !== segmentIds.length)
      throw badRequest('Each segment may appear only once.');
    const rows = await ctx.db.select().from(ts).where(inArray(ts.id, segmentIds));
    const sessionId = rows[0]?.sessionId;
    if (
      rows.length !== segmentIds.length ||
      !sessionId ||
      (givenSession && sessionId !== givenSession) ||
      rows.some((r) => r.sessionId !== sessionId)
    )
      throw notFound('Transcript segment');
    const { session } = await requireSession(ctx, sessionId, 'write');
    if (new Set(rows.map((r) => r.audioSegmentId ?? '')).size > 1)
      throw badRequest('Segments come from different audio recordings and cannot be merged.');

    const sorted = [...rows].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
    const first = sorted[0]!;
    // Adjacent or overlapping: no unselected segment may start inside a gap between them.
    let reach = first.endSec;
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const next = sorted[i]!;
      if (next.startSec > reach) {
        const [between] = await ctx.db
          .select({ id: ts.id })
          .from(ts)
          .where(
            and(
              eq(ts.sessionId, sessionId),
              gt(ts.startSec, prev.startSec),
              lt(ts.startSec, next.startSec),
              notInArray(ts.id, segmentIds),
            ),
          )
          .limit(1);
        if (between)
          throw badRequest(
            `Segments are not adjacent: segment ${between.id} lies between ${secondsToClock(prev.startSec)} and ${secondsToClock(next.startSec)}.`,
          );
      }
      reach = Math.max(reach, next.endSec);
    }

    const words = sorted.flatMap(timedWords).sort((a, b) => a.s - b.s);
    const [after] = await ctx.db
      .update(ts)
      .set({
        startSec: first.startSec,
        endSec: Math.max(...sorted.map((r) => r.endSec)),
        speaker: speaker ?? first.speaker,
        text: wordsText(words),
        words,
        edited: true,
        updatedAt: new Date(),
      })
      .where(eq(ts.id, first.id))
      .returning();
    const summary = `Merged ${sorted.length} transcript segments at ${secondsToClock(first.startSec)}`;
    await ctx.record({
      entity: 'transcript_segment',
      entityId: first.id,
      kind: 'update',
      summary,
      showId: session.showId,
      sessionId,
      before: snapshot(first),
      after: snapshot(after),
    });
    const removed = sorted.slice(1);
    await ctx.db.delete(ts).where(
      inArray(
        ts.id,
        removed.map((r) => r.id),
      ),
    );
    for (const r of removed) {
      await ctx.record({
        entity: 'transcript_segment',
        entityId: r.id,
        kind: 'delete',
        summary: `${summary} (removed the one at ${secondsToClock(r.startSec)})`,
        showId: session.showId,
        sessionId,
        before: snapshot(r),
        after: null,
      });
    }
    ctx.publish(`session:${sessionId}`, { type: 'invalidate', entity: 'transcript_segment' });
    return toTranscriptSegment(after!);
  },
});

defineOp({
  name: 'transcript.splitSegment',
  description:
    "Split one transcript segment (segmentId from transcript.find or transcript.get, or an \"@<seconds>\" ref from transcript.text with sessionId) in two. Say where with exactly one of: `atText`, a phrase to split before (e.g. the first words of the second speaker's reply; matched word by word ignoring case and punctuation); `atSec`, seconds from session start (split before the first word starting at or after it); or `atWord`, a 0-based index into the segment's `words` from transcript.get, at least 1 and less than the word count. atText and atSec look in the segment named and in the rest of its compact paragraph — the next segments by the same speaker (up to 50), as transcript_text format \"compact\" joins them — so the paragraph's `@` ref is enough, and the segment holding the phrase or time is the one split. They never look past a speaker change: a phrase that starts in the next speaker's turn is refused, naming the segment that holds it (name that segment instead, or, when the phrase starts it, set its speaker with transcript_updateSegment). The phrase must occur exactly once there and not where a segment already starts; an atSec equal to a segment's start (a `[@…]` stamp) is refused too, as that already is a boundary: to change who speaks from there, set that segment's speaker with transcript_updateSegment. The segment split keeps its id and the words before the split; a new segment gets the rest. The split time is the first moved word's start (seconds from session start). Both texts are rebuilt from their words. The new segment keeps the speaker unless `speaker` is given (use it when the speaker changes mid-segment). Change log: one entry per row (an update for the original and a create for the new segment), not one entry for the split; to undo the split, revert both together (any order) to restore the original exactly. Reverting only one leaves duplicate or missing words. Agents get `{ segments: [{ id, startSec, endSec, speaker, text }] }` by default (compact): both segments in time order; pass `compact: false` for full segments with word timings.",
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(
    ctx,
    { segmentId: ref, sessionId, atWord: givenWord, atText, atSec, speaker, compact },
  ) {
    const [segmentId] = await resolveSegmentRefs(ctx, sessionId, [ref]);
    const [named] = await ctx.db.select().from(ts).where(eq(ts.id, segmentId!));
    if (!named || (sessionId && named.sessionId !== sessionId))
      throw notFound('Transcript segment');
    const { session } = await requireSession(ctx, named.sessionId, 'write');
    const { row, at: atWord } =
      atText !== undefined
        ? await (async () => {
            const rows = await paragraphFrom(ctx, named);
            return splitAtText(rows, atText, await segmentsAfter(ctx, rows));
          })()
        : atSec !== undefined
          ? splitAtSec(await paragraphFrom(ctx, named), atSec)
          : { row: named, at: givenWord! };
    const words = timedWords(row);
    if (atWord >= words.length)
      throw badRequest(
        `atWord must be between 1 and ${words.length - 1} for this segment (it has ${words.length} words).`,
      );
    const head = words.slice(0, atWord);
    const tail = words.slice(atWord);
    const splitSec = Math.min(Math.max(tail[0]!.s, row.startSec), row.endSec);
    const now = new Date();

    const [first] = await ctx.db
      .update(ts)
      .set({ endSec: splitSec, text: wordsText(head), words: head, edited: true, updatedAt: now })
      .where(eq(ts.id, row.id))
      .returning();
    const [second] = await ctx.db
      .insert(ts)
      .values({
        id: newId('seg'),
        sessionId: row.sessionId,
        audioSegmentId: row.audioSegmentId,
        startSec: splitSec,
        endSec: row.endSec,
        speaker: speaker ?? row.speaker,
        text: wordsText(tail),
        words: tail,
        edited: true,
      })
      .returning();
    const base = {
      entity: 'transcript_segment' as const,
      summary: `Split transcript segment at ${secondsToClock(splitSec)}`,
      showId: session.showId,
      sessionId: row.sessionId,
    };
    await ctx.record({
      ...base,
      entityId: row.id,
      kind: 'update',
      before: snapshot(row),
      after: snapshot(first),
    });
    await ctx.record({
      ...base,
      entityId: second!.id,
      kind: 'create',
      before: null,
      after: snapshot(second),
    });
    ctx.publish(`session:${row.sessionId}`, { type: 'invalidate', entity: 'transcript_segment' });
    const out = [toTranscriptSegment(first!), toTranscriptSegment(second!)];
    if (!compact) return out;
    return {
      segments: out.map(({ id, startSec, endSec, speaker, text }) => ({
        id,
        startSec,
        endSec,
        speaker,
        text,
      })),
    };
  },
});

// ── transcript.replace: find/replace rules over an existing transcript (#24) ──

/** transcript.replace refuses calls with more segments × rules than this. */
const MAX_REPLACE_WORK = 200_000;
/** Total time all rules of one transcript.replace call may take in PostgreSQL. */
const REPLACE_BUDGET_MS = 5000;

/** Changes a compact transcript.replace dry run shows as samples. */
const REPLACE_SAMPLES = 5;
const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

/** Where the last `words` words of `cs` (and any word cut at its end) begin. */
function wordsBack(cs: readonly string[], words: number): number {
  let i = cs.length;
  while (i > 0 && !isSpace(cs[i - 1])) i--;
  for (let w = 0; w < words && i > 0; w++) {
    while (i > 0 && isSpace(cs[i - 1])) i--;
    while (i > 0 && !isSpace(cs[i - 1])) i--;
  }
  return i;
}

/**
 * `before` and `after` cut to the span from the first to the last difference plus `words` words
 * of context either side (`…` marks a cut); a span over `maxSpan` characters is cut in the
 * middle, between words. Works on code points, so a surrogate pair is never split.
 */
function diffExcerpt(
  before: string,
  after: string,
  words = 3,
  maxSpan = 120,
): { before: string; after: string } {
  const b = Array.from(before);
  const a = Array.from(after);
  const max = Math.min(b.length, a.length);
  let p = 0;
  while (p < max && b[p] === a[p]) p++;
  let q = 0;
  while (q < max - p && b[b.length - 1 - q] === a[a.length - 1 - q]) q++;
  const start = wordsBack(b.slice(0, p), words);
  const tail = b.slice(b.length - q);
  const end = tail.length - wordsBack([...tail].reverse(), words);
  const cut = (cs: string[]) => {
    let mid = cs.slice(start, cs.length - q + end);
    if (mid.length > maxSpan) {
      // Cut at word boundaries, so the elision never leaves half a word ("all f…d?") that reads
      // like a change.
      const head = mid.slice(0, maxSpan / 2);
      const tail = mid.slice(-maxSpan / 2);
      const headEnd = head.findLastIndex(isSpace);
      const tailStart = tail.findIndex(isSpace);
      mid = [
        ...(headEnd > 0 ? head.slice(0, headEnd) : head),
        ' … ',
        ...(tailStart >= 0 ? tail.slice(tailStart + 1) : tail),
      ];
    }
    return `${start > 0 ? '…' : ''}${mid.join('')}${end < tail.length ? '…' : ''}`;
  };
  return { before: cut(b), after: cut(a) };
}

defineOp({
  name: 'transcript.replace',
  description:
    'Apply find/replace rules to the existing transcript of one session, e.g. `rules: [{ find: "doctor", replace: "dr", wholeWord: true }]`. ' +
    'Rule fields are those of the show setting `transcriptRules` (see shows_update): `find` is plain text unless `regex: true`, then a PostgreSQL regular expression, the same dialect as transcript_find (`\\m`/`\\M` word boundaries; `\\1`…`\\9` in `replace` insert capture groups); `wholeWord` only matches whole words; matching is case-insensitive unless `caseSensitive: true`; such literal (non-regex) case-insensitive rules keep the case of each match unless `preserveCase: false`: a match starting with a capital gets its replacement capitalised ("The 5,711" with `the 5,711 → the 5711` gives "The 5711"), an ALL CAPS match gets a one-word replacement upper-cased, and a replacement with a capital after its first letter ("FUBU", "iPhone") always goes in as written; rules run in order on each segment. ' +
    "Omit `rules` to apply the show's saved transcriptRules (e.g. to a session transcribed before they were set, without re-transcribing and losing manual edits). Optional fromSec/toSec (seconds from session start) limit it to segments overlapping that range. " +
    'Set `dryRun: true` first to preview: nothing is written and the result lists the would-be changes. Otherwise all changes apply in one transaction; each changed segment is its own change-log entry, undoable one by one, and all entries of one call share a groupId, so changes_revertGroup undoes the whole call at once; unchanged words keep their word timings. Segments a rule would empty are left unchanged. ' +
    'Limits (bad_request): invalid regexes or ones matching empty text; segments × rules over 200000 (narrow fromSec/toSec); a rule running over 2 s or all rules over 5 s. Segments over 20000 characters are skipped. ' +
    'Returns `{ dryRun, changed, rules: [{ find, replace, count }], segments: [{ id, startSec, endSec, speaker, before, after }], truncated }`; `count` is how many matches changed the text (text already as the rule writes it is not counted), `changed` how many segments changed; `segments` lists at most 500 changes in time order (truncated is then true; narrow fromSec/toSec to see the rest). ' +
    `Agents get \`{ dryRun, changed, replacements, rules: [{ find, count }], samples? }\` instead by default (compact; pass \`compact: false\` for the full result, tens of KB on long sessions): \`replacements\` is the total match count, \`rules\` lists only rules that matched, and a dry run adds \`samples\`: the first ${REPLACE_SAMPLES} changes as \`{ id, startSec, before, after }\`, each cut to the span from its first to its last changed word plus 3 words of context either side (\`…\` marks a cut). Check specific lines with transcript_find. A dry run with caseSensitive rules also returns \`caseNearMisses\`: [{ find, count, samples: [{ id, startSec, text }] }] — occurrences that differ from \`find\` only in case, which the rule skips (e.g. "no CD" for \`No CD\`) and no other rule of the call handles (text already equal to the replacement is not listed): add a rule for them if they are the same mistake. To fix every case of a word to one exact spelling (HIMSS, himss, Himss → Hims), one case-insensitive rule with \`preserveCase: false\` does it — no need for a caseSensitive rule per variant. Rules cannot tell a quoted mistake (a host mocking a mispronunciation) from a real one: check the dry-run samples (or transcript_find the find text first) and exclude those stretches with fromSec/toSec, or fix the rest line by line with transcript_updateSegments.`,
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, { sessionId, rules: given, fromSec, toSec, dryRun, compact }) {
    const { session } = await requireSession(ctx, sessionId, 'write');
    let rules = given;
    if (!rules) {
      const [show] = await ctx.db
        .select({ rules: schema.shows.transcriptRules })
        .from(schema.shows)
        .where(eq(schema.shows.id, session.showId));
      rules = show?.rules ?? [];
      if (!rules.length)
        throw badRequest(
          'This show has no transcript rules. Pass `rules`, or save them on the show with shows_update.',
        );
    }
    await checkRules(ctx.db, rules);
    const rows = await ctx.db
      .select()
      .from(ts)
      .where(rangeWhere(sessionId, fromSec, toSec))
      .orderBy(asc(ts.startSec));
    if (rows.length * rules.length > MAX_REPLACE_WORK)
      throw badRequest(
        `${rows.length} segments × ${rules.length} rules is too much for one call (limit ${MAX_REPLACE_WORK}); narrow fromSec/toSec or pass fewer rules.`,
      );
    const run = await runRules(
      ctx.db,
      rows.map((r) => r.text),
      rules,
      { budgetMs: REPLACE_BUDGET_MS, onError: 'throw' },
    );

    const changes: TranscriptReplaceChange[] = [];
    for (const [i, row] of rows.entries()) {
      const text = run.texts[i]!;
      if (text === row.text) continue;
      const after = text.trim();
      // A rule that empties a segment leaves it alone (the transcribe job drops such segments).
      if (!after || after === row.text) continue;
      if (!dryRun) await editSegment(ctx, session, row, { text: after }, false);
      changes.push({
        id: row.id,
        startSec: row.startSec,
        endSec: row.endSec,
        speaker: row.speaker,
        before: row.text,
        after,
      });
    }
    if (!dryRun && changes.length)
      ctx.publish(`session:${sessionId}`, { type: 'invalidate', entity: 'transcript_segment' });
    const nearMisses = dryRun
      ? await caseNearMisses(ctx, rangeWhere(sessionId, fromSec, toSec), rules)
      : [];
    const near = nearMisses.length ? { caseNearMisses: nearMisses } : {};
    if (compact)
      return {
        dryRun,
        changed: changes.length,
        replacements: run.counts.reduce((n, c) => n + c, 0),
        rules: rules.flatMap((r, i) =>
          run.counts[i] ? [{ find: r.find, count: run.counts[i] }] : [],
        ),
        ...(dryRun && {
          samples: changes.slice(0, REPLACE_SAMPLES).map((c) => ({
            id: c.id,
            startSec: c.startSec,
            ...diffExcerpt(c.before, c.after),
          })),
        }),
        ...near,
      };
    return {
      dryRun,
      changed: changes.length,
      rules: ruleCounts(rules, run.counts),
      segments: changes.slice(0, TRANSCRIPT_REPLACE_LIST_LIMIT),
      truncated: changes.length > TRANSCRIPT_REPLACE_LIST_LIMIT,
      ...near,
    };
  },
});

/**
 * transcript.replace dry runs (#430): for each caseSensitive rule, the lines where `find` occurs
 * in another case that no rule of the call handles, e.g. "no CD" for a rule `No CD → NOCD`.
 */
async function caseNearMisses(ctx: Ctx, where: SQL | undefined, rules: TranscriptRule[]) {
  const out: NonNullable<TranscriptReplaceResult['caseNearMisses']> = [];
  for (const rule of rules) {
    if (!rule.caseSensitive) continue;
    const { pattern } = ruleSql(rule);
    // A match in another case is a near miss unless some rule of the call handles it (it matches
    // as that rule's flags say) or it is already this rule's replacement ("Kill Tony").
    const handled = sql.join(
      rules.map((r) => {
        const q = ruleSql(r);
        return q.flags.includes('i') ? sql`m ~* ${q.pattern}` : sql`m ~ ${q.pattern}`;
      }),
      sql` or `,
    );
    const missed = sql<number>`(select count(*)::int from (select regexp_substr(${ts.text}, ${pattern}, 1, n, 'i') as m from generate_series(1, regexp_count(${ts.text}, ${pattern}, 1, 'i')) as n) as hits where m <> ${rule.replace} and not (${handled}))`;
    // A savepoint with its own timeout: a slow or odd regex skips this hint, never the dry run.
    const rows = await ctx.db
      .transaction(async (tx) => {
        await tx.execute(sql`set local statement_timeout = '2s'`);
        return tx
          .select({
            id: ts.id,
            startSec: ts.startSec,
            text: ts.text,
            n: sql<number>`${missed}::int`,
            total: sql<number>`(sum(${missed}) over ())::int`,
          })
          .from(ts)
          .where(and(where, sql`${missed} > 0`))
          .orderBy(asc(ts.startSec))
          .limit(3);
      })
      .catch(() => []);
    if (!rows.length) continue;
    out.push({
      find: rule.find,
      count: rows[0]!.total,
      samples: rows.slice(0, 3).map((r) => ({
        id: r.id,
        startSec: r.startSec,
        text: r.text.length > 160 ? `${r.text.slice(0, 159)}…` : r.text,
      })),
    });
  }
  return out;
}

// ── transcript.import: create segments from an external transcript (#282) ──

defineOp({
  name: 'transcript.import',
  description:
    'Create transcript segments from an existing transcript instead of transcribing audio: an SRT or WebVTT subtitle file, or JSON, e.g. for a session imported with transcribe: false, a human-made or third-party transcript, or restoring one. ' +
    '`format: "json"`: `content` is a JSON array (as a string) of `{ startSec, endSec, speaker, text }` (speaker optional). `"srt"` / `"vtt"`: the file text; cue timings `HH:MM:SS,mmm --> HH:MM:SS,mmm` (`.` or `,` before the milliseconds, hours optional), multi-line cues are joined with spaces, formatting tags and VTT NOTE/STYLE blocks are dropped. Speakers come from VTT `<v Name>` tags or a leading label on a cue\'s first line: `Name:`, `>> Name:` or `[Name]` (1-4 words, each capitalised or a number, e.g. "Dana:", "Speaker 1:", "Dr. Jane Smith:"); a cue without one keeps the previous cue\'s speaker. ' +
    "Each cue / item becomes one segment (speaker turn); word timings are interpolated evenly across it. Empty cues are skipped. The show's transcriptRules are not applied (run transcript_replace without rules afterwards if wanted). " +
    "Times: without `audioSegmentId`, seconds from session start (as in transcript_text) and the segments belong to the session as a whole. With `audioSegmentId` (an audio segment id from media_list), times are seconds from the start of that recording (as in a subtitle file made from it); they are offset by the recording's session start, the segments are attached to it and the recording is marked transcribed. " +
    '`mode` (required): `"replace"` first deletes the existing transcript — with audioSegmentId only that recording\'s segments, otherwise every segment of the session — including manual corrections made since transcription; `"append"` adds the segments and keeps the existing ones (overlapping times are not checked). ' +
    'Refused (conflict) while a transcription of that recording (with audioSegmentId) or of the session (without) is queued or running, because it would add its own segments; wait with jobs_list first. A later media_retranscribe replaces only the segments attached to that recording, never session-level ones. ' +
    'Limits (bad_request, nothing written): content up to 5,000,000 characters and 10,000 segments, text up to 20,000 characters and speaker up to 80 per segment, endSec not before startSec; parse errors name the line (SRT/VTT) or item index (JSON). ' +
    "Afterwards the session's transcriptStatus is done (session-level import, or every recording transcribed). Undo: every created and deleted segment is its own change-log entry, all sharing the returned groupId: changes_revertGroup(groupId) undoes the whole import, including the recording's transcribed status (an audio_segment change in the same group). " +
    'Returns `{ mode, imported, removed, startSec, endSec, speakers, groupId, transcriptStatus }` (startSec/endSec: seconds from session start spanned by the imported segments).',
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, { sessionId, audioSegmentId, format, content, mode }) {
    const { session } = await requireSession(ctx, sessionId, 'write');
    const { audioSegments, jobs } = schema;
    let offset = 0;
    let prev: { ordinal: number; status: string; error: string | null } | undefined;
    if (audioSegmentId) {
      const [audio] = await ctx.db
        .select()
        .from(audioSegments)
        .where(and(eq(audioSegments.id, audioSegmentId), eq(audioSegments.sessionId, sessionId)));
      if (!audio) throw notFound('Audio segment');
      if (audio.status === 'uploading')
        throw badRequest('This audio segment has not finished uploading.');
      offset = audio.startSec;
      prev = { ordinal: audio.ordinal, status: audio.status, error: audio.error };
    }
    const [busy] = await ctx.db
      .select({ id: jobs.id, kind: jobs.kind })
      .from(jobs)
      .where(
        and(
          eq(jobs.sessionId, sessionId),
          inArray(jobs.status, ['queued', 'running']),
          audioSegmentId
            ? and(
                eq(jobs.kind, 'transcribe'),
                sql`${jobs.payload}->>'segmentId' = ${audioSegmentId}`,
              )
            : or(
                eq(jobs.kind, 'transcribe'),
                and(
                  eq(jobs.kind, 'youtube_import'),
                  sql`coalesce(${jobs.payload}->>'transcribe', 'true') <> 'false'`,
                ),
              ),
        ),
      )
      .limit(1);
    if (busy)
      throw conflict(
        `A ${busy.kind} job (${busy.id}) will write this transcript; wait for it with jobs_list, then import.`,
      );

    const parsed = parseTranscript(format, content);
    const rows = parsed.map((p) => ({
      id: newId('trs'),
      sessionId,
      audioSegmentId: audioSegmentId ?? null,
      startSec: p.startSec + offset,
      endSec: p.endSec + offset,
      speaker: p.speaker,
      text: p.text,
      words: alignWordTimings([], p.text, p.startSec + offset, p.endSec + offset),
    }));

    const removed =
      mode === 'replace'
        ? await ctx.db
            .delete(ts)
            .where(
              and(
                eq(ts.sessionId, sessionId),
                audioSegmentId ? eq(ts.audioSegmentId, audioSegmentId) : undefined,
              ),
            )
            .returning()
        : [];
    const created: SegmentRow[] = [];
    // Chunked to stay under the Postgres bind-parameter limit.
    for (let i = 0; i < rows.length; i += 1000)
      created.push(
        ...(await ctx.db
          .insert(ts)
          .values(rows.slice(i, i + 1000))
          .returning()),
      );

    const base = { entity: 'transcript_segment' as const, showId: session.showId, sessionId };
    await ctx.recordMany([
      // The recording's status is part of the import, so undoing it puts the status back (#294).
      // Recorded even when unchanged, so a later import blocks undoing an earlier one out of
      // order. First, so the group's newest change (its headline) is still a segment.
      ...(prev
        ? [
            {
              ...base,
              entity: 'audio_segment' as const,
              entityId: audioSegmentId!,
              kind: 'update' as const,
              summary: `Transcript import marked recording ${prev.ordinal} transcribed`,
              before: { status: prev.status, error: prev.error },
              after: { status: 'transcribed', error: null },
            },
          ]
        : []),
      ...removed.map((r) => ({
        ...base,
        entityId: r.id,
        kind: 'delete' as const,
        summary: `Transcript import replaced the segment at ${secondsToClock(r.startSec)}`,
        before: snapshot(r),
        after: null,
      })),
      ...created.map((r) => ({
        ...base,
        entityId: r.id,
        kind: 'create' as const,
        summary: `Imported transcript segment at ${secondsToClock(r.startSec)}`,
        before: null,
        after: snapshot(r),
      })),
    ]);

    if (audioSegmentId) {
      const [audio] = await ctx.db
        .update(audioSegments)
        .set({ status: 'transcribed', error: null })
        .where(eq(audioSegments.id, audioSegmentId))
        .returning();
      const out = toAudioSegment(audio!);
      ctx.publish(`session:${sessionId}`, changeMessage('audio_segment', 'upsert', out.id, out));
    }
    ctx.publish(`session:${sessionId}`, { type: 'invalidate', entity: 'transcript_segment' });
    const updated = await publishSession(ctx, sessionId);
    return {
      mode,
      imported: created.length,
      removed: removed.length,
      startSec: Math.min(...rows.map((r) => r.startSec)),
      endSec: Math.max(...rows.map((r) => r.endSec)),
      speakers: [...new Set(rows.map((r) => r.speaker).filter(Boolean))],
      groupId: ctx.groupId,
      transcriptStatus: updated.transcriptStatus,
    };
  },
});
