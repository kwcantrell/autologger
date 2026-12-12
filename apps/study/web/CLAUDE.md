# apps/study/web — working notes for agents

`@nrvo/study-web`: Vite + React SPA on `@nrvo/ui` with Study's adapter. Same theme and primitives
as AutoLogger, so `apps/autologger/web/DESIGN.md` holds here too. Read the root `CLAUDE.md` and
`apps/study/CLAUDE.md` first.

Read [docs/developers/recipes/web-feature.md](../../../docs/developers/recipes/web-feature.md)
when you build or change a screen, dialog, flow or UI text.

## Data

- `src/api.ts` holds Study's typed `rpc`, the `qk` key factory and the hooks. A write
  (`useWrite`) invalidates only the entities it names. Ops come from `@nrvo/study-server/contract`.
- **No sockets.** Study has no live push: a screen shows progress by polling with a
  `refetchInterval` that runs only while something is busy (`screens/recordings.tsx`,
  `screens/documents.tsx`, `screens/exports.tsx`), and badge queries use a 60 s `staleTime`
  (`BADGE` in `api.ts`). Don't add a socket; poll while a job is active and stop after.
- Never import `apps/autologger/web`, `apps/autologger/server` or `@autologger/contract` (Biome
  enforces it). Code both apps need moves into `packages/ui`
  (`packages/ui/recipes/expose-view.md`).
- Links into shared views go through Study's adapter (`src/adapter.ts`; `SpaceLayout` in
  `src/App.tsx` nests a `UiProvider` with the space's URLs from `spaceUi`). Screens are in
  `src/screens/`.
- An op you need doesn't exist: add it server-side first (`apps/study/CLAUDE.md`). No bespoke
  routes.

## Verify

```sh
npm run typecheck -w @nrvo/study-web
npm test -w @nrvo/study-web
npm run build -w @nrvo/study-web
node_modules/.bin/biome check <changed files>
```

A change that adds an op also runs `npm test -w @nrvo/study-server`. Browser check: the
`nrvo-dev:qa` agent against the worktree's Study stack (`nrvo-dev:stack`), never the user's :5183.
Report what changed, the checks run and the screenshots.
