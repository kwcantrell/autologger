# Change citation syntax

Citations are what moments, graph entities and clip compilations stand on; a parsing change
re-reads every stored page. Paths are in `packages/knowledge` unless named otherwise.

## Where citations live

- **Parsing** (`src/contract/wikiLinks.ts`): `wikiCitations`, `wikiCitationSpans`,
  `shortCitationRef`, `BARE_CITATION`, `CITATION_LINK`, `setCitationEnds`, `setCitationLabels`.
  Web-safe: the web renders citations with the same parser, so a form that parses here must
  render there (`packages/ui/src/wiki/WikiMarkdown.tsx`, tests beside it).
- **Blocks and moments** (`src/contract/knowledge.ts`): `wikiBlocks` reads each citation's
  sentence or list item.
- **Index** (`src/wiki.ts` `indexWikiLinks`): `wiki_citations` rows per page, rebuilt on every
  body write and undo; `backfillWikiLinks` fills pages that have none at startup.
- **Short refs** (`src/wiki.ts` `resolveEpisodeRefs`, host `sourceRefs`): `@CODE-12:` rewritten
  to the source id on save.
- **Save checks and lint** (`src/ops/wiki.ts`): clamping to the audio end (host `sourceEnds`),
  `citationProblem`, unheard links (host `sourceText`).

## Citation kinds

Two kinds, each with its own parser and index, so a change to one cannot move the other:

- **source** (time ranges of recordings; AutoLogger's only kind): everything above.
- **doc** (Study, only with `extensions.docCitations`):
  `[label](@doc:<docId>#"exact" before="…" after="…")`, parsed by `docCitations` in
  `src/contract/study.ts`, indexed in `wiki_doc_citations` by `indexStudy` (`src/study.ts`,
  called from `indexWikiLinks`), resolved and re-anchored only through the optional host function
  `docAnchors`, linted in `studyLint` (moved / changed / gone / stale_snapshot /
  unknown_document / no_text). Claims (`parseClaims`) read doc citations on their lines.

A new kind follows the doc kind's pattern: its own parser (its syntax must not match
`CITATION_LINK`), its own index table (`docs/developers/recipes/schema-change.md`), host functions for
anything outside the module, lint under `wiki.lint`'s `study` part, and a switch in
`KnowledgeExtensions` (`src/config.ts`).

## Steps

1. Change the parser and its tests (`src/contract/wikiLinks.test.ts`, `knowledge.test.ts`)
   first. Every existing form must parse as before: production pages use them.
2. A form that names sources differently (a new short ref) resolves through a host function,
   never by reading the variant's tables.
3. Old pages that need their index rebuilt: extend `backfillWikiLinks`' "needs indexing"
   condition rather than writing a migration.
4. Run the Verify tests below.
5. Op descriptions (`wiki.upsert`) document the citation forms for agents: update them, and
   `plugins/autologger/references/wiki-conventions.md` (and Study's `research-wiki` for doc
   citations) in the same PR.

## Verify

Your own `TEST_DATABASE_URL` (a feature lead's stack provides `test_database_url`):

- `npm test -w @nrvo/knowledge`
- `npm test -w @autologger/server` (`wiki.test.ts`, `graph.test.ts`, the `kg*` tests, `knowledgeStudyOff.test.ts`)
- `npm test -w @nrvo/study-server`
- `npm run typecheck` and `npm run lint`
- Plugin sync: see `packages/knowledge/CLAUDE.md`.

- `npm test -w @nrvo/ui` (wiki rendering uses the same parser)
