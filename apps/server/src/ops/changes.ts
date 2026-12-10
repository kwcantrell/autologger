// Change log listing and undo. Every content write records before/after snapshots; reverting
// restores `before` (or removes the row when it was a create) and is itself recorded.
// All changes one op call records share a group id, so a bulk call can be undone in one step.
// Soft-deleted entities (wiki pages) are hidden and revealed via `deletedAt` instead, so their
// history (wiki revisions) survives a delete/undo round trip.

import {
  type Change,
  type ChangeEntity,
  framesToAtSec,
  type LiveEntity,
} from '@autologger/contract';
import {
  and,
  type Column,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias, type PgTable } from 'drizzle-orm/pg-core';
import {
  memberTeamCondition,
  readableShowCondition,
  requireSession,
  requireShow,
  requireTeamRole,
} from '../core/authz.ts';
import { conflict, notFound } from '../core/errors.ts';
import { type Ctx, defineOp, snapshot } from '../core/op.ts';
import { schema } from '../db/client.ts';
import { lockTranscript } from '../transcript/lock.ts';
import { resolveTranscript } from '../transcript/resolve.ts';
import { activateRun, deactivateRun } from '../transcript/runs.ts';
import { iso, userRefs } from './map.ts';
import { type Clock, clockOf, publishSession, rescaleElapsed } from './sessions.ts';
import { indexWikiLinks } from './wiki.ts';

const { changes } = schema;

// Loosely typed on purpose: undo works on any content table through its `id` column.
// biome-ignore lint/suspicious/noExplicitAny: generic over several tables
type AnyTable = PgTable & { id: any };
const TABLES: Record<
  ChangeEntity,
  {
    table: AnyTable;
    live: LiveEntity | null;
    softDelete?: boolean;
    /** Keep derived rows (an index) in step with a row an undo wrote back. */
    reindex?: (db: Ctx['db'], row: Record<string, unknown>) => Promise<void>;
    /** Rebuild the session's transcript after undoing it (once per revert call). */
    resolve?: boolean;
    /**
     * Changes to this entity snapshot only these columns (updates only): undo writes back just
     * them, and refuses when they no longer match the change's `after` (a write outside the change
     * log, such as a worker job, moved them on).
     */
    fields?: string[];
  }
> = {
  event: { table: schema.events, live: 'event' },
  topic: { table: schema.topics, live: 'topic' },
  // Pre-v2 segment edits stay in the log as history only: the segments table is no longer read,
  // so undoChange refuses them (and the web app offers no undo for them).
  transcript_segment: { table: schema.transcriptSegments, live: null },
  // Transcript edits and speaker names: undo removes or restores the row, then the session's
  // transcript is rebuilt (resolve).
  transcript_edit: { table: schema.transcriptEdits, live: 'transcript', resolve: true },
  session_speaker: { table: schema.sessionSpeakers, live: 'transcript', resolve: true },
  // Run switches are undone by undoRunSwitch.
  stt_run: { table: schema.sttRuns, live: 'transcript' },
  // transcript.promote: the show's transcription settings (undo writes back just these).
  show_transcription: {
    table: schema.shows,
    live: null,
    fields: ['keyTerms', 'transcriptRules'],
  },
  dashboard: { table: schema.dashboards, live: 'dashboard' },
  wiki_page: {
    table: schema.wikiPages,
    live: null,
    softDelete: true,
    reindex: (db, row) =>
      indexWikiLinks(db, row.id as string, row.bodyMd as string, row.sessionId as string | null),
  },
  category: { table: schema.categories, live: null },
  // Here only for typing and `live`: clock changes snapshot just the clock fields and are undone
  // by undoClockChange, never through the generic path below.
  session: { table: schema.sessions, live: 'session' },
  // transcript.import marks a recording transcribed; the worker's own status writes are not logged.
  audio_segment: {
    table: schema.audioSegments,
    live: 'audio_segment',
    fields: ['status', 'error'],
  },
};

/** Undoing these rewrites a session transcript: under its transcript lock. */
const TRANSCRIPT_ENTITIES = new Set<ChangeEntity>([
  'transcript_edit',
  'session_speaker',
  'stt_run',
]);

