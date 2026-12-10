---
name: research-wiki
description: Runs the Study research-wiki pipeline over the `study` MCP server — triages new sources, reads each new or changed document or recording into a source page and quote-cited claims, synthesizes practice, pattern, risk and decision pages per topic hub, lints until clean, and builds gated skill and agent pages from the claims. Use when the user says "update the research wiki", "build the wiki for this space", "refresh the space", "process the new sources" or "new talks", "run the research update" (or the research_update prompt), "turn these practices into skills", or asks for a scheduled Study run.
argument-hint: "<space> [hubs: <titles>] [budget: <n sources>] [stages: intake,read,synthesize,lint,skills]"
---

# Research wiki pipeline

A Study space holds trusted **sources** (documents and recordings) and a wiki built from them:
`source` pages, **claims** on practice/pattern/risk pages, `decision` and `concept` pages per
topic hub, and `skill`/`agent` pages whose every instruction cites a claim. A person approves
sources, new hubs and each skill version in the web app; agents never can.

Before starting, read [pages.md](pages.md) (page layouts, the claim line, citations, copyright,
claim anchors). Hand its section names to agents instead of restating them. The skill stage also
uses [skills.md](skills.md).

When the `research_update` MCP prompt is invoked, follow this skill instead.

**Connection.** Use the `study` MCP server (tools `mcp__study__*`). Without it (a headless or
scheduled run), call the same ops with `node apps/study/scripts/rpc.mjs <op> '<json>'`, with
`STUDY_URL` and `STUDY_TOKEN` set: same tools, inputs and access. See
`docs/developers/study.md` → "Connecting an agent". Never print, log or write the token.

**Agents.** `source-reader`, `synthesizer` and `skill-builder` live in `apps/study/.claude/agents`.
They load when Claude Code starts in `apps/study`. If they are not listed, spawn
`general-purpose` agents and give each the body of the agent file as its brief. Those agents
have every tool, so start each brief with the agent's "Write ONLY …" rule.

## Scope controls

Parse these from the arguments. Ask only when the space is ambiguous.

- **Hubs.** A subset of the space's topic map (`spaces_get` → `topicMap`). Default: all of them.
  Only pages under these hubs are written.
- **Source budget.** The maximum number of documents and recordings read in this run. Default
  25. A first run is a **pilot**: about 25 sources across 3 hubs, then stop and report. Rank
  candidates by trust tier (primary first), then by relevance to the chosen hubs
  (`documents_find`), then by date (newest first). Carry over anything past the budget to the
  next run, and list it in the report.
- **Stages.** All by default. A scheduled run usually does intake → read → synthesize → lint,
  and runs skills only for pages whose cited claims changed.

Tell the user the plan before Read: space, hubs, sources chosen and carried over, and agents.
Estimate about 40k tokens per document and 60k per hub synthesis. In a **scheduled or headless
run** nobody is there to answer: write the plan to `plan.md` and continue, and in the Skills
stage only revise existing pages (never draft new ones).

## 0. Plan

1. `spaces_list` → `spaces_get {spaceId}`: topic map, your access (write is needed).
2. Existing wiki: `wiki_list {showId: spaceId, include: "summary", limit: 200}` (page through
   `nextOffset`). `showId` is the space id in every `wiki_*` tool. The summary of a `source`
   page is its metadata line, including `**Snapshot:**`. Run `wiki_lint {showId: spaceId}` once
   now: its `study.docCitations` and `study.skills` feed Read and Skills.
3. Documents: `documents_list {spaceId, status: "approved"}`, paged (`limit` 200, `offset`).
4. **Topic hubs.** A space has exactly one `hub` page (its main page, with `## Topics`). Create
   it if missing. Each topic-map entry is a `concept` page titled exactly as the entry. That page
   indexes the hub's pages, and the main hub's `## Topics` links it. Create the missing topic
   pages for the chosen hubs (pages.md → Topic hub) and patch them into `## Topics`.
   `## Topics` lists every topic-map entry, so in a run that covers only some hubs (a pilot)
   its links to the topics not covered stay unresolved in `wiki_lint`. That is expected: don't
   create empty topic pages to silence them; list them in the report as "not covered yet".
