---
name: knowledge-module
description: Change the wiki and knowledge-graph module (packages/knowledge) — page kinds and their fixed sections, citation syntax and indexes, wiki lint, Study's export gates for skill and agent pages, host functions and wiki.* ops. Use when a task touches wiki pages, [[links]], @session citations, @doc quotes, claims, graph export or knowledge.export. Not for transcript edits or review lists (use `nrvo-dev:transcripts-module`), new tables in general (use `nrvo-dev:schema-change`), or writing wiki content through MCP (use `autologger:show-wiki`).
argument-hint: "<what to change in the wiki module>"
---

# Knowledge module

Read `packages/knowledge/CLAUDE.md` first: vocabulary (space, source, team), layout, the import
and host rules, and the Study extensions that AutoLogger must not see.

## Pick the recipe

| Task                                                                                  | Read                                                   |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| New page kind, or a change to a kind's fixed `##` sections                            | [add-page-kind.md](add-page-kind.md)                   |
| New citation form or kind; how citations parse, index, clamp, re-anchor or lint       | [change-citation-syntax.md](change-citation-syntax.md) |
| What must be true before `knowledge.export` ships a skill or agent page (Study gates) | [add-gate.md](add-gate.md)                             |

## Anything else in the module

1. Need data the module's tables don't hold? Add a host function to `src/host.ts`, implement it in
   each variant (`apps/autologger/server/src/knowledge.ts`, and Study's in `apps/study/server/src/hosts.ts`),
   and add it to the fake host in `src/host.test.ts`.
2. A new `wiki.*` op: follow `nrvo-dev:add-op` for the op itself, defined in
   `src/ops/wiki.ts` (or `src/ops/study.ts` for Study-only ops; an op only some variants register,
   like `wiki.search`, gets its own file and inputs, as `src/ops/search.ts`) and wrapped in
   `variantDescribed(...)`; Study's description goes in
   `apps/study/server/src/knowledgeDescriptions.ts`.
3. Columns or tables: `nrvo-dev:schema-change` (knowledge tables generate in both
   `apps/autologger/server` and `apps/study/server`).

## Verify (every change)

1. `npm test -w @nrvo/knowledge` (parsing and fake host; `src/study.ops.test.ts` needs
   your own `TEST_DATABASE_URL`).
2. The ops tests in `apps/autologger/server/src/test` that the recipe names, on your own test database.
3. AutoLogger unchanged: `apps/autologger/server/src/test/knowledgeStudyOff.test.ts` passes, and for any op
   or description change, diff the MCP tool list (`listOps`) against `main`.
4. If agents write the changed format, update the user plugins in the same PR:
   `plugins/autologger/references/wiki-conventions.md` and the `autologger` skills that write
   pages (`show-wiki`, `knowledge-graph`), or `plugins/study` (`research-wiki`) for Study.
5. Report: what changed, which tests ran, and whether the tool list moved.
