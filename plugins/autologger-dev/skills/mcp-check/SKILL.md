---
name: mcp-check
description: Look at the AutoLogger MCP server the way an agent sees it on a running dev stack — list tools, read each description, input schema and annotations, call tools with a personal access token, run the OAuth smoke and SDK client scripts. Use after adding or changing an MCP-exposed op, when a tool is missing from the list, or when debugging agent sign-in or access. Not for starting the stack (use autologger-dev:dev-stack) or writing the op itself (use autologger-dev:add-op).
argument-hint: "[tool name to inspect]"
---

# Check the MCP surface

Tools come from ops with `'mcp'` in `surfaces` (AutoLogger's in `apps/autologger/server/src/ops`, the
modules' wiki/graph/transcript ops too). Name `domain.verb` → tool `domain_verb`; description =
the op description; input schema = the op's zod input as JSON Schema; annotations: `read` ops get
`readOnlyHint`, writes matching the `destructive` pattern in `apps/autologger/server/src/mcp/server.ts` get
`destructiveHint`. The endpoint itself is `packages/host/src/mcp.ts`.

Needs the dev stack running (`autologger-dev:dev-stack`). Below, `B` is the Vite origin
(`http://localhost:5173`, or the plugin's `dev_url`).

## Get a token

```bash
B=http://localhost:5173; J=$(mktemp)
curl -s -c $J -H 'content-type: application/json' -X POST $B/auth/dev-login -d '{"email":"owner@example.com"}'
curl -s -b $J -H 'content-type: application/json' -X POST $B/api/rpc/tokens.createPat -d '{"name":"mcp-check","expiresInDays":1}'
```

The answer holds `token` (`alp_…`) and `apiToken.id` (for revoking). Don't print the token in
your report.

## Inspect

```bash
T=alp_...
H=(-H "Authorization: Bearer $T" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream')
curl -s "${H[@]}" -X POST $B/mcp -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
curl -s "${H[@]}" -X POST $B/mcp -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"sessions_list","arguments":{}}}'
```

Review each changed tool as an agent would, and report per tool:

- Is the description enough to call it right without reading code: units (`atSec` seconds vs
  timecode), where ids come from (which list/get tool), side effects, undo, limits and paging?
- Are optional fields and defaults obvious from the schema? Is `compact` explained on bulk writes?
- Call it with a good input and a bad one: is the result small enough for an agent, and does the
  error read as a clear `code: message`?
- Does the same op over RPC (`POST $B/api/rpc/<op>` with the bearer token) give the same answer?
  A bearer caller always gets the MCP surface.

## Full flow

From `apps/autologger/server` (both scripts default to `:18081`, so pass the URL):

```bash
node scripts/mcp-smoke.ts $B           # PAT + OAuth: register → authorize → consent → token → refresh → revoke
node scripts/mcp-sdk-client.ts $B $T   # official SDK client: tools and prompts
```

## In Claude Code

`autologger-dev` connects the `autologger-local` MCP server to `dev_url` (sign in with `/mcp`).
The tool list is cached per connection: after adding or changing an op, reconnect it in `/mcp`
(or restart) before testing. With a PAT instead:
`claude mcp add --transport http autologger-pat $B/mcp --header "Authorization: Bearer $T"`.

## Clean up

Revoke the token: `curl -s -b $J -H 'content-type: application/json' -X POST $B/api/rpc/tokens.revoke -d '{"tokenId":"<apiToken.id>"}'`,
then `rm $J`. Report what you checked, each problem with the op name and the fix, and that the
token is revoked.