5. **Page list.** For each chosen hub, list its existing practice, pattern, risk and decision
   pages. On a first run, add 3–6 likely practice and risk titles per hub, drawn from the topic
   and from `documents_find` over the approved documents. Give every page exactly one hub; a
   page that spans several topic-map entries (common for agent and orchestration pages) goes
   under the one it serves most, and its body says so in a sentence linking the others
   (pages.md → Hub line). Then
   **create a stub for every claim page on the list that does not exist yet** (pages.md →
   Claim page stub). Readers only append to existing pages and never create them; `wiki_upsert`
   on an existing title overwrites it, so parallel creates would lose claims.
6. Notes folder: `<scratchpad>/research-wiki/<spaceId>/`. It holds:
   - `plan.md`: hubs, the page list with each page's hub, sources chosen and carried over;
   - one `<documentId|recordingId>.md` per reader;
   - a work folder `w-<agent>/` per agent.

## 1. Intake

Agents propose; a person approves.

1. `jobs_list {spaceId, status: ["queued","running"], waitSec: 30}` until the list is empty
   (each call holds until a listed job changes status; no sleep loop). For one document, add
   `documentId`. Then check fetch results (Failure handling → fetches): retry a document whose
   `fetchError` looks transient with `documents_refetch {documentId}` once, and wait again.
2. `documents_list {spaceId, status: "proposed"}`: feed items and agent proposals waiting for a
   person (arXiv queries propose dozens, many off-topic). Triage each with
   `documents_note {documentId, note, topic}`: `note` says what it is and why to approve or
   reject it (for example "off-topic: protein folding, not agents" or "relevant: primary eval
   of tool-use retries"), `topic` is the hub it would feed, as titled in the topic map, or
   `"off-topic"`. The web app's proposal queue shows these notes, so a person can decide
   quickly. You cannot approve or reject. Do not read proposed documents as evidence.
3. Gaps. When a chosen hub has fewer than 3 primary or reputable sources, find candidates
   (`documents_find`, the hub's pages) and `documents_propose {spaceId, url, note}` them. The
   note says why the document matters. Propose an allowlist source (a feed, domain or arXiv
   query) with `spaces_proposeSource` only when a run keeps finding the same domain.
4. **Recordings** [recordings]. List the space's recordings and import requested talks (a YouTube
   video or playlist) with `recordings_importYoutube` / `recordings_importPlaylist`. Wait with
   `jobs_list` (kinds `youtube_import`, `transcribe`, `waitSec: 30`). See pages.md → Recordings. If no recording
   tools are listed, skip recordings and say so in the report.
5. **Delegated approval (an option, never the default).** Approving is a person's trust
   decision, so the token cannot do it (`documents.approve` is web only). By default,
   approvals wait and the report lists them. The user may delegate it for a run:
   - The delegation must be stated in this conversation, in this run. A standing instruction or
     a scheduled run does not count.
   - First show the user the triaged list. Approve only the documents they confirm, or a rule
     they state (for example "primary and reputable, on-topic").
   - Approve in the web app's **Sources → Proposed** screen, in a browser signed in as the user
     (the `agent-browser` skill, or Claude in Chrome).
   - Never approve a document that is off-topic, paywalled or community-tier unless the user
     named it.
   - List every approval in the report.
6. Wait for the new fetches (step 1) before Read.

## 2. Read: one agent per new or changed source

**New** is an approved document, or a transcribed recording, with no `source` page. **Changed**
is a document whose `latestSnapshotId` differs from the `**Snapshot:**` its source page records
(compare against the summaries from step 0.2), or one that the step 0.2 lint lists under
`study.docCitations` as `changed`/`gone`/`stale_snapshot`.
`documents_diff {documentId}` tells which sections changed.

Run `source-reader` agents, one source each, 4–6 at a time, within the budget. Pass:

- spaceId, documentId (or recordingId) and new/changed;
- the page list for the chosen hubs (claim pages, all existing after step 0.5, with their hubs);
- the notes folder and the agent's work folder;
- today's date.

Each returns its source page, the claims it added or re-cited, candidate pages (in its notes),
and problems. Readers may append claims to claim pages in parallel (pages.md →
Appending claims). Only synthesizers rewrite them.

## 3. Synthesize: one agent per hub

First collect the readers' candidate pages from `<notes>/*.md`. Merge duplicates by title and
assign each candidate to exactly one hub in `plan.md`. Candidates outside the chosen hubs wait
for the next run. No page has two writers.

Run `synthesizer` agents, one hub each, 2–3 at a time. Pass: spaceId, the topic page title, its
pages, the candidates assigned to it, the reader notes that mention them, the notes folder and
the work folder. A synthesizer:

- merges duplicate claims and fixes anchors (pages.md → Claim anchors);
- sets statuses: `contested` when sources disagree, `superseded` when a newer primary source
  replaces advice;
- fills `applies` (models, SDK and API versions) and the Summary;
- writes decision pages for real trade-offs, and risk pages from failure modes;
- updates the topic page;
- rewrites the readers' `→ [[Page]]: …` lines on source pages to the anchors it set (the one
  edit it makes on source pages).

