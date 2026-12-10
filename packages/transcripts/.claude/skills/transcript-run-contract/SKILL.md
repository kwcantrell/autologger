---
name: transcript-run-contract
description: Change the TranscriptRun format (what apps/stt writes and AutoLogger stores) on both sides in one change — the Zod schema, the generated JSON Schema, AutoLogger's run handling and apps/stt's output and tests. Use when adding, renaming or changing a field of a transcription run (words, speakers, spans, embeddings) or bumping its version.
---

# Change the TranscriptRun contract

The run format is the contract between `apps/stt` (Python, writes runs) and this module
(stores, resolves and reads them). Both sides change in **one PR**.

1. **Zod first**: edit `packages/transcripts/src/contract/transcriptRun.ts`. Additive, optional
   fields keep `transcript-run/1`; a breaking change needs `transcript-run/2` and code that
   reads both until stored runs are migrated (runs are immutable: never rewrite old rows).
2. **Regenerate** the JSON Schema: `npm run schema -w @autologger/transcripts`, which writes
   `packages/transcripts/schema/transcript-run.v1.json`. `src/contract/transcriptRun.test.ts`
   fails while the file is stale.
3. **AutoLogger side**:
   - storing: `src/runs.ts` (`insertRun`, `runStats`); the `stt_runs` row keeps the lexical core
     (`words`, `speakers`, `spans`), the full run goes to S3 (`runBlobKey`).
   - reading: `src/resolve.ts` (`runWords`, `rebuildSpans`) if the field reaches turns or spans.
   - a new stored column: `src/schema.ts`, then `npx drizzle-kit generate` in `apps/server`.
4. **apps/stt side**: its tests validate output against the generated
   `packages/transcripts/schema/transcript-run.v1.json` directly (no copy). Update the producer
   (`apps/stt/src/stt/run_format.py`, `schemas.py` for API types) and its tests, and record the
   decision in `apps/stt/CONTRACT-NOTES.md`.
5. **Docs**: the run format section of `docs/developers/transcripts-v2.md`.
6. Run `npm test -w @autologger/transcripts`, the server's transcript tests and apps/stt's CPU
   tests.
