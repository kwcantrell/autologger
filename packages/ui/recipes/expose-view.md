# Expose a view to variants (packages/ui)

Move a screen component from `apps/autologger/web` into `packages/ui` so Study (`apps/study/web`) can reuse
it, or add a `UiAdapter` member a shared view needs (a link or URL each variant supplies).

Only presentational views move: props in, markup out. Screens that fetch, save or know
AutoLogger's domain (the session workspace, compilations, Make video, the wiki route and its
dialogs) stay in the app and render the shared view.

1. **Cut the data dependencies first, in apps/autologger/web.** List the view's imports. Anything from
   `@/api/*` (queries, rpc), `@/app/*` (active show or team), `wouter` or another route becomes:
   - a **prop** for data (pages, resolvers, `sessionTitle`, `docTitle`, callbacks): the app keeps
     the hook and passes the result (see `useSessionTitles` in
     `apps/autologger/web/src/routes/wiki/wikiShared.ts`, used by `WikiPageView.tsx` for both the page and
     the editor);
   - a **`UiAdapter` member** (`src/provider.tsx`) only for links, URLs and labels, with a
     default that reproduces AutoLogger's current output. Add it to AutoLogger's adapter
     (`autologgerUi` in `apps/autologger/web/src/app/uiAdapter.ts`) so its markup doesn't change, and to
     Study's (`studyUi` in `apps/study/web/src/adapter.ts`, plus `spaceUi` there, nested by
     `SpaceLayout` in `apps/study/web/src/App.tsx`, when the URL depends on the space).
2. **Move the file** to the right folder (`src/wiki`, `src/transcript`, `src/feed`, or a new
   folder with its own `index.ts` and an `exports` entry in `packages/ui/package.json`). Make its
   imports relative; contract types come from a module's `/contract` subpath, never
   `@autologger/contract`.
3. **Export it** from the folder's `index.ts` and rewrite apps/autologger/web's imports to
   `@nrvo/ui/<folder>`. Delete the old file; never keep two copies. Run
   `node_modules/.bin/biome check --write apps/autologger/web/src packages/ui` to merge imports.
4. **Variant-only behaviour** turns on through the adapter (document citations render only when
   `docCitationHref` exists). AutoLogger's output must stay identical.
5. **Record the move** in `apps/study/docs/study-variant.md` ("UI as built").

## Verify

```sh
npm run typecheck -w @nrvo/ui
npm test -w @nrvo/ui
npm test -w @autologger/web && npm test -w @nrvo/study-web
npm run build -w @autologger/web
npm run build -w @nrvo/study-web
node_modules/.bin/biome check packages/ui apps/autologger/web/src apps/study/web/src
```

Compare `apps/autologger/web/dist/assets` (CSS hash, per-chunk sizes) with `main`'s build. For the
pixel check, have the `nrvo-dev:qa` agent (mode `visual`) screenshot the screens that render the
view on the worktree's stack (`nrvo-dev:stack`), on `main` and on your branch, and diff them;
check Study's screens that render it too.

Report the view or adapter member, the apps that use it, the checks run and the diff results.
