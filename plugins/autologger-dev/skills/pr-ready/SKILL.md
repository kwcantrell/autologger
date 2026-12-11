---
name: pr-ready
description: Check an AutoLogger change before its pull request — runs typecheck, lint and tests for what changed, has the diff reviewed against the architecture rules, makes sure follow-ups are filed, and drafts the PR description with a ready / not-ready verdict. Use when a contributor says they are done, asks "is this ready", "can I open a PR", or wants a PR description. Not for planning or building the change (use autologger-dev:contribute) or filing issues on their own (use autologger-dev:file-issue).
---

# Ready for a pull request?

Work from the repo root of the contributor's checkout, on their branch.

## 1. What changed

`git status`, `git diff main...HEAD --stat` and the uncommitted changes. On `main`? Stop and help
them move the work to a branch (`autologger-dev:contribute`, step 2).

## 2. Checks

Run these; when one fails, quote the failure verbatim:

```bash
npm run typecheck
npm run lint            # the repo is lint-clean; keep it that way
npm test                # all workspaces; server and module tests need the dev Postgres and autologger_test
```

`npx biome check --write <files>` fixes formatting and import order. Suppress a rule only for a
deliberate pattern, with a `biome-ignore` comment that says why. Don't fix unrelated files here.

Then by area:

| Changed                                         | Also run                                                                                                             |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `apps/autologger/web`, `packages/ui`, `docs/`   | `npm run build -w @autologger/web` (bad docs front matter fails it); the `browser-smoke` agent against the dev stack |
| `packages/ui`                                   | also `npm run build -w @autologger/study-web` (Study shares the package)                                             |
| `apps/study/*`                                  | `npm run build -w @autologger/study-web`                                                                             |
| `apps/autologger/companion`                     | `npm run build -w companion-module-autologger`                                                                       |
| `apps/stt`, `packages/transcripts/src/contract` | in `apps/stt`: `uv run ruff check src tests scripts` and `uv run pytest -q` (the `stt` skill)                        |
| `plugins/**`, `.claude-plugin/**`               | `claude plugin validate --strict .` and each changed plugin (`autologger-dev:change-plugins`)                        |

## 3. Review

Hand the diff to the `architecture-reviewer` agent; tell it the base branch and that the checks
above already ran. Without the agent, check the diff against `CLAUDE.md` yourself: one op per
capability, authorization first, change log for content writes, realtime publish, contract
types, agent-quality descriptions, kernel and module boundaries, erasable TypeScript, no
hand-edited migrations, a focused test.

Also look for: staged secrets or `.env` files; unrelated changes mixed in; a schema change
without its generated migration; a user-, agent- or developer-visible change without its `docs/`
page.

## 4. Follow-ups

File every deferred item, simplification, unfixed review finding and out-of-scope bug with
`autologger-dev:file-issue` (all to `kwcantrell/autologger`, plugin items too). The plugin's hook
blocks `gh pr create` / `gh pr edit` when a Follow-ups item has no issue reference.

## 5. PR description

Draft it from the diff:

```markdown
## What

<one or two sentences: what is different for users / agents / developers>

## Why

<the problem or request>

## How

<key decisions; ops added or changed (name, surfaces); schema changes>

## Verification

- [ ] typecheck - [ ] lint - [ ] tests - [ ] docs - [ ] build / browser check
      <what you checked by hand, with steps>

## Follow-ups

- #<issue> <short title> (or "None")
```

End with a verdict: **ready**, or the list of what to fix first (failed checks, review findings
not yet fixed or filed, untracked follow-ups).
