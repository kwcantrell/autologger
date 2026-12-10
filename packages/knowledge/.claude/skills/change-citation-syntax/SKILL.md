---
name: change-citation-syntax
description: Change how wiki pages cite things in the AutoLogger knowledge module — source time ranges (`@session:start-end`, short refs like `@CODE-12:`) or document quotes (`@doc:<id>#"quote"`, Study extensions) — a new citation form or kind, or a change to how citations are parsed, indexed, clamped, re-anchored or linted. Use when touching wikiLinks.ts or contract/study.ts parsing, the wiki_citations / wiki_doc_citations indexes or citation lint.
---

# Changing citation syntax

Citations are what moments, graph entities and clip compilations stand on: a parsing change
re-reads every stored page. Read `packages/knowledge/CLAUDE.md` first.

## Where citations live

- **Parsing** (`src/contract/wikiLinks.ts`): `wikiCitations`, `wikiCitationSpans`,
  `shortCitationRef`, `BARE_CITATION`, `setCitationEnds`, `setCitationLabels`. Web-safe: the web
  renders citations with the same parser, so a form that parses here must render there
  (`apps/web/src/routes/wiki/WikiMarkdown.tsx`).
- **Blocks and moments** (`src/contract/knowledge.ts`): `wikiBlocks` reads each citation's
  sentence or list item.
- **Index** (`src/wiki.ts` `indexWikiLinks`): `wiki_citations` rows per page, rebuilt on every body
  write and undo; `backfillWikiLinks` fills pages that have none at startup.
- **Short refs** (`src/wiki.ts` `resolveEpisodeRefs`, host `sourceRefs`): `@CODE-12:` rewritten
  to the source id on save.
- **Save checks and lint** (`src/ops/wiki.ts`): clamping to the audio end (host `sourceEnds`),
  `citationProblem`, unheard links (host `sourceText`).

## Citation kinds

There are two kinds, each with its own parser and index, so a change to one cannot move the
other:

- **source** (time ranges of recordings; AutoLogger's only kind): everything above.
- **doc** (Study extensions, on only with `extensions.docCitations`):
  `[label](@doc:<docId>#"exact" before="…" after="…")`, parsed by `docCitations` in
  `src/contract/study.ts`, indexed in `wiki_doc_citations` by `indexStudy` (`src/study.ts`, called
  from `indexWikiLinks`), resolved and re-anchored only through the optional host function
  `docAnchors`, linted in `studyLint` (moved / changed / gone / stale_snapshot /
  unknown_document / no_text). Claims (`parseClaims`) read doc citations on their lines.

A new kind follows the doc kind's pattern: its own parser (its syntax must not match
`CITATION_LINK`), its own index table, host functions for anything outside the module, lint under
`wiki.lint`'s `study` part, and the variant switch in `KnowledgeExtensions`. Prove AutoLogger
unchanged (`apps/server/src/test/knowledgeStudyOff.test.ts`, a `listOps` diff against main).

## Steps

1. Change the parser and its tests in `src/contract/wikiLinks.test.ts` / `knowledge.test.ts`
   first; keep every existing form parsing as before (pages in production use them).
2. If the form names sources differently (a new short ref), resolve it through a host function,
   never by reading the variant's tables.
3. Existing pages: if old pages need their index rebuilt, extend `backfillWikiLinks`' "needs
   indexing" condition rather than writing a migration.
4. Run `npm test -w @autologger/knowledge`, then `wiki.test.ts`, `graph.test.ts` and the `kg*`
   tests in `apps/server/src/test` on your own test database.
5. Op descriptions (`wiki.upsert`) document the citation forms for agents: update them, and the
   autologger plugin skills that write citations (marketplace repo) in the same release.
