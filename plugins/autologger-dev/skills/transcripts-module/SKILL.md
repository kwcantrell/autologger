---
name: transcripts-module
description: Change the transcripts module (packages/transcripts) — transcript.* ops, edit kinds and transcript.review worklists, re-anchoring, speakers, runs and the read model, and AutoLogger's half of the TranscriptRun / stt API contract (Zod, JSON Schema, storing and reading runs, the stt client and job). Use when a task touches how transcripts are stored, corrected, reviewed or re-transcribed. Not for apps/stt Python code or its models (use `autologger-dev:stt`), new tables in general (use `autologger-dev:schema-change`), or fixing a transcript through MCP (use `autologger:transcript-cleanup`).
argument-hint: "<what to change in the transcripts module>"
---

# Transcripts module

Read `packages/transcripts/CLAUDE.md` first (vocabulary, layout, the lock / migrate / resolve /
publish rule for every read and write) and, for anything about runs or edits,
`docs/developers/transcripts-v2.md` (the model).

## Pick the recipe

| Task                                                                                        | Read                                                                                                                                                  |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| A new kind of correction for `transcript.edit`, or a new worklist for `transcript.review`   | [transcript-review-kind.md](transcript-review-kind.md)                                                                                                |
| A field of the TranscriptRun format, or the stt API (profiles, jobs, error codes, statuses) | [transcript-run-contract.md](transcript-run-contract.md); the apps/stt half is `autologger-dev:stt` ([contract-change.md](../stt/contract-change.md)) |

## Anything else in the module

1. **An op**: `transcript.*` definitions live in `src/transcriptOps.ts` (unregistered, so a
   variant can wrap them: Study's `recordings.*`), registered under their own names by
   `src/ops/transcript.ts`. Follow `autologger-dev:add-op` for the op's shape; MCP tool names are
   public, never rename one.
2. **Data outside the eight tables**: add a host function to `src/host.ts`, implement it in
   `apps/autologger/server/src/transcripts.ts` and Study's `studyTranscriptsHost`
   (`apps/study/server/src/recordings.ts`), and add it to the fake host in `src/host.test.ts`.
3. **Columns or tables**: `autologger-dev:schema-change` (generate in both `apps/autologger/server` and
   `apps/study/server`).
4. **Pure word logic** (`src/core.ts`: apply, re-anchor, diffs, turns): unit-test in
   `src/core.test.ts`, including repeated phrases and timing drift.

## Verify (every change)

1. `npm test -w @autologger/transcripts` (no database).
2. The ops tests in `apps/autologger/server/src/test` that cover the change (`transcriptV2`,
   `transcriptV2Undo`, `transcriptRules`, `transcriptImport`, `retranscribe`, `sttIntegration`, …)
   on your own `TEST_DATABASE_URL`, and `npm test -w @autologger/study-server` (Study uses the
   module for its recordings).
3. If an op's description changed, read it as an agent will (`autologger-dev:mcp-check`), and
   update `plugins/autologger` skills that rely on it (`transcript-cleanup`).
4. Report: what changed, tests run, and any contract change paired with apps/stt.
