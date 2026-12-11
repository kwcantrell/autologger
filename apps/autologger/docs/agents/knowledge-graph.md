---
title: Knowledge graph pipeline
section: agents
order: 25
description: The step-by-step pipeline agents follow to turn a show's recordings into a searchable knowledge graph and wiki — and how to search it for moments and clips.
---

# Knowledge graph pipeline

The goal: an agent asked "find every time Carly and Pig Talk came up" (or "make a supercut of the
airport stories") answers in two or three tool calls with exact session ranges. That works when the
show wiki is written so that **every cited block is a good moment** — AutoLogger then serves the
wiki as a graph of entities and moments (see [Knowledge graph](/docs/developers/knowledge-graph)).

The pipeline has six stages. Stages 3 and 4 run per session in parallel; the rest run once per show.

## 1. Import

- Local files: `media_importFiles` (one session per file; pass `title`, `episode` and
  `episodeDate` from your manifest — the default episode counter follows upload order, not air
  order). YouTube: `media_importPlaylist` / `media_importYoutube`; pass `comments: true` (or call
  `media_importComments` later) to fetch each video's YouTube comments for `comments_list`.
- Pass `transcribe: false` to `media_completeUploads` if conventions (stage 2) are not set yet;
  transcribe later with `media_retranscribe`. On servers with the self-hosted stt service,
  `shows_update` `transcriptionEngine: "stt"` (and `transcriptionQuality`, `accurateRerun`)
  picks the transcriber for the show, `sessions_update` overrides it per session, and
  `media_retranscribe` takes one-off `engine`, `quality` and `style`. Accurate takes about 35
  minutes per 3 hours of audio; wait with `jobs_list` before reading the transcript.

## 2. Conventions — once, before any parallel work

Read **one** representative transcript and fix, in writing, what every later agent must use:

| Decide                                                                                                             | Where it goes                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Speaker roster: host(s), co-hosts, recurring voices, and labels for the rest ("Producer", "Crew", "Clip", "Music") | the brief for stage 3                                                                                               |
| Canonical names of recurring segments/bits and people, with the misspellings heard                                 | stage 5 page titles and aliases; `transcriptRules`                                                                  |
| Show-wide fixes: misheard show name, host name, site, sponsors                                                     | `shows_update` `transcriptRules` (apply to existing transcripts with `transcript_replace` without `rules`)          |
| Names said in every episode                                                                                        | `shows_update` `keyTerms` (guest names go on the session, not the show)                                             |
| Event buttons for this kind of show                                                                                | `categories_save` — for talk shows: Segment, Story, Funny moment, Quote, Clip played, Ad read, Plug, Callback, Note |

Parallel agents that each decide these for themselves produce inconsistent labels and spellings,
which split both search and the graph.

## 3. Per session — one read

One agent per few sessions; each reads the whole transcript **once** (`transcript_text`
`{format: "compact", stampEverySec: 0}`, ~30-minute pages — every `@seconds` stamp is a ref
`transcript_edit` accepts as `at`, e.g. `{sessionId, edits: [{at: "@183.4", find, replace}]}`) and
then, from that read:

1. **Cleans** it (the `transcript-cleanup` skill): speakers per the roster, misheard names,
   words spilled across speaker changes.
2. **Chapters** it (`topics_replace`): specific titles (who/what) and a one-line summary each —
   topic summaries are matched against entity names, so name people and bits in them.
3. **Logs events** (`events_createMany`) with the show's buttons; put names in the message.
4. **Writes the recap** (`wiki_upsert` kind `session`) following the moment rules below. A recap
   drafted in a local file goes up as a file (`wiki_createUpload`, then
   `curl -sfT recap.md <uploadUrl>`, then `bodyUploadId`) instead of being pasted into the call.
   Upload URLs are short and last 2 hours; `wiki_createUpload {count}` returns up to 50 at once
   for a batch of pages. A session has one recap: a second one for the same session is refused.
5. **Writes notes** for stage 4: facts about recurring people and bits, with long-form citations.

## 4. Shared pages

Create a page only for a person, bit or topic that comes up in **two or more** sessions; fix all
titles before writing so writers can link each other's pages. Split writers so no two edit the
same page. Each page (the Shared page layout in the `autologger` plugin's `references/wiki-conventions.md`): what it is, its story told
with the real lines (a bit's first time and best instances, a topic's story so far, a person's
best stories), a best-of list, then a complete index — one full sentence per appearance with a
visible clock label — and every alias. The hub opens with a few sentences for a newcomer, then
its episode guide.

### Team wiki — entities that span shows

A team has a shared **team wiki** besides each show's wiki. Put a person, bit or topic that
appears in more than one show of the team there (`wiki_upsert {teamId}`), or promote an existing
show page with `wiki_move {pageId, teamId}` (keeps its id, history and links). Two pages about the
same person, bit or topic merge with `wiki_merge` (the duplicate's names become aliases; `wiki_lint`
lists such duplicates as `nameClashes`). Show pages link team
pages with an ordinary `[[Title]]`: links resolve to the show's own pages first, then the team's.
A team page can link down to a show page (a hub, a recap, a bit) the same way, and a show page
across to another show's page, as long as only one show of the team has a page of that name —
otherwise the link stays unresolved; link a more specific title or alias. Team pages are never
recaps. Any page, show or team, may cite any show's sessions with
`[label](@<sessionId>:<start>-<end>)`, or name the session by show code and episode,
`[label](@HH-28:<start>-<end>)`, which the save rewrites to the session id (listed in the save's
`episodeRefs`). A show page's citations of another show's session are moments of that show's graph
too (citations only: the other show's topics, events and transcript stay in its own graph and the
team graph). Each show has one **hub** page (`kind: "hub"`): format, hosts, sponsors and the episode
guide.
Every team member can read and edit the team wiki; its changes are listed with
`changes_list {teamId}`. `moments_search {teamId}` and `graph_entity {teamId}` search every show
of the team at once.

## Moment rules — how to write pages that search well

The graph reads each paragraph, list item and table row as a **block**. Every citation becomes a
moment tagged with its page plus the `[[pages]]` linked in its **claim**: the stretch of text from
the last `.`, `!`, `?` or `;` before the citation (or the start of the block) up to the citation.
So a link only tags the citations that follow it in the same clause, never earlier ones, and a
`;` starts a new clause. Exceptions: in a list item with at most 3 citations (one story) every link
in the item tags every citation; in a table row a cell also takes the links of the cells before it
(a guide row's episode link); a citation with no words before it in its clause (right after a full
stop) takes the previous clause.

- **One claim per block, with its own citation.** Prefer a list item per story, quote or
  appearance over a paragraph with five citations — five citations in one paragraph become five
  moments with the same description.
- **Keep links next to the citations they describe.** In a synthesis sentence that walks through
  several episodes, end each part with its own citation and separate the parts with `;` or full
  stops — `[[Dana]] hosts the first three [c1]; [[Carly]] takes over in EP 4 [c2]` tags c2 with
  Carly only, while `[[Dana]] hosts the first three and [[Carly]] takes over in EP 4 [c1] [c2]`
  tags both citations with both.
- **Link every entity the claim is about**, every time: `- [[Carly]] reads a [[Pig Talk]] letter
about a moose [VAH_0006 00:20:00](/sessions/…?t=1200&to=1260)`. An unlinked name is invisible to
  entity search on that moment.
- **Always give a tight range** (`to=` / `@start-end`) — the stretch where that item is said,
  usually under ~2 minutes, never a whole segment. Moments without an end are merged into clips
  as a fixed-length point.
- **Story first, then a complete index**: tell what no single episode shows — how a bit started
  and escalated, how a story develops, who a person is through their stories — quoting the real
  lines, each sentence cited. Then the index: every moment once, as a full sentence with its
  clock label (blind tests preferred this to synthesis bullets plus by-episode lists, and search
  found as many moments). No two pages hold the same items; the hub's episode guide cites every
  row.
- **No overreach**: a thread across episodes is not a cause, repeated jokes are not an arc; say
  only what the cited ranges show, and in a few words what they don't settle.
- **Aliases on every page** for every _specific_ name the transcript or a person might use
  (nicknames, misspellings, "We're Wrong" for "You're Wrong"). Aliases also tag topics, events and
  transcript lines that mention them, so **no generic aliases**: no bare first names ("Tom",
  "Shane"), no common words or phrases ("the show", "the special", "Producer", "morons"). A topic
  page may keep topical keywords ("Airlines", "Smoking") — tagging those mentions is its job.
- **Fixed sections per page kind**, so a site can pull a page apart by heading (`graph_export`
  chunks carry each section's heading path): recaps `## Summary`, `## Main stories` (a `###` per
  story), `## Iconic moments`, `## Also in this episode`; people, bits and topics `## Summary`,
  `## Iconic moments`, `## Appearances`; hubs `## Summary`, `## Iconic moments`,
  `## Episode guide`. Other sections may sit between them. Each Iconic moments item is one line
  as said, quote last: `- **Title** — [[Speaker]]: "the line" [cite]` (at most 400 characters,
  citing at most 90 s), ready to become a clip or a site moment. Saves and `wiki_lint` list
  departures as `layout`.
- **Headings say what a section is** ("Pig Talk letters", not "Part 2"): they travel with the
  moment and with RAG chunks.
- **Blocks stand alone**: start with the subject's name, not "he" or "this segment"; dates absolute.
- Mark uncertainty in the block itself ("spelling unconfirmed", "As of VAH_0016 …").

## 5. Verify

1. `wiki_lint` — fix its errors (`unresolved` links, `orphans`, `badCitations`,
   `strayBrackets`) and work through its review lists: `proseSeconds` (raw seconds in prose —
   cite the moment instead), `wideCitations` (citations over 180 s outside tables, headings
   included: a stretch, not a moment), `toolWords` ("transcript", "labelled as", "heard as" on a
   page — say the uncertainty in a reader's words), `untaggableNames`, `nameClashes` (a title or
   alias several pages carry: same kind, merge them with `wiki_merge` after reading both;
   different kinds, give one a more specific alias), `layout` (a kind's fixed
   sections, Iconic moments lines, uncited episode guide rows), `tagWarnings` (links that tag
   citations they are not about) and `unheardLinks` (a person linked to a citation whose range
   neither names them nor has them speaking; at most 40 listed, `counts.unheardLinks` has the
   total). `tagWarnings` and `unheardLinks` carry the block's raw `markdown` for a `wiki_patch`
   find. An item checked and right as it is stays; say which in the report. Every save returns
   the saved page's own review items, so writers fix a page right after saving it.
2. `graph_entities {showId}` (or `teamId`) lists every person, bit and topic with its `moments`,
   `topics` and `events` counts and the sessions they fall in, in one call: `moments` > 0, the
   sessions match the notes. `broadNames` lists a title or alias that matches 20% or more (and at least 10) of the
   graph's topics and events — usually a generic alias: remove it. Use `graph_entity` for one entity in depth
   (`related`, first moments). Names under 3 characters never tag
   (except capitals like "AI"); `wiki_lint` lists them as `untaggableNames`. An entity with 0 moments has no cited block linking it — fix the
   pages, not the search.
3. Read each shared page once for repeats (a moment told twice beyond its one index line) and for
   claims its citations don't support.
   For audience coverage, `comments_list {showId, groupBy: "hotspot", covered: true}` adds to
   each hotspot how many wiki citations overlap it (`citations: 0` = nothing written there yet).
4. Spot-check `moments_search` with the questions users will ask (one entity, two entities, a
   phrase) and open a few `startSec`s in the transcript.

## 6. Search moments and clips

| Question                             | Calls                                                                                                                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who/what is X, where does it appear? | `graph_entity {showId, entity: "X"}`                                                                                                                                               |
| Every moment about X                 | `moments_search {showId, entities: ["X"]}`                                                                                                                                         |
| Where X and Y come up together       | `moments_search {showId, entities: ["X", "Y"]}`                                                                                                                                    |
| A theme in anyone's words            | `moments_search {showId, query: "airport stories"}` (add `kinds` to narrow)                                                                                                        |
| Exact quote                          | `moments_search {showId, query: "\"never again\"", kinds: ["transcript"]}`                                                                                                         |
| A supercut                           | `moments_search {…, mergeGapSec: 20, clipsOnly: true}` → pass `clips` (sessionId, startSec, endSec, label) to `compilations_create`; clips stay under `maxClipSec` (default 180 s) |
| Every clip of a show                 | `moments_search {showId, kinds: ["citation"], mergeGapSec: 15, clipsOnly: true}` (page with `offset`)                                                                              |
| Moments the audience flagged         | `comments_list {showId, groupBy: "hotspot"}` (timestamps in YouTube comments; confirm with `transcript_text`)                                                                      |
| A running bit across episodes        | `comments_list {showId, query: "\"bring back\""}` (or `search {kinds: ["comment"]}`); compare sessions                                                                             |
| Cite it in an answer                 | `[label](/sessions/<sessionId>?t=<startSec>&to=<endSec>)`                                                                                                                          |

Whole-graph consumers (graph databases, vector stores) download
`/api/shows/<showId>/export/graph.jsonld`, `graph.jsonl`, `moments.jsonl` or `chunks.jsonl` with a
bearer token, or page through `graph_export` over MCP.

`moments_search` returns compact moments to agents by default (text trimmed to 160 characters,
entities as titles), and a page stops early at about 24,000 characters (continue from
`nextOffset`); pass `compact: false` for the full block, headings and entity ids. `search` is
compact for agents too: lean hits, each session's title and date listed once in `sessions`. When
fewer than 30 moments match every word of a query, moments matching at least half of its words
follow them (`relaxedQuery: true`), whatever the page size, so `total` is the same on every page.
A moment is ranked on its own words first: the page title and the headings above it
also match and lift it ("Age", "Pig Talk letters" make their items findable), but a sentence that
holds none of the words ranks far below one that says them. A citing heading is a moment whose
only text is the heading: it ranks just under a sentence with the same words, and lower the
longer its range. With a query, citations of nearly the same range (one moment cited on a recap,
a person page and a bit page a second apart) come back once, with the other pages in
`alsoCitedBy`. A quoted phrase that is exactly a page's title or alias lists that page's moments.
