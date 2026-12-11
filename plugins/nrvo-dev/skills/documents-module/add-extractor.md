# Add or change an extractor

Extraction is pure: bytes + content type + URL → `{ title, text, sections, licence, extractor }`
(`src/extract.ts`). Sections are character ranges `[start, end)` of `text`; quote anchors and
`documents.read` depend on that invariant. Paths are in `packages/documents`.

1. **Accept the type.** Add it to `DOCUMENT_CONTENT_TYPES` and `EXT` in `src/jobs.ts` (what the
   fetcher accepts, and the object key's extension).
2. **Extract.** Add a function in `src/extract.ts` and dispatch to it in `extractDocument`.
   Build sections with `SectionBuilder` (`heading()` starts a section, `block()` adds text)
   so numbering and ranges stay consistent; the builder splits a section over 3000 characters
   into parts (`2.1`, `2.1~2`…, `src/sections.ts`), so never put `~` in your own paths and don't
   expect a part's text to start with the heading. Name it in `extractor`
   (`${EXTRACTOR_VERSION}/<kind>`); bump `EXTRACTOR_VERSION` if existing output changes.
3. **Limits.** It runs inside `extractIsolated` (worker thread, timeout, heap cap,
   `src/extractRun.ts`). Give the new format caps in `ExtractLimits` (and a pre-check like
   `preflightHtml` if parsing can blow up) and test the pathological case in
   `src/extractLimits.test.ts`.
4. **Dependencies:** pure JS only (the image is node:24 on aarch64 and amd64), maintained, small;
   justify it in the PR. Never fetch inside an extractor.
5. **Test** in `src/extract.test.ts` with a small fixture in `test/fixtures/` (generate binary
   fixtures with a script; keep them tiny). Assert section paths and headings, and that each
   section's text (its first part, for a long one) starts with its heading.
6. **Old snapshots** keep their text; a new extractor applies to new snapshots (a re-fetch with
   changed bytes). To re-extract old ones, queue `doc_extract` for them from a one-off script.
   Never rewrite text in place: anchors were made against it.
