// The knowledge module's ops: input schemas and output types of wiki.* and graph.*. The
// variant composes them into its op catalog (@autologger/contract spreads knowledgeOpInputs).

import { z } from 'zod';
import type {
  GraphEntity,
  GraphEntityCounts,
  GraphExportJsonLd,
  GraphExportRows,
  WikiLint,
  WikiList,
  WikiPage,
  WikiRevision,
  WikiSavedCitations,
  WikiUpload,
} from './types.ts';

const id = z.string().min(1).max(64);
const compact = z.boolean().default(false);

export const knowledgeOpInputs = {
  // ── wiki ──────────────────────────────────────────────────
  'wiki.list': z
    .object({
      /** A show's wiki, or (teamId) its team's shared wiki; exactly one. */
      showId: id.optional(),
      teamId: id.optional(),
      kind: z.enum(['person', 'topic', 'bit', 'session', 'question', 'hub']).optional(),
      include: z.enum(['summary', 'body']).optional(),
      linksTo: id.optional(),
      citesSession: id.optional(),
      /** With citesSession: per-page `citationCount` instead of the `citations` ranges. */
      countOnly: z.boolean().optional(),
      /** Only pages with a line containing this text (raw or as read); adds their raw `lines`. */
      find: z
        .string()
        .trim()
        .min(2)
        .max(500)
        .regex(/[\p{L}\p{N}]{2}/u, 'find needs at least two letters or digits in a row')
        .optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    })
    .refine((v) => (v.showId === undefined) !== (v.teamId === undefined), {
      message: 'Pass exactly one of showId or teamId',
    }),
  'wiki.get': z.object({
    pageId: id.optional(),
    showId: id.optional(),
    teamId: id.optional(),
    title: z.string().optional(),
  }),
  'wiki.upsert': z
    .object({
      /** The page's wiki: a show's, or (teamId) the team's shared wiki; exactly one. */
      showId: id.optional(),
      teamId: id.optional(),
      pageId: id.optional(),
      kind: z.enum(['person', 'topic', 'bit', 'session', 'question', 'hub']),
      title: z.string().trim().min(1).max(200),
      bodyMd: z.string().max(100_000).optional(),
      /** Instead of bodyMd: a file PUT to the uploadUrl of wiki.createUpload. */
      bodyUploadId: id.optional(),
      aliases: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
      sessionId: id.optional(),
      /** The revision the edit started from; a page that moved on since fails with conflict. */
      baseRevision: z.number().int().min(1).optional(),
      compact,
    })
    .refine((v) => (v.bodyMd === undefined) !== (v.bodyUploadId === undefined), {
      message:
        'Pass exactly one of bodyMd or bodyUploadId (to change only the aliases, use wiki_patch { pageId, aliases })',
    })
    .refine((v) => (v.showId === undefined) !== (v.teamId === undefined), {
      message: 'Pass exactly one of showId or teamId',
    }),
  'wiki.patch': z
    .object({
      pageId: id,
      edits: z
        .array(
          z.object({
            find: z.string().min(1).max(10_000),
            replace: z.string().max(100_000),
            /** Replace every occurrence (at least one) instead of exactly one. */
            all: z.boolean().default(false),
          }),
        )
        .max(50)
        .default([]),
      append: z.string().max(100_000).optional(),
      /** Instead of append: a file PUT to the uploadUrl of wiki.createUpload. */
      appendUploadId: id.optional(),
      /** Replaces the page's aliases ([] removes them all); the body is left as it is. */
      aliases: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
      /** The revision the edit started from; a page that moved on since fails with conflict. */
      baseRevision: z.number().int().min(1).optional(),
      compact,
    })
    .refine((v) => v.append === undefined || v.appendUploadId === undefined, {
      message: 'Pass at most one of append or appendUploadId',
    }),
  'wiki.createUpload': z
    .object({
      showId: id.optional(),
      teamId: id.optional(),
      /** How many uploads to create at once (one per page); they are listed in `uploads`. */
      count: z.number().int().min(1).max(50).optional(),
    })
    .refine((v) => (v.showId === undefined) !== (v.teamId === undefined), {
      message: 'Pass exactly one of showId or teamId',
    }),
  'wiki.move': z
    .object({
      pageId: id,
      /** Move into this show's wiki, or (teamId) into the team's shared wiki; exactly one. */
      showId: id.optional(),
      teamId: id.optional(),
      compact,
    })
    .refine((v) => (v.showId === undefined) !== (v.teamId === undefined), {
      message: 'Pass exactly one of showId or teamId',
    }),
  'wiki.delete': z.object({ pageId: id }),
  'wiki.revisions': z.object({ pageId: id }),
  'wiki.restore': z.object({ pageId: id, revision: z.number().int().min(1) }),
  'wiki.lint': z
    .object({ showId: id.optional(), teamId: id.optional() })
    .refine((v) => (v.showId === undefined) !== (v.teamId === undefined), {
      message: 'Pass exactly one of showId or teamId',
    }),

  // ── knowledge graph ───────────────────────────────────────
  'graph.entity': z
    .object({
      showId: id.optional(),
      teamId: id.optional(),
      /** Page title, alias or page id. */
      entity: z.string().trim().min(1).max(200),
      /** Max related pages returned. */
      relatedLimit: z.number().int().min(0).max(200).default(25),
    })
    .refine((v) => (v.showId === undefined) !== (v.teamId === undefined), {
      message: 'Pass exactly one of showId or teamId',
    }),
  'graph.entities': z
    .object({
      showId: id.optional(),
      teamId: id.optional(),
      /** Page titles, aliases or page ids; default: every person, bit and topic page of the graph. */
      entities: z.array(z.string().trim().min(1).max(200)).min(1).max(200).optional(),
      limit: z.number().int().min(1).max(200).default(100),
      offset: z.number().int().min(0).max(100000).default(0),
    })
    .refine((v) => (v.showId === undefined) !== (v.teamId === undefined), {
      message: 'Pass exactly one of showId or teamId',
    }),
  'graph.export': z.object({
    showId: id,
    /** "jsonl": property-graph rows (nodes, edges, moments, chunks), paged. "jsonld": one schema.org JSON-LD document. */
    format: z.enum(['jsonl', 'jsonld']).default('jsonl'),
    /** jsonl only: which rows. "chunks" are wiki sections ready for a vector index. */
    section: z.enum(['all', 'nodes', 'edges', 'moments', 'chunks']).default('all'),
    /** Rows per page; the file downloads take everything in one call. */
    limit: z.number().int().min(1).max(1000000).default(500),
    offset: z.number().int().min(0).max(1000000).default(0),
  }),
} as const;

