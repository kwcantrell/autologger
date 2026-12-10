import type { TranscriptRule } from '@autologger/contract';
import { EMBED_DIMS, teams, users } from '@autologger/kernel';
import { wikiPages } from '@autologger/knowledge/schema';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  halfvec,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => ts('created_at').notNull().defaultNow();

// Kernel tables (identity, teams, credentials, change log, jobs, embedding cache) live in
// @autologger/kernel, in the `kernel` Postgres schema; re-exported here so `schema.*` and
// drizzle-kit see every table.
export {
  apiTokens,
  authSessions,
  changes,
  EMBED_DIMS,
  jobs,
  kernel,
  oauthClients,
  oauthCodes,
  oauthRequests,
  teamInvites,
  teamMembers,
  teams,
  textVectors,
  users,
  workers,
} from '@autologger/kernel';
// The knowledge module's tables (wiki), in the `knowledge` schema.
export {
  knowledge,
  wikiCitations,
  wikiLinks,
  wikiPages,
  wikiRevisions,
  wikiUploads,
} from '@autologger/knowledge/schema';

const viaEnum = ['web', 'mcp', 'companion', 'worker', 'system'] as const;

// ── shows ───────────────────────────────────────────────────

/**
 * A team's YouTube sign-in for yt-dlp: a Netscape cookies.txt (youtube.com / google.com lines
 * only), used by every yt-dlp run for the team's shows (import probe, playlist listing, import
 * and compile jobs). One copy per team, because every copy of a Google session forks it: yt-dlp
 * rotates the cookies on each run and the refreshed file is written back here.
 */
export const teamYoutubeCookies = pgTable('team_youtube_cookies', {
  teamId: text('team_id')
    .primaryKey()
    .references(() => teams.id, { onDelete: 'cascade' }),
  cookies: text('cookies').notNull(),
  /** Earliest expiry of the sign-in cookies (SID family), when they have one. */
  expiresAt: ts('expires_at'),
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  /** Last yt-dlp run with these cookies that YouTube accepted / refused for a sign-in. */
  lastOkAt: ts('last_ok_at'),
  lastFailedAt: ts('last_failed_at'),
  lastError: text('last_error'),
});

export const shows = pgTable(
  'shows',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    nextEpisode: integer('next_episode').notNull().default(1),
    defaultFrameRate: doublePrecision('default_frame_rate').notNull().default(24),
    titleSuffix: text('title_suffix', { enum: ['date', 'episode', 'none'] })
      .notNull()
      .default('date'),
    /** Deepgram `smart_format` for this show's transcription jobs. */
    smartFormat: boolean('smart_format').notNull().default(true),
    /** Deepgram keyterm prompting (nova-3): terms the transcriber should favour. */
    keyTerms: text('key_terms').array().notNull().default(sql`'{}'::text[]`),
    /** Find/replace rules applied, in order, to every new transcription of this show. */
    transcriptRules: jsonb('transcript_rules').$type<TranscriptRule[]>().notNull().default([]),
    createdAt: created(),
  },
  (t) => [index('shows_team').on(t.teamId)],
);

