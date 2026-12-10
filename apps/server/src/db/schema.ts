import type {
  TranscriptRule,
  TranscriptRunSpan,
  TranscriptRunSpeaker,
  TranscriptRunWords,
  TranscriptWord,
} from '@autologger/contract';
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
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

// ── people & access ─────────────────────────────────────────

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  googleSub: text('google_sub').unique(),
  name: text('name').notNull().default(''),
  pictureUrl: text('picture_url'),
  status: text('status', { enum: ['pending', 'active', 'disabled'] })
    .notNull()
    .default('pending'),
  isSuperadmin: boolean('is_superadmin').notNull().default(false),
  createdAt: created(),
  lastLoginAt: ts('last_login_at'),
});

export const authSessions = pgTable(
  'auth_sessions',
  {
    idHash: text('id_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: created(),
    expiresAt: ts('expires_at').notNull(),
    userAgent: text('user_agent'),
  },
  (t) => [index('auth_sessions_user').on(t.userId)],
);

export const teams = pgTable('teams', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: created(),
});

export const teamMembers = pgTable(
  'team_members',
  {
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'admin', 'member'] }).notNull(),
    joinedAt: ts('joined_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    uniqueIndex('team_one_owner').on(t.teamId).where(sql`role = 'owner'`),
    index('team_members_user').on(t.userId),
  ],
);

export const teamInvites = pgTable(
  'team_invites',
  {
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role', { enum: ['admin', 'member'] }).notNull(),
    invitedBy: text('invited_by').references(() => users.id, { onDelete: 'set null' }),
    invitedAt: ts('invited_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.email] }), index('team_invites_email').on(t.email)],
);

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

export const transcriptSegments = pgTable(
  'transcript_segments',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    audioSegmentId: text('audio_segment_id').references(() => audioSegments.id, {
      onDelete: 'cascade',
    }),
    startSec: doublePrecision('start_sec').notNull(),
    endSec: doublePrecision('end_sec').notNull(),
    speaker: text('speaker').notNull().default(''),
    text: text('text').notNull(),
    words: jsonb('words')
      .$type<{ w: string; s: number; e: number; sp?: number }[]>()
      .notNull()
      .default([]),
    edited: boolean('edited').notNull().default(false),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    search: tsvector('search').generatedAlwaysAs(sql`to_tsvector('english', coalesce(text,''))`),
  },
  (t) => [
    index('transcript_session').on(t.sessionId, t.startSec),
    index('transcript_search').using('gin', t.search),
  ],
);

// ── transcripts v2 (docs/developers/transcripts-v2.md) ─────────────
// Immutable STT runs + a time-anchored edit layer; `transcript_turns` and `transcript_spans` are
// the read model, rebuilt from them by resolveTranscript (transcript/resolve.ts).
// `transcript_segments` above is the pre-v2 table, kept only until the data migration is done.

/**
 * One transcription of one recording (or, audio_segment_id null, a session-level imported
 * transcript), never edited. `words` keeps the run's lexical core (TranscriptRun `words`,
 * seconds from the recording's start) so the read model can be rebuilt without S3; the full run
 * (alternatives, embeddings, …) is in S3 at `blob_key` when it was stored there. At most one run
 * per recording is `active`.
 */
export const sttRuns = pgTable(
  'stt_runs',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    audioSegmentId: text('audio_segment_id').references(() => audioSegments.id, {
      onDelete: 'cascade',
    }),
    kind: text('kind', { enum: ['final', 'chunk', 'imported'] }).notNull(),
    chunkIndex: integer('chunk_index'),
    model: text('model').notNull(),
    modelVersion: text('model_version'),
    profileVersion: integer('profile_version'),
    status: text('status', { enum: ['queued', 'running', 'done', 'failed'] })
      .notNull()
      .default('done'),
    active: boolean('active').notNull().default(false),
    blobKey: text('blob_key'),
    words: jsonb('words').$type<TranscriptRunWords>().notNull(),
    speakers: jsonb('speakers').$type<TranscriptRunSpeaker[]>().notNull().default([]),
    spans: jsonb('spans').$type<TranscriptRunSpan[]>().notNull().default([]),
    stats: jsonb('stats')
      .$type<{ words: number; speakers: number; meanConf: number | null; durationSec: number }>()
      .notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
  },
  (t) => [
    index('stt_runs_session').on(t.sessionId, t.createdAt),
    uniqueIndex('stt_runs_active')
      .on(t.sessionId, sql`coalesce(${t.audioSegmentId}, '')`)
      .where(sql`${t.active}`),
  ],
);

