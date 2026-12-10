# Move an app into apps/<name>/

For an app whose code is spread over top-level folders (AutoLogger: `apps/server`, `apps/web`,
`apps/companion`, `apps/importer`, `packages/contract`). The goal is the layout in SKILL.md with
**no behaviour change**: same ops, same MCP tools and descriptions, same migrations, same UI. Do it
on its own branch, in the commits below, so a reviewer can read each one alone.

## 0. Baseline (before touching anything)

Save to a scratch folder, to diff against at the end:

- the op catalog: a short script under the app's server that imports its `ops/index.ts` and prints
  `listOps()` as JSON (name, surfaces, kind, description, input JSON schema) — or MCP `tools/list`
  from a running dev server (`autologger-dev:mcp-check`);
- `npm test` results per workspace, `npm run typecheck`, `npx biome check .`;
- `sha256sum` of every file under the app's `drizzle/` folders;
- `npm run build` output file list of each web app.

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
it needs a design change — then file an issue with `autologger-dev:file-issue` and list it in the
PR). Put the table in the PR description. Ask the user before creating a **new** package.

## 2. Extract platform code (one commit per package touched)

Move the generic code into the package, behind the package's public `exports`; the app imports it
back. Keep names, op names, descriptions and wire shapes byte-identical. Follow the package's
skill (`autologger-dev:kernel`, `knowledge-module`, `ui-package`…). Add or move the tests with the
code (package tests use a fake host). Don't switch the other apps over in the same commit unless
it's a one-line import change with identical behaviour; otherwise file an issue for it.

After each commit: typecheck, Biome, the package's tests, the app's tests, op catalog diff = empty.

## 3. Move (one commit: renames only)

`git mv` each folder into `apps/<name>/` (`server`, `web`, `contract`, clients). Keep package
names (`@autologger/server`…) so imports don't change. Commit the pure renames first (Git then
shows them as 100% renames), then fix paths in the next commit:

- relative paths inside the moved files (touchpoints.md, "Relative paths"): a folder one level
  deeper adds one `../` to every path that leaves the app;
- `package.json` workspaces, then `npm install` to relink and refresh the lockfile;
- everything in touchpoints.md, then the sweep.

## 4. Verify against the baseline

Everything in SKILL.md §5, plus: op catalog JSON identical; `drizzle/` checksums identical (files
renamed, not changed); test counts equal (nothing silently skipped); web build file lists match;
Docker images build and the container starts (`/healthz`); the dev stack boots following the docs
as written. Any difference is either explained in the PR or fixed.
