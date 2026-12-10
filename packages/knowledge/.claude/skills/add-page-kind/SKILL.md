---
name: add-page-kind
description: Add or change a wiki page kind in the AutoLogger knowledge module (packages/knowledge) — a new kind like "concept" or "study-guide", or a change to a kind's fixed sections. Use when a variant needs a new kind of wiki page, or the required `##` sections of a kind change.
---

# Adding or changing a page kind

Read `packages/knowledge/CLAUDE.md` first. A kind touches the wire contract (agents send it), the
table's typing, the layout check and the graph export.

## Sections only (an existing kind's layout)

1. The variant's layout: AutoLogger uses `WIKI_LAYOUT` in `src/contract/knowledge.ts` (the
   default of `configureKnowledge`); another variant passes `layout` to `configureKnowledge`.
2. Update `layoutIssues` tests in `src/contract/knowledge.test.ts` if the check's behaviour moved.
3. The autologger plugin skills write these sections (knowledge-graph, show-wiki): change them in
   the marketplace repo in the same release.

## A new kind

1. `src/contract/types.ts`: add it to `WikiKind`.
2. `src/contract/ops.ts`: add it to the `kind` enums of `wiki.list` and `wiki.upsert`.
3. `src/schema.ts`: add it to `kinds` (TypeScript only: the column is text, no migration).
4. `src/ops/graph.ts`: give it a `NODE_LABEL` (graph.export nodes and JSON-LD types).
5. Its layout, if it has fixed sections (see above).
6. Op descriptions that list kinds (`wiki.upsert`, `wiki.list`, `graph.entities` defaults to
   person/bit/topic): say what the new kind is for.
7. Test: `npm test -w @autologger/knowledge`, then `apps/server/src/test/wiki.test.ts` with an
   upsert of the new kind on your own test database.
