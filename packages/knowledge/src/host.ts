// What the knowledge module needs from its variant, and nothing more. Everything outside the
// module's own tables (spaces, sources, transcripts, logged items, object storage) is reached
// through these functions, which take plain ids and return plain values: in-process they share
// the op's transaction (ctx.db); out of process they become calls to the variant.
//
// Vocabulary: a *space* is what a wiki belongs to (AutoLogger: a show; its team has a shared wiki
// too), a *source* is a recording pages cite by time range (AutoLogger: a session). Field names
// keep AutoLogger's (`showId`, `sessionId`) where they mirror stored columns.

import type { DbOrTx, ScopeCtx } from '@autologger/kernel';
import type { Moment } from './contract/types.ts';

/** A source pages can cite (AutoLogger: a session). */
export interface SourceInfo {
  id: string;
  /** The space it belongs to (AutoLogger: its show). */
  showId: string;
  title: string;
  /** Episode label, '' when none; when every source of a space has a number they order by it. */
  episode: string;
  /** Publication date (YYYY-MM-DD), else null (createdAt is used). */
  episodeDate: string | null;
  createdAt: Date;
}

/** A space as the graph names it (AutoLogger: a show). */
export interface SpaceInfo {
  id: string;
  name: string;
  /** Short code (AutoLogger: the show code, used in `CODE-EPISODE` citation refs). */
  code: string;
}

/** One stretch of a source to read the words of (wiki.lint unheardLinks). */
export interface TextRange {
  i: number;
  sourceId: string;
  startSec: number;
  endSec: number;
}

/** Object storage for page bodies sent as files (wiki.createUpload). */
export interface KnowledgeStorage {
  /** Throws `unavailable` when storage is not configured. */
  require(): void;
  head(key: string): Promise<{ size: number } | null>;
  getBytes(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  /** Object key of a body upload for a space's wiki or the team's. */
  uploadKey(wiki: { showId: string } | { teamId: string }, uploadId: string): string;
  /** The short URL a client PUTs an upload to (the variant serves it). */
  uploadUrl(uploadId: string): string;
  /** Largest upload accepted, in bytes. */
  maxBytes: number;
  /** How long an upload URL works, in seconds. */
  urlTtlSec: number;
}

export interface KnowledgeHost {
  /** Every space of a team, without an access check (link resolution counts all of them). */
  teamSpaces(db: DbOrTx, teamId: string): Promise<string[]>;
  /** The spaces of a team the actor can read. */
  readableSpaces(ctx: ScopeCtx, teamId: string): Promise<string[]>;
  /** A space's team, or null when the space does not exist (no access check). */
  spaceTeam(db: DbOrTx, spaceId: string): Promise<string | null>;
  /**
   * Lock a space against deletion until the transaction ends (AutoLogger: the show row, FOR KEY
   * SHARE), so a wiki write cannot race the space's delete (#452). False when it is gone.
   */
  lockSpace(db: DbOrTx, spaceId: string): Promise<boolean>;
  /** Name and code of a space the caller already checked access to. */
  space(ctx: ScopeCtx, spaceId: string): Promise<SpaceInfo | null>;
  /** The sources of spaces the caller already checked access to. */
  spaceSources(ctx: ScopeCtx, spaceIds: string[]): Promise<SourceInfo[]>;
  /** Sources by id, keeping only those in a space of this team that the actor can read. */
  readableSources(ctx: ScopeCtx, teamId: string, ids: string[]): Promise<SourceInfo[]>;
  /**
   * Where each source's recorded audio ends (seconds from its start; null when not measured),
   * for sources by id in spaces of this team the actor can read; other ids are absent.
   */
  sourceEnds(ctx: ScopeCtx, teamId: string, ids: string[]): Promise<Map<string, number | null>>;
  /**
   * Short refs for sources in citations (`[label](@CODE-12:start-end)`) → source id, over the
   * readable sources of the team; null when two sources share a ref. Keys are `CODE-N`: the
   * space code upper-cased and the episode number without leading zeros.
   */
  sourceRefs(ctx: ScopeCtx, teamId: string): Promise<Map<string, string | null>>;
  /**
   * The words said in each range, lower-cased, speaker labels included, keyed by range `i`;
   * ranges outside the team's readable sources are left out. May throw (lint then skips it).
   */
  sourceText(ctx: ScopeCtx, teamId: string, ranges: TextRange[]): Promise<Map<number, string>>;
  /**
   * Logged items the graph tags with entity names (AutoLogger: topics and events) as moments of
   * these sources (`sources` gives their titles and dates). Ids in `untagged` are moments that
   * must never be tagged (AutoLogger: "Note" events).
   */
  taggedMoments(
    ctx: ScopeCtx,
    sources: ReadonlyMap<string, { id: string; title: string; date: string }>,
    sourceIds: string[],
  ): Promise<{ moments: Moment[]; untagged: Set<string> }>;
  storage: KnowledgeStorage;
  /** The variant's public base URL, without a trailing slash (JSON-LD `@base`). */
  publicUrl(): string;
}
