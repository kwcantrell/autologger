---
name: stt-eval
description: Measure ~/stt (apps/stt) transcription quality and speed on real podcast episodes from the local AutoLogger dev stack — WER against Deepgram and against agent-corrected transcripts, diarization agreement, confidence calibration and real-time factor. Use before and after changing a model, decoding setting or pipeline stage, when asked "how good/fast is stt", or to compare stt with Deepgram.
---

# Evaluate stt on real episodes

All commands run from the stt project directory. Nothing here writes to AutoLogger.

## 1. Pick episodes (read-only SQL)

Dev Postgres: `postgres://autologger:autologger@localhost:54329/autologger` (start only
postgres and s3 with `docker compose -f compose.dev.yaml up -d` in the AutoLogger root if down).

- Raw Deepgram baselines: team `YMH-import-base` (`team_g4m2qc1534jc3d`), 6 shows × 3 episodes.
- Cleaner references: other teams' copies of the same episodes where `transcript_segments.edited`
  is true (agents fixed text and speaker names). Find them by title:

```sql
select tm.name, s.id, s.title, count(*) filter (where t.edited) edited, count(distinct t.speaker) spk
from transcript_segments t join sessions s on s.id = t.session_id join shows sh on sh.id = s.show_id
join teams tm on tm.id = sh.team_id where s.title like 'Tom Talks - Ep18%' group by 1,2,3 order by 4 desc;
```

Pick a spread: 2-speaker interview, 2-3 host banter, a crowded episode (4+ speakers, clips).

## 2. Fetch (read-only; keys from AutoLogger's .env at runtime, never copied)

```sh
.venv/bin/python scripts/fetch_eval.py --env-file ../../.env \
  tomtalks18=ses_8a652vrx767c54:ses_6syk4gya37qen5 bears30=ses_z3z7a006hf8dj7:ses_qd8nece3vs7nec
```

(`--env-file` points at the AutoLogger root `.env`; from `~/stt` before the move it was
`/home/ymh/autologger/.env`.) Writes `data/eval/<name>/{audio.*,deepgram.json,clean.json,meta.json}`.

## 3. Profiles (optional, read-only)

```sh
.venv/bin/python scripts/build_profile.py --out-name profile_all.json             # vocabulary from AutoLogger data
.venv/bin/python scripts/build_profile.py --out-name profile_allc.json --corrections <tag>   # + corrections learned from runs <tag>
```

## 4. Run and score

```sh
nvidia-smi                                              # GPU shared with Ollama: check it's free
.venv/bin/python scripts/run_eval.py --tag mychange     # all fetched episodes, with Deepgram's key terms
.venv/bin/python scripts/run_eval.py --tag base --skip-run   # rescore existing runs only
```

Logs go to `data/runs/<tag>_<name>.log`; the script prints one JSON row per episode and a
Markdown table. Use the `stt-eval-runner` agent to keep that output out of the main context.

For many episodes or configurations, load models once and score afterwards:

```sh
.venv/bin/python scripts/batch_runs.py --tag v2 --profile profile_allc.json [--outputs words] [--quality accurate --style verbatim]
.venv/bin/python scripts/run_eval.py --tag v2 --skip-run
.venv/bin/python scripts/summarize.py base v2        # word-weighted comparison of tags
```

Accurate mode (66 GB model): run it under a memory watchdog that kills only your process:

```sh
cmd & P=$!; while kill -0 $P 2>/dev/null; do a=$(awk '/MemAvailable/{print int($2/1048576)}' /proc/meminfo); [ $a -lt 10 ] && kill -9 $P; sleep 2; done
```

## 5. Read the numbers honestly

- `werVsDeepgram` is disagreement with Deepgram, not error: style differences count (Parakeet
  writes "going to" and drops repeated words and backchannels like "yeah"/"mhmm"). The scorer
  normalizes with Whisper's English normalizer plus `STYLE` in `scripts/evaluate.py`.
- `cleanWer*`: the same after removing fillers, backchannels and 1-6 word repeats on both
  sides (a style-insensitive view; false starts still count).
- `termRecall*`: vocabulary names in the reference that stt also wrote within ±1 s.
- `werEdited` / `dgWerEdited`: both against agent-corrected segments only (a few hundred to
  ~1000 words per episode). The corrections were made on Deepgram's output, so this favours
  Deepgram's wording; small samples, so look at the errors (step 5), not just the number.
- `diarAgree` vs `dgDiarAgree`: word-time-weighted agreement with corrected speaker labels after
  best one-to-one mapping. The reference labels are Deepgram segment-level labels that agents
  renamed, so Deepgram scores near 100% by construction and real errors in the reference
  (two speakers inside one segment) count against us.
- `confAuroc`: how well `conf` separates words that disagree with the reference (0.5 = useless).
- `rtf` = processing seconds / audio seconds for the whole pipeline (models already loaded).

## 6. Look at errors

```sh
.venv/bin/python scripts/evaluate.py data/runs/<tag>_<name>.json data/eval/<name>/clean.json --edited-only --baseline data/eval/<name>/deepgram.json
```

and print a few REF / OURS / DG triples for edited segments (see the snippet pattern in the
git history of `scripts/`), or tally deleted/substituted tokens with `jiwer.process_words`.

## 6b. Speakers on fast turns (listen-check gold)

The user's hand-checked clips (`~/stt/data/listen-check`, read-only, never committed) are the
fair reference for speaker turns; the agent-corrected transcripts are not (see docs/models.md,
"Fast turn-taking"). Re-run only diarization on cached words, then score:

```sh
.venv/bin/python scripts/diar_runs.py [names...] --tag d1 --from-tag base --from-runs ~/stt/data/runs [--set key=value ...]
.venv/bin/python scripts/score_listen_check.py --tag d1        # turn accuracy, interjection recall
```

Report `turnAcc`, `interRecall` and `interRecallAligned` (interjections the ASR wrote at all)
next to the 18-episode agreement and diarization RTF that `diar_runs.py` prints.

## 7. Report

A table per episode (minutes, RTF, WER vs Deepgram, WER on corrected segments for both,
diarization agreement for both, speakers found vs reference), what changed, and 3-5 concrete
error examples. Never commit anything under `data/`.
