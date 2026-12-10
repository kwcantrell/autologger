---
name: add-extractor
description: Add or change how the documents module turns fetched bytes into text and sections — a new content type (e.g. EPUB, DOCX, Jupyter), a site-specific extractor (e.g. a docs site whose headings Readability misses), better PDF heading detection, or licence detection. Use when documents.read shows wrong or missing sections, or a source's content type is refused.
---

# Adding an extractor (packages/documents)

Extraction is pure: bytes + content type + URL → `{ title, text, sections, licence, extractor }`
(`src/extract.ts`). Sections are character ranges `[start, end)` of `text`; quote anchors and
`documents.read` depend on that invariant.

1. **Accept the type.** Add it to `DOCUMENT_CONTENT_TYPES` and `EXT` in `src/jobs.ts` (what the
   fetcher accepts and the object key's extension).
2. **Extract.** Add a function in `src/extract.ts` and dispatch to it in `extractDocument`.
   Build sections with `SectionBuilder` (`heading()` starts a section, `block()` adds text) so
   numbering and ranges stay consistent. Give it an `extractor` name
   (`${EXTRACTOR_VERSION}/<kind>`); bump `EXTRACTOR_VERSION` if existing output changes.
3. **Dependencies:** pure JS only (the image is node:24 on aarch64 and amd64), maintained,
   small. Justify it in the PR. Never fetch inside an extractor (no network beyond net.ts).
4. **Test** in `src/extract.test.ts` with a small fixture in `test/fixtures/` (generate binary
   fixtures with a script; keep them tiny). Assert section paths/headings and that each section's
   text starts with its heading.
5. **Re-extraction**: existing snapshots keep their old text; a new extractor applies to new
   snapshots (a re-fetch with changed bytes). If you need old snapshots re-extracted, queue
   `doc_extract` for them from a one-off script — never rewrite text in place silently, anchors
   were made against it.
6. Check: `npm test -w @autologger/documents` (with `TEST_DATABASE_URL`), `npm run typecheck`,
   Biome.
