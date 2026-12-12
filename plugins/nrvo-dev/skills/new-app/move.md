# Move an app into apps/<name>/

<!-- check-refs: allow apps/server apps/web apps/companion apps/importer packages/contract -->

For an app whose code is spread over top-level folders (AutoLogger: `apps/server`, `apps/web`,
`apps/companion`, `apps/importer`, `packages/contract`). The goal is the layout in SKILL.md with
**no behaviour change**: same ops, same MCP tools and descriptions, same migrations, same UI. Do it
on its own branch, in the commits below, so a reviewer can read each one alone.

## 0. Baseline (before touching anything)

Save to a scratch folder, to diff against at the end:

- the op catalog: a short script copied into the app's `server/scripts/` (delete it before any
  commit) that imports `../src/ops/index.ts` and `../src/mcp/server.ts` and prints `listOps()`
  (name, kind, surfaces, description), each op's input as `z.toJSONSchema(opInputs[name], { io:
  'input' })` (`OpDef` holds no schema: it comes from the contract's `opInputs`), and the host's
  `mcpTools().tools`, `mcpInstructions()` and `mcpServerVersion()`. Run it with a dummy
  `DATABASE_URL` (the client connects lazily). Diff its output byte for byte after every commit;
- `npm test` results per workspace with your own `TEST_DATABASE_URL` (package harnesses —
  documents, knowledge — apply the app's migrations to it too), `npm run typecheck`,
  `npx biome check .`;
- `sha256sum` of every file under the app's `drizzle/` folders;
- `npm run build` output file list of each web app (strip Vite's content hashes before diffing).

Note any check that already fails on main: it is not yours to fix here, but say so.

## 1. Audit: what is the app's, what is platform

Only app-specific code moves into `apps/<name>/`. List **every** file of the app (server, web,
contract, clients) in a table: path · app nouns it uses · verdict (app / platform / mixed) · target.
Apply the test in anatomy.md ("would a second app copy it unchanged?"). Strong signals:

- Study has its own copy of it (compare `apps/study/server/src` and `apps/study/web/src` with the
  app's files): account, tokens, change-list/revert, jobs-list ops, RPC clients, auth screens,
  realtime plumbing, worker job loop, env/storage setup.
- It imports no app noun (no shows, sessions, events… in AutoLogger's case) and no app table.
- A package's `CLAUDE.md` says the code "should move" or the module map lists it as kernel or host.

For each platform or mixed file decide: move to an existing package (kernel, host, ui, a module),
split it (generic part to a package, app part stays), or keep it in the app with a reason (moving
it needs a design change — then file an issue with `nrvo-dev:file-issue` and list it in the
PR). Put the table in the PR description. Ask the user before creating a **new** package; until
they answer (or when no one can), mark it "proposed" in the table and move the code with the app.
The same goes for code that two apps both have but in different shapes (Study's `tokens.*` and
`me.get` differ from AutoLogger's): sharing it changes one app's wire format, which is a product
decision, not part of a move.

## 2. Extract platform code (one commit per package touched)

Move the generic code into the package, behind the package's public `exports`; the app imports it
back. Keep names, op names, descriptions and wire shapes byte-identical. Follow the package's
guide (`packages/kernel/CLAUDE.md`, `packages/knowledge/CLAUDE.md`, `packages/ui/CLAUDE.md`…). Add or move the tests with the
code (package tests use a fake host). Don't switch the other apps over in the same commit unless
it's a one-line import change with identical behaviour; otherwise file an issue for it.

Code that pulls in a dependency other apps don't need (e.g. `ws`) goes behind a subpath entry
(`@nrvo/host/ws`, like `@nrvo/kernel/storage`) so the other apps don't load it. Move
behaviour exactly, bugs included: a package test that pins the old behaviour may expose one (the
immutable `Cache-Control` AutoLogger asked serveStatic for was never sent); keep it, say so in
the test and the PR, and fix it in a separate change.

After each commit: typecheck, Biome, the package's tests, the app's tests (and the other apps'
when they import the package), op catalog diff = empty.

## 3. Move (one commit: renames only)

`git mv` each folder into `apps/<name>/` (`server`, `web`, `contract`, clients). Keep package
names (`@autologger/server`…) so imports don't change. Commit the pure renames first (Git then
shows them as 100% renames), then fix paths in the next commit:

- relative paths inside the moved files (touchpoints.md, "Relative paths"): a folder one level
  deeper adds one `../` to every path that leaves the app;
- `package.json` workspaces (add `"apps/<name>/*"`; `apps/*` still matches the app folder, which
  has no package.json, harmlessly), then `npm install` to relink and refresh the lockfile;
- everything in touchpoints.md, then the sweep and the path-existence check;
- `apps/<name>/CLAUDE.md` (layout, rules, testing; model `apps/study/CLAUDE.md`) and a line in the
  root `CLAUDE.md` saying where each app lives.

Split the fixes so each commit reads alone: build (workspaces, relative paths, Biome), run and ship
(Dockerfile, compose, CI, hooks), docs and agent notes (bump the plugin version).

## 4. Verify against the baseline

Everything in SKILL.md §5, plus: op catalog JSON identical; `drizzle/` checksums identical (files
renamed, not changed); test counts equal (nothing silently skipped); web build file lists match;
Docker images build and the container starts (`/healthz`); the dev stack boots following the docs
as written. Any difference is either explained in the PR or fixed.

Booting a second stack beside a running one (another agent's, or the user's): a worktree has no
`.env` (`--env-file-if-exists` finds nothing), so export the main checkout's `.env` in the shell
and override `DATABASE_URL` (your own database), `PORT`, `PUBLIC_URL` (your Vite origin) and
`DEV_LOGIN=1`; start Vite with `API_URL=http://localhost:<port> npx vite --port <port>` in the
web folder. Clear `S3_BUCKET` and `S3_ENDPOINT` for that stack: its worker's media sweep deletes
objects its own database doesn't know, and the dev bucket is shared. Then compare MCP
`tools/list` over HTTP (a PAT from `tokens.createPat`) with the baseline's `mcpTools()`.
