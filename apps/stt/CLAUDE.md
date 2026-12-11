# stt — working notes for agents

Self-hosted speech-to-text service. Its consumers are the AutoLogger and Study workers (through the
transcripts module's client); nothing else calls it. Python 3.12, uv-managed, FastAPI, NeMo/PyTorch on the GPU.

## The contract

- Defined in the repo's `docs/developers/transcripts-v2.md` ("Run format (TranscriptRun v1)"
  and "`~/stt` API"). The zod contract is `packages/transcripts/src/contract/transcriptRun.ts`
  (the run) and `sttApi.ts` (profiles, jobs, callbacks); tests validate runs against the
  generated `packages/transcripts/schema/transcript-run.v1.json`
  (`npm run schema -w @nrvo/transcripts`). `src/stt/schemas.py` mirrors `sttApi.ts`.
- Gaps and extensions we implement are written up in `CONTRACT-NOTES.md`. Never deviate
  silently: a contract change needs the design doc, `packages/transcripts`, the schema, this
  service and both workers (AutoLogger's and Study's) changed together. Use the `nrvo-dev:stt` skill
  (`contract-change.md`, with `nrvo-dev:transcripts-module` for the module's half).
- Times are seconds from the first sample of the submitted audio. Optional outputs are
  omitted, never null. Unknown `outputs` are ignored.

## Layout

- `src/stt/api.py` HTTP routes · `jobs.py` worker, one thread per lane (fast / accurate), one
  job at a time each (download → decode → backend → PUT result → signed callback) · `store.py`
  SQLite jobs/profiles · `run_format.py` the run (pure) · `text.py` profile corrections/rules, name
  joining and snapping, key terms (pure) · `audio.py` decode (PyAV) and levels.
- `src/stt/backends/`: `base.py` is the interface (`available`, `transcribe(audio, ctx) -> Run`,
  `estimate_sec`); `local.py` composes `asr_nemo.py` (Parakeet), `asr_nemotron.py` (accurate mode: Nemotron,
  loaded in a thread with a memory guard and cancel), `diarize.py` (TitaNet + NME-SC), `tagger.py`
  (AST), `spans.py`; `deepgram.py` is the fallback. New models go behind this
  interface and are chosen in `registry.py`; see `docs/models.md` for what runs and why.
- `scripts/`: fixture builder, dev-stack fetch, profile builder, `batch_runs.py` (many episodes,
  models loaded once), `evaluate.py`, `run_eval.py`, `summarize.py`, calibration, model fetch;
  `diar_runs.py` (diarization only, on cached words), `score_listen_check.py` (speaker turns
  against the user's hand-checked listen-check gold) and `voice_match_eval.py` (voiceprint match
  thresholds).
- `docs/models.md` (choices, accurate mode, gap to Deepgram), `docs/profiles.md` (what a profile
  should contain; AutoLogger's profile builder follows it).

## Commands (from this directory)

```sh
.tools/bin/uv sync                       # env in .venv (GPU deps are a default group)
.venv/bin/python -m stt                  # server on :8090 (STT_TOKEN, STT_DATA_DIR, …: README)
.venv/bin/python -m stt.cli FILE --out run.json [--terms "A,B"]   # one file, no server
.venv/bin/python -m pytest               # CPU tests only (default; seconds)
.venv/bin/python -m pytest -m gpu -s     # GPU end to end on the fixture, prints RTF
.venv/bin/ruff check src tests scripts
```

## Rules

- **Tests**: CPU tests must not import torch/NeMo (CI runs them without the GPU group); put
  model code behind lazy imports. Anything needing models is `@pytest.mark.gpu`.
- **GPU etiquette**: the GPU is shared (Ollama serves embeddings on it). Never kill processes
  you didn't start, don't run two heavy jobs at once without need, and check `nvidia-smi`
  before long benchmarks. Memory is unified (121 GB for CPU and GPU together): the accurate
  model needs ~66 GB, so check `free -g` first and run accurate experiments under a watchdog
  that kills *your* process if `MemAvailable` falls below ~10 GB (see `nrvo-dev:stt`,
  `eval.md`).
  Two loads at once, or a load plus a large page cache, can push the machine into swap. An
  accurate job refuses to load below `STT_ACCURATE_MIN_FREE_GB` (72) of MemAvailable, but the
  page cache hides the real pressure: a load has frozen this machine into a reboot ("Known
  problem" in `docs/models.md`, #525). Don't load the accurate model here without a hard memory
  limit (a cgroup) and the user's go-ahead.
- **Never commit** model weights, audio or transcripts (`data/` is gitignored). The only
  committed audio is the generated LibriSpeech fixture in `tests/fixtures/`.
- **Dev data is read-only**: evaluation may SELECT from AutoLogger's dev Postgres and GET from
  its S3; never write, delete or re-transcribe there. Credentials come from the environment at
  runtime, never from files in this project.
- **Measure before switching**: a model or pipeline change reports WER, diarization agreement
  and RTF from `scripts/run_eval.py` against the previous default (skill `nrvo-dev:stt`,
  `eval.md`; agent `nrvo-dev:stt-eval-runner` keeps the logs out of your context).
- The service returns words, tags and vectors; it never generates prose.
