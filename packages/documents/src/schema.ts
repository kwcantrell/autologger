// The documents module's tables, in the `documents` Postgres schema: a space's allowlist of
// sources (domains and feeds), its documents (proposed, approved, rejected or withdrawn), their dated
// snapshots with extracted text and sections, and the items seen in feeds.
//
// No foreign keys leave the module: a document's space (`space_id`) and team (`team_id`) are plain
// ids resolved through the host, and users are plain ids too (`proposed_by`, `decided_by`), so the
// module's migrations (../drizzle) apply on their own after the variant's.

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const DOCUMENTS_SCHEMA = 'documents';
export const documentsSchema = pgSchema(DOCUMENTS_SCHEMA);

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => ts('created_at').notNull().defaultNow();

export const SOURCE_KINDS = [
  'domain',
  'rss',
  'atom',
  'arxiv_query',
  'changelog',
  'youtube_channel',
] as const;
export const TRUST_TIERS = ['primary', 'reputable', 'community'] as const;
export const DOCUMENT_STATUSES = ['proposed', 'approved', 'rejected', 'withdrawn'] as const;
export const TRIAGE_VERDICTS = ['relevant', 'maybe', 'off-topic'] as const;

/**
 * The allowlist: what a space trusts. `domain` entries (`example.com`, `*.example.com`, or a path
 * entry `github.com/anthropics`: urls.ts) allow fetching pages on that domain (and its subdomains;
 * a path entry only its path); feed entries (`rss`, `atom`, `arxiv_query`, `changelog`) are polled for new
 * items. Only owners/admins edit it (sources.save).
 */
export const docSources = documentsSchema.table(
  'doc_sources',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id').notNull(),
    teamId: text('team_id').notNull(),
    kind: text('kind', { enum: SOURCE_KINDS }).notNull(),
    /** A domain (`anthropic.com`), a feed URL, or an arXiv API search query. */
    value: text('value').notNull(),
    trust: text('trust', { enum: TRUST_TIERS }).notNull(),
    label: text('label'),
    notes: text('notes'),
    /**
     * Feeds: approve new items at once (a person's opt-in, sources.save). Off by default: items wait
     * as proposed. Even on, an item is approved only when the feed is primary/reputable and a
     * `domain` entry covers its URL.
     */
    autoApprove: boolean('auto_approve').notNull().default(false),
    /** Feeds: how often to poll. */
    pollIntervalMin: integer('poll_interval_min').notNull().default(360),
    lastPolledAt: ts('last_polled_at'),
    /** Feeds: conditional-request validators of the last poll. */
    etag: text('etag'),
    lastModified: text('last_modified'),
    pollError: text('poll_error'),
    approvedBy: text('approved_by'),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('doc_sources_space_value').on(t.spaceId, t.kind, t.value),
    index('doc_sources_poll').on(t.kind, t.lastPolledAt),
  ],
);

