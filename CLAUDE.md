# AutoLogger — working notes for agents

Read ARCHITECTURE.md first. Each app lives in one folder: AutoLogger in `apps/autologger/`, Study in
`apps/study/` (each has its own `CLAUDE.md`); shared code in `packages/`. The rules that keep this
codebase clean:

- **One op per capability.** New behaviour = a new op in `apps/autologger/server/src/ops/<domain>.ts`
  (`defineOp`) plus its input schema and output type in `apps/autologger/contract/src/ops.ts`. Do not
  add bespoke REST routes; HTTP RPC, MCP and Companion all dispatch through the registry. The
  only non-op routes are auth, OAuth, MCP transport, file transfers (exports, wiki body uploads)
  and WebSockets.
- **Authorize inside the op** with `requireShow` / `requireSession` / `requireTeamRole`
  (AutoLogger's wrappers over the kernel's `requireScope`). Missing access answers `not_found`.
- **`packages/kernel` knows no AutoLogger nouns** and imports nothing from `apps/*` (lint
  enforces it). AutoLogger plugs in through `apps/autologger/server/src/kernel.ts` and the kernel's
  `register*` hooks. See `packages/kernel/CLAUDE.md` before changing it.
- **Record content writes** (`ctx.record`) with before/after snapshots so the change can be
  undone, and **publish** realtime messages with `ctx.publish` (delivered after commit).
- **Op descriptions are agent documentation.** Write them for an LLM reading the MCP tool list:
  units, id sources, side effects.
- **The app never calls an LLM.** AI features are MCP tools used by external agents.
- Server code runs on Node type stripping: erasable TypeScript only (no enums, namespaces or
  parameter properties) and relative imports end in `.ts`.
- Schema changes: edit `apps/autologger/server/src/db/schema.ts` (kernel tables:
  `packages/kernel/src/schema.ts`; wiki tables: `packages/knowledge/src/schema.ts`; transcript tables:
  `packages/transcripts/src/schema.ts`; recordings, comments, compilations:
  `packages/media/src/schema.ts`), then
  `npx drizzle-kit generate` in `apps/autologger/server`; a kernel or module schema change also
  regenerates Study's (`npm run db:generate -w @autologger/study-server`). `packages/documents`
  owns its own migrations. Never edit generated migrations.
- **Modules** (`packages/knowledge`, `packages/transcripts`, `packages/media`, and Study's
  `packages/documents`) have their own
  `CLAUDE.md`: read it before changing one. A module imports only `@autologger/kernel` and reaches
  AutoLogger's data through its host (`apps/autologger/server/src/knowledge.ts`, `transcripts.ts`,
  `media.ts`), never its tables. Object storage is `@autologger/kernel/storage`.
- **Web UI** shared by variant apps lives in `packages/ui` (design system, theme, feed, wiki and
  transcript views; read its `CLAUDE.md`). It never imports `apps/*`: links and URLs come from
  the app through `UiProvider`. A change there ships to every variant, so keep AutoLogger's
  screens identical unless the change is meant for them.
- Tests: ops-level tests against real Postgres in `apps/autologger/server/src/test`. Keep them lean.
- `apps/stt` is the Python speech-to-text service (its own `CLAUDE.md`, pyproject and CI job;
  not an npm workspace). AutoLogger talks to it only through the contract in
  `docs/developers/transcripts-v2.md`; a contract change updates both sides in one PR.
