---
name: stt-contract-change
description: Checklist for changing the contract between AutoLogger and stt (apps/stt) — the TranscriptRun format, the job/profile/embed API, callback signing, error codes or status values. Use when adding or renaming a run field, span kind, flag bit, output, job option or error code, or when CONTRACT-NOTES.md proposes a change that has been agreed.
---

# Changing the AutoLogger ↔ stt contract

The contract is shared by two programs that deploy separately. A change is done only when
every item below is handled (or explicitly not applicable).

1. **Design doc**: update AutoLogger `docs/developers/transcripts-v2.md` ("Run format",
   "`~/stt` API", "Contract rules"). Move the item out of `CONTRACT-NOTES.md` (or mark it
   adopted) in the same change.
2. **Contract types**: `packages/transcripts/src/contract/transcriptRun.ts` (the run) and
   `sttApi.ts` (profiles, jobs, callbacks, error codes). Regenerate
   `packages/transcripts/schema/transcript-run.v1.json` with `npm run schema -w
   @autologger/transcripts` (a vitest check fails when it is stale); stt's tests validate
   against that file. Mirror API changes in `apps/stt/src/stt/schemas.py`.
3. **Compatibility**: additions must be optional (omitted, never null) and ignorable by an
   older reader. Removing or retyping a field, a new required field, or new meaning for an
   existing value needs a new `schema` string (`transcript-run/2`) and AutoLogger reading both
   until old runs are migrated: runs are immutable blobs that stay in S3.
4. **stt side**: `run_format.py` (serialize + `validate_run`), `schemas.py` (request bodies),
   `jobs.py` (statuses, error codes, callback), every backend that can fill the field (local and
   Deepgram; Deepgram omits what it can't fill).
5. **Tests**: `tests/test_run_format.py` (shape, omission), schema validation via
   `assert_schema_valid`, `tests/test_api.py` for API changes, `tests/test_deepgram_mapping.py`
   if the mapping changes.
6. **AutoLogger side**: the worker's job submission and callback handler, the run → read model
   resolver, and any MCP op descriptions that mention the field. (Separate PR in the AutoLogger
   repo if not done together; link them.)
7. **Versioning**: bump `src/stt/__init__.py` `__version__` (it is part of `modelVersion`) and
   say in the commit message which AutoLogger change it pairs with.
