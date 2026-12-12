# Add an edit kind or a review kind

Paths are in `packages/transcripts` unless named otherwise.

## A review kind (read-only worklist)

1. Contract: add the value to `transcript.review`'s `kind` enum and its output field
   (`TranscriptOpOutputs['transcript.review']`) in `src/contract/ops.ts`.
2. Op: a branch in `transcript.review` (`src/transcriptOps.ts`) over the read model
   (`transcript_turns`, `transcript_edits`, `session_speakers`). Respect `fromSec` / `toSec` and
   `limit`, return `total`. Address results by time refs (`@183.4`), never turn ids.
3. Describe it in the op description for agents: what it lists, units, which tool fixes it.
4. Test in `apps/autologger/server/src/test/transcriptV2.test.ts`.

## An edit kind (a write)

1. Schema: the `transcript_edits.kind` text enum in `src/schema.ts` (today `text`, `speaker`).
   TypeScript only, but run generate as `docs/developers/recipes/schema-change.md` says to confirm.
2. Core (pure, `src/core.ts`): how the edit applies to words (`applyEdit`) and how it re-anchors
   onto a new run (`reanchor`: match `fromText` near its time; `satisfied` when the run already
   says it; `conflict` otherwise, never applied blindly). Unit-test in `src/core.test.ts`,
   including repeated phrases and timing drift.
3. Writing: `EditWriter` (`src/edits.ts`) and the `transcript.edit` item schema
   (`TranscriptEditItem` in `src/contract/ops.ts`).
4. Undo: rows are `transcript_edit` change entries; check `refuseIfEditedSince`
   (`src/changes.ts`) still covers overlap for the new kind.
5. The op keeps the module's write rule (`ensureMigrated`, `lockTranscript`,
   `resolveTranscript`, `publishTranscript`) and makes one change-log group per call.
6. Tests: ops-level in `apps/autologger/server/src/test/transcriptV2.test.ts` (edit, re-transcribe keeps
   it) and `transcriptV2Undo.test.ts` (undo, redo).

## Verify

Your own `TEST_DATABASE_URL` (a feature lead's stack provides `test_database_url`):

- `npm test -w @nrvo/transcripts` (no database)
- `npm test -w @autologger/server` (at least `transcriptV2`, `transcriptV2Undo`)
- `npm test -w @nrvo/study-server` (Study's `recordings.*` ops wrap the same `transcript.*` ops)
- `npm test -w @autologger/web` and `npm test -w @nrvo/study-web` when the contract's output type
  changed, since both import it
- `npm run typecheck` and `npm run lint`

Report: the kind added, the files changed, which tests ran.
