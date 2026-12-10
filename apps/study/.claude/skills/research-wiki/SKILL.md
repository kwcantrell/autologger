---
name: research-wiki
description: The research-wiki pipeline for a Study space — intake of new feed items and proposed sources, one read per new or changed document or recording (source pages and quote-cited claims), synthesis into practice, pattern, risk and decision pages per hub, wiki_lint until clean, then skill and agent pages built from the claims with evals and recorded gates, and a report of what needs a person's approval. Use when the user wants to build, fill out or refresh a Study space's wiki from its sources, process new documents or talks, run the scheduled research update, or turn the space's practices into Claude Code skills and agents.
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

**Connection.** Use the `study` MCP server (tools `mcp__study__*`). Without it (a headless or
scheduled run), call the same ops with `node apps/study/scripts/rpc.mjs <op> '<json>'`, with
`STUDY_URL` and `STUDY_TOKEN` set: same tools, inputs and access. See
`docs/developers/study.md` → "Connecting an agent". Never print, log or write the token.

**Agents.** `source-reader`, `synthesizer` and `skill-builder` live in `apps/study/.claude/agents`.
They load when Claude Code starts in `apps/study`. If they are not listed, spawn
`general-purpose` agents and give each the body of the agent file as its brief.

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
Estimate about 40k tokens per document section-read and 60k per hub synthesis.

## 0. Plan

1. `spaces_list` → `spaces_get {spaceId}`: topic map, your access (write is needed).
2. Existing wiki: `wiki_list {showId: spaceId, include: "summary", limit: 200}` (page through
   `nextOffset`). `showId` is the space id in every `wiki_*` tool.
3. **Topic hubs.** A space has exactly one `hub` page (its main page). Each topic-map entry is a
   `concept` page titled exactly as the entry. That page indexes the hub's pages, and the main
   hub links it. Create missing topic pages for the chosen hubs (pages.md → Topic hub).
4. Notes folder: `<scratchpad>/research-wiki/<spaceId>/`. It holds `plan.md` (hubs, page list
   with each page's hub, sources chosen), one `<sourceId>.md` per reader, and a work folder
   `w-<agent>/` per agent.

## 1. Intake

Agents propose; a person approves.

1. `jobs_list {spaceId, status: ["queued","running"]}`. Wait (poll every 10–20 s) until no
   `doc_fetch`/`doc_extract` job is pending.
2. `documents_list {spaceId, status: "proposed"}`: feed items and agent proposals waiting for a
   person. For each, write a one-line triage note: what it is, which hub it serves, and whether
   it is primary, reputable or community. Do not read proposed documents as evidence.
3. Gaps. When a chosen hub has fewer than 3 primary or reputable sources, find candidates
   (`documents_find`, the hub's pages) and `documents_propose {spaceId, url, note}` them. The
   note says why the document matters. Propose an allowlist source (a feed, domain or arXiv
   query) with `spaces_proposeSource` only when a run keeps finding the same domain.
4. **Recordings** [recordings]. List the space's recordings and import requested talks (a YouTube
   video or playlist). Wait for transcription with the jobs tool. TODO(recordings): the exact
   tool names, from the `study-recordings` branch. See pages.md → Recordings.
5. **Delegated approval (option, never the default).** Only when the user has said, in this
   run, that you may approve sources for them: open the web app as the user (the browser
   session they signed in), go to **Sources → Proposed**, and approve the documents you
   triaged as primary or reputable and on-topic. Never approve one that is off-topic, paywalled
   or community-tier. List every approval in the report. The token cannot approve
   (`documents.approve` is web only). Otherwise approvals wait, and the report lists them.
6. Wait for the new fetches (step 1) before Read.

## 2. Read: one agent per new or changed source

**New** is an approved document, or a transcribed recording, with no `source` page. **Changed**
is a document whose `latestSnapshotId` differs from the `**Snapshot:**` its source page records,
or one that wiki_lint lists under `study.docCitations` as `changed`/`gone`/`stale_snapshot`.
`documents_diff {documentId}` tells which sections changed.

Run `source-reader` agents, one source each, 4–6 at a time, within the budget. Pass:

- spaceId, documentId (or recordingId) and new/changed;
- the page list for the chosen hubs, with existing claim pages and their hubs;
- the notes folder and the agent's work folder;
- today's date.

Each returns its source page, the claims it added or re-cited, candidate pages it did not
create, and problems. Readers may append claims to claim pages in parallel (pages.md →
Appending claims). Only synthesizers rewrite them.

## 3. Synthesize: one agent per hub

Run `synthesizer` agents, one hub each, 2–3 at a time. No page has two writers: give each page
in `plan.md` to exactly one hub. Pass: spaceId, the topic page title, its pages, the reader
notes that mention them, the notes folder and work folder. A synthesizer:

- merges duplicate claims and fixes anchors (pages.md → Claim anchors);
- sets statuses: `contested` when sources disagree, `superseded` when a newer primary source
  replaces advice;
- fills `applies` (models, SDK and API versions) and the Summary;
- writes decision pages for real trade-offs, and risk pages from failure modes;
- updates the topic page.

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

Items that are right as written (for example a claim with only community sources, marked
contested) stay. Explain each one in the report. `study.skills` is the Skills stage's checklist.

## 5. Skills

Candidates are practices the synthesizers flagged, plus existing skill/agent pages that cite a
claim that changed (`wiki_list {showId, kind: "skill"}` and `"agent"`, include body; match their
`[[Page#claim-N]]` links). Ask the user before drafting new skills in a pilot. Revising
existing ones needs no confirmation.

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
- **Pages:** created and updated per hub; claims added, contested and superseded.
- **Lint:** final counts, and items left as written with the reason.
- **Skills:** each page with its revision, gate results (and run ids), and remaining issues.
- **Needs a person (web app):**
  - proposed documents with triage notes, or the approvals made under delegation;
  - proposed allowlist sources and new hubs;
  - skill and agent versions ready to approve;
  - then export.
- **Undo:** every write is in `changes_list {spaceId}` and can be reverted with
  `changes_revert`. A person can also restore any page revision in the web app.

## Copyright

Quotes are at most 2 sentences and about 50 words, copied exactly from `documents_read`. Use
the shortest span that carries the claim, and paraphrase everything else. Never paste snapshot
text into pages, notes that leave the machine, or skills. Lint (`longQuotes`, the skill
copyright gate) blocks export otherwise.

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

- **Fetch or extract failed** (`documents_list` → `fetchError`; `jobs_list` → `failed`): skip the
  source and report it. Don't re-propose it.
- **No text yet** (`snapshot: null`): wait with `jobs_list`, at most 5 minutes, then carry it over.
- **`conflict`** on a save: re-read, redo the edit with `baseRevision`, and retry once. A
  conflict with a person's edit wins for the person: report it.
- **`not_found`**: wrong id or no access. Re-list; don't guess ids.
- **A failed agent:** retry once with the same brief. Then mark its source or hub failed in the
  report and continue.
- **Rate limits** (429, gate cap): back off and continue with other work. `rpc.mjs` retries
  429/5xx itself.
- **Anything you undo** goes through `changes_revert` (only agents' changes). Never undo a
  person's change.
- **Tool problems** (a tool missing, failing, or costing far too many calls): note them in the
  report with the call that failed.
