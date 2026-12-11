# apps/autologger — working notes for agents

AutoLogger is the first variant on the platform modules: live productions log timecoded events
against a running clock, audio is transcribed, and agents build topics, dashboards and a show wiki
over MCP. Everything AutoLogger owns lives in this folder; shared code is in `packages/` (kernel,
host, ui and the knowledge, transcripts and media modules). Design: `ARCHITECTURE.md` and
`docs/developers/platform-modules.md`; the repo-wide rules are in the root `CLAUDE.md`.

## Layout

```
server/     @autologger/server — API, WebSockets, MCP, worker, migrations (Node type stripping)
  src/kernel.ts      Register/Names augmentation, configureKernel, job kinds
  src/core/authz.ts  team / show / session scope kinds (requireTeamRole, requireShow, requireSession)
  src/knowledge.ts, src/transcripts.ts, src/media.ts   the module hosts
  src/ops/           AutoLogger's ops; index.ts fixes the order (= the MCP tool order)
  src/mcp/           configureMcp: server instructions and prompts
  src/worker/        job handlers, media sweep, orphans, embeddings, nightly re-runs
  drizzle/           AutoLogger's migrations (kernel + knowledge + transcripts + media + app)
web/        @autologger/web — Vite + React on @autologger/ui with AutoLogger's adapter; /docs
            is built from the repo's docs/ folder
contract/   @autologger/contract — op inputs and outputs, entities, dashboard spec, WebSocket
            messages, timecode math; re-exports the module contracts (web, server, companion)
companion/  companion-module-autologger — the Bitfocus Companion module (/ws/companion)
importer/   @autologger/importer — autologger-import.mjs, the local import helper the server
            serves at /api/importer/autologger-import.mjs
```

## Rules

- **Never import `apps/study` or Study's packages** (`@autologger/study-server`,
  `@autologger/study-web`). Biome enforces it. Code both variants need moves into a package (the
  kernel, `@autologger/host`, `@autologger/ui` or a module) in its own commit, with every app's op
  catalog unchanged (diff `listOps`) and every app's suite passing.
- Ops, authorization, change log, realtime and type stripping: the root `CLAUDE.md`. MCP tool
  names and descriptions are a public API (plugins depend on them).
- Schema: edit `server/src/db/schema.ts` (or the kernel's or a module's schema), then
  `npx drizzle-kit generate` in `apps/autologger/server`; a kernel or module schema change also needs
  `npm run db:generate -w @autologger/study-server`. Never edit generated migrations.

## Testing

`npm test -w @autologger/server`: ops tests against real Postgres (`TEST_DATABASE_URL`, default
`autologger_test` on :54329; use your own database). Web: `npm test -w @autologger/web` and
`npm run build -w @autologger/web`. Companion and importer: `npm test -w companion-module-autologger`,
`npm test -w @autologger/importer`.
