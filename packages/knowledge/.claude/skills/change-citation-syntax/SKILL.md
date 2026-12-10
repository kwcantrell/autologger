---
name: change-citation-syntax
description: Change how wiki pages cite source time ranges in the AutoLogger knowledge module — a new citation form, a new short ref (like `@CODE-12:`), or a change to how citations are parsed, indexed, clamped or linted. Use when touching wikiLinks.ts parsing, the wiki_citations index or citation lint.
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
