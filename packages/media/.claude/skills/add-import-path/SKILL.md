---
name: add-import-path
description: Add a new way for recordings to arrive in AutoLogger (a new origin such as a podcast RSS feed, a Zoom/Drive link, or a new local-helper flow) across the media module and the AutoLogger variant — recording row, storage key, job, delete and sweep paths, tests. Use when someone wants to import audio or video from a place AutoLogger does not support yet.
---

# Add an import path for recordings

Recordings are media's (`audio_segments`, `packages/media`); the op that creates them and the
job that downloads them are AutoLogger's (`apps/server/src/ops/media.ts`,
`apps/server/src/worker/handlers.ts`), because they also touch sessions and jobs.

1. **Origin.** If the new path needs its own `origin` value, add it to the `origin` enum in
   `packages/media/src/schema.ts` (a text enum: no migration needed for TypeScript-only enums,
   but run `npx drizzle-kit generate` in `apps/server` to confirm) and to the contract's
   `AudioSegment['origin']` (`packages/contract/src/entities.ts`).
2. **Downloader.** Tool code (a CLI wrapper, an HTTP fetch) goes in `packages/media/src/` next
   to `youtube.ts`, with its settings in `MediaSettings` (`src/config.ts`) and the variant's env
   mapping in `apps/server/src/media.ts`. Never read `process.env` in the module.
3. **Storage.** Store under `recordingKeyFor(sessionId, recordingId, ext)` with
   `@autologger/kernel/storage` (`putObjectFromFile`, multipart via `presignUploadTarget` for
   browser uploads). Keys must stay inside the session prefix so `sessions.delete` and the media
   sweep find them.
4. **Op and job (variant).** An op in `apps/server/src/ops/media.ts` (authorize with
   `requireSession`, record the session change, enqueue a job kind registered in
   `apps/server/src/media/jobs.ts`), and a handler in `worker/handlers.ts` that inserts the
   recording with `nextSegmentSlot` under `lockSession`, then queues `transcribe` and `waveform`
   as the YouTube import does. Write the op description for agents (units, ids, side effects).
5. **Deletes.** Only ever via `deleteRecordings` (it tells the host, which removes transcripts).
   Abandoned uploads are swept by `worker/sweep.ts`; nothing extra if you used the key layout.
6. **Tests.** An ops-level test in `apps/server/src/test` with storage mocked
   (`vi.mock('@autologger/kernel/storage')`) and the downloader mocked; never hit the network.
   Check `media.list`, `jobs.list` and that `sessions.delete` leaves no rows
   (`mediaCleanup.test.ts`).
7. Run `npm run typecheck`, `node_modules/.bin/biome check .` and the server tests on your own
   `TEST_DATABASE_URL`; diff the MCP tool list if you added or reordered ops.
