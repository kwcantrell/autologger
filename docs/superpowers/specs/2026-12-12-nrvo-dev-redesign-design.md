# nrvo-dev redesign: parallel feature agents in worktrees

Date: 2026-12-12. Status: design, awaiting approval.

This is project 1 of 3 from the plugin and platform review. Project 2 is platform consolidation:
a shared knowledge-base core under a rebranded Study and a new Student app. Project 3 is Study's
skill pages as procedures. Each of those gets its own design.

## Why

The `nrvo-dev` plugin, for contributors to this repo, grew one piece at a time and doesn't
deliver:

- **The skills don't fire.**
  - In the last full trigger eval (v2.0.0, 2026-12-10), 0 of 50 should-trigger cases loaded
    their skill.
  - Across every local Claude Code session, 12 of the 20 skills were never loaded, and the rest
    were loaded 2–7 times each.
  - Each skill restates the `CLAUDE.md` of the folder it covers. Claude reads that file anyway as
    soon as it opens code there, so the skill adds nothing.
- **The useful agents need to be asked for.**
  - `architecture-reviewer` (55 runs) and `docs-auditor` (40 runs) are the plugin's most-used
    pieces.
  - The user has to tell the orchestrator to run them every time.
- **There's no safe place for parallel agents to run code.**
  - The user's orchestrator splits work into independent features and runs several agents at once.
  - `react-expert` and `ui-designer` already edit in worktrees. But every running check (the
    browser agents, MCP checks, seeds) goes against the single dev stack on :5173/:8790. That
    stack runs the main checkout's code and the user's own data.
  - So an agent can't try its change without stepping on the user and on other agents.
- **The guidance is AutoLogger-only.** The area guides were written before Study existed, so
  their verify steps and recipes leave Study out. The module skills are the worst case.

## Goals

1. The user's orchestrator can start several **feature leads** at once. Each works in its own
   worktree, against its own running stack, on known test data, without touching the user's dev
   stack or data.
2. Each feature has its **plan reviewed** before code is written, and gets an **architecture and
   docs review at the end**, without the user asking.
3. Guidance reaches agents **through the files they already read** (`CLAUDE.md` plus recipe
   files). The plugin keeps only workflows, agents, hooks and settings.
4. Every recipe's verify steps cover **both apps**.

## Non-goals

- Platform code consolidation and the Study / Student split (project 2).
- Study skill-page format and export (project 3).
- The user-facing `autologger` and `study` plugins. Project 2 reworks them. This project only
  fixes the two confirmed bugs that live in nrvo-dev's own files (see Clean-up).
- CI changes beyond keeping `plugins.yml` green.

## Anti-goals

The work has failed, even if every piece runs, if any of these is true:

- An agent's stack, data or cleanup can change the user's dev database, ports, bucket or running
  processes.
- Reviews run but nothing acts on them, or they loop without end.
- Setting up a worktree stack is slow or flaky enough that agents skip it.
- Guidance is still written in two places: a `CLAUDE.md` and a skill.

## Decisions (made with the user)

| Topic               | Decision                                                                                                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Orchestration       | **Nested agents** in one Claude session: orchestrator (level 0) → feature lead (level 1) → task, review and QA agents (level 2). Subagents can start subagents up to `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` levels (default 3).                                                      |
| Isolation           | One worktree, one branch and one stack per feature. A feature's task agents share its worktree.                                                                                                                                                                                      |
| Test data           | Fixed fixture data with a list of known answers agents can check against. Not a copy of the dev database.                                                                                                                                                                            |
| Where it's built    | Once, into `${CLAUDE_PLUGIN_DATA}`. Copied into each worktree's database.                                                                                                                                                                                                            |
| Settings            | `.claude/nrvo-dev.local.md` files (YAML frontmatter, the plugin-settings pattern): one in the main checkout, one per worktree.                                                                                                                                                       |
| Architecture review | Two points: on the **plan** before code is written, and on the **full diff at the end** together with the docs check.                                                                                                                                                                |
| End-review policy   | Clear rule breaks and docs made untrue must be fixed, with at most 2 fix rounds. Judgment calls are reported, not fixed. A finding the agent disagrees with is reported as **disputed** with its reasoning. The final report has three sections: fixed / needs your call / disputed. |
| Skills              | 20 skills become 4 (`task`, `stack`, `start-here`, `file-issue`). Area guidance moves into `CLAUDE.md` plus `recipes/`.                                                                                                                                                              |
| Pushing             | Once its end review passes, a feature lead pushes its branch and opens a **draft** PR without asking. This is a standing yes for feature leads only. Nothing is ever merged or marked ready by an agent.                                                                             |