const isUniqueViolation = (e: unknown) =>
  ((e as { cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code) === '23505';

/** Turn a JSON snapshot back into insertable values (timestamps → Date, drop generated cols). */
function revive(table: PgTable, snap: Record<string, unknown>): Record<string, unknown> {
  const cols = getTableColumns(table);
  const out: Record<string, unknown> = {};
  for (const [key, col] of Object.entries(cols)) {
    if (!(key in snap) || col.generated) continue;
    const v = snap[key];
    out[key] = col.columnType === 'PgTimestamp' && typeof v === 'string' ? new Date(v) : v;
  }
  return out;
}

type ChangeRow = typeof changes.$inferSelect;

/**
 * True for a `changes` row that undoes a change newer than `than` and leaves the item back where
 * it was before that newer change, so it does not block undoing an older change. Follows the
 * `revert_of` chain to its root (the original, non-undo change): an odd number of undos (undo,
 * undo of a redo, …) puts the item back at the root's `before`; an even number (a redo) re-applies
 * the root, which still blocks. Every link but the live head is already undone.
 */
function cancelsNewer(than: SQL | Column): SQL {
  return sql`exists (
    with recursive chain(id, revert_of, depth) as (
      select o.id, o.revert_of, 1 from changes o where o.id = ${changes.revertOf}
      union all
      select p.id, p.revert_of, chain.depth + 1 from changes p join chain on p.id = chain.revert_of
    )
    select 1 from chain join changes root on root.id = chain.id
    where chain.revert_of is null and chain.depth % 2 = 1 and root.at > ${than}
  )`;
}

/** The time a snapshot field gives for session content: events in frames, the rest in seconds. */
function snapshotTime(r: ChangeRow): { frames?: number; sec?: number } | null {
  const snap = (r.after ?? r.before) as Record<string, unknown> | null;
  if (!snap || !r.sessionId) return null;
  if (r.entity === 'event')
    return typeof snap.timecodeFrames === 'number' ? { frames: snap.timecodeFrames } : null;
  if (r.entity === 'topic' || r.entity === 'transcript_segment' || r.entity === 'transcript_edit')
    return typeof snap.startSec === 'number' ? { sec: snap.startSec } : null;
  return null;
}

/** atSec per change id, reading event frames on the session's current clock (as events.list). */
async function atSecs(ctx: Ctx, rows: ChangeRow[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const timed = rows.flatMap((r) => {
    const t = snapshotTime(r);
    return t ? [{ r, t }] : [];
  });
  const sessionIds = [
    ...new Set(timed.filter(({ t }) => t.frames !== undefined).map(({ r }) => r.sessionId!)),
  ];
  const clocks = new Map(
    sessionIds.length
      ? (
          await ctx.db
            .select({
              id: schema.sessions.id,
              frameRate: schema.sessions.frameRate,
              startOffsetFrames: schema.sessions.startOffsetFrames,
            })
            .from(schema.sessions)
            .where(inArray(schema.sessions.id, sessionIds))
        ).map((c) => [c.id, c] as const)
      : [],
  );
  for (const { r, t } of timed) {
    if (t.sec !== undefined) out.set(r.id, Math.round(t.sec * 1000) / 1000);
    const clock = clocks.get(r.sessionId!);
    if (t.frames !== undefined && clock) out.set(r.id, framesToAtSec(t.frames, clock));
  }
  return out;
}

async function toChanges(
  ctx: Ctx,
  rows: (ChangeRow & { groupSize?: number; groupUndone?: number; groupTotal?: number })[],
): Promise<Change[]> {
  const users = await userRefs(
    ctx.db,
    rows.map((r) => r.actorId),
  );
  const times = await atSecs(ctx, rows);
  return rows.map((r) => ({
    id: r.id,
    at: r.at.toISOString(),
    actor: r.actorId ? (users.get(r.actorId) ?? null) : null,
    via: r.via,
    clientName: r.clientName,
    op: r.op,
    entity: r.entity,
    entityId: r.entityId,
    kind: r.kind,
    summary: r.summary,
    sessionId: r.sessionId,
    showId: r.showId,
    teamId: r.teamId,
    revertedAt: iso(r.revertedAt),
    revertOf: r.revertOf,
    groupId: r.groupId,
    ...((r.groupSize ?? 0) > 1 || (r.groupTotal ?? 0) > 1
      ? {
          groupSize: r.groupSize,
          groupUndone: r.groupUndone,
          ...(r.groupTotal !== r.groupSize ? { groupTotal: r.groupTotal } : {}),
        }
      : {}),
    ...(times.has(r.id) ? { atSec: times.get(r.id) } : {}),
    ...(r.entity === 'transcript_segment' ? segmentDiff(r) : {}),
    ...(r.entity === 'transcript_edit' ? editDiff(r) : {}),
  }));
}

/** A pre-v2 transcript segment edit's text and speaker before → after, only what changed (#430). */
function segmentDiff(r: ChangeRow): Pick<Change, 'text' | 'speaker'> {
  const b = (r.before ?? {}) as { text?: unknown; speaker?: unknown };
  const a = (r.after ?? {}) as { text?: unknown; speaker?: unknown };
  const cut = (v: unknown) => {
    const t = typeof v === 'string' ? v : '';
    return t.length > 500 ? `${t.slice(0, 499)}…` : t;
  };
  return {
    ...(b.text !== a.text ? { text: { before: cut(b.text), after: cut(a.text) } } : {}),
    ...(b.speaker !== a.speaker
      ? { speaker: { before: cut(b.speaker), after: cut(a.speaker) } }
      : {}),
  };
}

/** A transcript edit's words and speaker before → after. */
function editDiff(r: ChangeRow): Pick<Change, 'text' | 'speaker'> {
  const e = (r.after ?? r.before ?? {}) as {
    kind?: string;
    fromText?: string;
    toText?: string | null;
    fromSpeaker?: string | null;
    speakerLabel?: string | null;
  };
  const cut = (t: string | null | undefined) => {
    const v = t ?? '';
    return v.length > 500 ? `${v.slice(0, 499)}…` : v;
  };
  if (e.kind === 'speaker')
    return { speaker: { before: cut(e.fromSpeaker), after: cut(e.speakerLabel) } };
  return { text: { before: cut(e.fromText), after: cut(e.toText) } };
}

defineOp({
  name: 'changes.list',
  description:
    'The change log: who changed what, from where (web, mcp agent, companion), newest first. Filter by session, show, surface (via: one value or a list, e.g. ["web", "companion"] for operators), MCP client or Companion device (clientName, as shown on each change: the MCP client name or the device name; shows_get lists a show\'s mcpClients and companionDevices), item kind (entity), one item (entityId: an event, topic, transcript edit or wiki page id) or groupId. Transcript edits (entity transcript_edit) carry `text` (the words before → after) or `speaker` (before → after) as { before, after } (cut to 500 characters), so you can read the original words without undoing; entity session_speaker is a speaker named for a whole session, stt_run a switch of the transcription a recording uses (transcript_import, transcript_setActiveRun); transcript_segment entries are edits from before transcripts were stored as edits (history only, not undoable). `text` keeps only transcript changes whose text before or after contains that string (any case; pass sessionId, showId or groupId with it to keep it fast) — e.g. { sessionId, text: "Krisher" } answers where a transcript_replace changed a word, and how, in one call. Changes to session content carry atSec — seconds from the session start (as in transcript_text) of the event, topic or transcript edit they touched, read from the change\'s after snapshot (before for a delete); absent for other kinds and untimed events. entity audio_segment is a recording\'s transcription status (transcript_import with audioSegmentId marks it transcribed; undoing the import puts it back). sessionId: null lists only show-level changes — show wiki pages and event buttons (category), which belong to no session; with showId, that show\'s. teamId lists the team wiki\'s changes (team pages, and pages moved between a show and the team wiki). Every change one op call wrote shares a groupId (a bulk call such as transcript_edit or transcript_replace writes one change per stored edit). grouped: true (needs sessionId, showId or teamId) folds each group into one row — its newest change, with groupSize (how many changes match the filter, set when the group has more than one), groupUndone (how many of those are already undone) and, when the group also reaches other sessions, groupTotal (its size everywhere); revertedAt is then set only when the whole group is undone, and limit counts rows. Undo one change with changes_revert(changeId) or a whole op call with changes_revertGroup(groupId).',
  kind: 'read',
  surfaces: ['web', 'mcp'],
  async run(
    ctx,
    { sessionId, showId, teamId, via, clientName, entity, entityId, text, groupId, grouped, limit },
  ) {
    if (sessionId) await requireSession(ctx, sessionId, 'read');
    if (showId) await requireShow(ctx, showId, 'read');
    if (teamId) await requireTeamRole(ctx, teamId, 'member');
    const where = and(
      or(
        readableShowCondition(ctx, changes.showId as never),
        and(isNull(changes.showId), memberTeamCondition(ctx, changes.teamId as never)),
      ),
      teamId ? eq(changes.teamId, teamId) : undefined,
      sessionId ? eq(changes.sessionId, sessionId) : undefined,
      sessionId === null ? isNull(changes.sessionId) : undefined,
      showId ? eq(changes.showId, showId) : undefined,
      typeof via === 'string' ? eq(changes.via, via) : undefined,
      Array.isArray(via) ? inArray(changes.via, via) : undefined,
      clientName ? eq(changes.clientName, clientName) : undefined,
      entity ? eq(changes.entity, entity) : undefined,
      groupId ? eq(changes.groupId, groupId) : undefined,
      entityId ? eq(changes.entityId, entityId) : undefined,
      // Transcript edits that touched this text, on either side of the change.
      text
        ? or(
            and(
              eq(changes.entity, 'transcript_segment'),
              sql`(position(lower(${text}) in lower(coalesce(${changes.before}->>'text', ''))) > 0
                or position(lower(${text}) in lower(coalesce(${changes.after}->>'text', ''))) > 0)`,
            ),
            and(
              eq(changes.entity, 'transcript_edit'),
              sql`(position(lower(${text}) in lower(coalesce(${changes.after}->>'fromText', ${changes.before}->>'fromText', ''))) > 0
                or position(lower(${text}) in lower(coalesce(${changes.after}->>'toText', ${changes.before}->>'toText', ''))) > 0)`,
            ),
          )
        : undefined,
    );
    if (!grouped) {
      const rows = await ctx.db
        .select()
        .from(changes)
        .where(where)
        .orderBy(desc(changes.at))
        .limit(limit);
      return toChanges(ctx, rows);
    }
    // One row per group (changes without a group stand alone): the newest change, plus counts.
    const key = sql`coalesce(${changes.groupId}, ${changes.id})`;
    const folded = ctx.db
      .select({
        ...getTableColumns(changes),
        groupSize: sql<number>`count(*) over (partition by ${key})`.as('group_size'),
        groupUndone: sql<number>`count(${changes.revertedAt}) over (partition by ${key})`.as(
          'group_undone',
        ),
        rank: sql<number>`row_number() over (partition by ${key} order by ${changes.at} desc)`.as(
          'rank',
        ),
      })
      .from(changes)
      .where(where)
      .as('folded');
    const rows = await ctx.db
      .select({
        ...folded._.selectedFields,
        // The whole group, beyond this filter: changes.revertGroup undoes all of it.
        groupTotal: sql<number>`(select count(*) from changes g where g.group_id = folded.group_id)`,
      })
      .from(folded)
      .where(eq(folded.rank, 1))
      .orderBy(desc(folded.at))
      .limit(limit);
    return toChanges(
      ctx,
      rows.map(({ rank: _, ...r }) => {
        const groupSize = Number(r.groupSize);
        const groupUndone = Number(r.groupUndone);
        const groupTotal = Math.max(Number(r.groupTotal), groupSize);
        // A folded row reads as undone only once every change in it is.
        const revertedAt = groupUndone < groupSize ? null : r.revertedAt;
        return { ...r, groupSize, groupUndone, groupTotal, revertedAt };
      }),
    );
  },
});

defineOp({
  name: 'changes.revert',
  description:
    'Undo one change. Only the most recent change to an item can be undone; undo newer ones first (a newer change that was already undone does not count). Bulk calls (transcript_edit, transcript_replace, events_createMany …) write one change per item: undo the whole call with changes_revertGroup(groupId) instead.',
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, { changeId }) {
    const [c] = await ctx.db.select().from(changes).where(eq(changes.id, changeId));
    if (!c) throw notFound('Change');
    await requireRevertAccess(ctx, c);
    if (c.revertedAt) throw conflict('This change was already undone.');
    const [latest] = await ctx.db
      .select({ id: changes.id })
      .from(changes)
      .where(
        and(
          eq(changes.entity, c.entity),
          eq(changes.entityId, c.entityId),
          isNull(changes.revertedAt),
          // Compare in SQL: `c.at` as a JS Date has lost its microseconds.
          not(cancelsNewer(sql`(select at from changes where id = ${c.id})`)),
        ),
      )
      .orderBy(desc(changes.at))
      .limit(1);
    if (latest?.id !== c.id)
      throw conflict('This item changed again since; undo the newer change first.');
    if ((c.entity === 'session' || c.entity === 'event') && c.groupId) {
      // A clock change and the events it retimed only make sense undone together.
      const [partner] = await ctx.db
        .select({ id: changes.id })
        .from(changes)
        .where(
          and(
            eq(changes.groupId, c.groupId),
            ne(changes.id, c.id),
            isNull(changes.revertedAt),
            c.entity === 'event' ? eq(changes.entity, 'session') : undefined,
          ),
        )
        .limit(1);
      if (partner)
        throw conflict(
          c.entity === 'session'
            ? 'This clock change also retimed the session’s events; undo the whole call with changes_revertGroup.'
            : 'This event was retimed by a session clock change; undo the whole call with changes_revertGroup.',
        );
    }

    const resolveLater = new Set<string>();
    const revertId = await undoChange(ctx, c, resolveLater);
    await resolveSessions(ctx, resolveLater);
    const [out] = await toChanges(
      ctx,
      await ctx.db.select().from(changes).where(eq(changes.id, revertId)),
    );
    return out!;
  },
});

defineOp({
  name: 'changes.revertGroup',
  description:
    'Undo every change one op call made, in one step — e.g. a transcript_edit or transcript_replace call that stored hundreds of edits. groupId comes from changes_list (every change has one; grouped: true lists one row per call). All or nothing: if any item in the group was changed again later by another call, nothing is undone and it fails with conflict (undo the newer change first; later changes already undone do not count). Changes in the group that were already undone one by one are skipped. The undo is recorded as a new group (the returned groupId); reverting that group redoes the call. It undoes every change in the group, in every session it touched, and needs write access to each of those sessions (or the show); without it, it fails with not_found and nothing is undone. Returns how many changes were undone.',
  kind: 'write',
  surfaces: ['web', 'mcp'],
  async run(ctx, { groupId }) {
    const entries = await ctx.db
      .select()
      .from(changes)
      .where(eq(changes.groupId, groupId))
      .orderBy(desc(changes.at));
    if (entries.length === 0) throw notFound('Change group');
    // A group comes from one op call, so this is usually a single session or show.
    const scopes = new Map<string, ChangeRow>();
    for (const c of entries)
      scopes.set(c.sessionId ?? `${c.showId}:${c.teamId}:${c.entity === 'category'}`, c);
    for (const c of scopes.values()) await requireRevertAccess(ctx, c);
    const pending = entries.filter((c) => !c.revertedAt);
    if (pending.length === 0) throw conflict('This group was already undone.');

    // No item may have changed since: no live change outside the group is newer than the
    // group's own change to the same item (a later change undone again cancels out).
    const own = alias(changes, 'own');
    const [newer] = await ctx.db
      .select({ summary: changes.summary })
      .from(changes)
      .innerJoin(
        own,
        and(
          eq(own.groupId, groupId),
          isNull(own.revertedAt),
          eq(own.entity, changes.entity),
          eq(own.entityId, changes.entityId),
          gt(changes.at, own.at),
        ),
      )
      .where(
        and(
          isNull(changes.revertedAt),
          or(isNull(changes.groupId), ne(changes.groupId, groupId)),
          not(cancelsNewer(own.at)),
        ),
      )
      .limit(1);
    if (newer)
      throw conflict(
        `An item in this group changed again since (“${newer.summary}”); undo the newer change first.`,
      );

    // A clock change with its retimed events: restore the clock, then the events in bulk.
    const clock = pending.find((c) => c.entity === 'session');
    const retimed = clock ? pending.filter((c) => c.entity === 'event' && c.kind === 'update') : [];
    if (clock) await undoClockChange(ctx, clock);
    if (retimed.length) await undoRetimedEvents(ctx, retimed);
    const done = new Set([clock, ...retimed]);
    const resolveLater = new Set<string>();
    // Newest first, so an item changed twice in the call ends up at its first `before`.
    for (const c of pending) if (!done.has(c)) await undoChange(ctx, c, resolveLater);
    await resolveSessions(ctx, resolveLater);
    return { groupId: ctx.groupId, reverted: pending.length };
  },
});

async function requireRevertAccess(ctx: Ctx, c: ChangeRow): Promise<void> {
  if (c.sessionId) await requireSession(ctx, c.sessionId, 'write');
  else if (c.showId)
    await requireShow(
      ctx,
      c.showId,
      c.entity === 'category' || c.entity === 'show_transcription' ? 'manage' : 'write',
    );
  // Team wiki changes (and moves between a show and the team wiki) also need team membership.
  if (c.teamId) await requireTeamRole(ctx, c.teamId, 'member');
}

/** Rebuild the transcripts of sessions whose edits an undo changed, and tell their clients. */
async function resolveSessions(ctx: Ctx, ids: Set<string>) {
  for (const id of ids) {
    await resolveTranscript(ctx.db, id);
    ctx.publish(`session:${id}`, { type: 'invalidate', entity: 'transcript' });
  }
}

/**
 * Undo a run switch (transcript.import, transcript.setActiveRun): the run active before it
 * becomes active again (none: the recording has no transcript again). The run switched away
 * from is kept (inactive), so redo (undoing the undo) switches back the same way. Edits are
 * re-anchored either way.
 */
async function undoRunSwitch(ctx: Ctx, c: ChangeRow): Promise<string> {
  if (c.sessionId) await lockTranscript(ctx.db, c.sessionId);
  const before = (c.before ?? {}) as { activeRunId?: string | null };
  const after = (c.after ?? {}) as { activeRunId?: string | null };
  const runs = schema.sttRuns;
  const [current] = after.activeRunId
    ? await ctx.db.select().from(runs).where(eq(runs.id, after.activeRunId))
    : [];
  if (current && !current.active)
    throw conflict('The transcript was switched to another run since; undo that first.');
  const [target] = before.activeRunId
    ? await ctx.db.select().from(runs).where(eq(runs.id, before.activeRunId))
    : [];
  if (before.activeRunId && !target) throw conflict('That earlier transcription no longer exists.');
  if (target) await activateRun(ctx.db, target);
  else if (current) await deactivateRun(ctx.db, current);
  await ctx.db.update(changes).set({ revertedAt: new Date() }).where(eq(changes.id, c.id));
  const revertId = await ctx.record({
    entity: 'stt_run',
    entityId: target?.id ?? c.entityId,
    kind: 'update',
    summary: `Undid: ${c.summary}`,
    showId: c.showId,
    teamId: c.teamId,
    sessionId: c.sessionId,
    before: { activeRunId: after.activeRunId ?? null },
    after: { activeRunId: before.activeRunId ?? null },
    revertOf: c.id,
  });
  if (c.sessionId) {
    ctx.publish(`session:${c.sessionId}`, { type: 'invalidate', entity: 'transcript' });
    await publishSession(ctx, c.sessionId);
  }
  return revertId;
}

/**
 * A transcript edit's "item" is the words it covers: like a newer change to the same item, a
 * later edit over any of those words (still in place) must be undone first.
 */
async function refuseIfEditedSince(ctx: Ctx, c: ChangeRow): Promise<void> {
  const edits = schema.transcriptEdits;
  // Undo of a create: the edit as it is; redo (undo of a delete): the edit about to come back.
  const [row] = await ctx.db.select().from(edits).where(eq(edits.id, c.entityId));
  const snap = (c.kind === 'delete' ? c.before : null) as {
    sessionId: string;
    seq: number;
    lane: number;
    startSec: number;
    endSec: number;
  } | null;
  const own = row ?? snap;
  if (!own) return;
  const [later] = await ctx.db
    .select({ id: edits.id })
    .from(edits)
    .where(
      and(
        eq(edits.sessionId, own.sessionId),
        eq(edits.lane, own.lane ?? 0),
        gt(edits.seq, own.seq),
        sql`${edits.id} <> ${c.entityId}`,
        sql`${edits.startSec} <= ${own.endSec} and ${edits.endSec} >= ${own.startSec}`,
      ),
    )
    .limit(1);
  if (later)
    throw conflict(
      'A later edit changed these words again; undo that one first (or the whole later call with changes_revertGroup).',
    );
}

/** Restore the item to `c.before`, mark `c` undone and record the undo; returns its change id. */
async function undoChange(ctx: Ctx, c: ChangeRow, resolveLater?: Set<string>): Promise<string> {
  if (c.entity === 'session') return undoClockChange(ctx, c);
  if (c.entity === 'stt_run') return undoRunSwitch(ctx, c);
  if (c.entity === 'transcript_segment')
    throw conflict(
      'This transcript change was made before transcripts were rebuilt as edits and can no longer be undone here; correct the text with transcript_edit instead.',
    );
  if (c.sessionId && TRANSCRIPT_ENTITIES.has(c.entity)) await lockTranscript(ctx.db, c.sessionId);
  if (c.entity === 'transcript_edit') await refuseIfEditedSince(ctx, c);
  const { table, live, softDelete, reindex, fields, resolve } = TABLES[c.entity];
  const idCol = table.id;
  const [current] = (await ctx.db.select().from(table).where(eq(idCol, c.entityId))) as
    | Record<string, unknown>[]
    | [];
  // A soft-deleted row still exists in the table but not for users.
  const visible = Boolean(current) && !(softDelete && current?.deletedAt);
  let restored: Record<string, unknown> | undefined;
  try {
    if (c.kind === 'create') {
      if (visible && softDelete) {
        [restored] = (await ctx.db
          .update(table)
          .set({ deletedAt: new Date() })
          .where(eq(idCol, c.entityId))
          .returning()) as Record<string, unknown>[];
      } else if (visible) {
        await ctx.db.delete(table).where(eq(idCol, c.entityId));
      }
    } else if (c.kind === 'update') {
      if (!visible) throw conflict('That item no longer exists.');
      const after = c.after as Record<string, unknown>;
      if (fields?.some((f) => JSON.stringify(current?.[f]) !== JSON.stringify(after?.[f])))
        throw conflict(
          c.entity === 'audio_segment'
            ? 'The recording’s transcription status changed since (a transcription ran or is running); this change can no longer be undone.'
            : 'These settings changed again since; this change can no longer be undone.',
        );
      [restored] = (await ctx.db
        .update(table)
        .set(revive(table, c.before as Record<string, unknown>))
        .where(eq(idCol, c.entityId))
        .returning()) as Record<string, unknown>[];
    } else if (softDelete && current) {
      if (visible) throw conflict('That item already exists again.');
      [restored] = (await ctx.db
        .update(table)
        .set({ ...revive(table, c.before as Record<string, unknown>), deletedAt: null })
        .where(eq(idCol, c.entityId))
        .returning()) as Record<string, unknown>[];
    } else {
      if (current) throw conflict('That item already exists again.');
      [restored] = (await ctx.db
        .insert(table)
        .values(revive(table, c.before as Record<string, unknown>))
        .returning()) as Record<string, unknown>[];
    }
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw conflict(
        'Something with the same name exists now; rename or remove it, then undo again.',
      );
    }
    throw e;
  }
  if (restored && reindex) await reindex(ctx.db, restored);
  if (resolve && c.sessionId) {
    if (resolveLater) resolveLater.add(c.sessionId);
    else await resolveSessions(ctx, new Set([c.sessionId]));
  }
  await ctx.db.update(changes).set({ revertedAt: new Date() }).where(eq(changes.id, c.id));
  const revertId = await ctx.record({
    entity: c.entity,
    entityId: c.entityId,
    kind: c.kind === 'create' ? 'delete' : c.kind === 'delete' ? 'create' : 'update',
    summary: `Undid: ${c.summary}`,
    showId: c.showId,
    teamId: c.teamId,
    sessionId: c.sessionId,
    before: snapshot(pickFields(current as Record<string, unknown> | undefined, fields)),
    after: snapshot(pickFields(restored, fields)),
    revertOf: c.id,
  });
  // The undo is now the latest change for the item, so undoing it again acts as redo.
  if (c.sessionId && live)
    ctx.publish(`session:${c.sessionId}`, { type: 'invalidate', entity: live });
  if (c.sessionId && c.entity === 'event')
    ctx.publish(`session:${c.sessionId}`, { type: 'invalidate', entity: 'session' });
  // The session's transcriptStatus is derived from its recordings' statuses.
  if (c.sessionId && c.entity === 'audio_segment') await publishSession(ctx, c.sessionId);
  if ((c.entity === 'category' || c.entity === 'show_transcription') && c.showId)
    ctx.publish(`show:${c.showId}`, {
      type: 'show_changed',
      showId: c.showId,
      entity: c.entity === 'category' ? 'category' : 'show',
    });
  return revertId;
}

function pickFields(
  row: Record<string, unknown> | undefined,
  fields: string[] | undefined,
): Record<string, unknown> | undefined {
  return row && fields ? Object.fromEntries(fields.map((f) => [f, row[f]])) : row;
}

/**
 * Undo a session clock change (sessions.update frameRate / start timecode): restore the clock
 * fields only. Elapsed frames come back exactly unless the transport ran since (then they are
 * rescaled to keep their seconds). Retimed events are their own changes in the same group.
 * Events logged or retimed after the change by another call would move, so that is a conflict.
 */
async function undoClockChange(ctx: Ctx, c: ChangeRow): Promise<string> {
  const { sessions, events } = schema;
  // FOR UPDATE: event writes hold the session FOR SHARE, so none is in flight on this clock.
  const [current] = await ctx.db
    .select()
    .from(sessions)
    .where(eq(sessions.id, c.entityId))
    .for('update');
  if (!current) throw conflict('That session no longer exists.');
  if (current.isRolling) throw conflict('Stop the transport before undoing a clock change.');
  // Any later change to a timed event of this session from another call (create, edit, undo).
  const later = alias(changes, 'later');
  const [moved] = await ctx.db
    .select({ id: later.id })
    .from(later)
    .innerJoin(events, eq(events.id, later.entityId))
    .where(
      and(
        eq(later.entity, 'event'),
        eq(later.sessionId, current.id),
        isNotNull(events.timecodeFrames),
        gt(later.at, sql`(select at from changes where id = ${c.id})`),
        or(
          isNull(later.groupId),
          and(ne(later.groupId, c.groupId ?? ''), ne(later.groupId, ctx.groupId)),
        ),
      ),
    )
    .limit(1);
  if (moved)
    throw conflict(
      'Events were logged or moved after this clock change and would shift; set the frame rate and start timecode back with sessions_update instead.',
    );
  const before = c.before as Clock;
  const after = c.after as Clock;
  const target = clockOf({
    ...before,
    elapsedFrames:
      current.elapsedFrames === after.elapsedFrames
        ? before.elapsedFrames
        : rescaleElapsed(current.elapsedFrames, current.frameRate, before.frameRate),
  });
  await ctx.db
    .update(sessions)
    .set({ ...target, updatedAt: new Date() })
    .where(eq(sessions.id, current.id));
  await ctx.db.update(changes).set({ revertedAt: new Date() }).where(eq(changes.id, c.id));
  const revertId = await ctx.record({
    entity: 'session',
    entityId: current.id,
    kind: 'update',
    summary: `Undid: ${c.summary}`,
    showId: c.showId,
    sessionId: current.id,
    before: clockOf(current),
    after: target,
    revertOf: c.id,
  });
  // Event atSec values depend on the clock.
  ctx.publish(`session:${current.id}`, { type: 'invalidate', entity: 'event' });
  await publishSession(ctx, current.id);
  return revertId;
}

/**
 * Undo the event retimes of a clock change in one statement: only timecodeFrames and updatedAt
 * differ between their before and after snapshots, and revertGroup already checked that none
 * changed since. Each undo is recorded like undoChange does.
 */
async function undoRetimedEvents(ctx: Ctx, list: ChangeRow[]): Promise<void> {
  const { events } = schema;
  const ids = list.map((c) => c.id);
  const current = await ctx.db
    .select()
    .from(events)
    .where(
      inArray(
        events.id,
        list.map((c) => c.entityId),
      ),
    )
    .for('update');
  if (current.length !== new Set(list.map((c) => c.entityId)).size)
    throw conflict('That item no longer exists.');
  const restored = await ctx.db
    .update(events)
    .set({
      timecodeFrames: sql`(${changes.before}->>'timecodeFrames')::bigint`,
      updatedAt: sql`(${changes.before}->>'updatedAt')::timestamptz`,
    })
    .from(changes)
    .where(and(inArray(changes.id, ids), eq(changes.entityId, events.id)))
    .returning(getTableColumns(events));
  await ctx.db.update(changes).set({ revertedAt: new Date() }).where(inArray(changes.id, ids));
  const now = new Map(current.map((r) => [r.id, r]));
  const back = new Map(restored.map((r) => [r.id, r]));
  await ctx.recordMany(
    list.map((c) => ({
      entity: 'event' as const,
      entityId: c.entityId,
      kind: 'update' as const,
      summary: `Undid: ${c.summary}`,
      showId: c.showId,
      sessionId: c.sessionId,
      before: snapshot(now.get(c.entityId)),
      after: snapshot(back.get(c.entityId)),
      revertOf: c.id,
    })),
  );
  for (const sessionId of new Set(list.map((c) => c.sessionId)))
    if (sessionId) ctx.publish(`session:${sessionId}`, { type: 'invalidate', entity: 'event' });
}
