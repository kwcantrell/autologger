# Change the transcripts ↔ stt contract: the transcripts half

The contract is the TranscriptRun format (what apps/stt writes and the transcripts module stores)
and the stt API (profiles, jobs, callbacks, error codes, statuses). The Zod files are the source of
truth; the rules are in `docs/developers/transcripts-v2.md` ("Run format", "`~/stt` API", "Contract
rules"). Both halves ship in **one PR**: this file is the transcripts module's half (with the apps'
wiring), and the apps/stt half is [../stt/contract-change.md](../stt/contract-change.md). Do both.

## Compatibility (decide first)

- Additions are optional (omitted, never null) and ignorable by an older reader: the schema
  string stays `transcript-run/1`.
- Removing or retyping a field, a new required field, or a new meaning for an existing value
  needs `transcript-run/2`, and the module reads both until stored runs are migrated. Runs are
  immutable blobs in S3: never rewrite old ones.

## Steps (paths in `packages/transcripts` unless named)

1. **Zod**: `src/contract/transcriptRun.ts` (the run) and `src/contract/sttApi.ts` (profiles,
   jobs, callbacks, error codes). Tests beside them.
2. **Regenerate** the JSON Schema: `npm run schema -w @nrvo/transcripts` writes
   `schema/transcript-run.v1.json`; `transcriptRun.test.ts` fails while it is stale. apps/stt's
   tests validate against this file directly (no copy).
3. **Storing**: `src/runs.ts` (`insertRun`, `runStats`). The `stt_runs` row keeps the lexical
   core (`words`, `speakers`, `spans`); the full run goes to S3 (`runBlobKey`). A new stored
   column: `src/schema.ts`, then `nrvo-dev:schema-change`.
4. **Reading**: `src/resolve.ts` (`runWords`, `rebuildSpans`) if the field reaches turns or spans.
5. **The job and client** (API changes): `src/stt.ts` (client, errors, retry rules, poll
   backoff), `src/sttJob.ts` (`runSttJob` submit / resume / poll / validate,
   `storeTranscribedRun`), AutoLogger's wiring in `apps/autologger/server/src/media/stt.ts`, and the profile
   builder in `apps/autologger/server/src/transcription/profile.ts` with `src/sttProfile.ts` for profile
   fields. The worker polls job status; with `STT_CALLBACK_URL` the service's signed callbacks
   (`src/sttCallback.ts`, the variants' `/hooks/stt/:jobId` route) only wake a poll early.
6. **Deepgram** fills the same format in `deepgramToRun` (`apps/autologger/server/src/media/deepgram.ts`);
   omit what it can't fill.
7. **Op descriptions** that mention the field (e.g. `transcript.runs`, `transcript.text`).
8. **Docs**: the matching section of `docs/developers/transcripts-v2.md`.

## Test

`npm test -w @nrvo/transcripts`, then the server's transcript and stt tests
(`transcriptV2`, `retranscribe`, `sttIntegration`) on your own `TEST_DATABASE_URL`, plus the
apps/stt CPU tests from its half.