/**
 * The move of a session's pre-v2 transcript (transcript_segments) to runs + edits
 * (transcript/migrateV2.ts): done once, or failed with its error after `attempts` tries.
 */
export const transcriptMigrations = pgTable('transcript_migrations', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  state: text('state', { enum: ['done', 'failed'] }).notNull(),
  /** done: edits | unchanged | baked | empty. */
  outcome: text('outcome'),
  attempts: integer('attempts').notNull().default(0),
  error: text('error'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** A person who speaks in the team's sessions (team-level; voiceprints come later). */
export const speakers = pgTable(
  'speakers',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** The person's wiki page, once linked. */
    wikiPageId: text('wiki_page_id').references(() => wikiPages.id, { onDelete: 'set null' }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
  },
  (t) => [uniqueIndex('speakers_team_name').on(t.teamId, sql`lower(${t.name})`)],
);

/**
 * Who a run's speaker cluster is in this session: a team speaker, or only a label (a generic
 * "Speaker 3" keeps no team speaker). Undoable (change log entity session_speaker).
 */
export const sessionSpeakers = pgTable(
  'session_speakers',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    runId: text('run_id')
      .notNull()
      .references(() => sttRuns.id, { onDelete: 'cascade' }),
    cluster: integer('cluster').notNull(),
    speakerId: text('speaker_id').references(() => speakers.id, { onDelete: 'cascade' }),
    label: text('label'),
    source: text('source', { enum: ['auto', 'suggested', 'confirmed'] })
      .notNull()
      .default('confirmed'),
    score: real('score'),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex('session_speakers_cluster').on(t.runId, t.cluster),
    index('session_speakers_session').on(t.sessionId),
  ],
);

/**
 * One correction on top of the active runs, anchored by time (session seconds) and by the words
 * it replaced (`from_text`, normalized), so it can be re-applied to a new run. `text`: the words
 * whose midpoint lies in [start_sec, end_sec] become `to_text` (none: an insertion at start_sec;
 * empty to_text: a deletion). `speaker`: those words are spoken by speaker_id / speaker_label.
 * Applied in `seq` order. Undoable (change log entity transcript_edit).
 */
export const transcriptEdits = pgTable(
  'transcript_edits',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    /** Order of application (a database sequence: safe across processes). */
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    startSec: doublePrecision('start_sec').notNull(),
    endSec: doublePrecision('end_sec').notNull(),
    kind: text('kind', { enum: ['text', 'speaker'] }).notNull(),
    /** The overlap lane of the words it changes (0: the main one). */
    lane: integer('lane').notNull().default(0),
    fromText: text('from_text').notNull().default(''),
    toText: text('to_text'),
    /** Speaker label of the words before the edit (for the change log). */
    fromSpeaker: text('from_speaker'),
    speakerId: text('speaker_id').references(() => speakers.id, { onDelete: 'set null' }),
    speakerLabel: text('speaker_label'),
    status: text('status', { enum: ['applied', 'conflict', 'satisfied'] })
      .notNull()
      .default('applied'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    via: text('via', { enum: ['web', 'mcp', 'companion', 'worker', 'system'] }).notNull(),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('transcript_edits_session').on(t.sessionId, t.seq)],
);

/**
 * Read model: speaker turns of the resolved transcript (active runs + applied edits + speaker
 * map). Rebuilt by resolveTranscript; never written by ops directly. Ids are derived from the
 * session and start time, so an unchanged turn keeps its id across rebuilds.
 */
export const transcriptTurns = pgTable(
  'transcript_turns',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    audioSegmentId: text('audio_segment_id').references(() => audioSegments.id, {
      onDelete: 'cascade',
    }),
    startSec: doublePrecision('start_sec').notNull(),
    endSec: doublePrecision('end_sec').notNull(),
    lane: integer('lane').notNull().default(0),
    speaker: text('speaker').notNull().default(''),
    speakerId: text('speaker_id'),
    /** The words' speaker key: `r:<runId>:<cluster>` (unmapped cluster) or `s:…`/`l:…` (edits). */
    speakerKey: text('speaker_key').notNull().default(''),
    text: text('text').notNull(),
    words: jsonb('words').$type<TranscriptWord[]>().notNull().default([]),
    edited: boolean('edited').notNull().default(false),
    provisional: boolean('provisional').notNull().default(false),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    search: tsvector('search').generatedAlwaysAs(sql`to_tsvector('english', coalesce(text,''))`),
  },
  (t) => [
    index('transcript_turns_session').on(t.sessionId, t.startSec),
    index('transcript_turns_search').using('gin', t.search),
  ],
);

