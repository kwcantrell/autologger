# Add a source kind

A source kind decides (a) which hosts it admits for fetching and (b) whether and how `feed_poll`
turns it into document URLs. Existing kinds: `domain`, `rss`, `atom`, `arxiv_query`,
`changelog`, `youtube_channel` (admits no host and is never polled: Study uses it only to decide
whether a video import is trusted). Paths are in `packages/documents`.

1. **Name it** in `SOURCE_KINDS` (`src/schema.ts`) and `SOURCE_KIND_VALUES`
   (`src/contract/ops.ts`), and describe it in the `sources.list` op description (agents read
   it). The column is a text enum, so no migration unless you add columns.
2. **Normalize its value** in `normalizeSourceValue` (`src/documents.ts`).
3. **Hosts it admits**: `sourceHost` (`src/documents.ts`). Only the host that serves the feed or
   API, or `null`. Item URLs on other hosts are only _proposed_ (see `runFeedPoll`), never
   auto-fetched.
4. **Polling** (if it polls): in `runFeedPoll` (`src/jobs.ts`) build the request URL (like
   `arxivQueryUrl` in `src/urls.ts`), add the response content types it may return, and parse
   items into `FeedItem`s with a pure parser in `src/feeds.ts` (or its own file). Everything goes
   through `guardedFetch` with robots.txt checked; a rate-limited API also goes through
   `waitForHostSlot` and gets a sensible default `pollIntervalMin`. A kind that does not poll goes
   in `dueFeeds`' exclusion list.
5. **Trust**: an item is auto-approved only when a person opted the feed in (`autoApprove`,
   allowed kinds in `AUTO_APPROVE_KINDS`, `src/documents.ts`) AND the source is primary or
   reputable AND the item's URL matches a `domain` entry of the allowlist; otherwise it is
   `proposed`. A polled kind goes in `POLLED_KINDS` too (`nextPollAt`, `sources.poll`). Don't widen
   that without a design decision from the user.
6. **Test**: a parser test with a fixture (`test/fixtures/`), and a case in the `feeds` block of
   `src/ops.test.ts` serving the fixture from the local server.
