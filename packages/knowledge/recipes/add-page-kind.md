# Add or change a page kind

A kind touches the wire contract (agents send it), the table's typing, the layout check and the
graph export. Paths are in `packages/knowledge`.

There are two sets of kinds. AutoLogger's are fixed in the module (`WIKI_KINDS`,
`src/contract/ops.ts`); a variant passes its own through `configureKnowledge(host, { kinds,
layout, descriptions })` (Study: `STUDY_KINDS` in `apps/study/server/src/kinds.ts`, passed with
its `layout` in `hosts.ts`), and `knowledgeOpInputsFor(kinds)` widens `wiki.list` /
`wiki.upsert` for it. Adding a kind for Study
changes only Study's files; AutoLogger's schemas must stay byte-identical.

## Sections only (an existing kind's layout)

1. The layout: AutoLogger's is `WIKI_LAYOUT` in `src/contract/knowledge.ts` (the default of
   `configureKnowledge`); a variant passes `layout`.
2. Update the `layoutIssues` tests in `src/contract/knowledge.test.ts` if the check's behaviour
   moved.
3. The user plugin skills write these sections: change `plugins/autologger` (`knowledge-graph`,
   `show-wiki`, `references/wiki-conventions.md`) or `plugins/study` (`research-wiki`) in the same
   PR.

## A new AutoLogger kind

1. `src/contract/types.ts`: add it to `WikiKind`.
2. `src/contract/ops.ts`: add it to `WIKI_KINDS` and to the `kind` enums of `wiki.list` and
   `wiki.upsert`.
3. `src/schema.ts`: add it to `kinds` (TypeScript only: the column is text, no migration).
4. `src/ops/graph.ts`: give it a `NODE_LABEL` (graph.export nodes and JSON-LD types).
5. Its layout, if it has fixed sections (above).
6. Op descriptions that list kinds (`wiki.upsert`, `wiki.list`; `graph.entities` defaults to
   person/bit/topic): say what the new kind is for.
7. Test: add an upsert of the new kind to `apps/autologger/server/src/test/wiki.test.ts`.

## A new Study kind

Add it to `STUDY_KINDS` (`apps/study/server/src/kinds.ts`) and, if it has fixed sections, to
the `layout` in `hosts.ts`; describe it in `knowledgeDescriptions.ts`, and add a Study test.
`knowledgeStudyOff.test.ts` must still pass.

## Verify

Your own `TEST_DATABASE_URL` (a feature lead's stack provides `test_database_url`):

- `npm test -w @nrvo/knowledge`
- `npm test -w @autologger/server` (`wiki.test.ts` with an upsert of the new kind; `knowledgeStudyOff.test.ts`)
- `npm test -w @nrvo/study-server`
- `npm run typecheck` and `npm run lint`
- Plugin sync: see `packages/knowledge/CLAUDE.md`.
