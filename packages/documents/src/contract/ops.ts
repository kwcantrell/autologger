// The documents module's ops: input schemas and output types. A variant composes
// documentOpInputs into its op catalog.

import { z } from 'zod';
import type {
  DocSourceInfo,
  DocumentDiffResult,
  DocumentFindResult,
  DocumentInfo,
  DocumentLocateResult,
  DocumentReadResult,
  ProposeResult,
} from './types.ts';

const id = z.string().min(1).max(64);
const note = z.string().trim().max(2000).optional();

export const SOURCE_KIND_VALUES = [
  'domain',
  'rss',
  'atom',
  'arxiv_query',
  'changelog',
  'youtube_channel',
] as const;
export const TRUST_TIER_VALUES = ['primary', 'reputable', 'community'] as const;
export const TRIAGE_VERDICT_VALUES = ['relevant', 'maybe', 'off-topic'] as const;
export const MAX_SOURCES_PER_SPACE = 200;
export const READ_DEFAULT_CHARS = 40_000;

export const SourceInput = z.object({
  /** Keep to update an existing entry; omit to add one. */
  id: id.optional(),
  kind: z.enum(SOURCE_KIND_VALUES),
  value: z.string().trim().min(1).max(2000),
  trust: z.enum(TRUST_TIER_VALUES),
  label: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(2000).optional(),
  pollIntervalMin: z
    .number()
    .int()
    .min(15)
    .max(7 * 24 * 60)
    .optional(),
  /** Feeds (rss, atom, arxiv_query) only: approve new items at once. Omit to keep (new: false). */
  autoApprove: z.boolean().optional(),
});

export const documentOpInputs = {
  'documents.propose': z.object({
    spaceId: id,
    url: z.string().trim().min(1).max(2000),
    title: z.string().trim().max(500).optional(),
    note,
  }),
  'documents.approve': z.object({ documentId: id, note }),
  'documents.reject': z.object({ documentId: id, note }),
  'documents.withdraw': z.object({
    documentId: id,
    note: z.string().trim().min(1).max(2000).describe('Why it is withdrawn (shown with it).'),
  }),
  'documents.refetch': z.object({ documentId: id }),
  'documents.note': z.object({
    documentId: id,
    note: z
      .string()
      .trim()
      .max(2000)
      .describe('Triage note for the reviewer (why approve or reject it); "" clears it.'),
    topic: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe(
        'The topic hub it would feed, as titled in the topic map, or "off-topic"; "" clears it. Omit to keep.',
      ),
    verdict: z
      .enum(TRIAGE_VERDICT_VALUES)
      .nullable()
      .optional()
      .describe(
        'Your verdict: "relevant" (approve it), "maybe" (a person should look closely) or "off-topic" (reject it); null clears it. Omit to keep.',
      ),
  }),
  'documents.list': z.object({
    spaceId: id,
    status: z.enum(['proposed', 'approved', 'rejected', 'withdrawn']).optional(),
    /** Only documents with this triage verdict; "none": triaged without one, or never triaged. */
    verdict: z.enum([...TRIAGE_VERDICT_VALUES, 'none']).optional(),
    query: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  'documents.read': z.object({
    documentId: id,
    snapshotId: id.optional(),
    fromSection: z.string().trim().min(1).max(40).optional(),
    maxChars: z.number().int().min(1000).max(100_000).default(READ_DEFAULT_CHARS),
  }),
  'documents.find': z.object({
    spaceId: id,
    query: z.string().trim().min(1).max(500),
    documentId: id.optional(),
    /** Only documents of these trust tiers (default: all). */
    trust: z.array(z.enum(TRUST_TIER_VALUES)).min(1).max(3).optional(),
    /** Rank by meaning too (when the server has embeddings); false: words only. */
    meaning: z.boolean().default(true),
    limit: z.number().int().min(1).max(100).default(20),
  }),
  'documents.diff': z.object({
    documentId: id,
    fromSnapshotId: id.optional(),
    toSnapshotId: id.optional(),
  }),
  'documents.locate': z.object({
    documentId: id,
    exact: z.string().min(1).max(2000).describe('The quoted text, as cited.'),
    prefix: z
      .string()
      .max(200)
      .optional()
      .describe('Text just before the quote (tells repeats apart).'),
    suffix: z.string().max(200).optional().describe('Text just after the quote.'),
    sectionPath: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .optional()
      .describe(
        'The section the quote was in when cited ("2.1", "p3"): `moved` is reported against it.',
      ),
  }),
  'sources.list': z.object({ spaceId: id }),
  'sources.poll': z.object({ sourceId: id }),
  'sources.save': z
    .object({
      spaceId: id,
      sources: z
        .array(SourceInput)
        .max(MAX_SOURCES_PER_SPACE)
        .optional()
        .describe('The whole allowlist (replace form). Omit to use add/remove.'),
      add: z
        .array(SourceInput)
        .max(MAX_SOURCES_PER_SPACE)
        .optional()
        .describe('Entries to add (no id) or update (with id); others stay as they are.'),
      remove: z
        .array(id)
        .max(MAX_SOURCES_PER_SPACE)
        .optional()
        .describe('Ids of entries to remove; others stay as they are.'),
    })
    .refine((v) => (v.sources === undefined) !== (v.add === undefined && v.remove === undefined), {
      message: 'Pass either sources (the whole list) or add/remove, not both.',
    }),
} as const;

export type DocumentOpName = keyof typeof documentOpInputs;

export interface DocumentOpOutputs {
  'documents.propose': ProposeResult;
  'documents.approve': DocumentInfo;
  'documents.reject': DocumentInfo;
  'documents.withdraw': DocumentInfo;
  'documents.refetch': DocumentInfo;
  'documents.note': DocumentInfo;
  'documents.list': { documents: DocumentInfo[]; total: number };
  'documents.read': DocumentReadResult;
  'documents.find': DocumentFindResult;
  'documents.diff': DocumentDiffResult;
  'documents.locate': DocumentLocateResult;
  'sources.list': { sources: DocSourceInfo[] };
  'sources.poll': DocSourceInfo;
  'sources.save': { sources: DocSourceInfo[] };
}
