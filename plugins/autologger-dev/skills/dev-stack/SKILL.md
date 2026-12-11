---
name: dev-stack
description: Start, check, seed, stop or reset a local development stack — AutoLogger's (Postgres, S3, API, worker, Vite, optional stt) or Study's (compose.study.yaml) — and sign in with the dev login. Use when asked to run autologger or Study locally, get a dev environment up, seed demo data, or work out why the dev servers aren't working. Not for testing the MCP tools on a running stack (use autologger-dev:mcp-check) or the first codebase tour (use autologger-dev:start-here).
argument-hint: "[autologger|study] [start|status|seed|stop]"
---

# Dev stack

The first argument picks the app: `autologger` (default) or `study`. For **Study**, read
`study.md` in this skill's folder and follow it instead of what follows.

Never stop or restart servers you did not start in this session unless the user asks.

## AutoLogger

| Piece                  | Where                                                                                                               | Started by                                                                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Postgres 17 + pgvector | `localhost:54329` (db `autologger`; tests use `autologger_test`)                                                    | `docker compose -f compose.dev.yaml up -d`                                                                                                                                                                    |
| S3 (SeaweedFS)         | `localhost:9000`, key `autologger` / `autologger-secret`                                                            | same                                                                                                                                                                                                          |
| API + WS + MCP         | `localhost:${PORT}` from `.env` (18081 in `.env.example`, which Vite proxies to; the server's own fallback is 8080) | `npm run dev:server`                                                                                                                                                                                          |
| Worker                 | —                                                                                                                   | `npm run dev:worker -w @autologger/server` (needs `yt-dlp` and `ffmpeg` on PATH), **or** in Docker with both included: `docker compose -f compose.dev.yaml --profile worker up -d --build` (one or the other) |
| Web (Vite)             | `localhost:5173`, proxies `/api`, `/auth`, `/oauth/*`, `/mcp`, `/ws`                                                | `npm run dev:web`                                                                                                                                                                                             |
| stt (optional, GPU)    | `localhost:8090`                                                                                                    | `docker compose -f compose.dev.yaml --profile stt up -d --build`, or from its venv: `cd apps/stt && .tools/bin/uv sync && .venv/bin/python -m stt`                                                            |

`.env` at the repo root (copy `.env.example`; agents never edit it — tell the user which variable
to set). `PUBLIC_URL` is the Vite origin in dev (`http://localhost:5173`) so OAuth redirects and
MCP discovery go through the proxy. Transcription needs `DEEPGRAM_API_KEY`, or `STT_URL` (+
`STT_TOKEN`) for shows whose transcriber is `stt`. Waveforms and compilations need `ffmpeg`
(`FFMPEG_PATH` if it isn't on PATH). Search by meaning needs `EMBED_URL` (optional).

### start

1. `docker compose -f compose.dev.yaml up -d`; wait until
   `docker compose -f compose.dev.yaml exec postgres pg_isready -U autologger` succeeds.
   Once per volume, create the test database:
   `docker compose -f compose.dev.yaml exec postgres createdb -U autologger autologger_test`
   (ignore "already exists").
2. `npm install` if `node_modules` is missing.
3. Start API, worker and Vite as separate background processes. The API applies migrations on
   boot. For Vite flags (another port, `--host`) run `npx vite …` in `apps/autologger/web`.
4. Check: `curl -s localhost:5173/api/capabilities` returns `{"ok":true,…}`.

### status

Check ports 54329, 9000, `${PORT}` and 5173; `curl -s localhost:${PORT}/healthz`; and
`/api/capabilities`, which shows what is on: `storage`, `transcription` (Deepgram), `stt`,
`youtube` (YOUTUBE_IMPORT on and storage configured; it doesn't check that yt-dlp is on PATH), `googleAuth`, `devLogin`. Report each as up or down with the
error.

### seed

`node ${CLAUDE_PLUGIN_ROOT}/scripts/seed.mjs [baseUrl] [email]` (defaults
`http://localhost:5173`, `owner@example.com`; pass the plugin's `dev_url` if yours differs). It
signs in with the dev login and, through the RPC API, creates the **Smoke Team** team — the
sandbox the browser-smoke, visual-review, bug-hunt and ui-designer agents write in — with a show
and a session holding a short transcript, events, topics, a dashboard and wiki pages, then prints
the session URL. Each run creates another team: run it once per fresh database. Open the printed
URL (or re-run `/api/capabilities`) to confirm.

### Sign in

`DEV_LOGIN=1` enables the email form on the login page and `POST /auth/dev-login {"email"}`. The
**first account ever** becomes the instance admin; later accounts are `pending` until approved in
Settings → Admin, invited to a team, or listed in `SUPERADMIN_EMAILS`.

### Local import helper

`apps/autologger/importer` (served by the API at `/api/importer/autologger-import.mjs`) uploads YouTube or
local media from the user's machine when the server can't download:
`AUTOLOGGER_URL=… AUTOLOGGER_TOKEN=… node autologger-import.mjs …`.

### stop / reset

Stop the background processes you started. `docker compose -f compose.dev.yaml down` keeps the
data; add `-v` only when the user explicitly wants to wipe the dev database and media.

## Report

What is running (with URLs), what failed and the error, and the next step for anything down.