## Approaches considered

- **A. The orchestrator runs every task agent itself.** This was rejected: one context holds every
  feature's plans, results and reviews, and fills up after a few features.
- **B. One Claude session per feature, in tmux, coordinated through local.md files.** This was
  rejected once nested agents turned out to be possible. It means more moving parts: starting
  sessions, spotting stuck ones, and keeping track of spend.
- **C. A scripted workflow with fixed phases.** This was rejected as too rigid: features don't
  split into tasks the same way twice.
- **D. Nested agents (chosen).** Each feature lead gets its own context and can split its feature
  into tasks. Everything stays in one session, so permission prompts surface in one place.
  - The cost: the user can't step into one feature's session to steer it. A feature lead's report
    is the way to see what it did.

## Design

### 1. Worktree stacks

**What a worktree stack is.** It's built **per app**, because the two apps run separate dev
compose projects: AutoLogger uses Postgres :54329 and SeaweedFS :9000; Study uses Postgres :54339
and SeaweedFS :9010. Each app has its own `kernel` schema and migrations.

- **Its own, for each app it runs:** a database in _that app's_ Postgres container, a bucket in
  _that app's_ SeaweedFS, and the app's server, worker and web, on ports from a range.
- **Shared, read-only from its point of view:** the two compose projects' containers, stt (:8090)
  and Ollama.
- **Never touched:** the user's databases (`autologger`, `study`), their bucket, and ports
  5173 / 18081 / 5183 / 8790.

**Commands.** These are scripts in the plugin, run by the `stack` skill and by feature leads.

- `stack up [autologger|study|all]`, from inside a worktree:
  1. Allocates a port block. It takes the first free block from the range in the main settings and
     records it in the worktree's local.md.
  2. Creates the database from the fixture template (`createdb -T`) and runs the branch's
     migrations forward.
  3. Creates the bucket and copies the fixture files into it.
  4. Writes an env file for the worktree, gitignored, that the app processes read.
  5. Starts the processes in the background and records their PIDs.
  6. Waits for health checks.
  - Which apps start: what was asked for, otherwise both.
- `stack down`: stops the processes, then drops the database and bucket. It refuses to drop
  anything whose name doesn't carry the worktree prefix.
- `stack status`: shows every worktree stack and the main stack, and flags orphans (a stack whose
  worktree is gone, or whose PIDs are dead).
- `stack prune`: tears down the orphans.

**The app processes need small changes.** The Vite dev server ports and proxy targets must come
from the environment. Today they are fixed (5173, 5183) or read from `.env` at the repo root. The
fallbacks stay the current values, so the user's stack is unchanged.

### 2. Fixture data

**What's in it** (fixture version 1):

- **AutoLogger:** one team ("Fixture Team") and its owner, one show with categories and transcript
  rules, and three sessions.
  - Each session has stored audio and a stored transcript (no stt needed), events, topics, a
    dashboard and show-wiki pages with citations.
  - One session is long enough (about 1 hour of transcript) to surface paging bugs.
- **Study:** one space with an allowlist, about 5 approved documents (stored snapshots, no
  fetching), one transcribed recording, and wiki pages with claims, a theme and a skill page.
- **Known answers,** in `fixture/answers.json`: facts an agent can check, such as counts per
  session, a quoted line at a known timecode, the claims on a page, a citation's document, and the
  sign-in emails.
- **No network:** no live web, YouTube, stt or embeddings while loading.
  - Embeddings are stored with the data, or left off and listed as such in the answers.

**Where its source lives.** In the repo, under `plugins/nrvo-dev/fixture/`: the seed script, the
answers and the small media files. Fixture changes are reviewed like code.

**How it's built.** Each app gets its own fixture: its own template, key and answers section.

1. `stack fixture build [app]` (run automatically by `stack up` when needed) works in a dedicated
   build worktree at `origin/main`, never in the user's checkout, which may be dirty or on another
   branch. It starts from an empty database at main's migrations.