export const showGrants = pgTable(
  'show_grants',
  {
    showId: text('show_id')
      .notNull()
      .references(() => shows.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    canWrite: boolean('can_write').notNull().default(true),
    grantedBy: text('granted_by').references(() => users.id, { onDelete: 'set null' }),
    grantedAt: ts('granted_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.showId, t.userId] }), index('show_grants_user').on(t.userId)],
);

export const categories = pgTable(
  'categories',
  {
    id: text('id').primaryKey(),
    showId: text('show_id')
      .notNull()
      .references(() => shows.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    name: text('name').notNull(),
    color: text('color').notNull(),
    kind: text('kind', { enum: ['button', 'dropdown', 'text', 'toggle'] }).notNull(),
    options: jsonb('options').$type<string[]>().notNull().default([]),
    onLabel: text('on_label').notNull().default('ON'),
    offLabel: text('off_label').notNull().default('OFF'),
    createdAt: created(),
  },
  (t) => [index('categories_show').on(t.showId, t.position)],
);

// ── sessions & content ──────────────────────────────────────

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    showId: text('show_id')
      .notNull()
      .references(() => shows.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    episode: text('episode').notNull().default(''),
    episodeDate: date('episode_date', { mode: 'string' }),
    notes: text('notes').notNull().default(''),
    frameRate: doublePrecision('frame_rate').notNull(),
    startOffsetFrames: bigint('start_offset_frames', { mode: 'number' }).notNull().default(0),
    isRolling: boolean('is_rolling').notNull().default(false),
    rollStartedAt: ts('roll_started_at'),
    elapsedFrames: bigint('elapsed_frames', { mode: 'number' }).notNull().default(0),
    take: integer('take').notNull().default(0),
    sourceKind: text('source_kind', { enum: ['recorded', 'file', 'youtube'] }),
    sourceUrl: text('source_url'),
    keyTerms: text('key_terms').array().notNull().default(sql`'{}'::text[]`),
    archivedAt: ts('archived_at'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    search: tsvector('search').generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(title,'') || ' ' || coalesce(episode,'') || ' ' || coalesce(notes,''))`,
    ),
  },
  (t) => [
    index('sessions_show').on(t.showId, t.createdAt),
    index('sessions_search').using('gin', t.search),
  ],
);

export const events = pgTable(
  'events',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    categoryId: text('category_id').references(() => categories.id, { onDelete: 'set null' }),
    category: text('category').notNull(),
    color: text('color').notNull(),
    message: text('message').notNull().default(''),
    value: text('value'),
    timecodeFrames: bigint('timecode_frames', { mode: 'number' }),
    wallTime: ts('wall_time').notNull().defaultNow(),
    take: integer('take').notNull().default(0),
    source: text('source', { enum: ['operator', 'companion', 'agent', 'import'] }).notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    search: tsvector('search').generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(category,'') || ' ' || coalesce(message,'') || ' ' || coalesce(value,''))`,
    ),
  },
  (t) => [
    index('events_session').on(t.sessionId, t.timecodeFrames),
    index('events_search').using('gin', t.search),
  ],
);

export const audioSegments = pgTable(
  'audio_segments',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    ordinal: integer('ordinal').notNull(),
    startSec: doublePrecision('start_sec').notNull().default(0),
    durationSec: doublePrecision('duration_sec'),
    mimeType: text('mime_type').notNull(),
    origin: text('origin', { enum: ['recorded', 'file', 'youtube'] }).notNull(),
    fileName: text('file_name'),
    /** YouTube origin: the video URL the audio came from (server import or the import helper). */
    sourceUrl: text('source_url'),
    /**
     * Uploaded by the local import helper from a video the server cannot download (private,
     * members-only…): server-side compilations refuse it; build those locally.
     */
    sourcePrivate: boolean('source_private').notNull().default(false),
    objectKey: text('object_key').notNull(),
    /** S3 key of the waveform peaks object (worker `waveform` job); null until computed. */
    peaksKey: text('peaks_key'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    status: text('status', {
      enum: ['uploading', 'ready', 'transcribing', 'transcribed', 'failed'],
    })
      .notNull()
      .default('uploading'),
    error: text('error'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
  },
  (t) => [index('audio_segments_session').on(t.sessionId, t.ordinal)],
);

// Transcript tables (runs, edits, read model, speakers, the pre-v2 segments) live in
// @autologger/transcripts, in the `transcripts` Postgres schema; re-exported here like the kernel's.
export {
  sessionSpeakers,
  speakers,
  sttRuns,
  transcriptEdits,
  transcriptMigrations,
  transcriptSegments,
  transcriptSpans,
  transcripts,
  transcriptTurns,
} from '@autologger/transcripts/schema';

/**
 * YouTube comments of a session's video (worker `youtube_comments` job): source data for agents
 * (comments.list, search kind "comment"), like the transcript. A refetch replaces the session's
 * rows; not in the change log. Commenter ids and avatars are never stored; the display name only
 * for the uploader's own comments.
 */
export const youtubeComments = pgTable(
  'youtube_comments',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** YouTube's comment id. */
    commentId: text('comment_id').notNull(),
    /** YouTube's id of the comment this one replies to; null for top-level comments. */
    parentId: text('parent_id'),
    /** Position in YouTube's "top" order as fetched (replies follow their parent). */
    ordinal: integer('ordinal').notNull(),
    text: text('text').notNull(),
    likeCount: integer('like_count').notNull().default(0),
    pinned: boolean('pinned').notNull().default(false),
    /** Hearted by the channel. */
    hearted: boolean('hearted').notNull().default(false),
    byUploader: boolean('by_uploader').notNull().default(false),
    /** Display name, kept only when byUploader. */
    uploaderName: text('uploader_name'),
    /** Approximate (YouTube says "3 weeks ago"). */
    postedAt: ts('posted_at'),
    /**
     * The comment's reaction, classified by the embed job (media/embeddings.ts) with timestamps
     * left out of the text: enjoyed (a laugh, praise), complaint (boring, skip, bad) or other.
     * Null until classified; only top-level comments the job embeds and comments with a
     * timestamp are classified.
     */
    reaction: text('reaction', { enum: ['enjoyed', 'complaint', 'other'] }),
    fetchedAt: ts('fetched_at').notNull().defaultNow(),
    search: tsvector('search').generatedAlwaysAs(sql`to_tsvector('english', coalesce(text,''))`),
  },
  (t) => [
    uniqueIndex('youtube_comments_session_comment').on(t.sessionId, t.commentId),
    index('youtube_comments_session').on(t.sessionId, t.ordinal),
    index('youtube_comments_search').using('gin', t.search),
  ],
);

/**
 * The last comment fetch of a session (youtube_comments job): YouTube's comment count then, so a
 * refresh can skip a video whose count hasn't moved.
 */
export const youtubeCommentFetches = pgTable('youtube_comment_fetches', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  /** YouTube's comment count (top-level and replies) when fetched; null when it didn't say. */
  videoCommentCount: integer('video_comment_count'),
  storedCount: integer('stored_count').notNull(),
  fetchedAt: ts('fetched_at').notNull().defaultNow(),
});

/** Video timestamps written in a comment ("12:34", "1:02:03", "12:34-13:10"), in session seconds. */
export const youtubeCommentAnchors = pgTable(
  'youtube_comment_anchors',
  {
    id: text('id').primaryKey(),
    commentRowId: text('comment_row_id')
      .notNull()
      .references(() => youtubeComments.id, { onDelete: 'cascade' }),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    startSec: doublePrecision('start_sec').notNull(),
    /** Set when the comment wrote a range, and for every `meaning` anchor (its window's end). */
    endSec: doublePrecision('end_sec'),
    /**
     * `timestamp`: a time written in the comment (import). `meaning`: no time written; the embed
     * job matched the comment's text to the transcript window it describes (`score` = cosine
     * similarity).
     */
    source: text('source', { enum: ['timestamp', 'meaning'] })
      .notNull()
      .default('timestamp'),
    score: real('score'),
  },
  (t) => [
    index('youtube_comment_anchors_session').on(t.sessionId, t.startSec),
    index('youtube_comment_anchors_comment').on(t.commentRowId),
  ],
);

/**
 * Overlapping stretches of a session's transcript (~90 s, every 30 s, cut at segment
 * boundaries) with their embedding: what moments.search ranks by meaning and what comments
 * without a timestamp are matched to. Rebuilt by the `embed` job when the transcript changes.
 */
export const transcriptWindows = pgTable(
  'transcript_windows',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    startSec: doublePrecision('start_sec').notNull(),
    endSec: doublePrecision('end_sec').notNull(),
    /** The window's lines as embedded ("Speaker: text", one per segment). */
    text: text('text').notNull(),
    /** md5 of model + text: an unchanged window keeps its vector. */
    hash: text('hash').notNull(),
    model: text('model').notNull(),
    embedding: halfvec('embedding', { dimensions: EMBED_DIMS }).notNull(),
    createdAt: created(),
  },
  (t) => [
    index('transcript_windows_session').on(t.sessionId, t.startSec),
    index('transcript_windows_embedding').using('hnsw', t.embedding.op('halfvec_cosine_ops')),
  ],
);

