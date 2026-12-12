# apps/autologger/companion — working notes for agents

`companion-module-autologger`: the Bitfocus Companion module for AutoLogger (actions, feedbacks,
variables, presets, upgrade scripts). It is a standalone package: ordinary TypeScript compiled
with `tsc` (NodeNext, `.js` import suffixes, **not** Node type stripping). It copies the small
timecode math instead of importing the workspace contract, so it can be packaged on its own.
Read the root `CLAUDE.md` and `apps/autologger/CLAUDE.md` first.

Two halves that must stay in sync:

- **Server**: `apps/autologger/server/src/ws/companion.ts` (the `/ws/companion` socket, auth with
  `ald_` device tokens, state pushes) and `apps/autologger/server/src/ops/companion.ts` (the
  `companion.*` ops). Messages are typed in `apps/autologger/contract/src/ws.ts`; the socket
  accepts only ops listed in `COMPANION_OPS` there.
- **Module**: this folder (`src/connection.ts`, `state.ts`, `actions.ts`, `feedbacks.ts`,
  `variables.ts`, `presets.ts`, `upgrades.ts`, `config.ts`, `main.ts`).

Not here: an ordinary op without a hardware surface (the app's server `CLAUDE.md`) or the web UI
(`apps/autologger/web/CLAUDE.md`).

## Changing behaviour

1. **Protocol change**: update `ws.ts` types first, then the server, then `src/connection.ts` and
   `src/state.ts`. Keep old messages working, or bump the module version and add an upgrade
   script in `src/upgrades.ts`.
2. **New hardware action**: if it needs a new op, add it as a normal op (one op per capability,
   authorized inside the op), include `'companion'` in its `surfaces`, add it to `COMPANION_OPS`,
   then add the action in `src/actions.ts`.
3. **Variables, feedbacks, presets** are derived from `CompanionState` in `src/state.ts`. Keep
   that mapping pure and covered by `src/state.test.ts` (presets: `src/presets.test.ts`).

## Verify

From `apps/autologger/companion`:

```sh
npm run build && npm test          # tsc, then vitest (state, presets)
```

A protocol or op change also reaches the server: `npm test -w @autologger/server` with your own
`TEST_DATABASE_URL` (a feature lead's stack provides `test_database_url`), and
`npm run typecheck -w @autologger/contract` when `ws.ts` changed. The module's package name is
`companion-module-autologger`: `npm test -w companion-module-autologger` works from the root.
Study has no Companion surface, so its suites are not reached.

Two end-to-end scripts need a running dev stack with `DEV_LOGIN=1` (the worktree's, from
`nrvo-dev:stack`; never run them against the user's stack with a throwaway device unless asked).
Both sign in with the dev login and create their own device, so the web URL is a required
argument (they exit 2 without it; no default): the worktree stack's `urls.autologger.web` from
`stack status --json` (the entry for your worktree), never `http://localhost:5173`:

```sh
node scripts/smoke.mjs <web-url>             # raw /ws/companion protocol, end to end
node scripts/connection-check.mjs <web-url>  # the built module: roll, log, stop, revoke
```

## Release

- `npm run package` here builds the installable `.tgz`.
- Keep `version` in `package.json` and `companion/manifest.json` equal.
- Update `apps/autologger/docs/developers/companion-protocol.md` for protocol changes and
  `apps/autologger/docs/guide/companion.md` for anything operators see.

Report what changed on each half, protocol compatibility (old modules still work, or the version
bump and upgrade script), and the build, test and script results.
