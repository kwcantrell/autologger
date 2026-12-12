# Change the transcripts ↔ stt contract: the transcripts half

The contract is the TranscriptRun format (what apps/stt writes and the transcripts module stores)
and the stt API (profiles, jobs, callbacks, error codes, statuses). The Zod files are the source of
truth; the rules are in `docs/developers/transcripts-v2.md` ("Run format", "`stt` API", "Contract
rules"). Both halves ship in **one PR**: this file is the transcripts module's half (with the apps'
wiring), and the apps/stt half is [apps/stt/recipes/contract-change.md](../../../apps/stt/recipes/contract-change.md).
Do both.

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
   column: `src/schema.ts`, then `docs/developers/recipes/schema-change.md` (regenerate both apps' migrations).
4. **Reading**: `src/resolve.ts` (`runWords`, `rebuildSpans`) if the field reaches turns or spans.
5. **The job and client** (API changes): `src/stt.ts` (client, errors, retry rules, poll
   backoff), `src/sttJob.ts` (`runSttJob` submit / resume / poll / validate,
   `storeTranscribedRun`) and `src/sttProfile.ts` (`mergeTerms`, `profileHash`) for profile
   fields. The worker polls job status; with `STT_CALLBACK_URL` the service's signed callbacks
   (`src/sttCallback.ts`, the variants' `/hooks/stt/:jobId` route) only wake a poll early.
   Each app wires the job and builds the profile itself:
   - AutoLogger: `apps/autologger/server/src/media/stt.ts` and the profile builder
     `apps/autologger/server/src/transcription/profile.ts`.
   - Study: `apps/study/server/src/recordingJobs.ts` (`runTranscribe` runs the job; `sttClient`,
     `sttWakeups`) and `apps/study/server/src/sttProfile.ts` (`buildSpaceProfile`,
     `sessionTermsFor`, `syncSpaceProfile` build and sync the space's profile).
6. **Deepgram** fills the same format in `deepgramToRun` (`apps/autologger/server/src/media/deepgram.ts`);
   omit what it can't fill.
7. **Op descriptions** that mention the field (e.g. `transcript.runs`, `transcript.text`), and
   Study's `recordings.*` ops if they forward it (`apps/study/server/src/ops/recordings.ts`,
   `recordingsContract.ts`).
8. **Docs**: the matching section of `docs/developers/transcripts-v2.md`.

## Verify

Your own `TEST_DATABASE_URL` (a feature lead's stack provides `test_database_url`):

- `npm test -w @nrvo/transcripts` (includes the schema-is-fresh test)
- `npm test -w @autologger/server` (`transcriptV2`, `retranscribe`, `sttIntegration`)
- `npm test -w @nrvo/study-server` (`recordings.test.ts`, `sttProfile.test.ts`)
- `npm test -w @autologger/web` and `npm test -w @nrvo/study-web` when a wire type changed
- the apps/stt CPU tests from its half
- `npm run typecheck` and `npm run lint`

Report: both halves' files, the compatibility decision (`transcript-run/1` or `/2`), which tests ran.
