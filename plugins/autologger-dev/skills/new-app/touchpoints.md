# Touchpoints: where the repo names an app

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
  (paths like `**/apps/server/**` and package names like `@autologger/server`).
- `tsconfig.base.json` / project references, if any name app paths.

## Run and ship

- `compose.<name>.yaml` (own project name, ports, volumes) or the app's services in
  `compose.dev.yaml` (`working_dir`, bind mounts, build targets).
- `Dockerfile`: `COPY <app>/package.json` lines in the deps stage (every workspace!), the web build
  stage, `WEB_DIST`, `WORKDIR`, files the server reads at runtime (e.g. the import helper).
- `.github/workflows/*.yml`: build/test steps (by workspace name), path filters, and the
  `plugins.yml` hook tests that create fake `apps/…/drizzle` trees.
- `.gitignore`: the app's local data folders (`apps/<name>/server/data/`).
- `.env.example` / `.env.<name>`: documented variables; the server's `env.ts` defaults.

## Agents and docs

- Root `CLAUDE.md`, `ARCHITECTURE.md` (layout table), `README.md`.
- `docs/developers/*.md` (the docs site at `/docs` publishes files with front matter),
  `docs/developers/platform-modules.md` (module map), `docs/ui-inventory.md`, user guides that name
  paths.
- Every `packages/*/CLAUDE.md` that names the app's files as the host implementation.
- Plugins: `plugins/*/skills/**` and `plugins/*/agents/*` that name app paths;
  `plugins/autologger-dev/hooks/` (`guard-edits.mjs` protects every `drizzle/` output folder;
  check its patterns), `.mcp.json` `--cwd` paths, `.claude-plugin/marketplace.json` descriptions;
  bump the plugin version (`autologger-dev:change-plugins`).
- `.claude/settings.json` permission rules that name paths.
- Links to the repo tree in the web app (`links.ts`, landing page) and in docs (`/tree/main/apps/…`).

## The sweep

```bash
# a move: nothing may still name the old paths (except git history and CHANGELOG-like docs)
git grep -n -E "apps/(server|web|companion|importer)\b|packages/contract\b" -- . ':!package-lock.json'
# a new app: everywhere a sibling app is named is a candidate place for the new one
git grep -n -i "apps/study\|study-server\|study-web" -- . ':!apps/study' ':!package-lock.json'
```

Replace the paths in the first command with the ones you moved. Each hit is either fixed or
explained in the PR (historical notes may keep old paths if they say "was").
