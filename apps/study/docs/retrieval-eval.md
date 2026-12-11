# Retrieval eval

`apps/study/server/scripts/retrieval-eval.ts` measures how often Study's search tools put the
pages and passages that answer a question near the top. Run it before and after changing
`wiki_search` (`packages/knowledge/src/ops/search.ts`) or `documents_find`
(`packages/documents/src/ops/documents.ts`), and keep a change only when recall does not drop.
AutoLogger's counterpart, for `search` and `moments_search`, is
`apps/autologger/docs/developers/retrieval-eval.md`.

It calls the two tools the way agents do (HTTP RPC with a personal access token, so the MCP
surface):

| System           | Call                                   | Gold            |
| ---------------- | -------------------------------------- | --------------- |
| `wiki-search`    | `wiki.search {showId: spaceId, query}` | `pages`, `hubs` |
| `documents-find` | `documents.find {spaceId, query}`      | `sections`      |

For each it reads the top 20 results and reports, averaged over the queries that have gold for
it, overall and per query `type`:

- **page@k** (`wiki-search`): the share of the query's gold pages in the top k;
- **doc@k** and **section@k** (`documents-find`): the share of its gold documents, and of its gold
  sections, that a top-k hit falls in. A hit is in a section when its path is the gold path, one
  of that section's parts (`3~2` is part of `3`: long sections are searched in parts) or a
  subsection of it (`3.1`, `3.1~2`): a parent section holds only its intro, so gold `3` means the
  whole branch. A parent of the gold section is not in it;
- **exact@k** (`documents-find`, shown at 10, not gated): as section@k without subsections, so
  how often the very section named is found;
- **hub@k** (`wiki-search`, shown at 5, 10 and 20 when the set has `hubs`, not gated): the share
  of the query's gold topic hubs that a top-k page reaches — the hub page itself, a page whose
  `**Hub:**` line names it, or a `theme` page covering pages filed under it (its `hubs`). It measures breadth for thematic questions, whose answer spans hubs;
- **mrr**: the reciprocal rank of the first gold hit (0 when none is in the top 20; for
  `wiki-search`, of a gold page: hubs have no mrr),

for k = 1, 3, 5, 10 and 20.

## Query set

One JSON object per line ([example](../server/scripts/retrieval-eval/example.jsonl)):

```json
{
  "id": "tools-paraphrase",
  "type": "paraphrase",
  "query": "a tool's output keeps flooding the context window, what limits should it have",
  "spaceId": "spc_…",
  "pages": ["Designing search tools for agents"],
  "sections": [
    { "url": "https://www.anthropic.com/research/writing-tools-for-agents", "path": "3.4" }
  ]
}
```

- `pages`: titles (or aliases) of the wiki pages that answer it, resolved with `wiki.get`.
- `sections`: the document URL and outline path (`documents_read` shows the outline) of each
  passage that answers it, resolved with `documents.list`. Titles and URLs, not ids, so one set
  runs against any database holding the space. Name the narrowest section that answers: its
  subsections count as hits too, so a top-level section accepts any passage under it. Give
  `"subsections": false` when the answer is the section's own text and its subsections are about
  something else, and for a PDF whose outline numbers unnumbered headings by counter ("3" may
  not be the parent of "3.1" there).
- `hubs`: titles of the topic hubs a **thematic** question's answer spans (questions about the
  whole space or across topics: "what are the main risks of running agents in production"). List
  every hub a complete answer needs; `pages` may name a few key pages besides.
- Lines starting with `//` are skipped (comments).
- At least one of `pages`, `hubs` and `sections`. A query without `sections` is left out of `documents-find`'s means,
  and one with neither `pages` nor `hubs` out of `wiki-search`'s (a query with only `hubs` counts
  toward hub@k, not page@k or mrr).
- `type`: mix **paraphrases** (no words in common with the answer: what search by meaning is
  for), **keyword** questions (names, identifiers, rare words), **vague** ones and **thematic**
  ones (with `hubs`). A low hub@10 on thematic queries says one ranked search can't answer them:
  agents should use `wiki_communities` and the `study:survey` skill. Hold some
  out: don't tune on the queries you report.
- Write the gold by reading the pages and documents, not from search results, or the set only
  measures what search already finds.

Keep real query sets, with their baselines, out of this repo (the private eval-data repository
holds the one for the RAG space).

## Run

Start Study with the space loaded (see [study.md](study.md)) and get a token for an account that
can read the space. From `apps/study/server`:

```bash
export STUDY_TOKEN=…                          # never commit or print it
node scripts/retrieval-eval.ts --url http://localhost:5183 \
  --queries ~/evals/space.jsonl --out ~/evals/out-$(date +%F) \
  --write-baseline ~/evals/space.baseline.json   # the first time
node scripts/retrieval-eval.ts --url http://localhost:5183 \
  --queries ~/evals/space.jsonl --out ~/evals/out-after \
  --baseline ~/evals/space.baseline.json         # after a change
```

It prints a table per system, writes `report.json` (means and per-query scores) to `--out`, and
caches every ranking and every resolved title and URL in `<out>/cache.json`: running again with
the same `--out` re-scores without calling the server (`--refresh` calls it again; use it too
after renaming a gold page or re-ingesting a document, since resolved ids are cached).
`--systems wiki-search` runs one system.

With `--baseline` it exits 1 when `page@10` (`wiki-search`) or `doc@10` / `section@10`
(`documents-find`) falls more than `--max-drop` (default 0.02) below the baseline, and names the
drops; exit 2 is bad input, a failed call, or a baseline from another query set (it keeps a hash
of the queries, the gold and the scoring rule, so a baseline written before a metric changed
meaning, such as section@k counting subsections, is refused: write it again) or without a system
the run has. Update the baseline (`--write-baseline`) only for a change you mean to keep.
