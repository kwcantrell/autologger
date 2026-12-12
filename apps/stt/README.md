# stt

Self-hosted speech-to-text shared by the Nrvo apps (AutoLogger, Study). An app's worker submits a
job with a presigned audio URL; `stt` transcribes it on the GPU (words with times and confidence,
speaker clusters with embeddings and voiceprint matches, non-speech spans), PUTs a `TranscriptRun`
JSON to a presigned URL and sends an HMAC-signed callback. A Deepgram adapter returns the same
format as a fallback.

- Contract: `docs/developers/transcripts-v2.md` at the repo root ("Run format", "`stt` API").
  Schema: `packages/transcripts/schema/transcript-run.v1.json` (generated from the zod contract in
  `packages/transcripts/src/contract/transcriptRun.ts`; the API types are in `sttApi.ts` there). Decisions beyond the doc (callback signing, error
  codes, profile versions, voiceprint models and thresholds, `spk: -1`, rules staying in
  the app, `idempotencyKey`, `engine`, run `stats`): `CONTRACT-NOTES.md` (accepted).
- Models and why, accurate mode, and how close we are to Deepgram: `docs/models.md`.
- What an app should send in a profile (AutoLogger's recipe): `docs/profiles.md`.

All paths below are relative to this directory.

## Run

```sh
python3 -m venv .tools && .tools/bin/pip install uv      # or use an existing uv
.tools/bin/uv sync                                       # Python 3.12 env in .venv, incl. GPU deps
STT_TOKEN=change-me .venv/bin/python -m stt              # http://0.0.0.0:8090
```

The first job downloads the models from Hugging Face (~3 GB, cached in
`~/.cache/huggingface`); `STT_PRELOAD=1` loads them at startup instead.

| env | default | |
| --- | --- | --- |
| `STT_TOKEN` | (empty: no auth, dev only) | bearer token the apps send |
| `STT_PORT` / `STT_HOST` | `8090` / `0.0.0.0` | |
| `STT_DATA_DIR` | `./data` | SQLite (jobs, profiles) and per-job scratch files |
| `STT_BACKEND` | `auto` | `local`, `deepgram`, or `auto` (local, else Deepgram) |
| `DEEPGRAM_API_KEY` | | enables the Deepgram backend |
| `STT_DEVICE` | `cuda` | |
| `STT_ASR_MODEL` | `nvidia/parakeet-tdt-0.6b-v2` | any NeMo transducer/CTC ASR model |
| `STT_ASR_CHUNK_SEC` | `60` | long audio is cut at quiet points into pieces this long |
| `STT_SPEAKER_MODEL` | `nvidia/speakerverification_en_titanet_large` | |
| `STT_TAGGER_MODEL` | `MIT/ast-finetuned-audioset-10-10-0.4593` | laughter/applause/music |
| `STT_ENABLE_TAGGER` | `1` | |
| `STT_BOOST_ALPHA` | `0.5` | key-term boosting strength (fast mode) |
| `STT_SESSION_BOOST` | `2` | the job's `sessionTerms` are boosted this many times `STT_BOOST_ALPHA` (fast mode) |
| `STT_SNAP_NAMES` | `1` | respell look-alikes of vocabulary names (capitalized words), sound-alike names inside multi-word terms and one-word names split into several words (`snap_names`, `snap_phrases`, `join_compounds`) |
| `STT_ACCURATE_MODEL` | `<STT_DATA_DIR>/models/nemotron-3.5-transcribe` if present, else `nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B` | model for `quality: "accurate"` (a local directory or a Hugging Face id) |
| `STT_ACCURATE_MIN_FREE_GB` | `72` | an accurate job fails instead of loading the model when less memory is available |
| `STT_ACCURATE_KEEP_LOADED` | `0` | keep the ~66 GB accurate model loaded between jobs |
| `STT_ACCURATE_BATCH` / `STT_ACCURATE_PIECE_SEC` | `4` / `600` | accurate-mode batching |
| `STT_MATCH_SUGGEST` | `0.45` | voiceprint `match` is emitted at or above this cosine score |
| `STT_MATCH_AUTO` | `0.65` | score the apps auto-apply at (reported by `/healthz`) |

Docker (build context = this directory; GPU needs the NVIDIA Container Toolkit on the host):

```sh
docker build -t stt .
docker run --gpus all -p 8090:8090 -e STT_TOKEN=change-me -v stt-data:/data \
  -v hf-cache:/root/.cache/huggingface stt
```

## API

Jobs run one at a time per lane: `fast` and `accurate` jobs have separate queues, so a long
accurate job or its model load never delays fast jobs.

```
PUT    /v1/profiles/{id}       body: {vocabulary, speakers, corrections, rules} → {version}
                               (rules are applied by the app; here only biasing phrases)
GET    /v1/profiles/{id}       → {version, adapterStatus, counts}
DELETE /v1/profiles/{id}       → 204 (purges prints, corrections, adapters)
POST   /v1/jobs                → 202 {jobId, etaSec}   (optional idempotencyKey, engine,
                               quality: fast|accurate, style: verbatim|clean)
GET    /v1/jobs/{id}           → {status, progress, etaSec?, stage?, error?: {code, message}, stats?}

Callbacks: POST {jobId, status, error?} with X-STT-Timestamp and
X-STT-Signature: sha256=hex(HMAC-SHA256(secret, "<timestamp>." + body)).
Results: gzip JSON PUT with Content-Encoding: gzip.
POST   /v1/jobs/{id}/cancel
POST   /v1/embed               → 501 for now
GET    /healthz                → {ok, backends, speakerModel, matchThresholds}
```

Example (a local file served over HTTP stands in for presigned S3 URLs):

```sh
curl -s -X POST localhost:8090/v1/jobs -H "Authorization: Bearer change-me" -H 'Content-Type: application/json' -d '{
  "mode": "final",
  "audio": {"url": "http://127.0.0.1:8000/episode.m4a", "mimeType": "audio/mp4"},
  "sessionTerms": ["Kevin O'\''Leary"],
  "outputs": ["words", "speakers", "spans", "cutPoints", "energy"],
  "result": {"putUrl": "http://127.0.0.1:8000/run.json"},
  "callback": {"url": "http://127.0.0.1:8000/hook", "secret": "per-job-secret"}
}'
```

Offline, without the server: `.venv/bin/python -m stt.cli FILE --out run.json [--terms "A,B"]
[--profile profile.json] [--backend local|deepgram] [--quality fast]`. Do not run `--quality accurate` on this machine (`recipes/eval.md`).

The accurate model's 67 GB weights download slowly through `hf_xet` on this machine; use
`scripts/fetch_model.py nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B data/models/nemotron-3.5-transcribe`
(the default `STT_ACCURATE_MODEL` when `STT_DATA_DIR` is `./data`), or point
`STT_ACCURATE_MODEL` at another directory.

## Test

```sh
.venv/bin/python -m pytest -m "not gpu"     # CPU only: format, schema, mappings, API flow (seconds)
.venv/bin/python -m pytest -m gpu -s        # end to end on the GPU models (fixture clip, prints RTF)
.venv/bin/ruff check src tests scripts
```

`tests/fixtures/dialog3.webm` is a 65 s, three-speaker clip stitched from LibriSpeech test-clean
(CC BY 4.0; public-domain LibriVox audio) by `scripts/make_dialog.py`, with its ground truth in
`dialog3.json`.

## Evaluate on real episodes

`scripts/fetch_eval.py` copies audio and transcripts out of a local AutoLogger dev stack
(read-only) into `data/eval/<name>/`; `scripts/evaluate.py` scores a run against the raw Deepgram
transcript or the agent-corrected copy of the same episode. See the stt eval recipe
(`recipes/eval.md`) for the full procedure. Never commit `data/`.
