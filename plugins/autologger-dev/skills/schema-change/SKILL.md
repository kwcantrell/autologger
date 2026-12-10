---
name: schema-change
description: Change the AutoLogger or Study Postgres schema with Drizzle — edit the right schema.ts (app, kernel or module), generate the migration in every app that owns one, apply it, then update mappers, entities and tests; also data migrations (backfills). Use for any new table, column, index, constraint or backfill. Not for registering undo or scopes for a new table (use `autologger-dev:kernel`) or the op that uses it (use `autologger-dev:add-op`).
argument-hint: "<schema change>"
---

# Change the schema

Migrations are **generated**; never hand-edit them (this plugin's guard hook blocks it). The one
exception is a custom data migration (below).

## Where the table lives, and where to generate

| Tables in                                              | Generate (`npx drizzle-kit generate --name <short_name>`) in            |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| `apps/autologger/server/src/db/schema.ts` (AutoLogger) | `apps/autologger/server`                                                |
| `packages/kernel/src/schema.ts`                        | `apps/autologger/server` **and** `apps/study/server`                    |
| `packages/knowledge/src/schema.ts`                     | `apps/autologger/server` **and** `apps/study/server`                    |
| `packages/transcripts/src/schema.ts`                   | `apps/autologger/server` **and** `apps/study/server`                    |
| `packages/media/src/schema.ts`                         | `apps/autologger/server` **and** `apps/study/server`                    |
| `packages/documents/src/schema.ts`                     | `packages/documents` (its own migrations; AutoLogger does not use it)   |
| `apps/study/server/src/schema.ts`                      | `apps/study/server` (`npm run db:generate -w @autologger/study-server`) |

`apps/autologger/server/drizzle.config.ts` reads AutoLogger's `schema.ts`, which re-exports the kernel and
module tables; `apps/study/server/drizzle.config.ts` lists the kernel, knowledge, media and
transcripts schemas plus Study's own. A kernel or module change missed in one of the two leaves
that app's database behind. Read the package's `CLAUDE.md` before changing a module's tables.

## Steps

1. Edit the schema file. Conventions:
   - text ids with a prefix from `newId('xyz')` (kernel `ids.ts`); `created_at`/`updated_at` via
     the local helpers; timestamps `withTimezone`, mode `'date'`.
   - foreign keys with explicit `onDelete` (`cascade` for owned rows, `set null` for
     authorship). Foreign keys point down only: module → kernel, never kernel → module.
   - enums as `text(..., { enum: [...] })`, not Postgres enums. Adding a value is TypeScript
     only; still run generate to confirm it produces no SQL.
   - full-text search: a generated `tsvector` column plus a GIN index (see `sessions.search`).
   - every content table agents can write needs undo: a `TABLES` entry in
     `apps/autologger/server/src/ops/changes.ts`, or a module's exported change entity
     (`autologger-dev:kernel`). Generated columns are skipped automatically.
2. Generate in every folder the table above names. Read the SQL it produced. A column that must
   be NOT NULL on existing data: add it nullable or with a default first. Moving a table between
   Postgres schemas prompts interactively ("renamed from …"); answer it, don't script around it.
3. Apply: `npm run db:migrate` (AutoLogger; the API also migrates on boot) and
   `npm run db:migrate -w @autologger/study-server` when Study's set changed. Test databases
   migrate themselves.
4. Update the mappers and wire types: `apps/autologger/server/src/ops/map.ts` and
   `apps/autologger/contract/src/entities.ts` (AutoLogger), or the module's `src/contract/`; then every op
   that reads or writes the table.

## Data migrations (backfills)

To change existing rows rather than the schema: `npx drizzle-kit generate --custom --name
<change>` in the owning folder. It creates an empty `.sql` starting with
`-- Custom SQL migration file` plus its meta entry; write your SQL there (the hook allows it;
meta stays generated).

- Make it idempotent (e.g. `where col is null`): tests and reruns must not double-apply.
- Try it on a copy of the dev DB (`pg_dump … | psql` into a private database), note how many
  rows it touches, then drop the copy. Never run it against the shared dev database yourself; the
  API applies it on boot after merge.
- Add a test that seeds old-style rows and runs the migration's SQL.

Destructive changes (drop or rename a column or table): stop and confirm with the user first.
There is no down-migration.

## Verify and report

1. `npm run typecheck`.
2. Tests on your own `TEST_DATABASE_URL`: `npm test -w @autologger/server`; plus
   `npm test -w @autologger/study-server` for kernel, module or Study changes, and
   `npm test -w @autologger/documents` for documents changes.
3. Report: tables and columns changed, migration files generated (one per app), rows a backfill
   touched on the copy, tests run.
