# Contract notes (proposed changes to the `~/stt` API and TranscriptRun v1)

The contract is AutoLogger's `docs/developers/transcripts-v2.md` ("Run format" and "`~/stt`
API"). These are gaps or problems found while implementing phase 2. Nothing here changes a
field the doc defines; additions are optional fields.

**Status (2026-12-10):** items 1-11 and 13-15 are **accepted** by the AutoLogger owner and
implemented as described; they will be folded into the design doc after AutoLogger's phase 1
merges. Item 12 (chunk decodability) is **open**. Voiceprint thresholds (item 6) default to
0.70 auto / 0.50 suggest and are configuration (`STT_MATCH_AUTO`, `STT_MATCH_SUGGEST`), to be
tuned on the YMH import base in phase 3.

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
   `result_upload_rejected`, `deepgram_rejected`, `unsupported_mode`, `no_backend`, `internal`.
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
   Thresholds: auto-apply ≥ 0.70, suggest 0.50-0.70 (configurable: `STT_MATCH_AUTO`,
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

## Proposed (new, 2026-12-10)

16. **`quality` and `style` job options** (implemented, proposed). `quality: "fast"` (default:
    Parakeet-TDT, ~80× real time) or `"accurate"` (a speech LLM, Nemotron 3.5 Transcribe; much
    slower, loaded on demand). `style: "verbatim" | "clean"`: verbatim keeps fillers, repetitions
    and false starts (what quotes and citations need, and what AutoLogger's corrected transcripts
    look like); clean drops them. The fast model only writes clean text and ignores `style`;
    the accurate model follows it (default verbatim). The run's `modelVersion` names the ASR
    model that ran.

## Reconciling with `packages/contract` (AutoLogger main, 2026-12-10)

AutoLogger now defines the run in `packages/contract/src/transcriptRun.ts` and exports
`packages/contract/schema/transcript-run.v1.json`. Differences from this repo's
`schema/transcript-run.v1.json` and what stt emits:

| Field | packages/contract | stt | Action |
| --- | --- | --- | --- |
| `words.spk` | integer ≥ 0 | −1 = no cluster (accepted item 7) | contract: allow −1 (or stt omits `spk` when no speakers were requested; it must keep −1 for words outside every cluster) |
| `words.chan` / `words.lane` | `lane` (0-7) | was `chan`; **renamed to `lane`** in stt | done in stt |
| `words.conf/spk/lane/flags` | optional | always written | none (stt is stricter) |
| `words.flags` | any int, bit 32 = turn start | bits 1-16; schema now allows 32 | none |
| `speakerModel` (top level) | absent | emitted (accepted item 5) | contract: add `speakerModel: string` |
| `stats` (top level) | absent | emitted (accepted item 13) | contract: add optional `stats` object |
| `speakers[].label` | optional string | not emitted; schema allows it | none |
| `speakers[].talkSec` | optional | always written | none |
| `modelVersion`, `durationSec`, `language` | optional | always written | none |
| `speakers`, `spans` | default `[]` | omitted when not requested (contract rule "omitted, not nulled") | none: both readings agree |
| `alternatives[].alts` | ≤ 10 items, strings ≤ 200 | ≤ 3 | none |
| string length caps (`model` 200, `language` 20, `speakerId` 64, span `value` 500, words 200) | present | absent in stt's schema | stt's schema adopts them when it switches to the generated file |
| `$id` | `https://autologger.dev/schema/transcript-run.v1.json` | `https://autologger/schemas/...` | use the generated file |

Accepted items that are not part of the run schema and need a home in `packages/contract`
(job/profile/callback types, if AutoLogger types them there): profile `speakers[].embeddings[]`
as `string | {v, model}` (item 5); job statuses `queued|running|done|failed|cancelled` and the
error codes of item 2; callback headers (item 1); `idempotencyKey`, `engine` (items 9-10); and
the proposed `quality`, `style` (item 16).