/**
 * A session's embedding state (embed job): what the windows and comment matches were built
 * from. The worker re-embeds a session whose transcript or comments changed after this (only
 * sessions embedded before; media.embed starts one).
 */
export const sessionEmbeddings = pgTable('session_embeddings', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  model: text('model').notNull(),
  /** Newest transcript segment update the windows include. */
  transcriptAt: ts('transcript_at'),
  /** The comment fetch the comment vectors and matches come from. */
  commentsAt: ts('comments_at'),
  windows: integer('windows').notNull().default(0),
  comments: integer('comments').notNull().default(0),
  /** Comments without a timestamp matched to a window (`meaning` anchors). */
  matched: integer('matched').notNull().default(0),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** A YouTube comment's embedding (top-level comments; for matching them to transcript windows). */
export const youtubeCommentVectors = pgTable(
  'youtube_comment_vectors',
  {
    commentRowId: text('comment_row_id')
      .primaryKey()
      .references(() => youtubeComments.id, { onDelete: 'cascade' }),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    model: text('model').notNull(),
    embedding: halfvec('embedding', { dimensions: EMBED_DIMS }).notNull(),
  },
  (t) => [index('youtube_comment_vectors_session').on(t.sessionId)],
);

export const topics = pgTable(
  'topics',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    startSec: doublePrecision('start_sec').notNull(),
    durationSec: doublePrecision('duration_sec').notNull().default(0),
    level: integer('level').notNull().default(1),
    title: text('title').notNull(),
    summary: text('summary').notNull().default(''),
    via: text('via', { enum: viaEnum }).notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    search: tsvector('search').generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(title,'') || ' ' || coalesce(summary,''))`,
    ),
  },
  (t) => [
    index('topics_session').on(t.sessionId, t.startSec),
    index('topics_search').using('gin', t.search),
  ],
);

export const dashboards = pgTable(
  'dashboards',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    spec: jsonb('spec').notNull(),
    revision: integer('revision').notNull().default(1),
    via: text('via', { enum: viaEnum }).notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('dashboards_session').on(t.sessionId)],
);

// ── audit / undo ────────────────────────────────────────────

// ── agent & device credentials ──────────────────────────────

export const companionDevices = pgTable(
  'companion_devices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    showId: text('show_id')
      .notNull()
      .references(() => shows.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    targetSessionId: text('target_session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    createdAt: created(),
    lastSeenAt: ts('last_seen_at'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('companion_devices_show').on(t.showId)],
);

// ── video compilations ──────────────────────────────────────

/** One clip of a compilation: a range of a session in session seconds (as transcript_text). */
export interface CompilationClipRow {
  sessionId: string;
  /** The session's title when the compilation was created (kept if the session is deleted). */
  sessionTitle: string;
  startSec: number;
  endSec: number;
  label?: string;
  /**
   * The "Compilation" event compilations.create logged for this clip in its session (absent
   * with logEvents: false); compilations.delete deletes it if it still exists.
   */
  eventId?: string;
}

/**
 * A video built by the worker (`compile` job) from ranges of YouTube-sourced sessions of a show:
 * each clip's section is downloaded with yt-dlp, normalised and concatenated into one MP4 stored
 * at `objectKey` (compilationKeyFor). Not content in the change-log sense (no undo).
 */
export const compilations = pgTable(
  'compilations',
  {
    id: text('id').primaryKey(),
    showId: text('show_id')
      .notNull()
      .references(() => shows.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    clips: jsonb('clips').$type<CompilationClipRow[]>().notNull(),
    status: text('status', { enum: ['queued', 'running', 'ready', 'failed'] })
      .notNull()
      .default('queued'),
    progress: text('progress'),
    error: text('error'),
    /** Built by the local import helper (compilations.createUpload/completeUpload), not the worker. */
    buildLocally: boolean('build_locally').notNull().default(false),
    /** S3 key of the MP4; set once it is stored. */
    objectKey: text('object_key'),
    /** Sum of the clip lengths until the video exists, then the video's measured length. */
    durationSec: doublePrecision('duration_sec').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('compilations_show').on(t.showId, t.createdAt)],
);
