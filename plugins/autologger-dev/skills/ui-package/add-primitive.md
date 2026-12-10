# Add or change a primitive (packages/ui)

Primitives live in `src/primitives/<name>.tsx`, one file per component family, in the shadcn
`base-nova` style on `@base-ui/react`. `packages/ui/components.json` lets the shadcn CLI add one:
run the add command (from the shadcn MCP server's `get_add_command_for_items`, or
`npx shadcn add <item>`) **in `packages/ui`**; it writes to `src/primitives`. Or copy a neighbour
by hand. Either way, step 3 applies: the CLI writes `@/` imports, which must become relative.
Never overwrite an existing primitive with the registry version.

1. **Start from what exists.** Find a near neighbour in `src/primitives` (`select.tsx`,
   `toggle.tsx`) and copy its structure: a `data-slot` attribute on every part, `cn()` for
   classes, `cva` for variants, Base UI parts re-exported as named components. Base UI takes
   `render`, not Radix `asChild`.
2. **Style with the theme tokens** (`si-*` colours, `rounded-ctl`, the type scale in
   `src/theme/tailwind.css`). No literal colours. Focus states use the `focus-visible:` pattern
   from `button.tsx`. Base UI state attributes (`data-open`, `data-checked`…) are already mapped
   to variants in `src/theme/shadcn-tailwind.css`.
3. **Imports are relative** (`../lib/utils`), never `@/` or `@autologger/ui` from inside the
   package. Add any new library to `packages/ui/package.json` `dependencies`.
4. **Export it** from `src/index.ts` (`export * from './primitives/<name>';`). Check no name
   collides with another primitive's export (TypeScript fails on duplicate `export *` names).
5. **Test** in `src/primitives/primitives.test.tsx` with `renderToStaticMarkup` when it has logic
   (variants, slots); skip pure styling.
6. **Check both apps.** Run the checks in `SKILL.md`. If you changed an existing primitive,
   screenshot the screens that use it before and after (`grep -rn "<Name"` in `apps/autologger/web/src` and
   `apps/study/web/src`): every variant gets the change.
