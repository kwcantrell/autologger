---
name: documents-module
description: Change the documents module (packages/documents) that Study's research wikis read from — content extraction (new content types, site-specific extractors, PDF headings, licences), allowlist source kinds and feed polling (RSS, Atom, arXiv, new feeds or search APIs), quote anchors, fetch policy. Use when documents.read shows wrong or missing sections, a content type is refused, or a space needs to watch a new kind of source. Not for wiki pages or @doc citation syntax (use `autologger-dev:knowledge-module`) or running Study locally (use `autologger-dev:dev-stack`).
argument-hint: "<what to change in the documents module>"
---

# Documents module

Read `packages/documents/CLAUDE.md` first: the fetch rules (`guardedFetch`, robots.txt, the arXiv
rate limit), hostile bytes and `extractIsolated`, trust and approval, and the module's own
migrations. AutoLogger does not use this module; Study does.

## Pick the recipe

| Task                                                                                                    | Read                                 |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Bytes → text and sections: a new content type, a site extractor, better PDF headings, licence detection | [add-extractor.md](add-extractor.md) |
| A new kind of allowlist source: a feed format or search API that yields documents                       | [add-feed-kind.md](add-feed-kind.md) |

## Anything else in the module

- **Host needs** (spaces, access, realtime, jobs, storage keys, approval policy): add to
  `DocumentsHost` (`src/host.ts`) and implement it in Study (`apps/study/server/src`).
- **Tables**: edit `src/schema.ts`, then generate **in `packages/documents`**
  (`autologger-dev:schema-change`).
- **Ops** (`src/ops/documents.ts`): `autologger-dev:add-op` for the shape. Approve, reject and
  `sources.save` stay web-only with `manage`; agents may only propose.

## Verify (every change)

1. `npm test -w @autologger/documents` on your own `TEST_DATABASE_URL` (no internet: fixtures
   are served by `test/server.ts`).
2. `npm run typecheck` and `npm run lint`.
3. `npm test -w @autologger/study-server` if Study's use of the module moved.
4. Optional, never in CI: `npm run smoke -w @autologger/documents -- <scratch db url>` for a live
   fetch of a few public pages.
5. Report: what changed, fixtures added, tests run.
