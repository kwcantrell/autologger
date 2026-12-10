---
name: add-feed-kind
description: Add a new kind of allowlist source to the documents module — a feed format or a search API that yields new documents (e.g. JSON Feed, a GitHub releases feed, a Semantic Scholar or OpenReview query, a sitemap). Use when a space needs to watch a source the existing kinds (domain, rss, atom, arxiv_query, changelog) can't express.
---

# Adding a source kind (packages/documents)

A source kind decides (a) which hosts it admits for fetching and (b) how `feed_poll` turns it
into document URLs.

1. **Name it** in `SOURCE_KINDS` (`src/schema.ts`) and `SOURCE_KIND_VALUES`
   (`src/contract/ops.ts`), and describe it in the `sources.list` op description (agents read
   it). The column is text with an enum check in Drizzle only, so no migration is needed unless
   you add columns.
2. **Normalize its value** in `normalizeSourceValue` (`src/documents.ts`).
3. **Hosts it admits**: `sourceHost` (`src/documents.ts`). Keep it to the host that serves the
   feed/API; item URLs on other hosts are only *proposed* (see `runFeedPoll`), never auto-fetched.
4. **Polling**: in `runFeedPoll` (`src/jobs.ts`) build the request URL (like `arxivQueryUrl`),
   add the response content types it may return, and parse items into `FeedItem`s — a pure
   parser in `src/feeds.ts` (or its own file) with a fixture test. Everything goes through
   `guardedFetch` + `robotsAllows`; respect API rate limits (a sensible default
   `pollIntervalMin`).
5. **Trust**: items become `approved` only when the source is primary/reputable AND the item's
   host is on the allowlist; otherwise `proposed`. Don't widen that without a design decision.
6. **Test**: parser test with a fixture (`test/fixtures/`), and a `feeds` case in
   `src/ops.test.ts` serving the fixture from the local server.
