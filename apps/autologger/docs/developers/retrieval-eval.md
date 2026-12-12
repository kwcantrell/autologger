---
title: Retrieval eval
section: developers
order: 37
description: Measure how well search and moments_search find the ranges that answer a question — session and range recall at 5, 10, 20 and 30 over a query set with gold ranges, compared with a baseline.
---

# Retrieval eval

`apps/autologger/server/scripts/retrieval-eval.ts` measures how often the search tools put the
ranges that answer a question near the top. Run it before and after changing ranking in
`search` or `moments_search` (the tuned constants in `server/src/ops/moments.ts`, the embedding
model, the window size) and keep the change only when recall does not drop.

It compares three systems, called the way agents call them (HTTP RPC with a personal access
token, so the MCP surface and its compact results):

| System            | Call                                        |
| ----------------- | ------------------------------------------- |
| `search`          | `search {showId \| teamId, query}`          |
| `moments-words`   | `moments.search {…, query, meaning: false}` |
| `moments-meaning` | `moments.search {…, query, meaning: true}`  |

For each it reads the top 30 results and reports, averaged over the queries:

- **session recall@k**: the share of the query's gold sessions that any of the top k results
  points at;
- **range recall@k**: the share of its gold ranges that a top-k result overlaps (same session,
  ranges overlapping within `--tolerance` seconds, default 5; a result without an end counts as
  a point);
- **hitSec@k**: the mean length in seconds of the top k's results that have an end. Any overlap
  counts for range recall, so a long result (a whole topic) finds a range easily: read range
  recall together with hitSec, and distrust a recall gain that comes with much longer hits.

for k = 5, 10, 20 and 30.

## Query set

One JSON object per line ([example](https://github.com/nrvo-ai/nrvo/blob/main/apps/autologger/server/scripts/retrieval-eval/example.jsonl)):

```json
{
  "id": "884-paraphrase-1",
  "query": "…",
  "showId": "shw_…",
  "gold": [{ "episode": "884", "startSec": 781.4, "endSec": 851.0 }]
}
```

- `showId` or `teamId` (exactly one): the scope searched.
- `gold`: the ranges that answer it, in seconds from the session start (`transcript_text`'s `@`
  stamps), each with `sessionId`, or `episode` when the query has a `showId`.
- Mix the kinds of question agents get: **paraphrases** (no words in common with the
  transcript: what search by meaning is for), **keyword** questions (names, rare words) and
  **vague** ones ("the part about feeling bad on purpose"). Hold some out: don't tune constants
  on the queries you report.
- Write the gold ranges by reading the transcript, not from search results, or the set only
  measures what search already finds.

Query sets from a real show quote its content and name its server's session ids: keep them out
of the repo, with their baseline, next to your dev data.

## Run

Start the dev stack with embeddings (`EMBED_URL`, see [Knowledge graph](/docs/developers/knowledge-graph))
and wait for the `embed` jobs, then create a personal access token (dev login, then the `tokens.createPat` op; revoke it afterwards). From
`apps/autologger/server`:

```bash
export AUTOLOGGER_TOKEN=alp_…                 # never commit or print it
node scripts/retrieval-eval.ts --url http://localhost:5173 \
  --queries ~/evals/show.jsonl --out ~/evals/out-$(date +%F) \
  --write-baseline ~/evals/show.baseline.json  # the first time
node scripts/retrieval-eval.ts --url http://localhost:5173 \
  --queries ~/evals/show.jsonl --out ~/evals/out-after \
  --baseline ~/evals/show.baseline.json        # after a change
```

It prints the tables, writes `report.json` (totals and per-query scores) to `--out`, and caches
every ranking in `<out>/cache.json`, keyed by server URL, system, scope and query: running again
with the same `--out` re-scores without calling the server (`--refresh` calls it again). Query
lines are checked first: numeric `startSec` ≥ 0, `endSec` ≥ `startSec`, unique `id`s. `--systems search,moments-meaning` runs a subset.

With `--baseline` it exits 1 when session or range recall@10 of any system falls more than
`--max-drop` (default 0.02) below the baseline, and names the drops; exit 2 is bad input, a
failed call, or a baseline that doesn't fit the run (another query set — the baseline keeps a
hash of the queries and gold ranges —, another `--tolerance`, or a system it lacks). Update the
baseline (`--write-baseline`) only for a change you mean to keep.
