---
name: kernel
description: Register something new with the Nrvo kernel (packages/kernel) or change the kernel itself — a scope kind (who may read or write a new kind of thing), a change-log entity (undo for writes to a new table), a job kind (a background job), or a new kernel hook. Use when a module or variant adds a table agents write to, a new thing access is checked against, a new worker job, or when kernel code must change. Not for creating the table itself (use `nrvo-dev:schema-change`) or an ordinary op (use `nrvo-dev:add-op`).
---

# Registering with the kernel

The kernel knows no product nouns; modules and variants describe theirs through the hooks
below. Read `packages/kernel/CLAUDE.md` first (what belongs in the kernel, import rules, tests).

There are two variants today, each with its own registration files:

| Hook                 | AutoLogger (`apps/autologger/server/src`)  | Study (`apps/study/server/src`)                               |
| -------------------- | ------------------------------------------ | ------------------------------------------------------------- |
| scope kinds          | `core/authz.ts`                            | `scopes.ts`                                                   |
| change entities      | `TABLES` in `ops/changes.ts`               | `registerChangeEntity` in its ops files (e.g. `ops/study.ts`) |
| `ChangeEntity` union | `apps/autologger/contract/src/entities.ts` | `kernel.ts`                                                   |
| job kinds            | `JOB_KINDS` in `kernel.ts`                 | `JOB_KINDS` in `kernel.ts`                                    |

A module never registers itself: it exports its definitions (`transcriptChangeEntities`,
`documentChangeEntities`, `wikiPageChangeEntity`) and each variant registers them.

## A scope kind (access to a new kind of thing)

1. In the variant's scope file:

   ```ts
   registerScopeKind<Row>('course', {
     label: 'Course',                        // "Course not found."
     resolve: async (ctx, id) => row ? { teamId, parent: { kind: 'team', id: teamId }, row } : null,
     access: async (ctx, { row }) => 'read' | 'write' | 'manage' | null,
     denied: (need) => 'Only the teacher can change this course.',
   });
   ```
2. Ops authorize with `requireScope(ctx, { kind: 'course', id }, 'write')`, or the variant's
   wrapper. Missing scopes and scopes the actor can't read both answer `not_found`.
3. Test the kind through the variant's ops tests. Touch the fake host in
   `packages/kernel/src/kernel.test.ts` only if the kernel's own behaviour changed.

## A change-log entity (undo for a new table)

1. Add its name to the variant's `ChangeEntity` union (table above). It reaches the kernel
   through `Names.changeEntity` in the variant's `kernel.ts`.
2. Register it once at module load. AutoLogger: a `TABLES` entry
   (`{ table, live, rebuilds?, ...options }`; `live` is what session clients refetch after an
   undo). Elsewhere: `registerChangeEntity('note', { table: schema.notes, ...options })`.
   Options (`ChangeEntityDef` in `packages/kernel/src/changes.ts`):
   - `softDelete`, `reindex` (rebuild derived rows after restore);
   - `fields` (+ `fieldsMovedMessage`): an update snapshots only these columns, or some of them
     (shows.update snapshots just the settings it changed); undo writes back the ones in the
     change's snapshot and refuses when they moved on. Two entities may share a table
     (`show_transcription` and `show_settings` on `shows`) to tell kinds of change apart;
   - `beforeRevert` (locks, refusals), `afterRevert` (realtime messages, rebuilds), or a full
     `revert` when a row snapshot can't express the undo (e.g. a clock change).
3. Write with `ctx.record({ entity: 'note', entityId, kind, summary, before, after, … })` inside
   the op's transaction, using `snapshot(row)`.
4. Test: write, `changes.revert`, check the row is back and that a second revert redoes it.

## A job kind

1. Add it to the variant's `JOB_KINDS` and give it a handler in the worker (AutoLogger:
   `apps/autologger/server/src/worker/handlers.ts`).
2. Enqueue rows in `jobs` (AutoLogger: `enqueueJob` in `apps/autologger/server/src/media/jobs.ts`).
3. Claim limits or a place in the order: extend the variant's `useClaimPolicy` call (AutoLogger:
   `kernel.ts`). Permanent failures throw `PermanentError` (no retry).

## A new kernel hook

Only when no existing hook fits. Keep it noun-free and process-ready (plain functions and
values), add a test in `packages/kernel/src/kernel.test.ts`, and wire it from both variants.

## Verify and report

`npm test -w @nrvo/kernel`, `npm run typecheck`, the variant's ops tests
(`npm test -w @autologger/server`, and `-w @nrvo/study-server` when Study registers too), and
`npm run lint` (Biome enforces the kernel's import rules). Report what was registered where and
the tests run.
