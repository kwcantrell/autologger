---
name: contribute
description: The Nrvo workflow from idea to pull request — scope, branch, pick the guide for the area of code, test, review, commit, open the PR. Use when someone wants to fix a bug, add a feature or make any change to this repo (AutoLogger, Study, the kernel or a module) and asks how to go about it, or "what's the process". Not for the first tour of the codebase (use nrvo-dev:start-here) or the final pre-PR check (use nrvo-dev:pr-ready).
argument-hint: "<what you want to change>"
---

# Contribute a change

## 1. Scope it

- One concern per change. If the request mixes a feature with a refactor, split it.
- Check it fits the root `ARCHITECTURE.md` (platform rules) and the app's own (AutoLogger:
  `apps/autologger/ARCHITECTURE.md`, "Decisions", "Deliberately removed"). A proposal that brings
  back a removed thing — in-app LLM calls, bespoke REST routes, RLS policies, sandboxed dashboard
  code — needs a design discussion on an issue first, not a PR.
- Write one or two sentences on what will be different for a user, agent or developer. That
  becomes the PR's "What".

## 2. Branch

Never work on `main`. From an up-to-date `main`:
`git switch -c <feat|fix|docs|chore|refactor>/<short-name>`.

## 3. Build it with the guide for that area

All in the `nrvo-dev` plugin:

| Change                                                  | Guide                                                    |
| ------------------------------------------------------- | -------------------------------------------------------- |
| New capability, endpoint, MCP tool, Companion action    | `add-op` skill                                           |
| Table, column, index (any module)                       | `schema-change` skill                                    |
| Kernel: registry, change log, scopes, jobs, bus         | `kernel` skill                                           |
| Wiki, citations, gates, knowledge graph                 | `knowledge-module` skill                                 |
| Transcript runs, edits, review kinds                    | `transcripts-module` skill                               |
| Recordings, YouTube import, compilations                | `media-module` skill                                     |
| Study's documents, feeds, extractors                    | `documents-module` skill                                 |
| Speech-to-text service, eval, the stt contract          | `stt` skill (`stt-eval-runner` agent for benchmark runs) |
| Shared web UI in `packages/ui`                          | `ui-package` skill                                       |
| AutoLogger screens in `apps/autologger/web`, docs pages | `web-feature` skill                                      |
| Hardware control                                        | `companion-module` skill                                 |
| A new app on the platform, or an app's folder layout    | `new-app` skill                                          |
| Out-of-date or wrong CLAUDE.md, skills, agents or docs  | `docs-auditor` agent                                     |
| These Claude Code plugins                               | `change-plugins` skill                                   |
| Running AutoLogger or Study locally, seeding            | `stack` skill                                            |
| Checking an MCP tool as an agent sees it                | `architecture-reviewer` agent (diffs the tool list)      |
| Designing or restyling a screen                         | `ui-designer` agent (with the `impeccable` skill)        |
| React structure, re-renders, simplification             | `react-expert` agent                                     |

Every change keeps the rules in the root `CLAUDE.md` and the app's (`apps/<name>/CLAUDE.md`):
authorization inside the op, `ctx.record` for content writes, contract types for every input and
output, op descriptions an agent can act on, module and kernel boundaries, no edits to generated
migrations or `.env` files (a hook blocks those). A module has its own `CLAUDE.md`: read it before
changing that module.

## 4. Test it

- Server behaviour: a focused test in the app's server tests (AutoLogger:
  `apps/autologger/server/src/test`; module ops: where the module's `CLAUDE.md` says, usually
  `apps/autologger/server/src/test`; documents: `packages/documents/test`) —
  happy path, a permission failure, undo when it writes content. Real Postgres; keep it lean.
- UI: check it in the browser against the dev stack, with a second tab for live updates and a
  390 px wide window (`browser-smoke` agent for the main flows).
- MCP-exposed ops: `architecture-reviewer` diffs the tool list and reads each description as an agent will.
- Docs: a change users, agents or operators would notice updates its page in the same PR: the
  app's `apps/<name>/docs/` (AutoLogger: `guide/`, `agents/`, `developers/`) or the platform's
  `docs/developers/`.

## 5. Review it

Run `nrvo-dev:pr-ready`. It runs the checks, sends the diff to the
`architecture-reviewer` agent and drafts the PR description. Fix what it finds before asking a
human.

**Track what you don't do.** Anything left out, simplified, or found outside your scope (a bug in
another op, a skill that misled you, a dev stack problem) becomes its own issue via
`nrvo-dev:file-issue`. The PR's Follow-ups section lists only issue links; a hook refuses
`gh pr create` / `gh pr edit` bodies with untracked follow-ups.

## 6. Commit

Match the history:

```
<Area>: <what changed, imperative, under ~70 chars>

<why, and what a reviewer should know: trade-offs, follow-ups>
```

Areas in use: `Core`, `Host`, `Web`, `Media`, `MCP`, `Companion`, `Study`, `stt`, `Plugins`,
`Lint`, `Dev`, `Deploy`, `Docs`. Keep an AI assistant's `Co-Authored-By:` trailer if one helped.

## 7. Open the PR

Push the branch and open a PR against `main` with the description from `pr-ready`
(`gh pr create --draft` while still in progress). Never push to `main` or force-push a shared
branch. Report the branch and the PR link.