/** Read model: the active runs' non-speech and quality spans, in session seconds. */
export const transcriptSpans = pgTable(
  'transcript_spans',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    runId: text('run_id')
      .notNull()
      .references(() => sttRuns.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    startSec: doublePrecision('start_sec').notNull(),
    endSec: doublePrecision('end_sec').notNull(),
    conf: real('conf'),
    value: text('value'),
    speakerKey: text('speaker_key'),
  },
  (t) => [index('transcript_spans_session').on(t.sessionId, t.startSec)],
);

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

/** Length of the embedding vectors (Qwen3-Embedding-4B; see media/embeddings.ts). */
export const EMBED_DIMS = 2560;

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

/**
 * Vectors of short moment texts (wiki citation sentences, chapter titles, event notes), by md5
 * of model + text: moments.search scores a moment on its own words as well as its window's.
 * Filled as searches need them; a text that changes gets a new row.
 */
export const textVectors = pgTable('text_vectors', {
  hash: text('hash').primaryKey(),
  model: text('model').notNull(),
  embedding: halfvec('embedding', { dimensions: EMBED_DIMS }).notNull(),
  createdAt: created(),
});

const viaEnum = ['web', 'mcp', 'companion', 'worker', 'system'] as const;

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

/**
 * Wiki pages live in one of two layers: a show's wiki (showId set) or its team's wiki (teamId set,
 * showId null) for people, bits and topics shared across shows. Exactly one of the two is set. A
 * show page's [[links]] resolve to the show's pages first, then the team's; a team page's to team
 * pages only.
 */
