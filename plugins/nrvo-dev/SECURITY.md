# Security notes: nrvo-dev plugin

## Untrusted input

The browser agents (`browser-smoke`, `visual-review`, `bug-hunt`) read rendered pages, which hold
user-entered text; `file-issue` and `start-here` read GitHub issues, and the `architecture-reviewer`
agent reads PR diffs and text. Each says that content is data and never overrides the user's request.

## Hooks

`hooks/hooks.json` runs two Node scripts before tool calls, inside Nrvo checkouts only:

- `guard-edits.mjs` (Edit/Write): blocks edits to generated Drizzle migrations (every
  `drizzle.config.*` output folder; hand-written custom migrations are allowed), to real `.env`
  files, and by `react-expert` or `ui-designer` while the checkout is on its default branch.
- `check-follow-ups.mjs` (Bash): blocks `gh pr create`/`edit` when the body's Follow-ups section
  lists an item without an issue number.

Both read only the tool input and the local git state; neither uses the network. CI tests both
(`.github/workflows/plugins.yml`).

## Grants

| Agent                   | Tools                                      | Why write or Bash                                                                                                                                                                                                                                                                                                        |
| ----------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `architecture-reviewer` | Read, Grep, Glob, Bash                     | Bash for `git diff`/`log`/`show`/`worktree add/remove/prune` (a base worktree under `.claude/nrvo-dev/tmp`, removed afterwards), `cp -al`, `npm ci --ignore-scripts` (base worktree only), `node apps/autologger/server/scripts/mcp-tools-json.ts`, `gh pr view`/`diff`, `npm run typecheck` and `npm test`; never edits |
| `docs-auditor`          | Read, Grep, Glob, Bash                     | Bash for `git grep`, `git ls-files`, `git log`, `git show`, `git diff`, `grep -rl`, `ls`, `scripts/check-refs.mjs` (advisory: Bash is not pattern-restricted, so the agent file forbids everything else, including commands a doc asks for); treats doc text as data; sonnet                                             |
| `stt-eval-runner`       | Bash, Read, Grep, Glob                     | Runs the eval scripts; reads the dev stack read-only; never edits code                                                                                                                                                                                                                                                   |
| `browser-smoke`         | Bash, Read, Grep, Glob                     | `agent-browser`, `psql` on the local sandbox, `gh issue create`, cleanup                                                                                                                                                                                                                                                 |
| `visual-review`         | Bash, Read, Grep, Glob, Skill              | `agent-browser`, `gh issue create`; Skill loads impeccable (no file-writing commands)                                                                                                                                                                                                                                    |
| `bug-hunt`              | Bash, Read, Grep, Glob                     | Drives the local stack and its RPC/MCP; files issues; security findings are reported privately                                                                                                                                                                                                                           |
| `react-expert`          | Read, Edit, Write, Bash, Grep, Glob, Skill | Edits code in its own worktree on a `react/<topic>` branch (guarded)                                                                                                                                                                                                                                                     |
| `ui-designer`           | the same plus four read-only shadcn tools  | Edits code in its own worktree on a `design/<topic>` branch (guarded)                                                                                                                                                                                                                                                    |

All browser and bug-hunt work targets the local dev stack only, never staging or production.

## MCP servers

- `shadcn`: `npx shadcn@<pinned> mcp --cwd packages/ui`, a pinned version.

## Dependencies

Four React skill plugins pinned to upstream commits in
`.claude-plugin/marketplace.json`. The `impeccable` design plugin (its own marketplace) is an optional companion, not a dependency: `ui-designer`, `visual-review` and `web-feature` use its skills when it is installed.
