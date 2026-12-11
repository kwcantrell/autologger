---
name: audit-docs
description: Audit AutoLogger's agent and human documentation against the current code — every CLAUDE.md, the plugins' skills, reference files and agents, docs/ (guide, agents, developers), README and ARCHITECTURE — and find what is out of date or wrong (paths, commands, op and tool names, env vars, rules, workflows, counts). Runs a mechanical reference check, then several docs-auditor agents in parallel, verifies their findings, and fixes them in a pull request or files issues. Use for "check the docs are up to date", "audit the CLAUDE.md files and skills", "find stale or incorrect docs", after a large refactor or move, or before a release. Not for reviewing a code diff (use `autologger-dev:pr-ready`) or changing what a plugin does (use `autologger-dev:change-plugins`).
argument-hint: "[all | since <git ref> | <paths…>]"
---

# Audit the docs

Agents follow these files literally; a stale path or a renamed op costs every later session.
This finds what is false now, proves it from the code, and fixes it.

## 1. Pick the scope

- **all** (default): every file `check-refs.mjs` checks by default — CLAUDE.md, README.md,
  ARCHITECTURE.md and SECURITY.md files, `docs/**/*.md`, and `plugins/*/{skills,agents,references}`
  (not evals).
- **since `<ref>`** (after a refactor or for a PR): the docs changed since the ref, plus every doc
  that mentions a path or symbol the code diff touched:
  `git diff --name-only <ref>` for code paths, then `git grep -l -F <path or symbol>` over the doc set.
- **paths**: the files or folders the user named.

Say the scope and file count before starting.

## 2. Mechanical check (seconds, no tokens)

```bash
node ${CLAUDE_PLUGIN_ROOT}/skills/audit-docs/check-refs.mjs [files…]
```

It reports repo paths that don't exist, broken relative links, unknown `<plugin>:<skill>`
references and unknown npm workspaces or scripts. Placeholders, build output, "Was | Now" tables
and history lines are skipped; a doc that cites an old layout on purpose allows it with
`<!-- check-refs: allow <path> … -->`. Keep its output for step 4.

## 3. Fan out the auditors

Split the scope into groups of about 1,500 lines that belong together (one area per group, so an
auditor learns that area once), for example:

| Group                                         | Files                                                           |
| --------------------------------------------- | --------------------------------------------------------------- |
| Root and apps                                 | `CLAUDE.md`, `ARCHITECTURE.md`, `README.md`, `apps/*/CLAUDE.md` |
| Packages                                      | `packages/*/CLAUDE.md`                                          |
| `autologger` plugin                           | `plugins/autologger/**` skills, references, agents              |
| `study` plugin                                | `plugins/study/**`                                              |
| `autologger-dev` skills (two or three groups) | `plugins/autologger-dev/skills/**` by area                      |
| `autologger-dev` agents and hooks docs        | `plugins/autologger-dev/agents/*`, `SECURITY.md`                |
| User guide; agent docs                        | `docs/guide/*`, `docs/agents/*`, `docs/index.md`                |
| Developer docs (two groups)                   | `docs/developers/*`                                             |

Start one `autologger-dev:docs-auditor` agent per group, **at most 6 at a time**, all of a batch in
one message. Brief each with: the repo root, its file list, the step-2 lines for those files, and
"report in your agent file's format". Expect about 60–100k tokens per group; a full audit is
10–14 groups. For one or two files, audit them yourself following the agent file instead.

## 4. Verify, merge, rank

Auditors can be wrong. For every **wrong** and **stale** finding, re-run its evidence command (or
read the cited line) yourself before you accept it; drop what doesn't hold and note how many you
dropped. Merge duplicates across groups (the same stale op name in five files is one finding
with five locations). Rank: wrong rules and commands first, then stale names and paths, then
incomplete, then unverifiable.

## 5. Report and fix

Report a table: file:line · kind · claim · evidence · fix, plus the step-2 findings, and the
counts (files, claims checked, findings by kind, dropped in verification). Then, with the user's
OK:

- **Doc fixes** go in one branch and pull request (`autologger-dev:contribute`). Plugin files follow
  `autologger-dev:change-plugins` (bump the plugin's version, keep SKILL.md descriptions'
  triggers, run `claude plugin validate --strict` and, if a description changed, its trigger evals).
  Rerun `check-refs.mjs` on the changed files: it must print nothing.
- **Code that is wrong while the doc is right**, and anything that **needs a decision**, become
  issues (`autologger-dev:file-issue`), linked from the PR.
- Don't "fix" history: a design doc's "as built" or dated decisions stay as written unless they
  claim to describe the present.

Stop when every verified finding is fixed or filed, or when the user ends it.
