# Contract notes (proposed changes to the `~/stt` API and TranscriptRun v1)

The contract is AutoLogger's `docs/developers/transcripts-v2.md` ("Run format" and "`~/stt`
API"). These are gaps or problems found while implementing phase 2. Items marked
**implemented** are what `~/stt` does today; the contract should say so or pick something
else. Nothing here changes a field the doc defines; additions are optional fields.

## Must settle before AutoLogger integrates

1. **Callback signature format** (implemented). The doc says "HMAC-signed" but not how.
   `~/stt` sends `X-STT-Timestamp: <unix seconds>` and
   `X-STT-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>." + raw body)>`. The receiver
   recomputes over the raw body and rejects timestamps older than 5 minutes (replay
   protection). Body: `{ jobId, status, error? }`.

2. **Job status values and error shape** (implemented). `status` is one of `queued`,
   `running`, `done`, `failed`, `cancelled` (the doc lists only `stt_runs.status`). Failures
   carry `error: { code, message }`. Codes: `audio_fetch_failed`, `audio_too_large`,
   `audio_unreadable`, `audio_empty`, `profile_not_found`, `profile_stale`,
   `result_upload_rejected`, `deepgram_rejected`, `unsupported_mode`, `no_backend`, `internal`.
   AutoLogger should treat all but `internal` as permanent (no retry); `profile_*` mean
   "PUT the profile, then resubmit". API errors use the same `{ error: { code, message } }`
   body; request validation errors are FastAPI's 422 shape.

3. **Result upload headers** (implemented). The doc stores runs as gzip JSON in S3. `~/stt`
   PUTs the gzip bytes with `Content-Type: application/json` and `Content-Encoding: gzip`.
   AutoLogger must presign the PUT so those headers are allowed (with SigV4 presigning, either
   sign them or leave them unsigned). Alternative: add `result.contentEncoding: "gzip" |
   "identity"` to the job.

4. **Profile versions** (implemented). `PUT` returns `{ version }` assigned by `~/stt`
   (1, 2, …; an identical re-PUT keeps the version, so debounced syncs are cheap). A job's
   `profile.version` is a *minimum*: if `~/stt` holds an older one (e.g. after a data-dir
   wipe), the job fails with `profile_stale`; if the profile is unknown, `profile_not_found`.
   The run's `profileVersion` is the version actually used. Without this, a `~/stt` restart
   with a lost profile would silently transcribe without vocabulary.

5. **Speaker embedding model** (implemented as an extension). Voiceprints are only comparable
   within one embedding model. Proposed:
   - run: top-level `speakerModel` (e.g. `nvidia/speakerverification_en_titanet_large`) next to
     `speakers` (emitted today);
   - profile: `speakers[].model` for the model the prints came from (accepted today);
     `~/stt` ignores prints whose dimension doesn't match its model. AutoLogger's
     `speaker_voiceprints.model` column already exists for this.
   - The vector format is little-endian float16, base64, L2-normalized (TitaNet: 192 dims).

6. **`match.score` scale and thresholds.** The score is the cosine similarity of L2-normalized
   TitaNet embeddings, clipped to 0..1 (cluster mean vs the person's mean print). Same-speaker
   cosine on podcast audio is typically 0.6-0.85 and different speakers 0.0-0.4, so the doc's
   0.85 auto / 0.65 suggest thresholds are too strict for raw cosine. Either AutoLogger tunes
   its thresholds on this scale (proposal: auto ≥ 0.70, suggest 0.50-0.70, to be checked on
   confirmed speakers), or `~/stt` calibrates to a probability later and the doc's numbers
   stay. Decide which before phase 3. `~/stt` matches one cluster per person (greedy by score)
   and omits `match` below 0.3.

7. **Words without a speaker.** `words.spk` is `-1` when no cluster applies (no diarization
   requested, Deepgram without speaker). The doc implies every word has a cluster; `-1` should
   be written into the contract (or `spk` omitted when `speakers` is).

8. **Transcript rules are PostgreSQL regexes.** Show `transcriptRules` use PostgreSQL ARE
   syntax and are applied by AutoLogger with a statement timeout. `~/stt` cannot run them
   faithfully (Python `re` differs, and running user regexes here is a ReDoS risk). Today
   `~/stt` applies only literal rules, on whole words, and skips `regex: true` rules.
   Proposal: rules stay an AutoLogger read-model step (deterministic, applies to every run
   including Deepgram imports and future models) and are dropped from the profile, or kept in
   the profile only as literal vocabulary hints. Same reasoning puts `corrections` in both
   places: `~/stt` applies them (and will use them as biasing/adapter training data), and
   AutoLogger's edit layer re-anchors them anyway.

## Nice to have

9. **Idempotent submission** (implemented). `POST /v1/jobs` accepts an optional
   `idempotencyKey` (e.g. `<audioSegmentId>:<runId>`); a retried POST returns the same job
   instead of transcribing twice.

10. **Choosing the engine** (implemented). Optional `engine: "auto" | "local" | "deepgram"`
    on the job. `auto` uses the GPU models and falls back to Deepgram (when keyed) if the local
    backend errors. The run's `model` (`stt-v1` vs `deepgram/nova-3`) records which one ran.
    Useful for A/B runs and for the migration period.

11. **`GET /v1/jobs/{id}` extras** (implemented): `stage`, `model`, and on success `stats`
    (`durationSec`, `processSec`, `rtf`, `words`, `meanConf`, `speakers`, per-stage timings).
    AutoLogger can copy these into `stt_runs.stats`.

12. **Chunk mode and MediaRecorder** (phase 4, not implemented). Only the first MediaRecorder
    timeslice of a recording carries the WebM header (EBML + Tracks); later chunks are not
    decodable on their own. Either the recorder restarts per chunk (small gap), or AutoLogger
    prepends the first chunk's init segment before submitting chunk N. The contract should say
    which. Also: `chunkState` will carry cluster centroids (base64 JSON, a few KB) so clusters
    stay consistent.

13. **Run `stats` in the blob.** Optional top-level `stats` (same as the job stats) would let
    AutoLogger fill `stt_runs.stats` from the blob alone. Not emitted yet.

14. **`flags` bit 8** says "punctuation-final"; `~/stt` sets it when the word ends a sentence
    (`.`, `?`, `!`, `…`), not for commas. Worth stating.

15. **Time zero.** Times are relative to the first decoded sample. For a stream whose first
    packet has a small positive timestamp (encoder delay), `~/stt` pads to keep the container
    clock. Containers with large start offsets (a MediaRecorder chunk N) are measured from
    their first sample, which is what `chunk.offsetSec` is for.
