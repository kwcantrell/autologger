---
name: media-module
description: Change the media module (packages/media) and the AutoLogger ops built on it — mainly adding a new way for recordings to arrive (a podcast RSS feed, a Zoom or Drive link, a new local-helper flow) across recording rows, storage keys, jobs, deletes and sweeps; also media host functions and key layout. Use when someone wants to import audio or video from a place AutoLogger does not support yet, or change how recordings are stored or deleted. Not for transcription (use `autologger-dev:transcripts-module`) or a table change on its own (use `autologger-dev:schema-change`).
argument-hint: "<where recordings should come from>"
---

# Media module: add an import path for recordings

Read `packages/media/CLAUDE.md` first (vocabulary, the host and delete rules, keys are forever,
test mocks). Recordings are media's (`audio_segments`); the op that creates them and the job
that downloads them are AutoLogger's (`apps/autologger/server/src/ops/media.ts`,
`apps/autologger/server/src/worker/handlers.ts`), because they also touch sessions and jobs. Study has its
own import ops (`apps/study/server/src/ops/recordings.ts`, jobs in `recordingJobs.ts`); an import
path for Study goes there.

## Steps

1. **Origin.** A new `origin` value goes in the `origin` text enum of `audio_segments`
   (`packages/media/src/schema.ts`) and the contract's `MediaSource`
   (`apps/autologger/contract/src/entities.ts`). TypeScript only; run generate as
   `autologger-dev:schema-change` says to confirm no SQL.
2. **Downloader.** Tool code (a CLI wrapper, an HTTP fetch) goes in `packages/media/src/` next to
   `youtube.ts`, with its settings in `MediaSettings` (`src/config.ts`) and the env mapping in
   `apps/autologger/server/src/media.ts`. The module never reads `process.env`.
3. **Storage.** Store under `recordingKeyFor(sessionId, recordingId, ext)` (`src/keys.ts`) with
   `@autologger/kernel/storage` (`putObjectFromFile`; `presignUploadTarget` for browser
   multipart uploads). Keys stay inside the session prefix so `sessions.delete` and the sweep
   find them.
4. **Op and job.** An op in `apps/autologger/server/src/ops/media.ts` (`autologger-dev:add-op`: authorize
   with `requireSession`, record the session change, agent-quality description) that enqueues a
   job: add the kind to `JOB_KINDS` (`apps/autologger/server/src/kernel.ts`), enqueue with `enqueueJob`
   (`apps/autologger/server/src/media/jobs.ts`), and handle it in `worker/handlers.ts`: insert the recording
   with `nextSegmentSlot` under `lockSession`, then queue `transcribe` and `waveform` as the
   YouTube import does.
5. **Deletes.** Only through `deleteRecordings`. Abandoned uploads are swept by
   `apps/autologger/server/src/worker/sweep.ts`; nothing extra if you kept the key layout.
6. **Tests.** An ops-level test in `apps/autologger/server/src/test` with storage and the downloader mocked
   (see the module's CLAUDE.md); never hit the network. Check `media.list`, `jobs.list`, and that
   `sessions.delete` leaves no rows (`mediaCleanup.test.ts`).
7. **Importer.** If the local helper (`apps/autologger/importer/autologger-import.mjs`) should offer the new
   path, update it and run `npm test -w @autologger/importer`.

## Other module changes

A new host need: add it to `MediaHost` (`src/host.ts`), implement it in
`apps/autologger/server/src/media.ts` and Study's `studyMediaHost` (`apps/study/server/src/recordings.ts`),
and add it to the fake host (`src/media.test.ts`). A new object kind: a new key function in
`src/keys.ts` and the matching prefix in `apps/autologger/server/src/storageKeys.ts`; never change an
existing key shape.

## Verify and report

`npm run typecheck`, `npm run lint`, `npm test -w @autologger/media`, the server tests on your own
`TEST_DATABASE_URL` (`npm test -w @autologger/study-server` too if the module changed), and a
diff of the MCP tool list (`autologger-dev:mcp-check`) if you added ops. Report the new origin,
op, job kind, and tests run.
