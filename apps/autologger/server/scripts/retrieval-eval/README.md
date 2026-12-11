# Retrieval eval query sets

`example.jsonl` is the format for `scripts/retrieval-eval.ts`. Query sets with gold ranges from
a real show stay out of the repo (they quote the show's content and point at one server's
session ids): keep them next to your dev data and a baseline with them. How to write one and
run the eval: `apps/autologger/docs/developers/retrieval-eval.md`.
