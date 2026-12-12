# Add a host function, a wiki op, or columns

1. Need data the module's tables don't hold? Add a host function to `src/host.ts`, implement it in
   each app (`apps/autologger/server/src/knowledge.ts`, and Study's in
   `apps/study/server/src/hosts.ts`), and add it to the fake host in `src/host.test.ts`.
2. A new `wiki.*` op: follow `docs/developers/recipes/add-op.md` for the op itself, defined in `src/ops/wiki.ts`
   (or `src/ops/study.ts` for Study-only ops; an op only some apps register, like `wiki.search`,
   gets its own file and inputs, as `src/ops/search.ts`) and wrapped in `variantDescribed(...)`;
   Study's description goes in `apps/study/server/src/knowledgeDescriptions.ts`.
3. Columns or tables: `docs/developers/recipes/schema-change.md` (knowledge tables generate in both
   `apps/autologger/server` and `apps/study/server`).

## Verify

Your own `TEST_DATABASE_URL` (a feature lead's stack provides `test_database_url`):

- `npm test -w @nrvo/knowledge`
- `npm test -w @autologger/server` (includes `knowledgeStudyOff.test.ts`)
- `npm test -w @nrvo/study-server`
- diff the MCP tool list (`listOps`) against `main` for any op or description change
- plugin sync (see `packages/knowledge/CLAUDE.md`)
