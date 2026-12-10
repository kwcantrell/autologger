# packages/ui — working notes for agents

`@autologger/ui` is the browser code every variant web app shares (AutoLogger's `apps/web`, later
`apps/study`). It is source-only TypeScript/TSX consumed by Vite; there is no build step.

## What's here

| Export         | Folder                                          | What                                                                                                         |
| -------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `.`            | `src/primitives`, `src/lib`, `src/provider.tsx` | shadcn-style primitives on Base UI, `cn`, `createStore`/`useStore`, `UiProvider`/`useUi`                     |
| `./patterns`   | `src/patterns`                                  | responsive `Dialog`, confirm/prompt hooks, `Tooltip`, toasts, `LoadErrorAlert`, breakpoints, Markdown tables |
| `./feed`       | `src/feed`                                      | the timecoded feed table and server-draft helpers                                                            |
| `./wiki`       | `src/wiki`                                      | `WikiMarkdown`, page header/backlinks, editor, conflict notice, revision diff                                |
| `./transcript` | `src/transcript`                                | `SegmentRow`                                                                                                 |
| `./styles.css` | `src/theme`                                     | the Tailwind v4 theme, tokens and fonts (`src/assets/fonts`)                                                 |

Design system: "Show Ignition" (dark, `si-*` tokens). Read `src/theme/tailwind.css` before adding
colours or type; use the tokens, never literals.

## Rules

- **No variant code.** Never import `apps/*`, the `@/` alias, a variant's router or RPC client, or
  a module's server entry. Allowed: relative files, `@autologger/contract`, module `/contract`
  subpaths, and the UI libraries in package.json. Biome enforces this (`biome.json`, the
  `packages/ui/**` override).
- **Data comes in, links come from the provider.** Views take data as props (pages, resolvers,
  session titles, callbacks). Links and URLs come from `useUi()`: `Link`, `wikiPageHref`,
  `sessionHref`, `sourceCitationHref`, `docCitationHref`, `docTitle`. Add an adapter member (with
  a default that reproduces AutoLogger) rather than hard-coding a route.
- **AutoLogger must not change visibly.** A change here ships to every variant. Defaults must keep
  AutoLogger's markup; variant-only behaviour turns on through the adapter (as document citations
  do). For anything visual, compare screenshots of AutoLogger before and after.
- **Tailwind sees this folder only through the app.** The theme imports utilities with
  `source(none)`; each app's entry CSS adds `@source` for `packages/ui/src`. A class used only
  here still works because of that line.
- Imports inside the package are relative and extension-less (Vite/bundler resolution), like
  apps/web.

## Commands

```sh
npm run typecheck -w @autologger/ui
npm test -w @autologger/ui            # renderToStaticMarkup tests, no DOM
npm run build -w @autologger/web      # the real check that the package works in an app
node_modules/.bin/biome check packages/ui
```

Skills: `.claude/skills/add-primitive`, `.claude/skills/expose-view`.
