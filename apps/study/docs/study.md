# Running Study

Study (`apps/study`) is the second app on Nrvo, after AutoLogger: research wikis from trusted
sources, exported as Claude Code skills and agents. Design: [study-variant.md](study-variant.md).
It is its own deployment (own database, users and storage) and shares only code with AutoLogger.

## Locally, beside the AutoLogger dev stack

Contributors with the `nrvo-dev` plugin can let Claude do these steps: the
`nrvo-dev:dev-stack` skill covers Study (its `study.md`).

Create `.env.study` at the repo root (never commit it):

```sh
STUDY_DATABASE_URL=postgres://study:study@localhost:54339/study
STUDY_PORT=8790
STUDY_PUBLIC_URL=http://localhost:5183
DEV_LOGIN=1
STUDY_EXPORT_DIR=data/study-exports
# optional: STUDY_REQUIRE_APPROVAL=0 (open sign-up), SUPERADMIN_EMAILS=you@example.com,
# GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY_PATH,
# S3_ENDPOINT=http://localhost:9010 S3_BUCKET=study S3_ACCESS_KEY_ID=study
# S3_SECRET_ACCESS_KEY=study-secret S3_FORCE_PATH_STYLE=1 (raw document bytes; optional,
# required for recordings),
# STT_URL=http://localhost:8090 STT_TOKEN=… (transcribing recordings with apps/stt),
# EMBED_URL=http://localhost:11434/v1 EMBED_MODEL=qwen3-embedding:4b EMBED_API_KEY=… (wiki_search
# and documents_find by meaning; the same endpoint AutoLogger uses; the model must return
# 2560-number vectors, Qwen3-Embedding-4B),
# YTDLP_PATH / YTDLP_COOKIES_FILE / YOUTUBE_IMPORT=0 (YouTube downloads)
```

```sh
docker compose -f compose.study.yaml up -d            # Postgres :54339, S3 :9010
npm run dev -w @nrvo/study-server               # API :8790 (applies migrations)
npm run dev:worker -w @nrvo/study-server        # fetches, feeds, exports, embeddings
npm run dev -w @nrvo/study-web                  # web app :5183 (proxies /api, /auth, /mcp)
npm run seed -w @nrvo/study-server -- --email you@example.com
```

Open http://localhost:5183 and sign in with the same email (dev login). The seed creates
"Building distributed applications with Claude": the seed topic map and hub page, `*.anthropic.com`
and `*.claude.com` on the allowlist as primary, and the other seed sources (the MCP spec, arXiv
queries, OWASP, NIST, peer labs) under **Sources → Proposed sources** for you to confirm.

Study shares the dev stack's services by URL only; nothing in it talks to AutoLogger's database.

### The web app

- A space opens on its **Overview**, which shows:
  - totals: pages, claims, quote citations, documents and sources;
  - **Needs you**: proposed documents, skill pages to approve, failed fetches and failing feeds;
  - topic cards; a space manager edits the topic map from there (**Edit topics**: add, rename,
    reorder, remove), beside the groups of pages no topic covers;
  - recent activity, summarised per day and per person or agent.
- The **sidebar** holds the space's sections:
  - Overview and Wiki
  - Review: Documents, Skill approvals, Exports
  - the topic map
  - pages by kind
  - Collect: Sources, Recordings

  On a phone the sidebar opens as a sheet.
- The **Wiki** index filters pages by text, kind (`?kind=`) and topic (`?topic=`).
- A **wiki page** shows:
  - an "On this page" contents list;
  - its claims and citations;
  - its links, cited documents and backlinks.

  A `[[Page#claim-N]]` link opens that page scrolled to the claim, with the claim highlighted.
- The app's shell is one full-height column with one scrolling region. The shared theme locks the
  page itself to the window.

## Recordings (talks and lectures)

A space's **Recordings** page (under Collect in the sidebar) imports YouTube videos and
playlists; the worker downloads the audio with yt-dlp and transcribes it with `apps/stt` (the only
transcriber Study uses). What it needs:

- **Storage** (`S3_*`): the audio and the transcription runs live in the bucket under
  `spaces/<spaceId>/recordings/<recordingId>/`. Without it imports answer `unavailable`.
