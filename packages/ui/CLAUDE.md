# packages/ui — working notes for agents

`@autologger/ui` is the browser code every variant web app shares (AutoLogger's `apps/autologger/web`, Study's
`apps/study/web`). It is source-only TypeScript/TSX consumed by Vite; there is no build step.

## What's here

| Export         | Folder                                                          | What                                                                                                                |
| -------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `.`            | `src/primitives`, `src/lib`, `src/provider.tsx`, `src/root.tsx` | shadcn-style primitives on Base UI, `cn`, `createStore`/`useStore`/`useStoreSelect`, `UiRoot`, `UiProvider`/`useUi` |
| `./patterns`   | `src/patterns`                                                  | responsive `Dialog`, confirm/prompt hooks, `Tooltip`, toasts, `LoadErrorAlert`, breakpoints, Markdown tables        |
| `./feed`       | `src/feed`                                                      | the timecoded feed table and server-draft helpers                                                                   |
| `./wiki`       | `src/wiki`                                                      | `WikiMarkdown`, page header/backlinks, editor, conflict notice, revision diff                                       |
| `./transcript` | `src/transcript`                                                | `SegmentRow`                                                                                                        |
| `./styles.css` | `src/theme`                                                     | the Tailwind v4 theme, tokens and fonts (`src/assets/fonts`)                                                        |

Design system: "Show Ignition" (dark, `si-*` tokens). Read `src/theme/tailwind.css` before adding
colours or type; use the tokens, never literals.

## The adapter (src/provider.tsx)

Each app wraps its tree once in `<UiRoot adapter={…}>` (adapter + tooltip provider + the shared
tooltip and toast hosts). The adapter is the app's **full** `UiAdapter`, defined at **module
scope** (an inline object literal is new every render and defeats the provider's memo):

| Member                    | Purpose                                                                    |
| ------------------------- | -------------------------------------------------------------------------- |
| `Link`                    | the app's router link (renders `<a href>`)                                 |
| `wikiPageHref(pageId)`    | a wiki page's URL (`[[Title]]`, `/wiki/<id>` links, backlinks)             |
| `sessionHref(sessionId)`  | a session's (lecture's) URL (`/sessions/<id>` links, "Open session")       |
| `sourceCitationHref(ref)` | a recording citation's URL (`ref.href`: as written); null: a chip, no link |
| `docCitationHref?(ref)`   | a document citation's URL; leave it out and `@doc:` citations stay text    |
| `kindLabel(kind)`         | a wiki page kind's label (the app owns its kinds)                          |

Only links, URLs and labels belong here. **Data is props**: pages, resolvers, `sessionTitle`,
`docTitle`, callbacks. A nested `UiProvider` overrides members of its parent's adapter. Without
any provider (tests, mocks) the defaults are plain `<a>` links, AutoLogger's URLs and raw kind
names, and development builds warn once.

## Rules

- **No variant code.** Never import `apps/*`, the `@/` alias, a variant's router or RPC client, a
  module's server entry, or `@autologger/contract` (AutoLogger's aggregate contract). Allowed:
  relative files, module `/contract` subpaths (`@autologger/knowledge/contract`,
  `@autologger/transcripts/contract`, …) and the UI libraries in package.json. Biome enforces
  this (`biome.json`, the `packages/ui/**` override).
- **No app state.** Stores here are helpers only; each app defines its own (AutoLogger:
  `apps/autologger/web/src/app/uiState.ts`). A `useStoreSelect` selector must return a stable value.
- **AutoLogger must not change visibly.** A change here ships to every variant. Defaults and
  AutoLogger's adapter must keep its markup; variant-only behaviour turns on through the adapter
  (as document citations do). For anything visual, compare screenshots of AutoLogger before and
  after.
- **Tailwind scans this package from the theme.** `src/theme/tailwind.css` imports utilities with
  `source(none)` and adds `@source "../"` (packages/ui/src); each app's entry CSS adds `@source`
  for its own src.
- Imports inside the package are relative and extension-less (Vite/bundler resolution), like
  apps/autologger/web. `components.json` (and the `@/*` path in tsconfig) exist only for the shadcn CLI and
  MCP: make anything they generate relative before committing.

## Commands

```sh
npm run typecheck -w @autologger/ui
npm test -w @autologger/ui            # renderToStaticMarkup tests, no DOM
npm run build -w @autologger/web      # the real checks that the package works in each app
npm run build -w @autologger/study-web
node_modules/.bin/biome check packages/ui
```

Skills: `autologger-dev:ui-package` (recipes for adding a primitive and exposing a view to variants), from the `autologger-dev` plugin in `plugins/`.
