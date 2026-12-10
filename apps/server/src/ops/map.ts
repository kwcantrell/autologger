// Row → API entity mappers. Keep the wire shapes in packages/contract/src/entities.ts.

import {
  type AudioSegment,
  type Category,
  type Compilation,
  type Dashboard,
  type DashboardSpec,
  framesToAtSec,
  type SessionEvent,
  type Topic,
  type TranscriptTurn,
  type UserRef,
  type Via,
} from '@autologger/contract';
import { inArray } from 'drizzle-orm';
import { schema, type Tx } from '../db/client.ts';

type Row<T extends { $inferSelect: unknown }> = T['$inferSelect'];

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** Resolve user ids to `{ id, name }` refs in one query. */
export async function userRefs(
  db: Tx,
  ids: (string | null | undefined)[],
): Promise<Map<string, UserRef>> {
  const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email })
    .from(schema.users)
    .where(inArray(schema.users.id, unique));
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name || r.email }]));
}

const ref = (m: Map<string, UserRef>, id: string | null) => (id ? (m.get(id) ?? null) : null);

export function toCategory(r: Row<typeof schema.categories>): Category {
  return {
    id: r.id,
    showId: r.showId,
    position: r.position,
    name: r.name,
    color: r.color,
    kind: r.kind,
    options: r.options,
    onLabel: r.onLabel,
    offLabel: r.offLabel,
  };
}

export function toEvent(
  r: Row<typeof schema.events>,
  users: Map<string, UserRef>,
  clock: { frameRate: number; startOffsetFrames: number },
): SessionEvent {
  return {
    id: r.id,
    sessionId: r.sessionId,
    categoryId: r.categoryId,
    category: r.category,
    color: r.color,
    message: r.message,
    value: r.value,
    timecodeFrames: r.timecodeFrames,
    atSec: r.timecodeFrames === null ? null : framesToAtSec(r.timecodeFrames, clock),
    wallTime: r.wallTime.toISOString(),
    take: r.take,
    source: r.source,
    createdBy: ref(users, r.createdBy),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function toTopic(r: Row<typeof schema.topics>, users: Map<string, UserRef>): Topic {
  return {
    id: r.id,
    sessionId: r.sessionId,
    startSec: r.startSec,
    durationSec: r.durationSec,
    level: r.level,
    title: r.title,
    summary: r.summary,
    createdBy: ref(users, r.createdBy),
    via: r.via as Via,
    createdAt: r.createdAt.toISOString(),
  };
}

export function toTranscriptTurn(r: Row<typeof schema.transcriptTurns>): TranscriptTurn {
  return {
    id: r.id,
    sessionId: r.sessionId,
    audioSegmentId: r.audioSegmentId,
    startSec: r.startSec,
    endSec: r.endSec,
    speaker: r.speaker,
    speakerId: r.speakerId,
    text: r.text,
    words: r.words,
    edited: r.edited,
    provisional: r.provisional,
  };
}

export function toAudioSegment(r: Row<typeof schema.audioSegments>): AudioSegment {
  return {
    id: r.id,
    sessionId: r.sessionId,
    ordinal: r.ordinal,
    startSec: r.startSec,
    durationSec: r.durationSec,
    mimeType: r.mimeType,
    origin: r.origin,
    fileName: r.fileName,
    sourceUrl: r.sourceUrl,
    sourcePrivate: r.sourcePrivate,
    status: r.status,
    error: r.error,
    hasWaveform: r.peaksKey !== null,
    createdAt: r.createdAt.toISOString(),
  };
}

export function toDashboard(
  r: Row<typeof schema.dashboards>,
  users: Map<string, UserRef>,
): Dashboard {
  return {
    id: r.id,
    sessionId: r.sessionId,
    title: r.title,
    spec: r.spec as DashboardSpec,
    revision: r.revision,
    createdBy: ref(users, r.createdBy),
    updatedBy: ref(users, r.updatedBy),
    via: r.via as Via,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/**
 * A compilation without its playback url (compilations.ts adds it). `titles`: current titles of
 * the clips' sessions; a deleted session keeps the title stored with the clip.
 */
export function toCompilation(
  r: Row<typeof schema.compilations>,
  users: Map<string, UserRef>,
  titles: Map<string, string>,
): Compilation {
  return {
    id: r.id,
    showId: r.showId,
    title: r.title,
    status: r.status,
    ...(r.progress && (r.status === 'queued' || r.status === 'running')
      ? { progress: r.progress }
      : {}),
    ...(r.error && r.status === 'failed' ? { error: r.error } : {}),
    buildLocally: r.buildLocally,
    clips: r.clips.map((c) => ({
      sessionId: c.sessionId,
      sessionTitle: titles.get(c.sessionId) ?? c.sessionTitle,
      startSec: c.startSec,
      endSec: c.endSec,
      ...(c.label ? { label: c.label } : {}),
      ...(c.eventId ? { eventId: c.eventId } : {}),
    })),
    durationSec: Math.round(r.durationSec * 1000) / 1000,
    ...(r.sizeBytes !== null ? { sizeBytes: r.sizeBytes } : {}),
    createdBy: ref(users, r.createdBy),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}