- **`STT_URL`** (and `STT_TOKEN` when the service has one): an `apps/stt` the worker can reach,
  and which can reach the bucket's presigned URLs (`S3_PUBLIC_ENDPOINT` if it differs). Run it
  from its venv (`apps/stt/README.md`; it listens on :8090) or the dev stack's
  `compose.dev.yaml --profile stt`. Without it, recordings download but are not transcribed.
  Jobs ask for `fast` quality unless an import or `recordings.retranscribe` says `accurate`.
  Optional `STT_CALLBACK_URL` (the worker's setting): this server's base URL as the service
  reaches it; the service then POSTs a signed callback to `/hooks/stt/<job id>` when a job ends,
  and the worker polls at once instead of waiting out its backoff.
  The worker runs `STUDY_WORKER_CONCURRENCY` jobs at once (default 3); downloads and
  transcriptions use at most `STUDY_TRANSCRIBE_SLOTS` of them (default 1), so the rest stay
  free for document fetches, feed polls and exports.
- **yt-dlp** on the worker (`YTDLP_PATH`, default `yt-dlp`). YouTube may refuse a server
  without a sign-in: the media module passes the team's YouTube sign-in
  (`media.team_youtube_cookies`; Study has no op to set it yet) or a server-wide
  `YTDLP_COOKIES_FILE` to yt-dlp.
- **Trust.** What a person imports is approved. An agent's import is approved only when the
  video's channel is on the space's allowlist as a `youtube_channel` source (channel id `UC…`,
  `@handle` or its youtube.com URL) at primary or reputable trust; anything else waits under
  **Recordings → Waiting for a decision** for a space manager. Add a conference's or lab's
  channel under **Sources** to let agents import its talks.
  Allowlist a channel by its id (`UC…`, on the channel page under About → Share channel → Copy
  channel ID) rather than its handle: a handle can be given up and claimed by another channel,
  which would then inherit the trust.
- **Citations.** Pages cite a moment as `[label](@rec_…:start-end)` (seconds); in the web app
  the chip opens the recording page at that moment, and `wiki.lint` checks the range against
  the recording's length and transcript.

The stt profile (one per space, id = the space id) holds the names in the space's claims, wiki
titles and aliases and document titles: capitalized words that are not sentence starts and that
the space does not write in lower case at least as often ("Claude", "Managed Agents", not "Because" or
"Data"), weighted by how often they are mentioned. It is sent only to `STT_URL`.

## Migrations

`apps/study/server/drizzle` is Study's own migration set, generated by drizzle-kit from the
kernel's, the knowledge, media and transcripts modules' and Study's table definitions (`npm run db:generate -w
@nrvo/study-server` after changing any of them). The documents module applies its own set.
The server applies both at start (`npm run db:migrate` does it alone).

## Connecting an agent

An agent acts as the person whose token it holds, with their access: it reads and writes the
spaces they can, and it never gets the web-only ops (approving sources, documents and skill
versions, the allowlist, space settings, export). Three ways in, all serving the same ops:

**MCP with a personal access token** (Claude Code; the usual way). In the web app: **Connect an
agent** → create a token (shown once), then:

```sh
claude mcp add --transport http study http://localhost:5183/mcp --header "Authorization: Bearer <token>"
```

Name the server `study`: the research-wiki agents of the `study` Claude Code plugin list their
tools as `mcp__study__*`. Install the plugin from this repository's marketplace:

```sh
claude plugin marketplace add nrvo-ai/nrvo
claude plugin install study@nrvo
```

Revoke a token under **Connect an agent** when it is no longer used.

**MCP with OAuth** (claude.ai connectors, or Claude Code without a stored token). Use the
authorization server at the same origin: add `<STUDY_PUBLIC_URL>/mcp` as a connector, sign in,
and approve the agent on the consent page (`/oauth/consent`).

**Headless HTTP** (scheduled or CI runs with no MCP client). Every MCP tool is also
`POST <STUDY_URL>/api/rpc/<op>` with a JSON body, where `<op>` is the dotted op name
(`documents.read` for the tool `documents_read`). Send `Authorization: Bearer <token>`. A
bearer token always gets the **mcp surface**, whatever the client: the same ops, access and
descriptions as `/mcp`. The answer is `{"ok": true, "data": …}` or
`{"ok": false, "error": {"code", "message"}}`. `apps/study/scripts/rpc.mjs` wraps this:

```sh
export STUDY_URL=http://localhost:5183 STUDY_TOKEN=<token>   # from a secret store, not a file in the repo
node apps/study/scripts/rpc.mjs spaces_list
node apps/study/scripts/rpc.mjs documents_read '{"documentId":"doc_…","fromSection":"2"}'
node apps/study/scripts/rpc.mjs wiki_upsert @page.json --file bodyMd=draft.md
```

The script prints the result as JSON, or the error on stderr with exit code 1. It retries network
errors and 429, 502, 503 and 504 responses (up to 4 attempts, honouring Retry-After), and refuses plain `http` except to localhost. The token is read
only from the environment and is never printed or written. The research-wiki pipeline
(the `study:research-wiki` skill, `plugins/study`) uses the script whenever the `study` MCP
server is not connected. The script lives only in this repository, so a headless run needs a
checkout and runs from its root, with the `study` plugin installed so its agents load.

## The GitHub App (export)

Exports push a release branch and tag to a repository through a GitHub App you create once. Study
never sees a long-lived credential: it signs a JWT with the App's private key and buys a one-hour
installation token scoped to the space's repository, which git receives through environment
variables only.

1. Create the export repository (e.g. `you/claude-dev-practices`).
2. GitHub → Settings → Developer settings → GitHub Apps → **New GitHub App**:
   - Name: e.g. "Study export (yours)"; Homepage URL: your Study URL; **Webhook: off**.
   - **Repository permissions → Contents: Read and write.** Nothing else (metadata: read is
     added automatically).
   - Where can it be installed: **Only on this account**.
3. Create the App, note its **App ID**, and **generate a private key** (a `.pem` download). Keep
   the key outside the repository.
4. **Install** the App on your account, choosing **Only select repositories** → the export
   repository. The installation id is the number at the end of the installation's settings URL
   (`…/settings/installations/<id>`).
5. Set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY_PATH` in `.env.study` and restart the server
   and worker.
6. Add the owner to `STUDY_EXPORT_OWNERS`. In the space: **Exports** → **Export target** →
   GitHub repository, with `owner/repo` and the installation id (and a plugin name if the space
   name's slug won't do). Saving checks the owner and the installation with GitHub.

Without an App (or for a space without a repository) exports go to a local bare repository,
`STUDY_EXPORT_DIR/<spaceId>.git` — `git clone` it to look.

## Google sign-in

Create an OAuth client (Google Cloud console → APIs & services → Credentials → OAuth client ID,
type Web application) with the redirect URI `<STUDY_PUBLIC_URL>/auth/google/callback`, and set
`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`. New accounts wait for a superadmin unless
`STUDY_REQUIRE_APPROVAL=0` (open sign-up).

## Settings and access

`STUDY_DATABASE_URL` is required (`DATABASE_URL` is never read), `STUDY_PUBLIC_URL` is required in
production, sign-up is approved (not open) by default, exports reach GitHub only for owners on
`STUDY_EXPORT_OWNERS`, `DEV_LOGIN=1` refuses to start unless the public URL is localhost, and
superadmins can read and manage every space, personal ones included. The table:
[study-variant.md → Deployment settings and access](study-variant.md#deployment-settings-and-access-appsstudy).

## Upgrade notes

### Feed review (auto-approve per feed, poll now, triage verdicts, bulk decisions)

Two documents-module migrations (`0006_feed_auto_approve`, `0007_triage_verdict`), applied on
boot. What changes for an existing space:

- **Feed items wait for you.** A feed's new items are `proposed`, even when a primary/reputable
  `domain` entry covers them, unless you turn on **Auto-approve items** on that feed under
  **Sources** (off for every existing feed). Even on, only items of a primary/reputable feed on an
  allowlisted domain are approved at once.
- **Next poll and Poll now.** **Sources** shows when each feed polls next and has **Poll now**;
  agents see `nextPollAt` in `sources_list` and may call `sources_poll`. A feed redirected to
  another host fails with `pollError` naming the new URL.
- **Triage verdicts.** `documents_note` takes `verdict` (relevant, maybe, off-topic); the
  Documents screen shows it on proposals and filters by it.
- **Bulk decisions.** In **Documents**, select documents (or all in the current filter) and
  approve, reject or withdraw them with one note; each document is its own change in the log.

### Evidence integrity (allowlist scopes, withdrawn documents, stricter skill checks)

No migration. What changes for an existing space:

- **Agents' proposals on subdomains wait for you.** A plain `domain` entry (`anthropic.com`) now
  approves an agent's proposal at once only on that host (and `www.`); pages on its subdomains
  (`docs.anthropic.com`, `platform.claude.com`, `code.claude.com`) are `proposed` until a person
  approves them. To keep the old behaviour for a vendor's own domain, add `*.anthropic.com` (and
  `*.claude.com`): **Sources** shows a hint on each plain primary/reputable entry with an
  **Also allow subdomains** button that adds the `*.` entry at the same tier. Path entries
  (`github.com/anthropics`) approve only pages under that path. Fetching is unchanged.
- **Trust is read live.** A document counts at the best tier of the allowlist entries covering it
  now, so lowering or removing an entry weakens the claims citing its documents at once.
- **Documents can be withdrawn** (Documents → Withdraw, with a note; undo or Approve again
  restores it). Citations of a withdrawn document count as no evidence: lint lists them, a claim
  left without enough support is weak, and every skill or agent page citing such a claim gets a
  `versions` issue that blocks export until the claim is re-sourced. Other pages built on the
  claim (decisions, questions) are flagged only through the claim's weak status. Releases already
  pushed are not touched.
- **Stricter skill checks.** An approved skill or agent page that cites a weak claim, or a
  contested claim not named under `## Notes`, now blocks its space's export until fixed. Run
  `wiki_lint` (or open **Skill approvals**) before the next release.
