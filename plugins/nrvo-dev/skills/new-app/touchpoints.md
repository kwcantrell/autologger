# Touchpoints: where the repo names an app

<!-- check-refs: allow apps/server apps/web apps/companion apps/importer packages/contract -->

Every place outside `apps/<name>/` that has to know about an app. For a new app, add it next to
the existing apps' entries; for a move, rewrite the old paths. Then sweep with `git grep` (below)
— this list is a start, not a proof. Add whatever the sweep finds to this file.

## Build and workspace

- `package.json` `workspaces`: `"apps/<name>/*"` (an app's folders are workspaces; Study's are
  `apps/study/*`). Root scripts (`dev:server`, `db:migrate`…) name workspaces by package name.
- `package-lock.json`: regenerate with `npm install` at the root; never edit by hand.
- Relative paths inside moved files: `tsconfig.json` `extends`, `--env-file-if-exists=` in
  package scripts, `drizzle.config.ts` schema paths, `new URL('../..', import.meta.url)` in
  migrate/env/tests, Vite's `docs/` loader, `vi.mock('../../…')` in tests. `git grep -n "\.\./\.\./"`
  inside the app finds them.
- `biome.json`: the app's `overrides` block (`includes: ["apps/<name>/**"]`, `noRestrictedImports`
  forbidding other apps' packages and paths), and every package's block that forbids importing apps
  (the path group `**/apps/**` and package names such as `@autologger/server`,
  `@autologger/web`, `@autologger/contract`, `@nrvo/study-server`).
- `tsconfig.base.json` / project references, if any name app paths.
- Packages that read an app's files: `packages/documents/test/db.ts` and
  `packages/knowledge/test/db.ts` apply AutoLogger's migrations (`apps/autologger/server/drizzle`)
  through a relative `new URL('../../../apps/…')`. Lint does not catch these (not an import).

## Run and ship

- Dev: `compose.<name>.yaml` at the root (own project name, ports, volumes) or the app's
  services in `compose.dev.yaml` (`working_dir`, bind mounts, build targets).
- Deploy: `apps/<name>/compose.yaml` (run from the repo root with `-f apps/<name>/compose.yaml`,
  so its build context is `../..`) and `apps/<name>/Dockerfile`, like AutoLogger's.
- `Dockerfile`: `COPY <app>/package.json` lines in the deps stage (every workspace!), the web build
  stage, `WEB_DIST`, `WORKDIR`, files the server reads at runtime (e.g. the import helper). Also
  check every **package** the server imports is copied (the AutoLogger image lacked
  `packages/host` until the move); build the `runtime` target and start it (`/healthz`).
- Running dev containers keep the old paths: the compose dev `worker` mounts the checkout with
  `working_dir` set, so after the merge it must be recreated
  (`docker compose -f compose.dev.yaml --profile worker up -d`). Say so in the PR.
- `.github/workflows/*.yml`: build/test steps (by workspace name), path filters, and the
  `plugins.yml` hook tests that create fake `apps/…/drizzle` trees.
- `.gitignore`: the app's local data folders (`apps/<name>/server/data/`).
- `.env.example` / `.env.<name>`: documented variables; the server's `env.ts` defaults.

## Agents and docs

- Root `README.md` (apps table), `ARCHITECTURE.md` (layout), `CLAUDE.md` (app list, if it
  names apps). The app's own `README.md`, `ARCHITECTURE.md` and `docs/` stay in `apps/<name>/`.
- `docs/developers/*.md` (platform docs; AutoLogger's `/docs` site publishes files with front
  matter from both `apps/autologger/docs/` and `docs/`),
  `docs/developers/platform-modules.md` (module map), user guides that name paths
  (`apps/autologger/docs/ui-inventory.md` is history of the old repo: leave its paths alone).
- Every `packages/*/CLAUDE.md` that names the app's files as the host implementation.
  They also quote test paths from the app's folder (`vi.mock('../../../../../packages/…')` from
  `apps/<name>/server/src/test`): one folder deeper is one more `../`. The `docs-auditor` agent finds
  the rest.
- Plugins: `plugins/*/skills/**` and `plugins/*/agents/*` that name app paths;
  `plugins/nrvo-dev/scripts/guard-edits.mjs` (protects every `drizzle/` output folder, and
  **finds the repo root by an app's schema file** — `apps/autologger/server/src/db/schema.ts`, or
  the pre-move path: move it and the guard silently stops guarding) and the `plugins.yml` test
  trees, `.mcp.json` `--cwd` paths, `.claude-plugin/marketplace.json` descriptions;
  bump the plugin version (`nrvo-dev:change-plugins`).
- `.claude/settings.json` permission rules that name paths.
- Links to the repo tree in the web app (`links.ts`, landing page) and in docs (`/tree/main/apps/…`):
  they point at GitHub's `main`, so they are broken until the move merges.
- Code comments in packages and `apps/stt` that name the app's files as the example host.
- Markdown tables: Biome formats `.md`, so a longer path in a table fails `biome check` until
  `npx biome format --write <files>` realigns it.

## The sweep

```bash
# a move: nothing may still name the old paths (except git history and CHANGELOG-like docs)
git grep -n -E "apps/(server|web|companion|importer)\b|packages/contract\b" -- . ':!package-lock.json'
# a new app: everywhere a sibling app is named is a candidate place for the new one
git grep -n -i "apps/study\|study-server\|study-web" -- . ':!apps/study' ':!package-lock.json'
```

Replace the paths in the first command with the ones you moved. Each hit is either fixed or
explained in the PR (historical notes may keep old paths if they say "was"). Leave out this
skill's own files and eval prompts (they describe the move) when you rewrite hits with `sed`.

Then check that every rewritten path exists: old comments may name files that moved to a module
long ago (AutoLogger's pointed at `apps/server/src/media/youtube.ts`, now
`packages/media/src/youtube.ts`), and a blind rewrite keeps them wrong.

```bash
git grep -h -o -E "apps/<name>/[A-Za-z0-9_./-]*[A-Za-z0-9_]" -- . ':!package-lock.json' > /tmp/paths
sort -u /tmp/paths | while read p; do [ -e "$p" ] || echo "missing: $p"; done
```

Check relative Markdown links too: a README or CLAUDE.md one folder deeper needs one more `../`
(the AutoLogger move broke `importer/README.md`'s link to the docs):

```bash
python3 -c "import os,re,subprocess as s
for f in s.check_output(['git','ls-files','*.md']).decode().split():
  for m in re.finditer(r'\]\(((?:\.\.?/)[^)#\s]*)', open(f,errors='ignore').read()):
    p=os.path.normpath(os.path.join(os.path.dirname(f),m.group(1)))
    os.path.exists(p) or print('broken', f, m.group(1))"
```

Last, read every rewritten line in prose (`git diff -U0 -- '*.md'`), not only the paths: a
sentence about the old layout can turn into nonsense (the AutoLogger move turned "rename
`apps/server` + `apps/web`?" into a question about renaming `apps/autologger/server`). Rewrite
such sentences to record the decision.
