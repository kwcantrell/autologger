# Add or change an export gate (Study)

Gates decide what must be true before `knowledge.export` ships a skill or agent page. They exist
only with `extensions.skillKinds` on, so AutoLogger is unaffected: keep it that way. Read the
Study doc (`docs/developers/study-variant.md`, "Export gate" and "Knowledge additions as built")
first. Paths are in `packages/knowledge`.

Export blocks on any issue of a shipping page. A check that is advice rather than a blocker does
not belong here: put it in `wiki.lint`'s `study` part instead.

## An app-side check (computed from the page)

1. `src/contract/study.ts` `skillIssues`: add the check, returning `{ gate, message }` with a
   message an agent can act on (what to write where). Keep it pure; anything that needs the
   database (claims, approvals, documents) belongs in `src/study.ts` `skillReport`.
2. Add the gate name to `SkillIssue['gate']`.
3. Tests: a passing and a failing case in `src/contract/study.test.ts` (pure) and, if it reads
   the database, in `src/study.ops.test.ts`.
4. `studyLintNote()` in `src/study.ts` documents the gates for agents (part of `wiki.lint`'s
   description when Study is on): add a clause.

## An agent-side gate (recorded by an agent run)

1. `GATES` in `src/contract/ops.ts` (the `wiki.recordGate` input enum and `Gate`) and the `gate`
   enum of `wikiGateResults` in `src/schema.ts` (TypeScript only: the column is text, no
   migration).
2. `wiki.recordGate`'s description (`src/ops/study.ts`): what the gate means and how an agent
   runs it.
3. Currency is shared (`isCurrent` in `src/study.ts`: the page's current revision, newer than
   every cited claim). Change it only if the new gate goes stale on something else, and test that.
4. The `study:research-wiki` skill runs the gates (`plugins/study/skills/research-wiki`, skill
   pages in `skills.md`): teach it the new one in the same PR.

## Test

`npm test -w @autologger/knowledge` on your own `TEST_DATABASE_URL`, then
`apps/autologger/server/src/test/knowledgeStudyOff.test.ts`.
