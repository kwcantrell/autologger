# apps/study — working notes for agents

Study is the second variant on the platform modules: a space (a research topic or a course)
collects trusted documents, agents build a cited wiki from them, and approved skill and agent pages
ship as a Claude Code plugin. Design: `docs/developers/study-variant.md`; running it:
`docs/developers/study.md`.

## Layout

```
server/   @autologger/study-server — API, worker, migrations, seed (Node type stripping)
  src/kernel.ts    Register/Names augmentation, configureKernel, job kinds
  src/scopes.ts    team / space / recording scope kinds (team role → space access)
  src/hosts.ts     DocumentsHost + KnowledgeHost (Study's knowledge config and extensions)
  src/github.ts    export push: GitHub App token via GIT_CONFIG_* env, else a local bare repo
  src/ops/         Study's own ops (spaces, account, tokens, changes, jobs); index.ts registers all
  src/contract.ts  op inputs/outputs (web-safe; the web app imports it)
  drizzle/         Study's own migration set (kernel + knowledge + study tables)
web/      @autologger/study-web — Vite + React on @autologger/ui with Study's adapter
scripts/rpc.mjs   call one op over HTTP with a bearer token (headless agent runs)
.claude/  skills (run-study-locally, research-wiki) and the research-wiki agents
```

## Rules

- **Never import `apps/server`, `apps/web` or `@autologger/contract`** (AutoLogger's). Biome
  enforces it. Code both variants need moves into a package (`@autologger/host`, the kernel, a
  module) in its own commit, with AutoLogger byte-identical (diff `listOps`, run its suite).
- Study vocabulary in new code and descriptions: space, source, document. Module wire fields keep
  their names (`showId` is a space id in knowledge ops).
- **Trust decisions are human**: `sources.save`, `documents.approve/reject`, `wiki.approve`,
  `knowledge.export`, `spaces.update` stay web-only. Agents propose (`documents.propose`,
  `spaces.proposeSource`).
- Ops: authorize with `requireSpace` (missing access → not_found), record writes with before/after
  snapshots, descriptions written for an agent.
- Schema: edit `server/src/schema.ts` (or a module's schema), then `npm run db:generate -w
  @autologger/study-server`. Never edit generated migrations.
- Erasable TypeScript only on the server; relative imports end in `.ts`.

## Testing

`npm test -w @autologger/study-server`: real Postgres in a sibling database of
`TEST_DATABASE_URL` (`<name>_study`, created when missing) — never AutoLogger's test database.
The research flow test fetches from a local fixture server (no internet).