2. It loads the fixture **in-process through `executeOp`**, as `apps/study/server/src/seed.ts`
   already does, so the data stays valid as the schema changes.
   - Where no op exists for a fixture need, the seed script writes the rows directly, as a test
     helper. Examples: storing a document snapshot without fetching it, and approvals, which are
     reserved for people.
   - It adds **no fixture-only ops**, because the MCP catalog is a public API.
3. It writes these into `${CLAUDE_PLUGIN_DATA}/fixture/<app>/<key>/`: a `pg_dump`, the bucket files
   and that app's part of `answers.json`.
4. The key is the hash of the fixture source plus that app's migration set.
5. The dump is then restored once into a template database, `nrvo_fixture_<key>`, in that app's
   container.

A worktree branch that adds migrations gets the template copy migrated forward by `stack up`.

### 3. Settings

**Main checkout:** `<repo>/.claude/nrvo-dev.local.md`. It's created with defaults the first time
`stack` runs. Its frontmatter:

```yaml
apps:
  autologger: { postgres: autologger-postgres-1, s3: http://localhost:9000 }
  study: { postgres: study-postgres-1, s3: http://localhost:9010 }
shared: { stt: http://localhost:8090, embed: http://localhost:11434/v1 }
port_range: 20000-20999 # blocks of 10 per worktree
max_parallel_features: 3 # each full stack is about 6 Node processes
review: { plan: true, end: true, max_fix_rounds: 2 }
```

**Each worktree:** `<worktree>/.claude/nrvo-dev.local.md`. It's written by `stack up` and by the
feature lead:

```yaml
feature: <short name>
branch: <branch>
apps: [autologger, study] # the apps this stack runs
db: wt_<name> # the same name in each app's container
bucket: wt-<name> # the same name in each app's SeaweedFS
ports: { autologger_api: 20000, autologger_web: 20001, study_api: 20002, study_web: 20003 }
pids: { ... }
fixture_key: <key>
plan_reviewed: <sha or null>
end_reviewed: <sha or null>
status: planning | building | reviewing | done | blocked
```
The body holds the feature brief from the orchestrator.

Hooks and scripts read this file to find their own stack. The `qa` agent and the MCP check read
their target URL from it, never from a hard-coded :5173. Both files are gitignored.

### 4. Agents and the feature workflow

**The `task` skill** is run by the orchestrator. It:

1. Splits the request into independent features.
2. Starts one `feature-lead` agent per feature, at most `max_parallel_features` at a time. Each
   agent's prompt carries the feature brief.
3. Lets each agent's `isolation: worktree` create its worktree. On start, the lead:
   - renames its branch to `feat/<feature>`;
   - writes its worktree's local.md from the brief, with `<name>` taken from the worktree folder
     (`agent-<id>`), so database and bucket names are unique;
   - `stack prune` treats as ours exactly the worktrees under `.claude/worktrees/agent-*`.
4. Collects their reports.
5. Prints one summary: the features, the PR links, and each lead's fixed / needs your call /
   disputed sections.

**The `feature-lead` agent** (new) has `isolation: worktree` and `Agent` among its tools. It:

1. Runs `stack up`.
2. Writes a plan into its local.md and has `architecture-reviewer` review it (plan mode). It
   revises the plan once for any must-fix finding.
3. Splits the plan into tasks. It runs them through task subagents in its worktree: in sequence by
   default, and in parallel only when they touch separate files.
4. Runs the tests for both apps and the packages it touched, and runs `qa` when the web UI changed.
5. Runs the end review: `architecture-reviewer` on the full diff, and `docs-auditor` on the docs
   the diff affects. It fixes the must-fix findings, re-reviewing only the fixes, for at most 2
   rounds. It records `end_reviewed`.
6. Pushes its branch, opens a **draft** PR, runs `stack down`, and returns its report with the PR
   link.

**The `SubagentStop` hook** (plugin `hooks.json`) applies when the stopping agent is
`nrvo-dev:feature-lead`. It blocks the stop when the branch has commits after `end_reviewed`,
with a message telling the lead to run the end review. A second stop after 2 blocks is let
through, and `status` is set to `blocked`, so the hook can't loop.

**Agents kept and changed:**

