---
name: ui-package
description: Change the shared browser package packages/ui (@autologger/ui) that AutoLogger's and Study's web apps both use — add or restyle a primitive (popover, slider, switch, button variant, dialog sizing), change theme tokens, move a view (wiki, transcript, feed) out of apps/autologger/web so Study can reuse it, or add a UiProvider adapter member. Use for "add a shadcn component", "share this view with Study", "the shared Button needs a variant". Not for a screen inside one app (use `autologger-dev:web-feature`) or an end-to-end design pass (ask for the `autologger-dev:ui-designer` agent).
---

# packages/ui

`@autologger/ui` is source-only TSX that every variant web app imports (AutoLogger's `apps/autologger/web`,
Study's `apps/study/web`). A change here ships to both. Read `packages/ui/CLAUDE.md` first: the
exports table, the `UiAdapter` members and the package rules.

## Pick the recipe

| Task                                                                                                  | Read                                                                                                          |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| New primitive, or a change to one's look or API (variants, sizes, slots)                              | `add-primitive.md` in this folder                                                                             |
| Move a view from `apps/autologger/web` into the package, or add an adapter member a shared view needs | `expose-view.md` in this folder                                                                               |
| Theme token or type-scale change                                                                      | `src/theme/tailwind.css` (tokens) and `src/theme/shadcn-tailwind.css` (state variants), then the checks below |

A screen, route or hook that lives in one app is not a package change: use
`autologger-dev:web-feature`.

## Rules that apply to every change

- **No variant code.** Never import `apps/*`, the `@/` alias, a variant's router or RPC client,
  `@autologger/contract` (AutoLogger's aggregate contract) or a module's server entry. Allowed:
  relative files, module `/contract` subpaths (`@autologger/knowledge/contract`,
  `@autologger/transcripts/contract`, …) and the UI libraries in `package.json`. Biome enforces
  this (the `packages/ui/**` override in `biome.json`).
- **Data is props; the adapter holds only links, URLs and labels.** App state stays in the app
  (AutoLogger: `apps/autologger/web/src/app/uiState.ts`).
- **AutoLogger must not change visibly** unless the change is meant for it. Variant-only
  behaviour turns on through the adapter (document citations render only when
  `docCitationHref` exists).
- Imports inside the package are relative and extension-less. `components.json` and the `@/*`
  tsconfig path exist only for the shadcn CLI and MCP: make what they generate relative.
- Tokens only (`si-*` colours, `rounded-ctl`, the type scale), never literal colours.

## Verify

```sh
npm run typecheck -w @autologger/ui
npm test -w @autologger/ui                 # renderToStaticMarkup tests, no DOM
npm run build -w @autologger/web           # the real check that the package works in an app
npm run build -w @autologger/study-web
node_modules/.bin/biome check packages/ui
```

For anything visual, screenshot the AutoLogger screens that use the piece on `main` and on your
branch (dev stack via `autologger-dev:dev-stack`, the agent-browser skill) and compare them; check
the Study screens that use it too. Report what changed, which apps render it, the checks run and
the screenshot paths.