export const wikiPages = pgTable(
  'wiki_pages',
  {
    id: text('id').primaryKey(),
    showId: text('show_id').references(() => shows.id, { onDelete: 'cascade' }),
    teamId: text('team_id').references(() => teams.id, { onDelete: 'cascade' }),
    kind: text('kind', {
      enum: ['person', 'topic', 'bit', 'session', 'question', 'hub'],
    }).notNull(),
    title: text('title').notNull(),
    titleNorm: text('title_norm').notNull(),
    bodyMd: text('body_md').notNull().default(''),
    aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    revision: integer('revision').notNull().default(1),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    /** Soft delete: the page and its revisions stay so the deletion can be undone. */
    deletedAt: ts('deleted_at'),
    search: tsvector('search').generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(title,'') || ' ' || coalesce(body_md,''))`,
    ),
  },
  (t) => [
    // Titles are unique among live pages only, so a deleted page's title can be reused.
    uniqueIndex('wiki_pages_title').on(t.showId, t.titleNorm).where(sql`deleted_at is null`),
    uniqueIndex('wiki_pages_team_title')
      .on(t.teamId, t.titleNorm)
      .where(sql`deleted_at is null and team_id is not null`),
    index('wiki_pages_search').using('gin', t.search),
    // One hub (a show's main page) per show wiki.
    uniqueIndex('wiki_pages_one_hub').on(t.showId).where(sql`kind = 'hub' and deleted_at is null`),
    check('wiki_pages_layer', sql`(show_id is null) <> (team_id is null)`),
  ],
);

export const wikiRevisions = pgTable(
  'wiki_revisions',
  {
    pageId: text('page_id')
      .notNull()
      .references(() => wikiPages.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    bodyMd: text('body_md').notNull(),
    aliases: jsonb('aliases').$type<string[]>().notNull(),
    authorId: text('author_id').references(() => users.id, { onDelete: 'set null' }),
    via: text('via', { enum: viaEnum }).notNull(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.revision] })],
);

/**
 * Link index: the distinct [[link]] targets of each page's current body (wikiLinkTargets), kept in
 * step with every body write and undo. Targets are stored normalised, not as page ids, and resolve
 * to pages through titles and aliases at read time, so renames and new aliases need no reindex.
 * Rows of a soft-deleted page stay (undo brings them back); readers join live pages.
 */
export const wikiLinks = pgTable(
  'wiki_links',
  {
    fromPageId: text('from_page_id')
      .notNull()
      .references(() => wikiPages.id, { onDelete: 'cascade' }),
    /** normTitle(target): what titles and aliases are matched against. */
    targetNorm: text('target_norm').notNull(),
    /** The target as first written in the body (wiki.lint reports it). */
    target: text('target').notNull(),
    /** Order of first appearance in the body. */
    ord: integer('ord').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.fromPageId, t.targetNorm] }),
    index('wiki_links_target').on(t.targetNorm),
  ],
);

/**
 * Citation index: the session citations of each page's current body (wikiCitations, repeats kept),
 * kept in step with every body write and undo like wiki_links. sessionId is as written, not a
 * foreign key: a citation may name a session that is gone or in another show (wiki.lint reports
 * it). Rows of a soft-deleted page stay; readers join live pages.
 */
export const wikiCitations = pgTable(
  'wiki_citations',
  {
    fromPageId: text('from_page_id')
      .notNull()
      .references(() => wikiPages.id, { onDelete: 'cascade' }),
    /** Order in the body. */
    ord: integer('ord').notNull(),
    sessionId: text('session_id').notNull(),
    /** Seconds from the session start (`t`). */
    startSec: doublePrecision('start_sec').notNull(),
    /** `to` as written (may be <= startSec; wiki.lint flags it), null without one. */
    endSec: doublePrecision('end_sec'),
    label: text('label').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.fromPageId, t.ord] }),
    index('wiki_citations_session').on(t.sessionId),
  ],
);

// ── audit / undo ────────────────────────────────────────────

export const changes = pgTable(
  'changes',
  {
    id: text('id').primaryKey(),
    at: ts('at').notNull().defaultNow(),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    via: text('via', { enum: viaEnum }).notNull(),
    clientName: text('client_name'),
    tokenId: text('token_id'),
    op: text('op').notNull(),
    entity: text('entity', {
      enum: [
        'event',
        'topic',
        'transcript_segment',
        'transcript_edit',
        'session_speaker',
        'stt_run',
        'show_transcription',
        'dashboard',
        'wiki_page',
        'category',
        'session',
        'audio_segment',
      ],
    }).notNull(),
    entityId: text('entity_id').notNull(),
    kind: text('kind', { enum: ['create', 'update', 'delete'] }).notNull(),
    summary: text('summary').notNull(),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    /** Null only for team-level changes (team wiki pages), which carry teamId instead. */
    showId: text('show_id').references(() => shows.id, { onDelete: 'cascade' }),
    teamId: text('team_id').references(() => teams.id, { onDelete: 'cascade' }),
    before: jsonb('before'),
    after: jsonb('after'),
    revertedAt: ts('reverted_at'),
    revertOf: text('revert_of'),
    /** Shared by every change one op call wrote (null on rows from before groups existed). */
    groupId: text('group_id'),
  },
  (t) => [
    index('changes_session').on(t.sessionId, t.at),
    index('changes_show').on(t.showId, t.at),
    index('changes_team').on(t.teamId, t.at).where(sql`team_id is not null`),
    index('changes_entity').on(t.entity, t.entityId, t.at),
    // changes.list entityId alone (#430).
    index('changes_entity_id').on(t.entityId, t.at),
    index('changes_group').on(t.groupId),
    // The show's MCP clients and Companion devices (shows.get): a skip scan over this index reads
    // one entry per distinct name instead of every change of the show.
    index('changes_show_client')
      .on(t.showId, t.via, t.clientName)
      .where(sql`${t.clientName} is not null`),
    check('changes_scope', sql`show_id is not null or team_id is not null`),
  ],
);

// ── agent & device credentials ──────────────────────────────

export const oauthClients = pgTable('oauth_clients', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
  metadata: jsonb('metadata').notNull().default({}),
  createdAt: created(),
});

/** An /oauth/authorize request waiting for the signed-in user's consent in the SPA. */
export const oauthRequests = pgTable('oauth_requests', {
  id: text('id').primaryKey(),
  clientId: text('client_id')
    .notNull()
    .references(() => oauthClients.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  state: text('state'),
  scope: text('scope').notNull().default(''),
  resource: text('resource'),
  createdAt: created(),
  expiresAt: ts('expires_at').notNull(),
});

export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id')
    .notNull()
    .references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  scope: text('scope').notNull().default(''),
  resource: text('resource'),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
});

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['pat', 'oauth_access', 'oauth_refresh'] }).notNull(),
    name: text('name').notNull(),
    clientId: text('client_id').references(() => oauthClients.id, { onDelete: 'cascade' }),
    /** Groups an OAuth grant's access + refresh tokens so revoking one revokes all. */
    grantId: text('grant_id'),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    scope: text('scope').notNull().default(''),
    createdAt: created(),
    lastUsedAt: ts('last_used_at'),
    expiresAt: ts('expires_at'),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('api_tokens_user').on(t.userId), index('api_tokens_grant').on(t.grantId)],
);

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

/**
 * Upload slots of wiki.createUpload: the short `PUT /api/wiki-uploads/<id>` route (http/uploads.ts)
 * writes the body to objectKey until expiresAt. The id is the secret; no sign-in is needed, as for
 * a presigned URL. Expired rows are removed by the media sweep.
 */
export const wikiUploads = pgTable(
  'wiki_uploads',
  {
    id: text('id').primaryKey(),
    objectKey: text('object_key').notNull(),
    expiresAt: ts('expires_at').notNull(),
    createdAt: created(),
  },
  (t) => [index('wiki_uploads_expires').on(t.expiresAt)],
);

// ── background jobs ─────────────────────────────────────────

export const jobs = pgTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    kind: text('kind', {
      enum: ['transcribe', 'youtube_import', 'waveform', 'compile', 'youtube_comments', 'embed'],
    }).notNull(),
    status: text('status', { enum: ['queued', 'running', 'done', 'failed'] })
      .notNull()
      .default('queued'),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
    /** Show-level jobs only (compile; session_id is null): the show they belong to. */
    showId: text('show_id').references(() => shows.id, { onDelete: 'cascade' }),
    payload: jsonb('payload').notNull().default({}),
    actorId: text('actor_id').references(() => users.id, { onDelete: 'set null' }),
    error: text('error'),
    progress: text('progress'),
    attempts: integer('attempts').notNull().default(0),
    runAfter: ts('run_after').notNull().defaultNow(),
    lockedAt: ts('locked_at'),
    /** When the current (or last) attempt was claimed; cleared when the job is requeued. */
    startedAt: ts('started_at'),
    /** Failed jobs only: when someone acknowledged the failure (jobs.dismiss). */
    dismissedAt: ts('dismissed_at'),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('jobs_queue').on(t.status, t.runAfter),
    index('jobs_session').on(t.sessionId, t.createdAt),
    index('jobs_show').on(t.showId, t.createdAt),
    // Recent finished jobs per kind (duration estimates in jobs.list).
    index('jobs_finished').on(t.kind, t.status, t.updatedAt),
    // One comment fetch queued or running per session (enqueueCommentsJob).
    uniqueIndex('jobs_one_active_comment_fetch')
      .on(t.sessionId)
      .where(sql`kind = 'youtube_comments' and status in ('queued', 'running')`),
  ],
);

/**
 * Running worker processes (heartbeat). Each worker inserts its row on start, bumps last_seen_at
 * every WORKER_HEARTBEAT_SEC and deletes it on clean shutdown; rows not seen for
 * WORKER_STALE_SEC are ignored (jobs.list etaSec sums the live ones' concurrency).
 */
export const workers = pgTable('workers', {
  id: text('id').primaryKey(),
  concurrency: integer('concurrency').notNull(),
  /** Per job kind slot caps (WORKER_CONCURRENCY_<KIND>). */
  kindConcurrency: jsonb('kind_concurrency').notNull().default({}),
  startedAt: ts('started_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
});
