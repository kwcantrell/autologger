// Study's op inputs and outputs: its own ops (spaces, account, change log, jobs) plus the
// documents and knowledge modules' ops with Study's page kinds. Web-safe: zod and types only.

import { type DocumentOpOutputs, documentOpInputs } from '@nrvo/documents/contract';
import {
  EXPORT_LICENSES,
  type ExportLicense,
  type KnowledgeCompactOpOutputs,
  type KnowledgeOpOutputs,
  knowledgeOpInputsFor,
  type StudyKnowledgeOpOutputs,
  studyKnowledgeOpInputs,
  type WikiSearchOpOutputs,
  wikiSearchOpInputs,
} from '@nrvo/knowledge/contract';
import { z } from 'zod';
import {
  AUTHOR_HINT,
  AUTHOR_MAX,
  AUTHOR_RE,
  EXPORT_REPO_HINT,
  EXPORT_REPO_RE,
  INSTALLATION_ID_RE,
  PLUGIN_NAME_HINT,
  PLUGIN_NAME_RE,
} from './exportTarget.ts';
import { STUDY_KINDS } from './kinds.ts';
import {
  type RecordingCompactOpOutputs,
  type RecordingOpOutputs,
  recordingOpInputs,
} from './recordingsContract.ts';

export { EXPORT_LICENSES, type ExportLicense } from '@nrvo/knowledge/contract';
export { STUDY_KIND_LABEL, STUDY_KINDS, type StudyKind } from './kinds.ts';
export type * from './recordingsContract.ts';

const Id = z.string().min(1).max(64);
const SpaceCode = z
  .string()
  .regex(
    /^[A-Z][A-Z0-9]{1,15}$/,
    'A code is 2–16 capital letters or digits, starting with a letter.',
  );

const ProposedSourceInput = z.object({
  kind: z.enum(['domain', 'rss', 'atom', 'arxiv_query', 'changelog', 'youtube_channel']),
  value: z.string().trim().min(1).max(2000),
  trust: z.enum(['primary', 'reputable', 'community']),
  label: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(2000).optional(),
  proposedBy: z.string().max(200).optional(),
});
export type ProposedSource = z.infer<typeof ProposedSourceInput>;

