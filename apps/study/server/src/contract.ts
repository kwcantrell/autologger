// Study's op inputs and outputs: its own ops (spaces, account, change log, jobs) plus the
// documents and knowledge modules' ops with Study's page kinds. Web-safe: zod and types only.

import { type DocumentOpOutputs, documentOpInputs } from '@autologger/documents/contract';
import {
  type KnowledgeCompactOpOutputs,
  type KnowledgeOpOutputs,
  knowledgeOpInputsFor,
  type StudyKnowledgeOpOutputs,
  studyKnowledgeOpInputs,
} from '@autologger/knowledge/contract';
import { z } from 'zod';

/** Study's page kinds (docs/developers/study-variant.md, "Knowledge additions"). */
export const STUDY_KINDS = [
  'hub',
  'concept',
  'practice',
  'pattern',
  'risk',
  'decision',
  'source',
  'question',
  'skill',
  'agent',
] as const;
export type StudyKind = (typeof STUDY_KINDS)[number];

export const STUDY_KIND_LABEL: Record<StudyKind, string> = {
  hub: 'Hub',
  concept: 'Concept',
  practice: 'Practice',
  pattern: 'Pattern',
  risk: 'Risk',
  decision: 'Decision',
  source: 'Source',
  question: 'Question',
  skill: 'Skill',
  agent: 'Agent',
};

const Id = z.string().min(1).max(64);
const SpaceCode = z
  .string()
  .regex(
    /^[A-Z][A-Z0-9]{1,15}$/,
    'A code is 2–16 capital letters or digits, starting with a letter.',
  );

const ProposedSourceInput = z.object({
  kind: z.enum(['domain', 'rss', 'atom', 'arxiv_query', 'changelog']),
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
    exportPluginName: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'Lowercase letters, digits and dashes.')
      .nullable()
      .optional(),
    exportRepo: z
      .string()
      .regex(
        /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/,
        'Write it as owner/repo (GitHub names).',
      )
      .refine((v) => !v.includes('..'), 'A repository name cannot contain "..".')
      .nullable()
      .optional(),
    exportInstallationId: z.string().regex(/^\d+$/).nullable().optional(),
    proposedSources: z.array(ProposedSourceInput).max(200).optional(),
  }),
  'spaces.proposeSource': z.object({
    spaceId: Id,
    kind: z.enum(['domain', 'rss', 'atom', 'arxiv_query', 'changelog']),
    value: z.string().trim().min(1).max(2000),
    trust: z.enum(['primary', 'reputable', 'community']),
    label: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(2000).describe('Why this source is trustworthy.'),
  }),
  'spaces.resolveProposal': z.object({
    spaceId: Id,
    kind: z.enum(['domain', 'rss', 'atom', 'arxiv_query', 'changelog']),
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
    status: z.array(z.enum(['queued', 'running', 'done', 'failed'])).optional(),
    kinds: z
      .array(z.enum(['doc_fetch', 'doc_extract', 'feed_poll', 'knowledge_export']))
      .optional()
      .describe('Only these job kinds, e.g. ["knowledge_export"] for export history.'),
    limit: z.number().int().min(1).max(200).default(50),
  }),
};

export const studyOpInputs = {
  ...studyOwnOpInputs,
  ...documentOpInputs,
  ...knowledgeOpInputsFor(STUDY_KINDS),
  ...studyKnowledgeOpInputs,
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
  DocumentOpOutputs &
  KnowledgeOpOutputs &
  StudyKnowledgeOpOutputs;
export type StudyCompactOpOutputs = KnowledgeCompactOpOutputs;
export type StudyOpName = keyof typeof studyOpInputs;
