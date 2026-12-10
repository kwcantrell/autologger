---
name: transcript-review-kind
description: Add an edit kind (a new way to correct a transcript) or a review kind (a new worklist in transcript.review) to the transcripts module, with re-anchoring, undo and tests. Use when transcript.edit should accept a new kind of correction or cleanup agents need a new list of things to check.
---

# Add an edit kind or a review kind

## A review kind (read-only worklist)

1. Contract: add the value to `transcript.review`'s `kind` enum and its output field in
   `src/contract/ops.ts` (`TranscriptOpOutputs['transcript.review']`).
2. Op: a branch in `transcript.review` (`src/ops/transcript.ts`) over the read model
   (`transcript_turns`, `transcript_edits`, `session_speakers`). Respect `fromSec`/`toSec` and
   `limit`, return `total`. Address results by time refs (`@183.4`), never turn ids.
3. Describe it in the op description for agents: what it lists, units, what to do next (which
   tool fixes it).
4. Test in `apps/server/src/test/transcriptV2.test.ts`.

## An edit kind (a write)

1. Schema: `transcript_edits.kind` enum in `src/schema.ts` → `npx drizzle-kit generate` in
   `apps/server`.
2. Core (pure, `src/core.ts`): how the edit applies to words (`applyEdit`) and how it re-anchors
   onto a new run (`reanchor`: match `fromText` near its time; `satisfied` when the run already
   says it; `conflict` otherwise — never apply blindly). Unit-test it in `src/core.test.ts`,
   including repeated phrases and timing drift.
3. Writing: `EditWriter` (`src/edits.ts`) and the `transcript.edit` item schema
   (`TranscriptEditItem` in `src/contract/ops.ts`).
4. Undo: rows are `transcript_edit` change entries; check `refuseIfEditedSince` (`src/changes.ts`)
   still covers overlap for the new kind.
5. Always: `ensureMigrated`, `lockTranscript`, `resolveTranscript`, `publishTranscript`, one
   change-log group per call.
6. Tests: ops-level in `apps/server/src/test/transcriptV2.test.ts` (edit, re-transcribe keeps it,
   undo/redo).