It returns the claims whose text or status changed (these drive the Skills stage), proposed new
hubs, and practices worth packaging as skills.

New hubs need a person: the topic map changes only in the web app (`spaces.update`). List them
in the report. Do not create their pages.

## 4. Lint

`wiki_lint {showId: spaceId}`. Fix and repeat until the counts stop dropping. Work in batches
with `wiki_patch`, delegating per hub when the list is long:

- `unresolved`, `orphans`, `layout`;
- `study.docCitations`: for `moved`/`changed`, check with `documents_locate`, then re-quote or
  re-save. For `gone`, re-read the section and re-cite, or drop the citation (a claim left
  without a primary or reputable citation, or two community ones, becomes weak). For
  `stale_snapshot`, save the page again;
- `study.claims` (malformed, weak, stale);
- `study.longQuotes` (paraphrase).

Items that are right as written (for example a claim with only one community source, left
weak and listed) stay. Explain each one in the report. `study.skills` is the Skills stage's
checklist.

## 5. Skills

Work comes from two places:

- **Existing pages:** the source of truth is `wiki_lint` → `study.skills`. Revise or re-gate
  every skill or agent page it lists with a missing, stale or failed gate or a versions issue.
  The synthesizers' `changed claims` only explain why.
- **New pages:** the practices the synthesizers flagged. Ask the user before drafting new
  skills (never in a scheduled run). Revising existing ones needs no confirmation.

**Claim pages are frozen during this stage.** Any claim edit makes the gates of every page
citing it stale. A builder's `claims needing work` waits for the next run's Synthesize stage.

Run one `skill-builder` per skill or agent page, 2–3 at a time. Pass: spaceId, the page title
(new or existing), the practice pages and claims it builds on, the space's risk pages, the
notes folder and work folder. Each one:

