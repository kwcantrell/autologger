// How a variant configures the knowledge module: its host (host.ts), the scope kinds its wikis
// and citations hang off, and the layout of each page kind. Call configureKnowledge once at
// startup, before any op runs.

import { WIKI_LAYOUT } from './contract/knowledge.ts';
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
}

export const DEFAULT_KNOWLEDGE_CONFIG: KnowledgeConfig = {
  scopes: { team: 'team', space: 'show', source: 'session' },
  layout: WIKI_LAYOUT,
  labels: { space: 'show', source: 'session' },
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
