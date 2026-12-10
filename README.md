# AutoLogger

[![CI](https://github.com/kwcantrell/autologger/actions/workflows/ci.yml/badge.svg)](https://github.com/kwcantrell/autologger/actions/workflows/ci.yml)

Session-logging workspace for production teams. Operators log events against running timecode
(hotkeys 1–9, transport, Bitfocus Companion hardware), record or import audio, and get Deepgram
transcripts. **AI works through MCP:** connect Claude Code, claude.ai or any MCP client and it can
read sessions and create topics, events, dashboards and wiki pages as you — every agent change is
attributed and undoable from the session's **Agents** tab.

See [ARCHITECTURE.md](ARCHITECTURE.md) for how it fits together.

## Quick start (development)

```bash
git clone https://github.com/kwcantrell/autologger.git && cd autologger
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

One host, Docker Compose: app, worker, Postgres, SeaweedFS (S3), Caddy.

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
docker compose up -d --build
```

Google OAuth redirect URI: `$PUBLIC_URL/auth/google/callback`.

YouTube often bot-checks downloads from server IPs ("Sign in to confirm you're not a bot"). If
imports fail that way, give yt-dlp cookies of a signed-in throwaway account (`YTDLP_COOKIES_FILE`,
mounted into `app` and `worker`) and/or a proxy (`YTDLP_PROXY`); see
[Self-hosting › YouTube bot check](docs/developers/self-hosting.md#youtube-bot-check). Cookies
expire, so expect to refresh them.

Signed-out visitors at `/` see a public landing page about AutoLogger. For a private instance, set
`LANDING_PAGE=0` to send them straight to sign-in instead (read at startup; restart the app to apply).
The documentation is served by the app itself at `/docs` (public, built from [`docs/`](docs/)).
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
plugin. This repository is its marketplace ([`plugins/`](plugins/)):

```bash
claude plugin marketplace add kwcantrell/autologger
claude plugin install autologger@autologger
```

## Contributing

Read [CLAUDE.md](CLAUDE.md) and [ARCHITECTURE.md](ARCHITECTURE.md) first. With Claude Code, the
`autologger-dev` plugin walks you through it (this repo's `.claude/settings.json` offers it when
you open the repo):

```bash
claude plugin marketplace add kwcantrell/autologger
claude plugin marketplace add pbakaus/impeccable         # design plugin autologger-dev depends on
claude plugin install autologger-dev@autologger          # onboarding, workflow, a guide per code area, review/QA/design agents, guard hooks
```

Then run `/autologger-dev:start-here`. To change the plugins themselves, see
[docs/developers/plugins.md](docs/developers/plugins.md). Pull requests run lint, typecheck, tests against
Postgres and the web and Companion builds in CI.

## Repository

| Path                        | What                                                                        |
| --------------------------- | --------------------------------------------------------------------------- |
| `apps/autologger/contract`  | Shared Zod schemas, entity types, op catalog, dashboard spec, timecode math |
| `apps/autologger/server`    | API, WebSockets, MCP + OAuth, worker (`src/worker`)                         |
| `apps/autologger/web`       | React SPA                                                                   |
| `apps/autologger/companion` | Bitfocus Companion module                                                   |
| `apps/autologger/importer`  | Local import helper CLI (yt-dlp on the user's computer)                     |
| `docs/`                     | The documentation served at `/docs` (Markdown with front matter)            |