export const studyOwnOpInputs = {
  'me.get': z.object({}),
  'teams.list': z.object({}),
  'spaces.list': z.object({
    teamId: Id.optional().describe('Only spaces of this team (from teams_list). Default: all.'),
  }),
  'spaces.get': z.object({ spaceId: Id.describe('Space id from spaces_list.') }),
  'spaces.create': z.object({
    teamId: Id.optional().describe(
      'Team that owns the space (from teams_list). Default: your personal team.',
    ),
    name: z.string().trim().min(1).max(120),
    kind: z.enum(['topic', 'course']).default('topic'),
    code: SpaceCode.optional().describe('Short code (default: from the name).'),
    description: z.string().max(2000).default(''),
    topicMap: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
  }),
  'spaces.update': z.object({
    spaceId: Id,
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).optional(),
    topicMap: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
    exportPluginName: z.string().regex(PLUGIN_NAME_RE, PLUGIN_NAME_HINT).nullable().optional(),
    exportRepo: z
      .string()
      .regex(EXPORT_REPO_RE, EXPORT_REPO_HINT)
      .refine((v) => !v.includes('..'), 'A repository name cannot contain "..".')
      .nullable()
      .optional(),
    exportInstallationId: z.string().regex(INSTALLATION_ID_RE).nullable().optional(),
    exportLicense: z.enum(EXPORT_LICENSES).nullable().optional(),
    exportAuthor: z
      .string()
      .trim()
      .min(1)
      .max(AUTHOR_MAX)
      .regex(AUTHOR_RE, AUTHOR_HINT)
      .nullable()
      .optional(),
    proposedSources: z.array(ProposedSourceInput).max(200).optional(),
  }),
  'spaces.proposeSource': z.object({
    spaceId: Id,
    kind: z.enum(['domain', 'rss', 'atom', 'arxiv_query', 'changelog', 'youtube_channel']),
    value: z.string().trim().min(1).max(2000),
    trust: z.enum(['primary', 'reputable', 'community']),
    label: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(2000).describe('Why this source is trustworthy.'),
  }),
  'spaces.resolveProposal': z.object({
    spaceId: Id,
    kind: z.enum(['domain', 'rss', 'atom', 'arxiv_query', 'changelog', 'youtube_channel']),
    value: z.string().trim().min(1).max(2000),
    accept: z.boolean().describe('true: add it to the allowlist; false: dismiss it.'),
  }),
  'tokens.list': z.object({}),
  'tokens.create': z.object({ name: z.string().trim().min(1).max(80) }),
  'tokens.revoke': z.object({ tokenId: Id }),
  'changes.list': z.object({
    spaceId: Id.describe('Space id from spaces_list.'),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  'changes.revert': z.object({ changeId: Id.describe('Change id from changes_list.') }),
  'jobs.list': z.object({
    spaceId: Id,
    recordingId: Id.optional().describe('Only the jobs of this recording (from recordings_list).'),
    documentId: Id.optional().describe(
      'Only the fetch and extraction jobs of this document (from documents_list).',
    ),
    status: z.array(z.enum(['queued', 'running', 'done', 'failed'])).optional(),
    kinds: z
      .array(
        z.enum([
          'doc_fetch',
          'doc_extract',
          'feed_poll',
          'knowledge_export',
          'youtube_import',
          'transcribe',
        ]),
      )
      .optional()
      .describe(
        'Only these job kinds, e.g. ["knowledge_export"] for export history or ["youtube_import","transcribe"] to wait for recordings.',
      ),
    limit: z.number().int().min(1).max(200).default(50),
    waitSec: z
      .number()
      .int()
      .min(1)
      .max(55)
      .optional()
      .describe(
        'Long-poll: if a listed job is queued or running, hold until one of them changes status, then return the fresh list (or after waitSec seconds).',
      ),
  }),
};

export const studyOpInputs = {
  ...studyOwnOpInputs,
  ...recordingOpInputs,
  ...documentOpInputs,
  ...knowledgeOpInputsFor(STUDY_KINDS),
  ...studyKnowledgeOpInputs,
  ...wikiSearchOpInputs,
};

export interface Space {
  id: string;
  teamId: string;
  name: string;
  kind: 'topic' | 'course';
  code: string;
  description: string;
  topicMap: string[];
  proposedSources: ProposedSource[];
  exportPluginName: string | null;
  exportRepo: string | null;
  exportInstallationId: string | null;
  /** The exported plugin's license, an SPDX id (EXPORT_LICENSES); null: no LICENSE file. */
  exportLicense: ExportLicense | null;
  /** The exported plugin's author (plugin.json and the LICENSE copyright holder). */
  exportAuthor: string | null;
  /** Your access: read, write or manage. */
  access: 'read' | 'write' | 'manage';
  createdAt: string;
}

export interface TeamSummary {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'member';
  personal: boolean;
}

export interface TokenSummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ChangeSummary {
  id: string;
  at: string;
  op: string;
  entity: string;
  entityId: string;
  kind: 'create' | 'update' | 'delete';
  summary: string;
  via: string;
  clientName: string | null;
  actorName: string | null;
  revertedAt: string | null;
}

export interface JobSummary {
  id: string;
  kind: string;
  /** The recording a youtube_import or transcribe job works on; null for other kinds. */
  recordingId: string | null;
  /** The document a doc_fetch or doc_extract job works on; null for other kinds. */
  documentId: string | null;
  status: string;
  progress: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  /**
   * knowledge_export jobs: the version exported and, once pushed, the release branch, tag and
   * commit sha (null until the job is done). Null for every other kind.
   */
  release: ExportRelease | null;
}

export interface ExportRelease {
  version: string;
  branch: string | null;
  tag: string | null;
  commit: string | null;
}

export interface StudyOwnOpOutputs {
  'me.get': {
    user: { id: string; email: string; name: string; isSuperadmin: boolean; status: string };
    personalTeamId: string | null;
  };
  'teams.list': TeamSummary[];
  'spaces.list': Space[];
  'spaces.get': Space;
  'spaces.create': Space;
  'spaces.update': Space;
  'spaces.proposeSource': Space;
  'spaces.resolveProposal': Space;
  'tokens.list': TokenSummary[];
  'tokens.create': { token: string; tokenInfo: TokenSummary };
  'tokens.revoke': { revoked: boolean };
  'changes.list': ChangeSummary[];
  'changes.revert': { changeId: string };
  'jobs.list': JobSummary[];
}

export type StudyOpOutputs = StudyOwnOpOutputs &
  RecordingOpOutputs &
  DocumentOpOutputs &
  KnowledgeOpOutputs &
  StudyKnowledgeOpOutputs &
  WikiSearchOpOutputs;
export type StudyCompactOpOutputs = KnowledgeCompactOpOutputs & RecordingCompactOpOutputs;
export type StudyOpName = keyof typeof studyOpInputs;
