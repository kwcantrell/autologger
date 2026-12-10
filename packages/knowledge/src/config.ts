// How a variant configures the knowledge module: its host (host.ts), the scope kinds its wikis
// and citations hang off, and the layout of each page kind. Call configureKnowledge once at
// startup, before any op runs.

import { WIKI_LAYOUT } from './contract/knowledge.ts';
import { WIKI_KINDS } from './contract/ops.ts';
import type { KnowledgeHost } from './host.ts';

export interface KnowledgeConfig {
  /**
   * Scope kinds registered with the kernel (registerScopeKind): `team` holds the shared wiki,
   * `space` has its own wiki (AutoLogger: show), `source` is what citations point at
   * (AutoLogger: session; its parent scope is its space).
   */
  scopes: { team: string; space: string; source: string };
  /**
   * The fixed `##` sections of each page kind, in order (wiki.lint layout and the save review).
   * Kinds without an entry have no fixed layout.
   */
  layout: Readonly<Record<string, readonly string[]>>;
  /** Label of a space and a source in messages ("This show already has a hub"). */
  labels: { space: string; source: string };
  /**
   * The page kinds agents may write (wiki.upsert / wiki.list `kind`). The variant builds its op
   * input schemas from them with knowledgeOpInputsFor; AutoLogger keeps WIKI_KINDS.
   */
  kinds: readonly string[];
  /** Study extensions; unset (AutoLogger) leaves every one off. */
  extensions?: KnowledgeExtensions;
}

/** Features a research variant turns on (docs/developers/study-variant.md). */
export interface KnowledgeExtensions {
  /** Parse, index and lint `[label](@doc:<docId>#"quote")` citations (host.docAnchors). */
  docCitations?: boolean;
  /** Page kinds whose `## Claims` items are indexed (wiki_claims) and linted. */
  claimKinds?: readonly string[];
  /** The page kinds that hold a skill (SKILL.md) and an agent (.md); both are linted and exported. */
  skillKinds?: { skill: string; agent: string };
  /** Claims checked longer ago than this many days are flagged stale (default 180). */
  claimStaleDays?: number;
}

export const DEFAULT_KNOWLEDGE_CONFIG: KnowledgeConfig = {
  scopes: { team: 'team', space: 'show', source: 'session' },
  layout: WIKI_LAYOUT,
  labels: { space: 'show', source: 'session' },
  kinds: WIKI_KINDS,
};

let current: { host: KnowledgeHost; config: KnowledgeConfig } | null = null;

/** Wire the knowledge module to a variant. */
export function configureKnowledge(
  host: KnowledgeHost,
  config: Partial<KnowledgeConfig> = {},
): void {
  current = { host, config: { ...DEFAULT_KNOWLEDGE_CONFIG, ...config } };
}

function configured() {
  if (!current) throw new Error('knowledge module used before configureKnowledge()');
  return current;
}

/** The variant's host (throws when the module was not configured). */
export const knowledgeHost = (): KnowledgeHost => configured().host;
export const knowledgeConfig = (): KnowledgeConfig => configured().config;

/** The configured extensions, or null when none is on (AutoLogger) or nothing is configured yet. */
export function knowledgeExtensions(): KnowledgeExtensions | null {
  const ext = current?.config.extensions;
  if (!ext) return null;
  return ext.docCitations || ext.claimKinds?.length || ext.skillKinds ? ext : null;
}