- `architecture-reviewer` gains a plan mode. Its findings are tagged `must-fix` (a CLAUDE.md rule
  break, a rule from a module's CLAUDE.md, or docs made untrue) or `judgment`. It absorbs
  `mcp-check`: when op descriptions change, it diffs the MCP tool list (`mcp-tools-json.ts`).
- `docs-auditor` absorbs `audit-docs`, and takes a diff as well as a set of files.
- `qa` is new. It merges `browser-smoke`, `visual-review` and `bug-hunt` into modes `smoke`,
  `visual` and `break`. It targets the worktree stack from local.md and signs in with the fixture
  owner.
- `react-expert`, `ui-designer` and `stt-eval-runner` stay. The first two run as task agents under
  a feature lead, or standalone.

Agent permissions: feature leads and task agents get allow rules scoped to their worktree, so the
orchestrator's session isn't flooded with prompts. The exact rules are left to the builder (see
below).

### 5. Guidance moves next to the code

| Skill now                                                                        | Goes to                                                                           |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| kernel                                                                           | `packages/kernel/CLAUDE.md` plus `packages/kernel/recipes/*.md`                   |
| knowledge-module, documents-module, media-module, transcripts-module, ui-package | each package's `CLAUDE.md` plus `recipes/`                                        |
| stt (contract and eval)                                                          | `apps/stt/CLAUDE.md` plus `recipes/`, and the `stt-eval-runner` agent             |
| companion-module                                                                 | `apps/autologger/companion/CLAUDE.md` (new)                                       |
| add-op, schema-change                                                            | `docs/developers/recipes/` (they span packages), linked from the root `CLAUDE.md` |
| web-feature                                                                      | each web app's `CLAUDE.md` plus a shared recipe                                   |
| change-plugins                                                                   | `plugins/CLAUDE.md` (new)                                                         |
| new-app                                                                          | `docs/developers/new-app.md`; `move.md` is deleted                                |
| contribute, pr-ready                                                             | the `task` skill and the `feature-lead` agent                                     |
| dev-stack                                                                        | the `stack` skill                                                                 |
| audit-docs, mcp-check                                                            | the agents above                                                                  |
| start-here, file-issue                                                           | kept as skills                                                                    |

Rules for the moved content:

- Each recipe keeps its steps.
- Each recipe's verify section lists the tests for **every app the change reaches**, so Study is
  never left out.
- `CLAUDE.md` files link their recipes with "read when…".
- Nothing is copied: a fact lives in one file.

Evals are pruned to match: trigger cases for the 4 remaining skills; behaviour cases for the
`SubagentStop` hook, `stack up`/`down` safety and the end-review report shape.

### 6. Clean-up carried from the review

- `skills/stt/eval.md`: remove the private team id, session ids and `/home/<user>/...` paths, and
  move the accurate-model warning above the command. (This content moves to `apps/stt` anyway.)
- `pr-ready`'s collapsed PR checklist: fixed when its content moves into `task`.
- Study plugin: remove "subagents cannot start agents". In this project, only the wording changes.
  Project 2 decides whether the skill-builder runs its own gates.
- Stale worktrees: `stack prune` lists `.claude/worktrees/agent-*` worktrees with no live stack
  and no unmerged commits. It removes them only after confirmation.

## Constraints

- Server code runs on Node type stripping: erasable TypeScript, and relative imports end in `.ts`.
  Plugin scripts stay plain `.mjs` with no dependencies beyond Node and the `docker` / `psql` CLIs.
- `claude plugin validate --strict` and `.github/workflows/plugins.yml` stay green.
- Hooks must be fast (under 10 s) and must never block the user's own main session, only
  `feature-lead` stops.
- The GPU services (stt, Ollama) can't be duplicated. A feature that needs a real transcription
  queues it on the shared stt. That should be rare, since fixtures carry transcripts.
- Never load stt's accurate (Nemotron) model on this machine.

## Left to the builder

- The fixture seed's exact content, beyond the shape in §2.
- The port-block size and how to detect a port that's in use.
- How process PIDs are tracked and health-checked.
- The exact permission allow rules for feature leads.
- The script layout inside `plugins/nrvo-dev/scripts/`.
- Recipe file names.
- The order of PRs. Suggested: (1) stack plus fixture plus settings, (2) agents plus hook plus
  `task`, (3) guidance move plus skill removal plus eval pruning.