/** A document a space tracks: a URL, approved before the server fetches it. */
export const documents = documentsSchema.table(
  'documents',
  {
    id: text('id').primaryKey(),
    spaceId: text('space_id').notNull(),
    teamId: text('team_id').notNull(),
    /** Normalized URL (no fragment, no tracking parameters). */
    url: text('url').notNull(),
    title: text('title'),
    authors: text('authors').array().notNull().default(sql`'{}'::text[]`),
    publishedAt: ts('published_at'),
    /** The allowlist entry it came through (domain match or feed); null for a one-off approval. */
    sourceId: text('source_id').references(() => docSources.id, { onDelete: 'set null' }),
    trust: text('trust', { enum: TRUST_TIERS }),
    status: text('status', { enum: DOCUMENT_STATUSES }).notNull().default('proposed'),
    /** Why it was proposed (agent note) or rejected (reviewer note). */
    note: text('note'),
    proposedBy: text('proposed_by'),
    proposedVia: text('proposed_via'),
    decidedBy: text('decided_by'),
    decidedAt: ts('decided_at'),
    /** Triage of a proposal (documents.note, agents too): a note for the reviewer and a topic hint. */
    triageNote: text('triage_note'),
    triageTopic: text('triage_topic'),
    /** Triage verdict (documents.note): relevant, maybe or off-topic; null when none was given. */
    triageVerdict: text('triage_verdict', { enum: TRIAGE_VERDICTS }),
    triagedBy: text('triaged_by'),
    triagedAt: ts('triaged_at'),
    latestSnapshotId: text('latest_snapshot_id'),
    lastFetchedAt: ts('last_fetched_at'),
    fetchError: text('fetch_error'),
    createdAt: created(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('documents_space_url').on(t.spaceId, t.url),
    index('documents_space_status').on(t.spaceId, t.status, t.createdAt),
  ],
);

/** One fetch of a document whose bytes changed: raw bytes in object storage, extracted text here. */
export const docSnapshots = documentsSchema.table(
  'doc_snapshots',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    fetchedAt: ts('fetched_at').notNull().defaultNow(),
    /** Where the bytes came from after redirects (arXiv: the HTML or PDF version). */
    finalUrl: text('final_url').notNull(),
    contentType: text('content_type').notNull(),
    /** sha256 of the raw bytes: an unchanged fetch adds no snapshot. */
    contentHash: text('content_hash').notNull(),
    etag: text('etag'),
    lastModified: text('last_modified'),
    objectKey: text('object_key'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    /** Set by doc_extract; null until extracted. */
    extractedAt: ts('extracted_at'),
    extractor: text('extractor'),
    title: text('title'),
    /** The whole extracted text; sections are character ranges of it. */
    text: text('text'),
    licence: text('licence'),
    extractError: text('extract_error'),
  },
  (t) => [index('doc_snapshots_document').on(t.documentId, t.fetchedAt)],
);

/** A section of a snapshot's text: what agents read and search, and what anchors name. */
export const docSections = documentsSchema.table(
  'doc_sections',
  {
    id: text('id').primaryKey(),
    snapshotId: text('snapshot_id')
      .notNull()
      .references(() => docSnapshots.id, { onDelete: 'cascade' }),
    ordinal: integer('ordinal').notNull(),
    /** Heading numbering ("2", "2.1") or page ("p3") when a PDF has no detectable headings. */
    path: text('path').notNull(),
    heading: text('heading').notNull(),
    level: integer('level').notNull(),
    /** Character range [start, end) of the snapshot's text. */
    start: integer('start').notNull(),
    end: integer('end').notNull(),
    page: integer('page'),
    text: text('text').notNull(),
    /**
     * The headings from the top of the document down to this one, joined with " > " (the outline
     * trail), for search context; null on sections extracted before it existed and not backfilled.
     */
    headingPath: text('heading_path'),
    /** The document's title when extracted (the snapshot's, else the document's), for search. */
    docTitle: text('doc_title'),
    /**
     * Search vector with context: the section's heading and the document title weigh most (A), the
     * heading trail next (B), the text least (D) — so "prompt caching pricing" finds a "Pricing"
     * section of the prompt caching page. Rank with length normalization (documents.find).
     */
    search: tsvector('search').generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(heading,'') || ' ' || coalesce(doc_title,'')), 'A') || setweight(to_tsvector('english', coalesce(heading_path,'')), 'B') || to_tsvector('english', coalesce(text,''))`,
    ),
  },
  (t) => [
    uniqueIndex('doc_sections_snapshot_ordinal').on(t.snapshotId, t.ordinal),
    index('doc_sections_search').using('gin', t.search),
  ],
);

/** Items seen in a feed: new ones become documents. */
export const feedItems = documentsSchema.table(
  'feed_items',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => docSources.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    title: text('title'),
    publishedAt: ts('published_at'),
    seenAt: ts('seen_at').notNull().defaultNow(),
    documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
  },
  (t) => [uniqueIndex('feed_items_source_url').on(t.sourceId, t.url)],
);

/**
 * When the module last sent a request to a rate-limited host (the arXiv API): with an advisory
 * lock per host, it spaces requests across every space and worker process (rateLimit.ts).
 */
export const hostRequests = documentsSchema.table('host_requests', {
  host: text('host').primaryKey(),
  lastRequestAt: ts('last_request_at').notNull(),
});
