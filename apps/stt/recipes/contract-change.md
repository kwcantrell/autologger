# Change the transcripts ↔ stt contract: the apps/stt half

The contract (TranscriptRun format; profiles, jobs, callbacks, error codes, statuses) is shared
by two programs that deploy separately. Start with the transcripts module's half,
[packages/transcripts/recipes/run-contract.md](../../../packages/transcripts/recipes/run-contract.md):
it holds the compatibility rule (optional additions keep `transcript-run/1`; anything else is
`transcript-run/2`), the Zod source of truth and the JSON Schema regeneration. This file is the
service's half. Both ship in one PR; the change is done when every item of both is handled or
explicitly not applicable.

Paths are in `apps/stt` unless named otherwise.

1. **Decision log**: move the item out of `CONTRACT-NOTES.md` (or mark it adopted) and update
   `docs/developers/transcripts-v2.md` ("Run format", "`stt` API", "Contract rules") in the
   same change.
2. **API types**: mirror `packages/transcripts/src/contract/sttApi.ts` in
   `src/stt/schemas.py` (request and response bodies).
3. **Run**: `src/stt/run_format.py` (serialize and `validate_run`). Optional outputs are omitted,
   never null; unknown `outputs` are ignored.
4. **Jobs**: `src/stt/jobs.py` for statuses, error codes and the callback.
5. **Backends**: every backend that can fill the field (`src/stt/backends/local.py` and the
   stages it composes, `deepgram.py`). Deepgram omits what it can't fill.
6. **Tests** (CPU, no torch import): `tests/test_run_format.py` (shape, omission), schema
   validation through `assert_schema_valid` (`tests/conftest.py`, against the generated
   `packages/transcripts/schema/transcript-run.v1.json`), `tests/test_api.py` for API changes,
   `tests/test_deepgram_mapping.py` if the mapping changes.
7. **Version**: bump `__version__` in `src/stt/__init__.py` (part of `modelVersion`) and `version`
   in `pyproject.toml` and name the paired transcripts-module change in the commit message.

## Verify

Here, from `apps/stt`: `.venv/bin/python -m pytest` and `.venv/bin/ruff check src tests scripts`.

The other half, from the repo root, with your own `TEST_DATABASE_URL` (a feature lead's stack
provides `test_database_url`):

- `npm test -w @nrvo/transcripts`
- `npm test -w @autologger/server` (the `sttIntegration` test)
- `npm test -w @nrvo/study-server` (Study's worker runs the same job and profile code)

Report: both halves' files and which tests ran.
