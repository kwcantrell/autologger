# AutoLogger

Session-logging workspace for production teams. Operators log events against running timecode
(hotkeys 1–9, transport, Bitfocus Companion hardware), record or import audio, and get Deepgram
transcripts. **AI works through MCP:** connect Claude Code, claude.ai or any MCP client and it can
read sessions and create topics, events, dashboards and wiki pages as you — every agent change is
attributed and undoable from the session's **Agents** tab.

AutoLogger is an app on [Nrvo](../../README.md), the kernel in this repository's `packages/`. See
[ARCHITECTURE.md](ARCHITECTURE.md) for how AutoLogger fits together and the root
[ARCHITECTURE.md](../../ARCHITECTURE.md) for the platform under it.

## Quick start (development)

From the repository root:

```bash
git clone https://github.com/nrvo-ai/nrvo.git && cd nrvo
docker compose -f compose.dev.yaml up -d   # Postgres :54329, S3 (SeaweedFS) :9000
cp .env.example .env                       # DEV_LOGIN=1 lets you sign in with any email
npm install
npm run db:migrate
npm run dev:server                         # API on :18081 (migrates on boot)
npm run dev:web                            # SPA on :5173, proxies /api and /ws
npm run dev:worker -w @autologger/server   # transcription + YouTube jobs
```

The worker needs `yt-dlp` on the host for YouTube import. To skip installing it, run the worker in
Docker instead of `npm run dev:worker`: `docker compose -f compose.dev.yaml --profile worker up -d --build`.

Open http://localhost:5173 and sign in. The **first account** becomes the instance admin; later
accounts wait for approval unless they were invited to a team or listed in `SUPERADMIN_EMAILS`.

## Tests

```bash
docker exec <postgres> createdb -U autologger autologger_test   # once
npm test
```

Ops tests run against a real Postgres (`TEST_DATABASE_URL`, default `autologger_test` on :54329).

A live Deepgram check (a ~9 s two-speaker clip, a paid call of well under a cent) is skipped unless
you opt in with `DEEPGRAM_LIVE_TEST=1` and pass a key as `DEEPGRAM_TEST_API_KEY`; the script sets
the first:

```bash
DEEPGRAM_TEST_API_KEY=<key> npm run test:deepgram -w @autologger/server
```

## Deploy

One host, Docker Compose: app, worker, Postgres, SeaweedFS (S3), Caddy. From the repository root
(the compose file and Dockerfile are in this folder; the image builds from the root):

```bash
cat > .env <<EOF
PUBLIC_URL=https://autologger.example.com
SITE_ADDRESS=autologger.example.com
POSTGRES_PASSWORD=$(openssl rand -hex 16)
S3_PASSWORD=$(openssl rand -hex 16)
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
SUPERADMIN_EMAILS=you@example.com
DEEPGRAM_API_KEY=...
EOF
docker compose -f apps/autologger/compose.yaml --env-file .env up -d --build
```

Hosts that deployed with the old root `compose.yaml`: the compose project is pinned to
`autologger`, so the volumes are found again if your checkout folder was named `autologger`.
Otherwise add `COMPOSE_PROJECT_NAME=<old folder name>` to `.env` first.

Google OAuth redirect URI: `$PUBLIC_URL/auth/google/callback`.

YouTube often bot-checks downloads from server IPs ("Sign in to confirm you're not a bot"). If
imports fail that way, give yt-dlp cookies of a signed-in throwaway account (`YTDLP_COOKIES_FILE`,
mounted into `app` and `worker`) and/or a proxy (`YTDLP_PROXY`); see
[Self-hosting › YouTube bot check](docs/developers/self-hosting.md#youtube-bot-check). Cookies
expire, so expect to refresh them.

Signed-out visitors at `/` see a public landing page about AutoLogger. For a private instance, set
`LANDING_PAGE=0` to send them straight to sign-in instead (read at startup; restart the app to apply).
The documentation is served by the app itself at `/docs` (public, built from [`docs/`](docs/) here and the repository's shared
[`docs/`](../../docs/)).
Its links in the app (the landing page's menus, "Connect an agent", "Read the docs", Settings) go
there; set `DOCS_URL` to the base URL of your own copy to send them there instead:
`DOCS_URL=https://docs.example.com/autologger` links to
`https://docs.example.com/autologger/developers/self-hosting` (pages are `<section>/<slug>`).
Links to the upstream repos (plugins, Companion module source, GitHub) don't change.

## Connecting an agent

```bash
claude mcp add --transport http autologger https://autologger.example.com/mcp
```

Claude Code and claude.ai sign in through OAuth; scripts can use a personal access token from
Settings → Agents. Details in [MCP server](docs/developers/mcp-server.md).

For ready-made skills (imports, transcript cleanup, topics, logged moments, dashboards, the show
wiki and knowledge graph, questions, clip compilations, session briefs), install the `autologger`
plugin. This repository is its marketplace ([`plugins/`](../../plugins/)):

```bash
claude plugin marketplace add nrvo-ai/nrvo
claude plugin install autologger@nrvo
```

## Contributing

Read the root [CLAUDE.md](../../CLAUDE.md), then this folder's [CLAUDE.md](CLAUDE.md) and
[ARCHITECTURE.md](ARCHITECTURE.md). With Claude Code, install the `nrvo-dev` plugin and run
`/nrvo-dev:start-here`; the workflow is in
[Contributing](../../docs/developers/contributing.md).

## This folder

| Path                         | What                                                                        |
| ---------------------------- | --------------------------------------------------------------------------- |
| `contract/`                  | Shared Zod schemas, entity types, op catalog, dashboard spec, timecode math |
| `server/`                    | API, WebSockets, MCP + OAuth, worker (`src/worker`)                         |
| `web/`                       | React SPA                                                                   |
| `companion/`                 | Bitfocus Companion module                                                   |
| `importer/`                  | Local import helper CLI (yt-dlp on the user's computer)                     |
| `docs/`                      | The documentation served at `/docs` (Markdown with front matter)            |
| `compose.yaml`, `Dockerfile` | Production deploy on one host (`deploy/Caddyfile` is its reverse proxy)     |
