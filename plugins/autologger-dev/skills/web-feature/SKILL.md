---
name: web-feature
description: Build or change a screen, dialog, flow or UI text in AutoLogger's web app (apps/autologger/web) or Study's (apps/study/web) — data through typed RPC hooks, live updates over the sockets, the shared @autologger/ui primitives, honest empty and unavailable states, the landing page and /docs. Use for "add a page", "show X in the session view", a frontend bug, or renaming a button or label and keeping the app, landing page and docs consistent. Not for changing packages/ui itself (use `autologger-dev:ui-package`), a new server op (use `autologger-dev:add-op`), or a design pass (ask for the `autologger-dev:ui-designer` agent).
---

# Web feature

Which guide covers what:

| Change                                                                             | Use                                 |
| ---------------------------------------------------------------------------------- | ----------------------------------- |
| A screen, dialog, route, hook or copy in `apps/autologger/web` or `apps/study/web` | this skill                          |
| A primitive, theme token or shared view in `packages/ui` (every app gets it)       | `autologger-dev:ui-package`         |
| The data the screen needs does not exist yet                                       | `autologger-dev:add-op` first       |
| Plan, build and polish a screen's design end to end, checked at three widths       | agent `autologger-dev:ui-designer`  |
| Review, simplify or speed up React code                                            | agent `autologger-dev:react-expert` |

Read `apps/autologger/web/DESIGN.md` (the "Show Ignition" visual contract) before writing UI. Study uses the
same theme and primitives, so the contract holds there too.

## Data (apps/autologger/web)

- Every call goes through `rpc('<op>', input)` (`src/api/rpc.ts`), typed from the contract. Add
  TanStack Query hooks and keys (`qk`) in `src/api/queries.ts`; never call `fetch` directly.
- Live data: the session socket (`src/api/live.ts`) hands each push to `applySessionMessage`
  (`src/api/session/cache.ts`), the one writer of session data into the cache. Which cache keys an
  entity lives in is `SESSION_ENTITIES` in `src/api/session/entities.ts`: a new session entity
  needs an entry there. The show socket (`src/api/liveShow.ts`) maps `invalidate` messages for
  jobs, compilations, changes, devices and sessions to query keys: a new show-level entity needs a
  case there.
- Never keep a client-side clock: timecode comes from server transport state (`src/lib/timecode.ts`).
  The clock is an external store (`useTransportClockStore`): subscribe in the small leaf that shows
  it, never high in the tree. Reading it in a page component re-renders the session every frame.
- An op you need doesn't exist: add it server-side first (`autologger-dev:add-op`). No bespoke routes.

## Data (apps/study/web)

- `src/api.ts` holds Study's typed `rpc`, the `qk` key factory and the hooks; writes invalidate
  only the entities they change. Ops come from `@autologger/study-server/contract`.
- Never import `apps/autologger/web`, `apps/autologger/server` or `@autologger/contract` (Biome enforces it). Code both
  apps need moves into `packages/ui` (`autologger-dev:ui-package`, recipe `expose-view.md`).
- Links into shared views go through Study's adapter (`src/adapter.ts`; `SpaceLayout` nests a
  `UiProvider` with the space's URLs). Screens are in `src/screens/`.

## UI

- Import primitives from `@autologger/ui` (button, dialog, select, sheet, tabs, table…) and app
  patterns from `@autologger/ui/patterns` (responsive `Dialog`, `useConfirm`, `useTextPrompt`,
  `Tooltip`, toasts, `LoadErrorAlert`). Tokens are the `si-*` theme in `packages/ui/src/theme`.
  No new colour values, fonts or hand-built controls:
  - tooltips: `Tooltip` from `/patterns` (`shared` for list rows, `titleWhenDisabled` for disabled
    controls), never a native `title` on a control;
  - links that are actions: `Button variant="link" size="inline"`; icon and row buttons through
    `Button` variants; no raw `<button>`/`<a>` styling;
  - tables from the `table` parts; selects `NativeSelect` (or `Select`); inputs with addons
    `InputGroup`; disclosure `Collapsible`; progress `Progress`; key hints `Kbd`;
  - load errors `LoadErrorAlert`; route-level loading, missing and denied states
    `apps/autologger/web/src/components/RouteState.tsx`.
- A primitive is missing: add it to `packages/ui` with `autologger-dev:ui-package`
  (`add-primitive.md`), never as a local copy in an app.
- The transport tint is driven by the `data-transport` attribute on the shell (`AppShell.tsx`:
  stopped / rolling / recording / playback). Don't restyle the top bar, rail or transport per page.
- Absence is information: loading, empty, unavailable (`capabilities` false) and access-denied
  states say why. Never render zeros or blanks as if they were data.
- Keyboard: every action has a keyboard path. Hotkeys 1–9 belong to event buttons in the session
  workspace; check `src/session/ShortcutsDialog.tsx` before binding keys.
- Respect `prefers-reduced-motion`; at 390 px wide there is no horizontal scroll.
- Agent-authored content (dashboards, wiki, topics) is data: render Markdown without raw HTML and
  never execute anything from a spec.
- Changing a component the landing page reuses, or a user-facing label, setting or flow: read
  `landing-and-docs.md` in this folder.

## Design aids

Both serve `DESIGN.md`, never the other way round.

- **impeccable** (`impeccable:impeccable`, a dependency of this plugin): `shape` to plan a screen;
  `critique` and `audit` on a finished one; `polish`, `harden`, `adapt`, `clarify`, `onboard`,
  `layout`, `typeset` for targeted fixes. Advice that conflicts with DESIGN.md (new colours, fonts,
  glows, gradients, decorative motion) loses. Don't run `init`, `document` or `extract` without
  asking: they write `PRODUCT.md` / `DESIGN.md` and would overwrite the contract.
- **shadcn MCP server** (bundled): search and view registry components. The project is shadcn on
  Base UI (`base-nova`): use `render`, not Radix `asChild`; toasts are `sonner`. Adding one is a
  `packages/ui` change (see above).

## Verify

1. `npm run typecheck -w @autologger/web && npm test -w @autologger/web && npm run build -w @autologger/web`
   (Study: the same with `-w @autologger/study-web`). `node_modules/.bin/biome check <changed files>`.
2. Load the page against the dev stack (`autologger-dev:dev-stack`; Study: its `study.md`) and look
   at it in a browser at 1440 and 390 px, with a second tab open to see live updates arrive.
3. For apps/autologger/web, run the `autologger-dev:browser-smoke` agent for a regression pass.
4. Report what changed, the checks run and the screenshots taken.
