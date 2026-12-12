# apps/autologger/web — working notes for agents

`@autologger/web`: Vite + React 19 SPA on `@nrvo/ui` with AutoLogger's adapter
(`src/app/uiAdapter.ts`), plus the landing page and the `/docs` site. Read the root `CLAUDE.md`
and `DESIGN.md` here (the "Show Ignition" visual contract; it wins every argument).

Read [docs/developers/recipes/web-feature.md](../../../docs/developers/recipes/web-feature.md)
when you build or change a screen, dialog, flow or UI text. Read
[recipes/landing-and-docs.md](recipes/landing-and-docs.md) when you change a component the
landing page reuses, a landing mock, or anything a user-facing docs page describes.

## Data

- Every call goes through `rpc('<op>', input)` (`src/api/rpc.ts`), typed from the contract. Add
  TanStack Query hooks and keys (`qk`) in `src/api/queries.ts`; never call `fetch` directly.
- Live data: the session socket (`src/api/live.ts`) hands each push to `applySessionMessage`
  (`src/api/session/cache.ts`), the one writer of session data into the cache. Which cache keys an
  entity lives in is `SESSION_ENTITIES` in `src/api/session/entities.ts`: a new session entity
  needs an entry there. The show socket (`src/api/liveShow.ts`) maps `invalidate` messages for
  jobs, compilations, changes, devices and sessions to query keys: a new show-level entity needs a
  case there.
- Never keep a client-side clock: timecode comes from server transport state
  (`src/lib/timecode.ts`). The clock is an external store (`useTransportClockStore`): subscribe in
  the small leaf that shows it, never high in the tree. Reading it in a page component re-renders
  the session every frame.
- An op you need doesn't exist: add it server-side first (`apps/autologger/CLAUDE.md`). No bespoke
  routes.
- The transport tint is driven by the `data-transport` attribute on the shell
  (`src/app/AppShell.tsx`: stopped / rolling / recording / playback). Don't restyle the top bar,
  rail or transport per page.
- App state lives in `src/app/uiState.ts`; `packages/ui` holds only store helpers.

## Verify

```sh
npm run typecheck -w @autologger/web
npm test -w @autologger/web
npm run build -w @autologger/web
node_modules/.bin/biome check <changed files>
```

A change that adds an op also runs `npm test -w @autologger/server`. Browser check: the
`nrvo-dev:qa` agent against the worktree's stack (`nrvo-dev:stack`), never the user's :5173.
Report what changed, the checks run and the screenshots.
