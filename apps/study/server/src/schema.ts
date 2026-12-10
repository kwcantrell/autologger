// Study's own tables, in the `study` Postgres schema. Kernel and module tables live in their own
// schemas (kernel, knowledge, documents); this file re-exports the ones Study's code queries so
// one drizzle client sees them all.

import { teams, users } from '@autologger/kernel';
import {
  index,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const STUDY_SCHEMA = 'study';

/** An allowlist entry someone suggested (same shape as documents' sources.save input). */
export interface ProposedSource {
  kind: 'domain' | 'rss' | 'atom' | 'arxiv_query' | 'changelog';
  value: string;
  trust: 'primary' | 'reputable' | 'community';
  label?: string;
  notes?: string;
  proposedBy?: string;
}
export const study = pgSchema(STUDY_SCHEMA);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => ts('created_at').notNull().defaultNow();

/**
 * A space: a course or a research topic. Owns a wiki (knowledge, `show_id` = space id), an
 * allowlist and documents (documents module), and an export target. Belongs to a team; team
 * owners and admins manage it, members read and write it.
 */
export const spaces = study.table(
  'spaces',
  {
    id: text('id').primaryKey(),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['topic', 'course'] })
      .notNull()
      .default('topic'),
    /** Short code for citations and exports (e.g. CLAUDEDEV). */
    code: text('code').notNull(),
    description: text('description').notNull().default(''),
    /** The seed topic map: hub titles agents start from (they propose more; a human approves). */
    topicMap: jsonb('topic_map').$type<string[]>().notNull().default([]),
    /**
     * Allowlist entries waiting for a person: from the seed and from agents (spaces.proposeSource).
     * Confirming one saves it with sources.save and removes it here.
     */
    proposedSources: jsonb('proposed_sources').$type<ProposedSource[]>().notNull().default([]),
    /** Export target: plugin name and, for GitHub, `owner/repo` plus the App installation id. */
    exportPluginName: text('export_plugin_name'),
    exportRepo: text('export_repo'),
    exportInstallationId: text('export_installation_id'),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: created(),
  },
  (t) => [index('spaces_team').on(t.teamId), uniqueIndex('spaces_team_code').on(t.teamId, t.code)],
);

/** The hidden one-person team every user gets at sign-up (their personal spaces live in it). */
export const personalTeams = study.table(
  'personal_teams',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.userId] }), uniqueIndex('personal_teams_team').on(t.teamId)],
);