export type CompactWikiPage = Pick<WikiPage, 'id' | 'title' | 'kind' | 'revision'> & {
  /** [[link]] targets in the body that match no page title or alias in the show. */
  unresolvedLinks: string[];
} & WikiSavedCitations;

export interface KnowledgeOpOutputs {
  'wiki.list': WikiList;
  'wiki.get': WikiPage;
  'wiki.upsert': WikiPage & WikiSavedCitations;
  // The page summary (WikiPageSummary), spelled via WikiPage so it doesn't depend on that import.
  'wiki.patch': Omit<WikiPage, 'bodyMd' | 'backlinks' | 'backlinkCount'> & WikiSavedCitations;
  'wiki.delete': { deleted: true };
  'wiki.revisions': WikiRevision[];
  'wiki.restore': WikiPage;
  'wiki.lint': WikiLint;
  'wiki.createUpload': WikiUpload;
  'wiki.move': WikiPage & WikiSavedCitations;
  'graph.entity': GraphEntity;
  'graph.entities': GraphEntityCounts;
  'graph.export': GraphExportRows | GraphExportJsonLd;
}

export interface KnowledgeCompactOpOutputs {
  'wiki.upsert': CompactWikiPage;
  'wiki.patch': CompactWikiPage;
  'wiki.move': CompactWikiPage;
}
