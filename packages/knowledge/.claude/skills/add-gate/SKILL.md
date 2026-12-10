---
name: add-gate
description: Add or change an export gate for skill and agent pages in the AutoLogger knowledge module's Study extensions — an app-side check (traceability, versions, privilege, copyright, cost, or a new one) or an agent-side gate recorded with wiki.recordGate (evals, trigger, security, validation, or a new one). Use when what must be true before knowledge.export ships a skill changes.
---

# Adding or changing an export gate

Read `packages/knowledge/CLAUDE.md` ("Variant extensions") and the Study doc's "Export gate" and
"Knowledge additions as built" first. Gates only exist with `extensions.skillKinds` on, so
AutoLogger is unaffected — keep it that way.

## An app-side check (computed from the page)

1. `src/contract/study.ts` `skillIssues`: add the check, returning `{ gate, message }` with a
   message an agent can act on (what to write where). Keep it pure; anything needing the
   database (claims, approvals, documents) belongs in `src/study.ts` `skillReport`.
2. Add the gate name to `SkillIssue['gate']`.
3. Tests: a passing and a failing case in `src/contract/study.test.ts` (pure) and, if it reads
   the database, in `src/study.ops.test.ts`.
4. `studyLintNote()` in `src/study.ts` documents the gates for agents (wiki.lint's description
   when on): add a clause.

## An agent-side gate (recorded by an agent run)

1. `src/contract/ops.ts` `GATES` (the `wiki.recordGate` input enum and `Gate`) and the `gate`
   enum of `wikiGateResults` in `src/schema.ts` (TypeScript only: the column is text, no
   migration).
2. `wiki.recordGate`'s description (`src/ops/study.ts`): what the gate means and how an agent
   runs it.
3. Currency is shared (`isCurrent`: the page's current revision, newer than every cited claim);
   change it only if the new gate goes stale on something else, and test that.
4. The research-wiki plugin skill that runs gates (marketplace repo) records the new one.

## Always

- `npm test -w @autologger/knowledge` against your own `TEST_DATABASE_URL`, then
  `apps/server/src/test/knowledgeStudyOff.test.ts`.
- Export blocks on any issue of a shipping page; a check that is advice rather than a blocker
  does not belong here (put it in wiki.lint's study part instead).
