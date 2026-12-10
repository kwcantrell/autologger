---
name: run-study-locally
description: Bring up the Study app (apps/study) on this machine for a manual check or a browser smoke test — its own Postgres, the API, worker and web app, a seeded space and a dev sign-in. Use when asked to run, try, demo or screenshot Study, or to check a Study change in the real app.
---

# Run Study locally

1. **Database.** Either `docker compose -f compose.study.yaml up -d postgres` (port 54339), or a
   scratch database on the AutoLogger dev Postgres: `psql postgres://autologger:autologger@localhost:54329/postgres -c 'create database study_dev'`.
   Never point Study at AutoLogger's `autologger` database: the migration sets differ.
2. **Server** (applies both migration sets):
   `STUDY_DATABASE_URL=<url> DEV_LOGIN=1 STUDY_PUBLIC_URL=http://localhost:5183 npm run start -w @autologger/study-server`
3. **Seed**: `STUDY_DATABASE_URL=<url> npm run seed -w @autologger/study-server -- --email dev@example.com`
4. **Worker** (fetches documents, polls feeds, exports): same env, `npm run worker -w @autologger/study-server`.
5. **Web**: `npm run dev -w @autologger/study-web` → http://localhost:5183 (proxies to :8790).
6. **Sign in**: the dev login form with the seeded email (or `POST /auth/dev-login {"email"}`).
7. **Exports** go to a local bare repository (`STUDY_EXPORT_DIR/<spaceId>.git`) unless the
   space's Exports → Export target names a GitHub repository; that needs the GitHub App env
   (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH`, `STUDY_EXPORT_OWNERS`; docs/developers/study.md).
   Without them, saving a GitHub target is refused.
8. **Live fetches**: only allowlisted domains are fetched. Keep live requests to a handful; the
   arXiv API is rate-limited to one request per 3 s by the module.
9. **Clean up**: stop the processes; drop a scratch database when done.
