---
name: add-op
description: Add or change a capability in AutoLogger as one op in the registry — contract schema, authorization, change-log recording, realtime publish, an agent-quality description and a test. Use when a task needs a new endpoint, MCP tool, RPC call, Companion action or server behaviour. Not for new tables or columns (use `nrvo-dev:schema-change`), ops inside a module package (use that module's `CLAUDE.md`, e.g. `packages/transcripts/CLAUDE.md`), or Companion module code (read `apps/autologger/companion/CLAUDE.md`).
argument-hint: "<what the op should do>"
---

# Add an op

Every capability is one op. HTTP RPC (`POST /api/rpc/<name>`), MCP tools (`<name>` with `.` →
`_`) and the Companion socket all dispatch through the registry: never add a REST route for a
feature. The rules are in the root `CLAUDE.md` and `ARCHITECTURE.md` and in
`apps/autologger/CLAUDE.md`; this is the order of work.

Ops owned by a module (`wiki.*`, `transcript.*`, `documents.*`) live in that package and follow
its skill; Study's own ops live in `apps/study/server`. This recipe is for `apps/autologger/server`.

## 1. Contract — `apps/autologger/contract/src/ops.ts`

- Add the Zod input schema to `opInputs` under the op name (`domain.verb`, e.g. `topics.merge`).
  Reuse the local helpers (`id`, `name`, `sec`, `timecode`). Bound every string and array.
- Add the output type to `OpOutputs`. Entity shapes live in `entities.ts`; add fields there
  rather than inventing ad-hoc objects. The compile-time check at the bottom of `ops.ts` fails
  until both sides exist.

## 2. Implementation — `apps/autologger/server/src/ops/<domain>.ts`

```ts
defineOp({
  name: 'topics.merge',
  description: '…for an LLM reading the MCP tool list: units, where ids come from, side effects…',
  kind: 'write', // 'read' ops get readOnlyHint in MCP
  surfaces: ['web', 'mcp'], // add 'companion' only if hardware needs it
  async run(ctx, input) {
    const { session } = await requireSession(ctx, input.sessionId, 'write');
    // … ctx.db is the transaction …
    await ctx.record({
      entity: 'topic',
      entityId,
      kind: 'update',
      summary,
      showId: session.showId,
      sessionId: session.id,
      before: snapshot(prev),
      after: snapshot(next),
    });
    ctx.publish(sessionTopic(session.id), changeMessage('topic', 'upsert', id, entity));
    return entity;
  },
});
```

- **Authorize first** with `requireSession` / `requireShow` / `requireTeamRole`
  (`apps/autologger/server/src/core/authz.ts`). Missing access is `not_found`.
- **Record every content write** with `snapshot(...)` before/after (kernel `op.ts`). A new
  entity kind needs a `TABLES` entry in `apps/autologger/server/src/ops/changes.ts` (see
  `packages/kernel/recipes/change-entity.md` for the change-entity options).
- **Publish** with `ctx.publish` (sent after commit); use `invalidate` when many rows change.
  Session content goes on `sessionTopic(id)`, show-level things (jobs, sessions, compilations,
  changes, devices) on `showTopic(id)` (`core/bus.ts`; message types in the contract's `ws.ts`).
- Side effects that must only happen after commit (deleting S3 objects, waking the worker) go in
  `ctx.afterCommit(task)`.
- Throw the kernel's error helpers (`badRequest`, `conflict`, `unavailable`, … from
  `@nrvo/kernel`, defined in `packages/kernel/src/errors.ts`).
- Map rows to entities in `ops/map.ts`; never return raw rows.
- A new domain file is imported in `ops/index.ts`. Append it: import order is the MCP tool
  order, which agents and tests see. Never rename an existing op.
- Each op runs in one `db.transaction` (pool of 10, `apps/autologger/server/src/db/client.ts`). Never do slow
  external work (yt-dlp, HTTP, sleeps) in `run`: put it in `prepare(actor, input)`, which runs
  before the transaction (authorize there too; `run` re-authorizes and gets the result as its
  third argument). Long-polling reads use `watch(input, signal)`, which waits on the bus and
  re-runs the op (see `jobs.list`).
- Large or bulk agent-facing outputs take `compact` (the shared `compact` schema in
  `apps/autologger/contract/src/ops.ts`): add the compact shape to `CompactOpOutputs` (not a union in
  `OpOutputs`), so `OpResult<N, I>` types callers by their input. `executeOp` makes compact the
  default for MCP and bearer-RPC callers; web and Companion keep `compact: false`. Say so in the
  description, and in tests an `asAgent` call that checks the full shape passes `compact: false`.
- Rows inserted in one transaction share `now()`; give batches explicit, increasing timestamps
  when order matters (see `enqueueJob`'s `at` in `apps/autologger/server/src/media/jobs.ts`).

## 3. Test — `apps/autologger/server/src/test/*.test.ts`

Use the harness (`studio()`, `makeUser()`, `asAgent()`, `call()`, `failsWith()` in
`harness.ts`): one happy path, one permission failure, one undo if it writes content. Keep it
lean. Run `npm test -w @autologger/server` against your own `TEST_DATABASE_URL`.

## 4. Web (if user-facing)

Call it with `rpc('<name>', input)` (`apps/autologger/web/src/api/rpc.ts`) and add a query or mutation hook
in `apps/autologger/web/src/api/queries.ts`. Live updates arrive through `apps/autologger/web/src/api/live.ts` (session
socket) and `liveShow.ts` (show socket). Screens: `docs/developers/recipes/web-feature.md`.

## 5. Other callers

- **MCP:** `SERVER_INSTRUCTIONS` in `apps/autologger/server/src/mcp/server.ts` and `mcp/prompts.ts` name
  tools; update them when a workflow tool is added or renamed. `destructiveHint` comes from the
  `destructive` regex in `server.ts`: name destructive ops with a matching verb.
- **Importer:** `apps/autologger/importer/autologger-import.mjs` is an untyped RPC client (`media.*`,
  `compilations.*` uploads, playlist import). If those ops' inputs or outputs change, update it
  and run `npm test -w @autologger/importer`.
- **Companion:** ops with the `companion` surface → `apps/autologger/companion/CLAUDE.md`.
- **User plugin:** if an `autologger` plugin skill names the op, update it (`plugins/autologger`).

## 6. Verify and report

1. `npm run typecheck && npm test && npm run lint` (all workspaces; bad front matter in `docs/`
   fails the web build).
2. For MCP-exposed ops, have the `nrvo-dev:architecture-reviewer` agent diff the MCP tool list and read the tool as an agent sees it.
3. If users or agents rely on the change, update the matching page under `apps/autologger/docs/guide/`,
   `apps/autologger/docs/agents/` or `docs/developers/` (served at `/docs`) in the same PR.
4. Report: op name, surfaces, files changed, tests run and their result.
