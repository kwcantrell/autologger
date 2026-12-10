# Study's dev stack

Study (`apps/study`) is its own deployment: own Postgres, S3, users and migrations. It shares the
AutoLogger dev stack's stt service and embedding endpoint by URL only. Never point Study at
AutoLogger's `autologger` database: the migration sets differ. Full guide:
`docs/developers/study.md`.

## Pieces

| Piece                                        | Where                                                      | Started by                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Postgres (pgvector)                          | `localhost:54339`, db/user/password `study`                | `docker compose -f compose.study.yaml up -d`                                                      |
| S3 (SeaweedFS)                               | `localhost:9010`, key `study` / `study-secret`             | same                                                                                              |
| API + MCP                                    | `localhost:8790`                                           | `npm run dev -w @autologger/study-server` (applies Study's and the documents module's migrations) |
| Worker (fetches, feeds, exports, recordings) | —                                                          | `npm run dev:worker -w @autologger/study-server`                                                  |
| Web (Vite)                                   | `localhost:5183`, proxies `/api`, `/auth`, `/mcp` to :8790 | `npm run dev -w @autologger/study-web`                                                            |

The `dev` scripts read `.env.study` at the repo root (never committed, never edited by agents; if
it is missing, show the user the block in `docs/developers/study.md` → "Locally"). The required
values: `STUDY_DATABASE_URL=postgres://study:study@localhost:54339/study`,
`STUDY_PUBLIC_URL=http://localhost:5183`, `DEV_LOGIN=1`. `DATABASE_URL` is never read.

## start

1. `docker compose -f compose.study.yaml up -d`.
2. Start the API, worker and web app as separate background processes.
3. Seed once per database: `npm run seed -w @autologger/study-server -- --email dev@example.com`
   (creates the first space with its topic map, hub page and seed sources).
4. Check: `curl -s localhost:5183/api/capabilities` answers `{"ok":true,…}`; open
   http://localhost:5183 and sign in with the seeded email (dev login form, or
   `POST /auth/dev-login {"email"}`).

## Optional pieces

- **Recordings** need S3 (`S3_ENDPOINT=http://localhost:9010` and the `study` keys) and `STT_URL`
  (+ `STT_TOKEN`) pointing at `apps/stt` (see the autologger table in `SKILL.md`), plus `yt-dlp`.
- **Exports** go to a local bare repo `STUDY_EXPORT_DIR/<spaceId>.git` unless the space's
  Exports → Export target names a GitHub repository; that needs the GitHub App env
  (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`, `STUDY_EXPORT_OWNERS`). Without them saving a
  GitHub target is refused.
- **Live fetches** reach only allowlisted domains. Keep live requests to a handful; the arXiv API
  is limited to one request per 3 s by the documents module.
- **An agent**: create a token under Connect an agent, then
  `claude mcp add --transport http study http://localhost:5183/mcp --header "Authorization: Bearer <token>"`
  (name it `study`: the `study` plugin's agents use `mcp__study__*`).

## Migrations

After changing a kernel, knowledge, media, transcripts or Study table definition:
`npm run db:generate -w @autologger/study-server`. The documents module has its own set
(`packages/documents`, `npx drizzle-kit generate`). Never edit generated migrations.

## stop / reset

Stop the processes you started. `docker compose -f compose.study.yaml down` keeps data; add `-v`
only when the user explicitly wants Study's database and bucket wiped.
