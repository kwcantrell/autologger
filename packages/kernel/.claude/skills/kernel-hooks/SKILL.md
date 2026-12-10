---
name: kernel-hooks
description: Register something new with the AutoLogger kernel — a scope kind (who may read or write a new kind of thing), a change-log entity (so writes to a new table can be undone), or a job kind (a new background job). Use when a module or variant adds a table whose writes agents make, a new thing access is checked against, or a new worker job.
---

# Registering with the kernel

The kernel (`packages/kernel`) knows no product nouns. A module or variant tells it about its
own with the register hooks below. Read `packages/kernel/CLAUDE.md` first.

## A scope kind (access to a new kind of thing)

1. In the variant's authz file (AutoLogger: `apps/server/src/core/authz.ts`):
   ```ts
   registerScopeKind<Row>('course', {
     label: 'Course',                        // "Course not found."
     resolve: async (ctx, id) => row ? { teamId, parent: { kind: 'team', id: teamId }, row } : null,
     access: async (ctx, { row }) => 'read' | 'write' | 'manage' | null,
     denied: (need) => 'Only the teacher can change this course.',
   });
   ```
2. Ops authorize with `requireScope(ctx, { kind: 'course', id }, 'write')`. Missing scopes and
   scopes the actor can't read both answer not_found.
3. Add a case to the fake host in `packages/kernel/src/kernel.test.ts` only if the kernel's own
   behaviour changed; otherwise test the kind through the variant's ops tests.

## A change-log entity (undo for a new table)

1. Add its name to the variant's `ChangeEntity` union (AutoLogger: `packages/contract`
   `entities.ts`). It reaches the kernel through `Names.changeEntity` in
   `apps/server/src/kernel.ts`.
2. Register it once at module load:
   ```ts
   registerChangeEntity('note', { table: schema.notes, softDelete?, fields?, reindex? });
   ```
   - `fields`: an update snapshots only these columns; undo refuses when they moved on.
   - `beforeRevert` (locks, refusals), `afterRevert` (realtime messages, rebuilds), or a
     full `revert` when a row snapshot can't express the undo (e.g. a clock change).
3. Write with `ctx.record({ entity: 'note', entityId, kind, summary, before, after, ... })`
   in the op's transaction. Use `snapshot(row)` for before/after.
4. Test: write, `changes.revert`, check that the row is back and that redo works.

## A job kind

1. Add it to the variant's job kinds (AutoLogger: `JOB_KINDS` in `apps/server/src/kernel.ts`)
   and give it a handler in the worker (`apps/server/src/worker/handlers.ts`).
2. Enqueue rows in `jobs` (AutoLogger: `enqueueJob` in `apps/server/src/media/jobs.ts`).
3. If it needs claim limits or a place in the order, extend the variant's `useClaimPolicy`.
