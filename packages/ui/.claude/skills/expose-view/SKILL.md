---
name: expose-view
description: Move a screen component from apps/web into packages/ui so another variant app (apps/study) can reuse it — a wiki, transcript, feed or other view — or add a UiProvider adapter member a shared view needs (a new link or URL a variant must supply). Use when a variant needs a view AutoLogger already has, or a shared view needs to link somewhere variant-specific.
---

# Exposing a view to variants (packages/ui)

Only presentational views move: props in, markup out. Screens that fetch, save or know
AutoLogger's domain (sessions workspace, compilations, Make video) stay in the app and render the
shared view.

1. **Cut the data dependencies first, in apps/web.** List the view's imports. Anything from
   `@/api/*` (queries, rpc), `@/app/*` (active show/team), `wouter` or another route becomes:
   - a **prop** for data (pages, resolvers, `sessionTitle`/`docTitle`, callbacks): the app keeps
     the hook and passes the result (see `useSessionTitles` in
     `apps/web/src/routes/wiki/WikiPageView.tsx`, feeding both the page and the editor);
   - a **`UiAdapter` member** (`src/provider.tsx`) only for links, URLs and labels, with a
     default that reproduces AutoLogger's current output; add the member to AutoLogger's full
     adapter (`apps/web/src/app/uiAdapter.ts`) too, so its markup doesn't change.
2. **Move the file** to the right folder (`src/wiki`, `src/transcript`, `src/feed`, or a new
   folder with its own `index.ts` and a `package.json` `exports` entry). Make its imports
   relative; contract types come from `@autologger/contract` or a module's `/contract`.
3. **Export it** from the folder's `index.ts` and rewrite apps/web's imports to
   `@autologger/ui/<folder>`. Delete the old file; never keep two copies. Run
   `node_modules/.bin/biome check --write apps/web/src packages/ui` to merge imports.
4. **Variant-only behaviour** turns on through the adapter (document citations render only when
   `docCitationHref` exists). AutoLogger's output must stay identical.
5. **Verify.** Typecheck both workspaces; run `npm test -w @autologger/web` and
   `-w @autologger/ui`; build the web app and compare `dist/assets` (CSS hash, per-chunk sizes)
   with main; screenshot the screens that render the view on main and on your branch (a scratch
   copy of the dev database, `DEV_LOGIN=1`, the agent-browser skill) and pixel-diff them.
6. Record the move in docs/developers/study-variant.md ("UI as built").
