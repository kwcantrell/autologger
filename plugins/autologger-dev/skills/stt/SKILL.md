---
name: stt
description: Run the stt evaluation or change apps/stt, the self-hosted speech-to-text service — measure quality and speed on the dev episodes (WER vs Deepgram and corrected transcripts, diarization, speaker turns, RTF), change a model, decoding setting or pipeline stage, or the stt side of the AutoLogger ↔ stt contract. Use for "how good/fast is stt", "run the eval", stt vs Deepgram, before/after a model change, a new run field, job option or error code. Not for AutoLogger's transcript storage, edits or review lists (use `autologger-dev:transcripts-module`).
argument-hint: "<eval | contract change | model or pipeline change>"
---

# stt

Read `apps/stt/CLAUDE.md` first: layout, commands, GPU and memory etiquette, the read-only rule
for dev data, never committing `data/`.

## Pick the recipe

| Task                                                                               | Read                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Measure quality or speed, compare with Deepgram or a previous tag                  | [eval.md](eval.md)                                                                                                                                                                                   |
| A run field, span kind, flag bit, output, job option, error code or status changes | [contract-change.md](contract-change.md) (stt half) and `autologger-dev:transcripts-module` [transcript-run-contract.md](../transcripts-module/transcript-run-contract.md) (AutoLogger half); one PR |
| A model, decoding setting or pipeline stage changes                                | below, then [eval.md](eval.md) before and after                                                                                                                                                      |

## Changing a model or pipeline stage

1. New models go behind the backend interface (`src/stt/backends/base.py`) and are chosen in
   `registry.py`. Keep model imports lazy so CPU tests never import torch or NeMo; anything that
   needs models is `@pytest.mark.gpu`.
2. Record the choice and why in `apps/stt/docs/models.md`.
3. Measure before switching the default: run the evaluation on the previous default and on the
   change (same episodes, same profile), and for diarization changes also the listen-check score.
4. Bump `__version__` in `src/stt/__init__.py` when output can change (it is part of
   `modelVersion` on every run).

## Running the evaluation: inline or the agent

- **Inline**: rescoring existing runs (`--skip-run`), one `evaluate.py` error dump, or a
  listen-check score. Output is short.
- **Agent `autologger-dev:stt-eval-runner`**: any run that transcribes episodes. It keeps the
  long logs out of this context and returns the table and a few error examples. Start **one at a
  time** (the GPU is shared; two heavy runs can swap the machine). Brief it with: the git
  commit or branch to evaluate, the tag name, the episodes (or "all fetched"), the profile and
  options (`--quality`, `--style`, `--set`), and the baseline tag to compare with.
- Stop when the before/after numbers for the question asked are in hand; re-run only to fix a
  failed episode, at most twice.

## Verify and report

`.venv/bin/python -m pytest` (CPU) and `.venv/bin/ruff check src tests scripts` from `apps/stt`;
`-m gpu -s` after model changes. Report the eval table against the baseline, what changed, and
3-5 concrete error examples. Never commit anything under `data/`.
