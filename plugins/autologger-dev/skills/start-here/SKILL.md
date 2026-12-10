---
name: start-here
description: Guided first tour of the AutoLogger codebase for a new contributor — the product, the layout (kernel, modules, variant apps), the ops registry traced end to end, the dev stack, and a test run — plus picking a starter task. Use when someone is new to autologger, asks "where do I start", "how is this laid out", or "what can I work on". Not for the steps of making a change (use autologger-dev:contribute) or just starting the servers (use autologger-dev:dev-stack).
argument-hint: "[tour|tasks]"
---

# Start here

If the user asks what they could work on (or passes `tasks`), read `first-tasks.md` in this
skill's folder and follow it instead of the tour.

Otherwise walk them through the tour one step at a time: show real code, and check they are with
you before moving on. Work in their AutoLogger checkout (the root has `ARCHITECTURE.md` and
`apps/autologger/server/src/db/schema.ts`). If they have none, ask where it is or clone it:
`git clone https://github.com/kwcantrell/autologger.git`.

## 1. The product

Read `README.md` and the first section of `ARCHITECTURE.md`, then explain: operators log events
against running timecode, audio is transcribed (Deepgram, or the self-hosted `apps/stt`), and
**the app never calls an LLM** — AI happens only through external agents over MCP. Every agent
write is attributed and undoable from the session's Agents tab.

## 2. The map

| Path                                                      | Role                                                                                                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/kernel`                                         | Ops registry, Ctx, errors, change log + undo, scopes, realtime bus, jobs. Knows no AutoLogger nouns                                                                       |
| `packages/knowledge`, `transcripts`, `media`, `documents` | Modules: own tables and ops; reach AutoLogger's data only through a host file                                                                                             |
| `packages/host`                                           | The web host every variant serves: sign-in, tokens, OAuth, MCP, `POST /api/rpc/:op`                                                                                       |
| `apps/autologger/contract`                                | Zod input schemas, entity types, op outputs: the single API definition                                                                                                    |
| `packages/ui`                                             | Design system and views shared by the variant web apps                                                                                                                    |
| `apps/autologger/server`                                  | The AutoLogger variant: `src/ops` (one file per domain), `src/core/authz.ts`, `src/db/schema.ts`, module hosts (`src/knowledge.ts`, `transcripts.ts`, `media.ts`), worker |
| `apps/autologger/web`                                     | AutoLogger's React SPA (design notes in `apps/autologger/web/DESIGN.md`)                                                                                                  |
| `apps/study`                                              | The Study variant (server + web)                                                                                                                                          |
| `apps/stt`                                                | Python speech-to-text service                                                                                                                                             |
| `apps/autologger/companion`, `apps/autologger/importer`   | Bitfocus Companion module; local import helper                                                                                                                            |
| `docs/`                                                   | User, agent and developer guides, served at `/docs`                                                                                                                       |

Point at `docs/developers/platform-modules.md` for why the kernel and modules are split.

## 3. Follow one op end to end

Trace `events.create`:

1. `apps/autologger/contract/src/ops.ts` — its input schema in `opInputs`.
2. `apps/autologger/server/src/ops/events.ts` — `defineOp`: `requireSession` first, `insertEvent` (records
   the change with `ctx.record`), `publishEvents` (`ctx.publish`, delivered after commit).
3. `packages/host/src/rpc.ts` — `POST /api/rpc/:op`, mounted in `apps/autologger/server/src/http/app.ts`.
4. `packages/host/src/mcp.ts` + `apps/autologger/server/src/mcp/server.ts` — the same op as the
   `events_create` MCP tool; description and JSON Schema come from the op.
5. `apps/autologger/web/src/api/rpc.ts` (typed `rpc()`) and `apps/autologger/web/src/api/live.ts` (session socket).

Name the rules from `CLAUDE.md` as they appear: authorize inside the op, record writes for undo,
publish after commit, descriptions written for agents, erasable TypeScript only.

## 4. Run it

Start the stack with the `autologger-dev:dev-stack` skill (`start`). In short:
`docker compose -f compose.dev.yaml up -d`, `cp .env.example .env`, `npm install`,
`npm run dev:server`, `npm run dev:worker -w @autologger/server`, `npm run dev:web`. Sign in at
http://localhost:5173 with any email (dev login; the first account is the admin).

## 5. Prove it works

```bash
docker exec <postgres container> createdb -U autologger autologger_test   # once
npm run typecheck
npm test -w @autologger/server
```

Done when both pass. If one fails on a clean `main`, file it with `autologger-dev:file-issue`.

## 6. Next

Offer a starter task (`first-tasks.md`), and point at `autologger-dev:contribute` for the
workflow from idea to PR.
