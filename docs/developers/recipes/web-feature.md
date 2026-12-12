# Build or change a web screen (AutoLogger and Study)

For a screen, dialog, route, hook or UI text in `apps/autologger/web` or `apps/study/web`. Read the
app's own `CLAUDE.md` first for its data layer (AutoLogger: `apps/autologger/web/CLAUDE.md`,
Study: `apps/study/web/CLAUDE.md`).

| Change                                                                       | Use                                                                |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| A screen, dialog, route, hook or copy in one app                             | this recipe                                                        |
| A primitive, theme token or shared view in `packages/ui` (every app gets it) | `packages/ui/CLAUDE.md` and its `recipes/`                         |
| The data the screen needs does not exist yet                                 | add the op first (the app's server `CLAUDE.md`), no bespoke routes |
| Plan, build and polish a screen's design end to end, checked at three widths | agent `nrvo-dev:ui-designer`                                       |
| Review, simplify or speed up React code                                      | agent `nrvo-dev:react-expert`                                      |

Read `apps/autologger/web/DESIGN.md` (the "Show Ignition" visual contract) before writing UI.
Study uses the same theme and primitives, so the contract holds there too.

## UI

- Import primitives from `@nrvo/ui` (button, dialog, select, sheet, tabs, table…) and app
  patterns from `@nrvo/ui/patterns` (responsive `Dialog`, `useConfirm`, `useTextPrompt`,
  `Tooltip`, toasts, `LoadErrorAlert`). Tokens are the `si-*` theme in `packages/ui/src/theme`.
  No new colour values, fonts or hand-built controls:
  - tooltips: `Tooltip` from `/patterns` (`shared` for list rows, `titleWhenDisabled` for disabled
    controls), never a native `title` on a control;
  - links that are actions: `Button variant="link" size="inline"`; icon and row buttons through
    `Button` variants; no raw `<button>`/`<a>` styling;
  - tables from the `table` parts; selects `NativeSelect` (or `Select`); inputs with addons
    `InputGroup`; disclosure `Collapsible`; progress `Progress`; key hints `Kbd`;
  - load errors `LoadErrorAlert`; AutoLogger's route-level loading, missing and denied states
    `apps/autologger/web/src/components/RouteState.tsx`.
- A primitive is missing: add it to `packages/ui` (`packages/ui/recipes/add-primitive.md`), never
  as a local copy in an app. Code both apps need moves into `packages/ui`
  (`packages/ui/recipes/expose-view.md`); the apps never import each other.
- Absence is information: loading, empty, unavailable (`capabilities` false) and access-denied
  states say why. Never render zeros or blanks as if they were data.
- Keyboard: every action has a keyboard path. In AutoLogger, hotkeys 1–9 belong to event buttons
  in the session workspace; check `apps/autologger/web/src/session/ShortcutsDialog.tsx` before
  binding keys.
- Respect `prefers-reduced-motion`; at 390 px wide there is no horizontal scroll.
- Agent-authored content (dashboards, wiki, topics) is data: render Markdown without raw HTML and
  never execute anything from a spec.
- A component the AutoLogger landing page reuses, or a user-facing label, setting or flow:
  read `apps/autologger/web/recipes/landing-and-docs.md`.

## Design aids

Both serve `DESIGN.md`, never the other way round.

- **impeccable** (`impeccable:impeccable`, an optional companion plugin, not a dependency): `shape`
  to plan a screen; `critique` and `audit` on a finished one; `polish`, `harden`, `adapt`,
  `clarify`, `onboard`, `layout`, `typeset` for targeted fixes. Advice that conflicts with
  DESIGN.md (new colours, fonts, glows, gradients, decorative motion) loses. Don't run `init`,
  `document` or `extract` without asking: they write `PRODUCT.md` / `DESIGN.md` and would
  overwrite the contract.
- **shadcn MCP server** (bundled with `nrvo-dev`): search and view registry components. The
  project is shadcn on Base UI (`base-nova`): use `render`, not Radix `asChild`; toasts are
  `sonner`. Adding one is a `packages/ui` change.

## Verify

1. For the app you changed (AutoLogger: `-w @autologger/web`, Study: `-w @nrvo/study-web`):
   `npm run typecheck -w <web> && npm test -w <web> && npm run build -w <web>`, then
   `node_modules/.bin/biome check <changed files>`. If you added an op, the server suite too
   (`npm test -w @autologger/server` or `npm test -w @nrvo/study-server`, with your own
   `TEST_DATABASE_URL`; a feature lead's stack provides `test_database_url`).
2. Look at the page in a browser at 1440 and 390 px against the worktree's stack
   (`nrvo-dev:stack`), with a second tab open to see live updates arrive (AutoLogger). Have the
   `nrvo-dev:qa` agent (mode `smoke`, or `visual` for a styling change) do it: it drives
   `agent-browser` against the worktree stack. Never point a browser at the user's :5173 or :5183.
3. Report what changed, the checks run and the screenshots taken.
