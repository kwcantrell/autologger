---
name: add-primitive
description: Add or update a UI primitive in the shared design system (packages/ui) — a new shadcn-style component on Base UI (popover, slider, switch, accordion…) or a change to an existing one (button variants, dialog sizing). Use when a variant app needs a building block the primitives don't have, or when a primitive's look or API changes for every app.
---

# Adding a primitive (packages/ui)

Primitives live in `src/primitives/<name>.tsx`, one file per component family, in the shadcn
"base-nova" style on `@base-ui/react`. `packages/ui/components.json` lets the shadcn CLI or its
MCP server add one (run it in `packages/ui`; it writes to `src/primitives`), or copy a
neighbour by hand. Either way, step 3 applies: the CLI writes `@/` imports, which must become
relative.

1. **Start from what exists.** Look for a near neighbour in `src/primitives` (e.g. `select.tsx`,
   `toggle.tsx`) and copy its structure: a `data-slot` attribute on every part, `cn()` for
   classes, `cva` for variants, Base UI parts re-exported as named components.
2. **Style with the theme tokens** (`si-*` colours, `rounded-ctl`, the type scale in
   `src/theme/tailwind.css`). No literal colours. Focus states use the existing
   `focus-visible:` pattern from `button.tsx`. If Base UI exposes state attributes
   (`data-open`, `data-checked`…), the variants in `src/theme/shadcn-tailwind.css` already map
   them.
3. **Imports are relative** (`../lib/utils`), never `@/` or `@autologger/ui` from inside the
   package. Add any new library to `packages/ui/package.json` `dependencies`.
4. **Export it** from `src/index.ts` (`export * from './primitives/<name>';`). Check that no name
   collides with another primitive's export (TypeScript fails on duplicate `export *` names).
5. **Test** in `src/primitives/primitives.test.tsx` with `renderToStaticMarkup` when it has logic
   (variants, slots); skip pure styling.
6. **Check AutoLogger.** `npm run typecheck -w @autologger/ui`, `npm test -w @autologger/ui`,
   `npm run build -w @autologger/web`, `node_modules/.bin/biome check packages/ui`. If you changed
   an existing primitive, screenshot the screens that use it before and after (the
   agent-browser skill) — every variant gets the change.
