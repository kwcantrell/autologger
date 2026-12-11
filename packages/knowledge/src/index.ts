// @nrvo/knowledge: wiki spaces, pages, revisions, links, uploads, citations, lint and the
// knowledge graph. Generic over the variant's nouns: spaces and sources are scopes the variant
// registers with the kernel, page kinds come from its config, and everything outside the
// module's own tables is reached through the host (host.ts).
//
// Its tables are at `@nrvo/knowledge/schema`. Importing this entry registers nothing. The ops register when the variant imports
// `@nrvo/knowledge/ops/wiki` and `@nrvo/knowledge/ops/graph` (in its op order), after
// calling `configureKnowledge`.

export * from './cleanup.ts';
export * from './config.ts';
export * from './contract/index.ts';
export { type GitExportOptions, gitPushExport } from './exportGit.ts';
export * from './graph.ts';
export * from './host.ts';
export * from './meaning.ts';
export * from './moments.ts';
export { KNOWLEDGE_SCHEMA, knowledge } from './schema.ts';
export {
  buildExport,
  type ClaimInfo,
  type GateState,
  gateStates,
  isCurrent,
  type SkillReport,
  skillReport,
} from './study.ts';
export {
  backfillWikiLinks,
  firstParagraph,
  indexWikiLinks,
  teamShowNames,
  wikiNames,
  wikiPageChangeEntity,
} from './wiki.ts';