- drafts or revises the page per skills.md;
- writes eval cases and runs them with `claude plugin eval`;
- does the security review (from the wiki's risk pages);
- records `evals` and `security` with `wiki_recordGate`;
- leaves a draft plugin tree in its work folder.

Subagents cannot start agents, so **you** run the other two checks on each builder's draft
plugin, as soon as that builder returns:

- **trigger:** the `plugin-dev:skill-reviewer` agent on `<work>/plugin/skills/<name>/SKILL.md`,
  together with the builder's trigger-case results;
- **validation:** the `plugin-dev:plugin-validator` agent on `<work>/plugin`.

Record both with `wiki_recordGate` against the same revision (skills.md → Gates). If a reviewer
finds a real problem, send it back to that builder (SendMessage) to fix. The fix is a new
revision, so the builder re-runs and re-records `evals` and `security`, and you re-run trigger
and validation. If the plugin-dev agents are not installed, review against their checklists
yourself and say so in `details`.

A gate that fails is recorded as `fail` with details, never retried into a pass by weakening
the evals.

Afterwards, `wiki_lint` again. `study.skills` for each page should list only `approval`.

## 6. Report

In chat, and as `<notes>/report.md`:

- **Sources:** read (new and changed), carried over past the budget, failed (with why).
- **Pages:** created and updated per hub; claims added, contested and superseded; claims
  appended but not yet synthesized (a run that read sources but stopped before Synthesize).
- **Lint:** final counts, and items left as written with the reason.
- **Skills:** each page with its revision, gate results (and run ids), and remaining issues.
- **Needs a person (web app):**
  - proposed documents (their triage notes are on each document: summarize the counts per
    topic and off-topic), or the approvals made under delegation;
  - topics of the main hub not covered by this run (its unresolved `## Topics` links);
  - proposed allowlist sources and new hubs;
  - skill and agent versions ready to approve;
  - then export.
- **Undo:** every write is in `changes_list {spaceId}` and can be reverted with
  `changes_revert`. A person can also restore any page revision in the web app.

## Copyright

Quotes are at most 2 sentences and about 50 words; everything else is paraphrase (pages.md →
Copyright). Lint (`longQuotes`, the skill copyright gate) blocks export otherwise.

## Batching

- Read many pages in one call: `wiki_list {include: "body", kind, limit}`. Find exact lines for
  a patch with `wiki_list {find}` instead of reading pages.
- `documents_read` returns the whole outline every time. Read sections in pages of up to
  `maxChars: 60000`, following `nextSection`. Don't re-read; use `documents_find` for
  targeted lookups.
- `wiki_patch` takes many `edits` in one call, applied atomically. Prefer it to re-sending a
  body. Long bodies go up as files: `wiki_createUpload`, then `curl -sfT <file> <uploadUrl>`
  and `bodyUploadId`. Headless runs can use `rpc.mjs --file bodyMd=<file>` instead.
- Issue independent reads in one message (parallel tool calls). Start all of a stage's agents
  in one message.
- `wiki_recordGate` allows at most 30 results per page per hour. Record each gate once per
  revision.

## Failure handling

- **Fetch or extract failed** (`documents_list` → `fetchError`; `jobs_list` → `failed`, with
  `documentId`): retry once with `documents_refetch {documentId}` (it refuses with `conflict`
  while a fetch is still queued or running: wait instead), then wait with `jobs_list
  {documentId, status: ["queued","running"], waitSec: 30}`. If it fails again, skip the source
  and report it. Don't re-propose it.
- **Every fetch fails** (or nearly every one, across different sites, with the same error):
  suspect the system, not the sources — a broken worker, extraction or network, not dozens of
  bad pages. Stop the run before Read, don't retry in a loop, and report the error text and
  the affected document ids so a person can fix the deployment. Then `documents_refetch` them
  once it is fixed.
- **No text yet** (`snapshot: null`): wait with `jobs_list {documentId, waitSec: 30}`, at most 5
  minutes, then carry it over.
- **`conflict`** on a save: re-read, redo the edit with `baseRevision`, and retry once. A
  conflict with a person's edit wins for the person: report it.
- **`not_found`**: wrong id or no access. Re-list; don't guess ids.
- **A failed agent:** retry once with the same brief. Then mark its source or hub failed in the
  report and continue.
- **Rate limits:** `rpc.mjs` retries 429, 502, 503 and 504 itself. The gate cap
  (`wiki_recordGate`: 30 per page per hour) answers `conflict` naming the cap: wait, and don't
  retry it like an edit conflict.
- **Anything you undo** goes through `changes_revert` (only agents' changes). Never undo a
  person's change.
- **Tool problems** (a tool missing, failing, or costing far too many calls): note them in the
  report with the call that failed.
