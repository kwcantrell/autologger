// Wire types of the documents module (zod-free types only; web-safe).

/**
 * `youtube_channel` (value `UC…` channel id or `@handle`) is never fetched or polled: it marks a
 * channel whose videos the variant may import as recordings without a person's approval.
 */
export type SourceKind =
  | 'domain'
  | 'rss'
  | 'atom'
  | 'arxiv_query'
  | 'changelog'
  | 'youtube_channel';
export type TrustTier = 'primary' | 'reputable' | 'community';
/** `withdrawn`: approved once, then taken back by a person (documents.withdraw); never fetched again. */
export type DocumentStatus = 'proposed' | 'approved' | 'rejected' | 'withdrawn';
/** A triage verdict on a proposal (documents.note). */
export type TriageVerdict = 'relevant' | 'maybe' | 'off-topic';

export interface DocSourceInfo {
  id: string;
  spaceId: string;
  kind: SourceKind;
  value: string;
  trust: TrustTier;
  label: string | null;
  notes: string | null;
  pollIntervalMin: number;
  /**
   * Feeds: new items are approved at once (a person opted in; still only primary/reputable feeds,
   * and only items a `domain` entry covers). False: every item waits as proposed.
   */
  autoApprove: boolean;
  lastPolledAt: string | null;
  /**
   * Feeds: when the next scheduled poll is due (lastPolledAt + pollIntervalMin, or when it was
   * added if never polled); the worker queues it on its first tick after that (about a minute), so
   * a time in the past means "due, queued shortly". Null for entries that are never polled.
   */
  nextPollAt: string | null;
  /** The last poll's error; null when it succeeded (or none has run yet). */
  pollError: string | null;
}

export interface DocumentInfo {
  id: string;
  spaceId: string;
  url: string;
  title: string | null;
  authors: string[];
  publishedAt: string | null;
  status: DocumentStatus;
  /**
   * The trust tier it counts at now (documents.ts liveTrust): the most trusted of the allowlist
   * entry it came through, as that entry is today (a `domain` entry only while it still covers the
   * URL), and the best `domain` entry covering its URL today; null when none does.
   */
  trust: TrustTier | null;
  sourceId: string | null;
  note: string | null;
  /**
   * Triage of a proposal (documents.note): a note for the reviewer, a topic hint, a verdict, who
   * and when.
   */
  triageNote: string | null;
  triageTopic: string | null;
  triageVerdict: TriageVerdict | null;
  triagedBy: string | null;
  triagedAt: string | null;
  proposedBy: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  latestSnapshotId: string | null;
  lastFetchedAt: string | null;
  fetchError: string | null;
  createdAt: string;
}

export interface SnapshotInfo {
  id: string;
  fetchedAt: string;
  finalUrl: string;
  contentType: string;
  title: string | null;
  licence: string | null;
  /** Characters of extracted text; null until extracted. */
  chars: number | null;
}

export interface SectionText {
  path: string;
  heading: string;
  level: number;
  page: number | null;
  /** Character range in the snapshot's text (what quote anchors resolve to). */
  start: number;
  end: number;
  text: string;
}

export interface DocumentReadResult {
  document: DocumentInfo;
  /** The snapshot read (latest unless snapshotId was given); null before the first fetch. */
  snapshot: SnapshotInfo | null;
  /** Newest first, at most 10: ids for documents.diff. */
  snapshots: SnapshotInfo[];
  /** Every section's path and heading (the outline), always complete. */
  outline: { path: string; heading: string; level: number; page: number | null }[];
  /** Section texts from `fromSection`, up to about maxChars. */
  sections: SectionText[];
  /** Pass as fromSection to read on; null at the end. */
  nextSection: string | null;
}

/** documents.locate: where a cited quote is in a document's latest snapshot. */
export interface DocumentLocateResult {
  /**
   * `same`: found word for word (in the cited section, when one was given); `moved`: word for word
   * in another section; `changed`: only a close match (the wording changed); `gone`: not found, or
   * the document has no extracted text yet (snapshotId null).
   */
  status: 'same' | 'moved' | 'changed' | 'gone';
  snapshotId: string | null;
  sectionPath: string | null;
  /** Character range [start, end) in the snapshot's text; null when gone. */
  start: number | null;
  end: number | null;
}

export interface DocumentFindHit {
  documentId: string;
  title: string | null;
  url: string;
  trust: TrustTier | null;
  snapshotId: string;
  sectionPath: string;
  heading: string;
  /** Matching words marked with «…». */
  snippet: string;
  /** When the snapshot searched was fetched (ISO 8601): how current the passage is. */
  fetchedAt: string;
  /** What found it: the query's words, its meaning, or both. */
  matchedBy: 'words' | 'meaning' | 'both';
}

export interface DocumentFindResult {
  hits: DocumentFindHit[];
  /** Whether meaning was searched too (meaning not false and embeddings configured). */
  byMeaning: boolean;
  /**
   * True when sections matching only some of the words (at least half) were added after the
   * sections matching all of them, because fewer than `limit` matched all.
   */
  relaxedQuery?: true;
}

export interface SectionDiff {
  path: string;
  heading: string;
  change: 'added' | 'removed' | 'changed';
  /** Words removed and added (changed sections). */
  removedWords: number;
  addedWords: number;
  /** The first few changed passages: `- old words` / `+ new words`. */
  excerpts: string[];
}

export interface DocumentDiffResult {
  documentId: string;
  fromSnapshotId: string;
  toSnapshotId: string;
  unchangedSections: number;
  sections: SectionDiff[];
}

export interface ProposeResult {
  document: DocumentInfo;
  /** False when the URL was already in the space (its existing row is returned). */
  created: boolean;
}
