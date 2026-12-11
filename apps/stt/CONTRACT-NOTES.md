# Contract notes (proposed changes to the `~/stt` API and TranscriptRun v1)

The contract is AutoLogger's `docs/developers/transcripts-v2.md` ("Run format" and "`~/stt`
API"). These are gaps or problems found while implementing phase 2. Nothing here changes a
field the doc defines; additions are optional fields.

**Status (2026-12-10):** items 1-11 and 13-16 are **accepted** by the AutoLogger owner,
implemented, typed in `packages/transcripts` and folded into `docs/developers/transcripts-v2.md`.
Item 12 (chunk decodability) is **open**. Voiceprint thresholds (item 6) default to
0.65 auto / 0.45 suggest, tuned on the YMH import base (#549, `docs/models.md`), and are
configuration (`STT_MATCH_AUTO`, `STT_MATCH_SUGGEST`).

## Accepted

1. **Callback signature format** (accepted). The doc says "HMAC-signed" but not how.
   `~/stt` sends `X-STT-Timestamp: <unix seconds>` and
   `X-STT-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>." + raw body)>`. The receiver
   recomputes over the raw body and rejects timestamps older than 5 minutes (replay
   protection). Body: `{ jobId, status, error? }`.

2. **Job status values and error shape** (accepted). `status` is one of `queued`,
   `running`, `done`, `failed`, `cancelled` (the doc lists only `stt_runs.status`). Failures
   carry `error: { code, message }`. Codes: `audio_fetch_failed`, `audio_too_large`,
   `audio_unreadable`, `audio_empty`, `profile_not_found`, `profile_stale`,
   `result_upload_rejected`, `deepgram_rejected`, `unsupported_mode`, `engine_unavailable`, `no_backend`, `internal`.
   AutoLogger should treat all but `internal` as permanent (no retry); `profile_*` mean
   "PUT the profile, then resubmit". API errors use the same `{ error: { code, message } }`
   body; request validation errors are FastAPI's 422 shape.

3. **Result upload headers** (accepted). The doc stores runs as gzip JSON in S3. `~/stt`
   PUTs the gzip bytes with `Content-Type: application/json` and `Content-Encoding: gzip`.
   AutoLogger must presign the PUT so those headers are allowed (with SigV4 presigning, either
   sign them or leave them unsigned). Alternative: add `result.contentEncoding: "gzip" |
   "identity"` to the job.

4. **Profile versions** (accepted). `PUT` returns `{ version }` assigned by `~/stt`
   (1, 2, …; an identical re-PUT keeps the version, so debounced syncs are cheap). A job's
   `profile.version` is a *minimum*: if `~/stt` holds an older one (e.g. after a data-dir
   wipe), the job fails with `profile_stale`; if the profile is unknown, `profile_not_found`.
   The run's `profileVersion` is the version actually used. Without this, a `~/stt` restart
   with a lost profile would silently transcribe without vocabulary.

5. **Speaker embedding model** (accepted). Voiceprints are only comparable
   within one embedding model. Proposed:
   - run: top-level `speakerModel` (e.g. `nvidia/speakerverification_en_titanet_large`) next to
     `speakers` (emitted today);
   - profile: each print may name its model, `{ "v": "<b64>", "model": "…" }`, or a plain
     base64 string takes `speakers[].model`; `~/stt` skips prints from another model or with
     another dimension (prints without any model are assumed to be its own). AutoLogger's
     `speaker_voiceprints.model` column already exists for this.
   - The vector format is little-endian float16, base64, L2-normalized (TitaNet: 192 dims).

6. **`match.score` scale and thresholds** (accepted). The score is the cosine similarity of
   L2-normalized TitaNet embeddings, clipped to 0..1 (cluster mean vs the person's mean print).
   Same-speaker cosine on podcast audio is typically 0.6-0.85, different speakers 0.0-0.4.
   Thresholds: auto-apply ≥ 0.65, suggest 0.45-0.65 (tuned in #549; configurable: `STT_MATCH_AUTO`,
   `STT_MATCH_SUGGEST`; `GET /healthz` reports them and the speaker model). `~/stt` matches one
   cluster per person (greedy by score) and omits `match` below the suggest threshold.

7. **Words without a speaker** (accepted). `words.spk` is `-1` when no cluster applies (no diarization
   requested, Deepgram without speaker). The doc implies every word has a cluster; `-1` should
   be written into the contract (or `spk` omitted when `speakers` is).

8. **Transcript rules stay in AutoLogger** (accepted). Show `transcriptRules` use PostgreSQL
   ARE syntax; AutoLogger applies them (as edits in its read model from phase 1). `~/stt`
   does not apply `rules`; the `replace` text of literal rules is only added to the biasing
   phrases. `corrections` are applied by `~/stt` (and re-anchored by AutoLogger's edit layer
   anyway).

9. **Idempotent submission** (accepted). `POST /v1/jobs` accepts an optional
   `idempotencyKey` (e.g. `<audioSegmentId>:<runId>`); a retried POST returns the same job
   instead of transcribing twice.

10. **Choosing the engine** (accepted). Optional `engine: "auto" | "local" | "deepgram"`
    on the job. `auto` uses the GPU models and falls back to Deepgram (when keyed) if the local
    backend errors. The run's `model` (`stt-v1` vs `deepgram/nova-3`) records which one ran.
    Useful for A/B runs and for the migration period.

11. **`GET /v1/jobs/{id}` extras** (accepted): `stage`, `model`, and on success `stats`
    (`durationSec`, `processSec`, `rtf`, `words`, `meanConf`, `speakers`, per-stage timings).
    AutoLogger can copy these into `stt_runs.stats`.

## Open

12. **Chunk mode and MediaRecorder** (phase 4, not implemented; open). Only the first MediaRecorder
    timeslice of a recording carries the WebM header (EBML + Tracks); later chunks are not
    decodable on their own. Either the recorder restarts per chunk (small gap), or AutoLogger
    prepends the first chunk's init segment before submitting chunk N. The contract should say
    which. Also: `chunkState` will carry cluster centroids (base64 JSON, a few KB) so clusters
    stay consistent.

## Accepted (continued)

13. **Run `stats` in the blob** (accepted). Optional top-level `stats` (same object as the job
    stats: `durationSec`, `processSec`, `rtf`, `words`, `meanConf`, `speakers`, `backend`,
    `timings`) lets AutoLogger fill `stt_runs.stats` from the blob alone.

14. **`flags` bit 8** (accepted) says "punctuation-final"; `~/stt` sets it when the word ends a sentence
    (`.`, `?`, `!`, `…`), not for commas. Worth stating.

15. **Time zero** (accepted). Times are relative to the first decoded sample. For a stream whose first
    packet has a small positive timestamp (encoder delay), `~/stt` pads to keep the container
    clock. Containers with large start offsets (a MediaRecorder chunk N) are measured from
    their first sample, which is what `chunk.offsetSec` is for.

## Accepted later (2026-12-10)

16. **`quality` and `style` job options** (accepted 2026-12-10: accurate mode is an opt-in per
    show or session and a scheduled background re-run; fast stays the default). `quality: "fast"` (default:
    Parakeet-TDT, ~80× real time) or `"accurate"` (a speech LLM, Nemotron 3.5 Transcribe; much
    slower, loaded on demand). `style: "verbatim" | "clean"`: verbatim keeps fillers, repetitions
    and false starts (what quotes and citations need, and what AutoLogger's corrected transcripts
    look like); clean drops them. The fast model only writes clean text and ignores `style`;
    the accurate model follows it (default verbatim). The run's `modelVersion` names the ASR
    model that ran.

## Reconciled with `packages/transcripts` (done, 2026-12-10)

The run and API contract now live in AutoLogger's zod types and stt follows them:

- `packages/transcripts/src/contract/transcriptRun.ts`: `words.spk` allows −1 (item 7; the
  read model gives such words no speaker), `speakerModel` (item 5) and `stats` (item 13) were
  added; `words.lane` (stt renamed its `chan`), flag bit 32 and `speakers[].label` were already
  there.
- `packages/transcripts/src/contract/sttApi.ts`: profiles with voiceprints `string | {v, model}`,
  job request (`idempotencyKey`, `engine`, `quality`, `style`), job statuses, error codes
  (including `engine_unavailable`), callback body, `X-STT-Timestamp` / `X-STT-Signature` and the
  signed payload, embed and health bodies. `src/stt/schemas.py` mirrors it.
- stt's hand-kept `schema/transcript-run.v1.json` is gone; tests validate against the generated
  `packages/transcripts/schema/transcript-run.v1.json`, so CI fails when the two sides drift.
- Remaining differences are stricter-on-stt's-side only: stt always writes `conf`, `spk`, `lane`,
  `flags`, `modelVersion`, `durationSec`, `language` and `talkSec`, which the contract leaves
  optional.
17. **Lanes and cancel across restarts** (behaviour, no wire change). Jobs run one at a time
    per lane (`fast`, `accurate`); `etaSec` counts only jobs ahead in the same lane. A cancel
    ends a running job within seconds, also while the accurate model loads. A job whose cancel
    was requested before a service restart ends `cancelled` (with its callback) instead of
    re-queuing; other interrupted jobs re-queue as before.
