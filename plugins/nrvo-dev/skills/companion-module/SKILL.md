---
name: companion-module
description: Work on AutoLogger's Bitfocus Companion integration — the /ws/companion socket protocol, device tokens, the companion.* ops, and the module in apps/autologger/companion (actions, feedbacks, variables, presets, upgrades, packaging). Use for any change to hardware control, Stream Deck buttons or the Companion module. Not for ordinary ops without a hardware surface (use `nrvo-dev:add-op`) or the web UI (use `nrvo-dev:web-feature`).
---

# Companion module

Two halves that must stay in sync:

- **Server**: `apps/autologger/server/src/ws/companion.ts` (socket, auth with `ald_` device tokens, state
  pushes) and `apps/autologger/server/src/ops/companion.ts` (`companion.*` ops). Messages are typed in
  `apps/autologger/contract/src/ws.ts`; the socket accepts only ops listed in `COMPANION_OPS` there.
- **Module**: `apps/autologger/companion`, a standalone Companion module (ordinary TypeScript compiled with
  `tsc`, NodeNext, `.js` import suffixes, not type stripping). It copies the small timecode math
  instead of importing the workspace contract, so it can be packaged on its own.

## Changing behaviour

1. **Protocol change**: update `ws.ts` types first, then the server, then
   `apps/autologger/companion/src/connection.ts` and `state.ts`. Keep old messages working, or bump the
   module version and add an upgrade script in `upgrades.ts`.
2. **New hardware action**: if it needs a new op, add it with `nrvo-dev:add-op`, include
   `'companion'` in `surfaces`, add it to `COMPANION_OPS`, then add the action in `actions.ts`.
3. **Variables, feedbacks, presets** are derived from `CompanionState` in `state.ts`. Keep that
   mapping pure and covered by `state.test.ts` (presets: `presets.test.ts`).

## Verify

Needs the dev stack running with `DEV_LOGIN=1` (`nrvo-dev:dev-stack`). From `apps/autologger/companion`:

```bash
npm run build && npm test
node scripts/smoke.mjs http://localhost:5173             # raw /ws/companion protocol, end to end
node scripts/connection-check.mjs http://localhost:5173  # the built module: roll, log, stop, revoke
```

Both scripts sign in with the dev login and create their own device. Pass the dev URL: their
built-in default (`localhost:18084`) is not the dev stack's port.

## Release

- `npm run package` in `apps/autologger/companion` builds the installable `.tgz`.
- Keep `version` in `apps/autologger/companion/package.json` and `apps/autologger/companion/companion/manifest.json`
  equal.
- Update `apps/autologger/docs/developers/companion-protocol.md` for protocol changes and `apps/autologger/docs/guide/companion.md`
  for anything operators see.

## Report

What changed on each half, protocol compatibility (old modules still work, or the version bump
and upgrade script), and the build, test and script results.
