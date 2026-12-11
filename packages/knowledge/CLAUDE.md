# @nrvo/knowledge — working notes for agents

The knowledge module: wiki pages in layers (a space's wiki and its team's shared wiki),
revisions, `[[links]]`, body uploads, citations of source time ranges, lint, and the knowledge
graph built from them. Design: `docs/developers/platform-modules.md` (step 2). It is the template
for the transcripts and media modules, so keep its shape.

Step-by-step recipes (page kinds, citation syntax, export gates): the
`nrvo-dev:knowledge-module` skill in `plugins/nrvo-dev`.

## Vocabulary

- **Space**: what a wiki belongs to (AutoLogger: a show). **Source**: a recording pages cite by
  time range (AutoLogger: a session). **Team**: owns the shared wiki. All three are kernel scope
  kinds the variant registers; `config.ts` names them (`scopes`).
- Columns and wire fields keep AutoLogger's names (`showId`, `sessionId`) — renaming them needs a
  data migration and would break MCP clients. Write new code and comments in space/source terms.

## Layout

```
src/contract/   wire types, op schemas (knowledgeOpInputs), page/citation parsing — web-safe,
                zod only; @autologger/contract re-exports it
src/schema.ts   nine tables (five core, four for Study's extensions), pgSchema('knowledge'); FKs point down only (kernel tables)
src/host.ts     KnowledgeHost: everything the module needs from its variant
src/config.ts   configureKnowledge(host, config): scope kinds, page layouts, labels
src/wiki.ts     layers, names and link resolution, link/citation indexes, page reads
src/graph.ts    loadKnowledge (the graph of a space or team) and entity helpers
src/moments.ts  MomentProvider: what the variant's moment search builds on
src/meaning.ts  search by meaning: page sections and chunks (title + heading trail in front),
                vectors in the kernel's text_vectors, meaningRank (wiki.search), embedWikiBacklog
src/sourceChanges.ts  pageSourceChanges: what a page's cited sources changed since its last save
                (wiki.get / wiki.list sourcesChanged), from the citation indexes and the host's
                transcriptChanges / documentStates
src/communities.ts  detectCommunities: Louvain plus a connected-parts split, pure (wiki.communities)
src/cleanup.ts  onSpacesDeleted / onSourcesDeleted (the variant calls them on delete)
src/ops/        wiki.ts, graph.ts, study.ts (Study only), search.ts (wiki.search: ranked pages
                with their best section; Study only, AutoLogger's own `search` covers its wiki)
                — defineOp; registered by importing `@nrvo/knowledge/ops/wiki` / `/ops/graph` /
                `/ops/study` / `/ops/search`
```

The package root (`@nrvo/knowledge`) registers nothing on import; tables are at
`@nrvo/knowledge/schema`.

## Rules

- **Import only `@nrvo/kernel`, your own files and libraries.** Never `apps/*`,
  `@autologger/contract` or another module (Biome `noRestrictedImports` enforces it).
- **Anything outside the module's tables goes through `knowledgeHost()`**: spaces, sources, audio
  ends, transcript text, topics/events, object storage, the public URL. Host functions take
  plain ids and return plain values (process-ready). Need something new? Add a host function,
  implement it in the variant (`apps/autologger/server/src/knowledge.ts`), and add it to the fake host test.
- **Authorize with kernel scopes**: `requireSpace`, `requireSource`, `requireTeamMember`,
  `requireLayer` in `src/wiki.ts` (they call `requireScope` with the configured kinds). Missing
  access answers `not_found`.
- **Writes**: `ctx.record({ entity: 'wiki_page', … })` with before/after snapshots; the variant
  registers `wikiPageChangeEntity` for undo (soft delete + link reindex).
- **Op descriptions are agent documentation** (units, id sources, side effects). MCP tool names
  are a public API: never rename an op.
- Erasable TypeScript only; relative imports end in `.ts`.
- Schema changes: edit `src/schema.ts`, then `npx drizzle-kit generate` in `apps/autologger/server` and `apps/study/server`
  (each app owns its migrations folder). Moving tables between schemas prompts interactively
  ("renamed from public"); never edit generated migrations.

## Variant extensions (Study)

`configureKnowledge(host, { kinds, layout, extensions, descriptions })` turns on the research variant's
features: `@doc:` quote citations (`wiki_doc_citations`), `## Claims` (`wiki_claims`,
`[[Page#claim-N]]`), theme pages matched to `wiki.communities` communities (`themeKind`), skill/agent pages with app-side checks, agent-side gate results
(`wiki_gate_results`), approvals (`wiki_approvals`) and `knowledge.export`. Design and as-built:
`apps/study/docs/study-variant.md` ("Knowledge additions as built").

- **Op descriptions per variant.** A new module-wide `wiki.*` op is registered as
  `variantDescribed(defineOp({...}))` so a variant's `descriptions` override can replace its text;
  write the module's description in AutoLogger's words and add Study's to
  `apps/study/server/src/knowledgeDescriptions.ts`. Study-only ops in `src/ops/study.ts`
  (`wiki.claims`, `wiki.communities`) are written in Study's words and need no override.
- **AutoLogger leaves them off and must not change.** Study's extensions never reach its op
  catalog (`knowledgeOpInputs`), descriptions, `wiki.lint` output or parsing: those change only
  for module-wide features meant for both apps (as optional inputs or fields, e.g. `wiki.get`
  `section`), never as a side effect of a Study one. Gate Study behaviour on
  `knowledgeExtensions()` (null when off), add output only under `wiki.lint`'s `study` key, keep
  Study ops in `src/ops/study.ts` or another opt-in file such as `src/ops/search.ts` with its
  inputs outside `knowledgeOpInputs` (`wikiSearchOpInputs`); AutoLogger never imports them.
  `apps/autologger/server/src/test/knowledgeStudyOff.test.ts` guards this; diff `listOps` against main for any change here.
- Parsing and the app-side checks are pure (`src/contract/study.ts`); indexes, lint, gate
  currency and the export tree are in `src/study.ts`; documents are reached only through the
  optional host functions `docAnchors`, `pushExport`, `enqueueExport`.

## Testing

- `npm test -w @nrvo/knowledge`: parsing (contract) and the module against a **fake host**
  (`src/host.test.ts`, a course/lecture variant); the Study extension tests in the same run need
  Postgres (below).
- The ops run against real Postgres in `apps/autologger/server/src/test` (wiki, teamWiki, graph, kg*,
  scopeRows): use your own test database (`TEST_DATABASE_URL`).
- The Study extensions run against real Postgres here too (`src/study.ops.test.ts`, harness
  `test/db.ts`: AutoLogger's migrations as SQL, a fake course variant, a local bare git repo for
  export). Same `TEST_DATABASE_URL` rule.
