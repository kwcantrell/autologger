# Transcripts v2 — design

Status: phases 1 (runs, edits, read model, migration) and 2 (apps/stt batch) are built; the "as
built" sections below override the plan. Phases 3–5 are still planned (proposal 2026-12-09). Replaces the Deepgram-shaped `transcript_segments` model with
immutable STT **runs**, a time-anchored **edit layer**, a derived **read model**, team-level
**speakers** with voiceprints, and a transcription service of our own (`apps/stt`, Python,
referred to as `~/stt` below; started as a separate repo and moved into this one). Written when
AutoLogger was the only app: transcripts are now the `packages/transcripts` module and `apps/stt`
serves every Nrvo app, so read "AutoLogger" in the contract sections as "the app" (AutoLogger's
show and session wording stays where it describes AutoLogger's data).

## Why

Everything AutoLogger builds (events, topics, recaps, the knowledge graph, moments search,
compilations) is downstream of the transcript. Today's model fights those features:

| Problem today                                                                                                                 | Consequence                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| One mutable table; `media.retranscribe` deletes every segment of the audio (`worker/handlers.ts`) without looking at `edited` | Better key terms or a better model wipe out all agent cleanup                                                     |
| Speakers are free-text strings per segment                                                                                    | "Speaker 2" means nothing across episodes or to the wiki; agents spend most cleanup time relabelling              |
| Corrections are post-hoc text fixes (key terms, show rules, find/replace)                                                     | The model never learns the show's people or vocabulary; there are no confidence scores, so agents read everything |
| Segment = Deepgram utterance, edited via merge/split                                                                          | Display paragraphs and storage are the same thing; ids churn; tools are complex                                   |
| Batch only                                                                                                                    | Operators logging live have no transcript                                                                         |
| Words and speaker are the only signal                                                                                         | Laughter, applause, music, dead air, energy — what creators look for when clipping — are invisible                |

What already works and must stay: **everything downstream anchors on session seconds**
(events `atSec`, topics, wiki citations `[label](@sess:1664-1760)`, embedding windows,
compilation ranges). v2 keeps session seconds as the only durable address.

## Decisions

| Area            | Decision                                                                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source of truth | Immutable STT runs + a time-anchored edit layer; the transcript agents read is derived                                                                          |
| Corrections     | Time-anchored spans that re-apply to new runs when the words still match, otherwise flagged as conflicts                                                        |
| Addressing      | Time + text only. Turns/paragraphs are derived views; no segment ids in tools                                                                                   |
| Storage         | Run output as immutable compressed JSON in S3; Postgres holds the resolved read model and span tables                                                           |
| Live            | Near-live: each recorder chunk is transcribed as it lands (provisional, visible to everyone, marked), then one final full-file pass                             |
| Speakers        | Team-level speaker registry linked to wiki person pages; voiceprints opt-in per person, deletable                                                               |
| Auto-ID         | Auto-apply matches above a high threshold, suggest in the middle band, leave unknown below                                                                      |
| Audio inputs    | Default: mixed mono/stereo (YouTube, files) and browser recording. Opt-in: multitrack (per-mic channels) and video, as extra evidence, not separate pipelines   |
| Transcriber     | `~/stt` is the only transcription API an app speaks. Any vendor fallback (Deepgram) is an adapter inside `~/stt`                                                |
| Adaptation      | Per-team: the app owns vocabulary, voiceprints and corrections and syncs a profile to `~/stt`, which may cache/build adapters but deletes everything on request |
| Search          | Text + audio embedding windows from `~/stt`; `moments.search` blends text meaning, audio meaning and keywords                                                   |
| Migration       | Existing Deepgram transcripts become runs; their change-log history becomes edits                                                                               |

"The app never calls an LLM" still holds: `~/stt` is a speech model that returns words, tags and
vectors, never generated prose.

## Data model

```
audio_segments ──< stt_runs (words immutable; only active / switched_at change; blob in S3)
      │
sessions ──< transcript_edits (time-anchored, change-logged, undoable)
      │
      ├──< transcript_words   ┐
      ├──< transcript_turns   ├─ read model = resolve(active runs, edits, speaker map)
      ├──< transcript_spans   ┘   rebuilt per time range on every edit / run switch
      └──< session_speakers  (run cluster → team speaker, auto | suggested | confirmed)

teams ──< speakers ──< speaker_voiceprints (opt-in, deletable)
             └── wiki_page_id (person page)
```

### `stt_runs`

| column                                      | notes                                                                                              |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `id`, `session_id`, `audio_segment_id`      |                                                                                                    |
| `kind`                                      | `chunk` (near-live, provisional), `final`, `imported` (Deepgram migration, `transcript.import`)    |
| `chunk_index`                               | for `chunk` runs                                                                                   |
| `model`, `model_version`, `profile_version` | what produced it; lets us compare runs                                                             |
| `status`                                    | `queued`, `running`, `done`, `failed`                                                              |
| `blob_key`                                  | S3 key of the run JSON (gzip)                                                                      |
| `stats`                                     | word count, mean confidence, speakers found, duration                                              |
| `active`, `switched_at`                     | the run the transcript is built from; when it last became or stopped being it (wiki sourceChanges) |

The active run (`active`, one per recording) is the one the read model uses. A `final` run replaces
the segment's `chunk` runs. Older runs stay (cheap in S3) so a run can be compared or reverted.

### Run format (`TranscriptRun` v1, in `packages/transcripts/src/contract/transcriptRun.ts`)

All times are **seconds from the start of the audio segment** (AutoLogger adds the segment's
`startSec`). Arrays are columnar where large, to keep blobs small.

```jsonc
{
  "schema": "transcript-run/1",
  "model": "stt-v1", "modelVersion": "2026.12.1", "profileVersion": 14,
  "durationSec": 7213.4,
  "language": "en",
  "words": {                       // columnar; index i is one word
    "text":  ["So", "Dr.", "Ng", ...],
    "start": [12.31, 12.52, 12.80, ...],
    "end":   [12.48, 12.77, 13.02, ...],
    "conf":  [0.98, 0.61, 0.44, ...],
    "spk":   [0, 0, -1, ...],      // cluster index into `speakers`; -1 = in no cluster (no speaker)
    "lane":  [0, 0, 0, ...],       // overlap lane: 0 = main, 1+ = simultaneous speech
    "flags": [0, 0, 0, ...]        // bitset: 1 filler, 2 false start, 4 profanity, 8 sentence end (. ? !), 16 key term, 32 turn start
  },
  "alternatives": [ { "i": 2, "alts": [["Ning", 0.31], ["Nguyen", 0.12]] } ],   // only for low-confidence words
  "speakers": [
    { "cluster": 0, "embedding": "<base64 f16>", "talkSec": 1830.2,
      "match": { "speakerId": "spk_tom", "score": 0.91 } }                       // when the profile had voiceprints
  ],
  "speakerModel": "nvidia/speakerverification_en_titanet_large",                 // model of the embeddings
  "stats": { "durationSec": 7213.4, "processSec": 95.1, "rtf": 0.013, "words": 21000,
             "meanConf": 0.93, "speakers": 3, "backend": "local", "timings": { "asr": 20.1 } },
  "spans": [   // everything non-lexical, one shape
    { "kind": "laughter", "start": 301.2, "end": 304.0, "conf": 0.88, "spk": 1 },
    { "kind": "applause" | "music" | "silence" | "crosstalk" | "noise" | "clipping"
            | "level_drop" | "dead_air" | "shot_change" | "face" | "on_screen_text" , ... },
    { "kind": "language", "start": 900, "end": 960, "value": "es" },
    { "kind": "emotion", "start": 1201, "end": 1210, "value": "excited", "conf": 0.7 }
  ],
  "cutPoints": { "at": [13.05, 19.9, ...], "gapSec": [0.42, 0.88, ...] },        // clean edit points between words/breaths
  "energy": { "hopSec": 1.0, "values": [ ... ] },                                  // loudness/arousal curve
  "embeddings": {                                                                    // search by meaning and by sound
    "text":  { "model": "…", "windows": [ { "start": 0, "end": 90, "v": "<b64>" } ] },
    "audio": { "model": "…", "windows": [ { "start": 0, "end": 10, "v": "<b64>" } ] }
  },
  "chunkState": "<opaque>"          // chunk runs only: pass to the next chunk for consistent clusters
}
```

### `transcript_edits`

One row per correction, written through `ctx.record` (so the Agents tab can undo it).

| column                               | notes                                                                                                                                         |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_id`, `start_sec`, `end_sec` | the span it covers, session seconds                                                                                                           |
| `kind`                               | `text` (replace words), `speaker` (assign a speaker over the range), `delete` (drop words: crosstalk junk), `insert` (words the model missed) |
| `from_text`                          | normalized words that were in the span when the edit was made: the **anchor fingerprint**                                                     |
| `to_text` / `speaker_id`             | the result                                                                                                                                    |
| `status`                             | `applied`, `conflict` (the words under it changed beyond tolerance), `satisfied` (the new run already says `to_text`)                         |
| `scope`                              | `once`, or `promoted` when it was turned into team vocabulary                                                                                 |
| `created_by`, `via`, `created_at`    | attribution, as the change log                                                                                                                |

Re-anchoring when a new run becomes active, for each edit:

1. Take the new run's words overlapping `[start_sec − 0.5, end_sec + 0.5]`.
2. If they already equal `to_text` → `satisfied` (the edit taught the model something).
3. Else if they match `from_text` with normalized edit distance ≤ 0.25 → re-apply, snapping
   the span to the matched words' times → `applied`.
4. Else search ±5 s for `from_text` (timings shift between models) → apply there, or
   `conflict`. Conflicts never apply silently; `transcript.review` lists them.

Speaker edits re-anchor by time overlap only (≥ 60 % of the span's words). Edits made on
provisional chunk runs go through the same path when the final run lands.

### Read model (Postgres)

- `transcript_words` (`session_id`, `ord`, `start_sec`, `end_sec`, `text`, `speaker_id`,
  `speaker_label`, `conf`, `flags`, `lane`, `edit_id`, `provisional`). Replaces the `words` jsonb.
- `transcript_turns`: consecutive words of one speaker in one lane, broken at a speaker change, a
  pause ≥ 2 s or 60 s length. Carries `text`, `tsvector`, `provisional`. This is what
  `transcript.text`, full-text search, the embed job and the talk-time dashboard read. Turns
  have no identity anyone depends on; they are rebuilt.
- `transcript_spans`: the run's spans in session seconds (`kind`, `start_sec`, `end_sec`,
  `conf`, `value`, `speaker_id`), plus agent/human spans later if wanted.
- `transcript_vectors`: text and audio windows (replaces `transcript_windows`; `kind` column).

`resolveTranscript(tx, sessionId, fromSec, toSec)` rebuilds the words, turns and spans of a range
from the active runs + applied edits + speaker map, in the same transaction as the edit, then
publishes `invalidate transcript`. It must be deterministic: same inputs, same rows.

### Speakers

- `speakers` (`id`, `team_id`, `name`, `wiki_page_id` nullable, `kind`: host | guest | other).
- `speaker_voiceprints` (`speaker_id`, `embedding`, `model`, `source_session_id`, `run_id`,
  `cluster`, `consented_by`, `consented_at`). Stored only when someone names a cluster with
  `transcript.edit { speakerLabel, speaker, enrollVoice: true }` (the web's Remember this voice).
  `transcript.forgetVoice` deletes all prints and resends the `~/stt` profile.
- `session_speakers` (`session_id`, `run_id`, `cluster`, `speaker_id` nullable, `source`:
  `auto` | `suggested` | `confirmed`, `score`). Auto-apply at `score ≥ 0.65`, suggest from 0.45
  (defaults, configurable; tuned in #549). Unmatched clusters show as "Speaker A/B".
- Naming a cluster is an edit: it's recorded and undoable, and enrolls a voiceprint only with
  `enrollVoice: true` (the caller consents; undoing the enrollment deletes the print).

Once speakers are linked to wiki person pages, the knowledge graph gets "everything Tom said"
straight from the data, without agents inferring it.

## `~/stt` API

HTTP + JSON, bearer token, one tenant per app instance. The app always sends presigned S3 URLs;
`~/stt` never holds the app's credentials.

### Profiles (team adaptation; the app is the system of record)

Types: `SttProfile` and friends in `packages/transcripts/src/contract/sttApi.ts`. What goes in a
profile, measured: `apps/stt/docs/profiles.md`.

```
PUT    /v1/profiles/{profileId}          → { version }        // assigned by ~/stt; an identical re-PUT keeps it
GET    /v1/profiles/{profileId}          → { version, adapterStatus: none|training|ready, counts }
DELETE /v1/profiles/{profileId}          → 204   (must purge prints, corrections, adapters)
```

```jsonc
{
  "vocabulary": [{ "term": "Dr. Ng", "soundsLike": ["doctor ing"], "weight": 2 }], // highest weight first
  "speakers": [
    {
      "id": "spk_tom",
      "model": "<speakerModel>",
      "embeddings": ["<b64>", { "v": "<b64>", "model": "<speakerModel>" }]
    }
  ],
  "corrections": [{ "heard": "doctor ing", "meant": "Dr. Ng", "context": "…" }], // from promoted edits
  // show rules: AutoLogger applies them itself; ~/stt only uses literal replacements as biasing phrases
  "rules": [{ "find": "…", "replace": "…" }]
}
```

AutoLogger builds the profile from show/session key terms, episode titles, wiki page titles
(people, bits), proper nouns from corrected transcripts, confirmed voiceprints and promoted edits,
and PUTs it when any of those change (debounced). Voiceprints from another embedding model than
`~/stt`'s (`GET /healthz` → `speakerModel`) are skipped. `GET /healthz` also reports
`matchThresholds` (`auto` 0.65, `suggest` 0.45; configurable): runs carry
`match` from `suggest` up, and AutoLogger auto-applies from `auto`.

### Jobs

Types: `SttJobRequest`, `SttJobStatus`, `SttCallback`, `STT_ERROR_CODES` in `sttApi.ts`.

```
POST /v1/jobs            → 202 { jobId, etaSec }
GET  /v1/jobs/{jobId}    → { jobId, status, progress, etaSec?, stage?, error?: { code, message }, model?, stats? }
POST /v1/jobs/{jobId}/cancel
```

```jsonc
{
  "mode": "final" | "chunk",
  "audio": { "url": "<presigned GET>", "mimeType": "audio/webm",
             "channels": [ { "index": 0, "speakerId": "spk_tom" } ] },      // optional multitrack hints
  "video": { "url": "<presigned GET>" },                                      // optional
  "profile": { "id": "team_x", "version": 14 },     // version is a minimum (older on ~/stt → profile_stale)
  "sessionTerms": ["Guest Name"],
  "chunk": { "index": 7, "offsetSec": 420.0, "prevState": "<opaque>" },      // chunk mode only
  "outputs": ["words", "alternatives", "speakers", "spans", "cutPoints",
              "energy", "textEmbeddings", "audioEmbeddings"],
  "result":   { "putUrl": "<presigned PUT for the run JSON>" },
  "callback": { "url": "https://…/hooks/stt/<job id>", "secret": "<per-job HMAC key>" },
  "engine": "auto" | "local" | "deepgram",          // optional; auto falls back to Deepgram on failure
  "idempotencyKey": "<audioSegmentId>:<runId>",     // optional; a retried POST returns the same job
  "quality": "fast" | "accurate",                   // default fast; accurate = speech LLM, opt-in per show/session
  "style": "verbatim" | "clean"                     // accurate mode only (default verbatim); fast writes clean text
}
```

- **Statuses**: `queued`, `running`, `done`, `failed`, `cancelled`.
- **Queueing**: jobs run one at a time per lane (`fast`, `accurate`); `etaSec` counts only jobs
  ahead in the same lane. A cancel ends a running job within seconds (also during the accurate
  model load); a job whose cancel was requested before a service restart ends `cancelled`.
- **Error codes** (`error.code`): `audio_fetch_failed`, `audio_too_large`, `audio_unreadable`,
  `audio_empty`, `profile_not_found`, `profile_stale`, `result_upload_rejected`,
  `deepgram_rejected`, `unsupported_mode`, `engine_unavailable`, `no_backend`, `internal`. All
  are permanent except `internal`; `profile_*` mean "PUT the profile, then resubmit".
  `unsupported_mode` and `engine_unavailable` also come back synchronously (HTTP 422). API errors
  use the same `{ error: { code, message } }` body.
- **Result**: a `TranscriptRun` PUT to `putUrl` as gzip JSON with `Content-Type:
  application/json` and `Content-Encoding: gzip`; presign so those headers are allowed.
- **Callback**: `POST callback.url` with `{ jobId, status, error? }` and headers
  `X-STT-Timestamp: <unix seconds>`, `X-STT-Signature: sha256=<hex HMAC-SHA256(secret,
  "<timestamp>." + raw body)>`. Reject timestamps more than 300 s off (replay protection).
  Retried with backoff; the apps' workers also poll `GET /v1/jobs/{id}` as a fallback.
- Chunk jobs must finish in well under the chunk length (target < 10 s for a 60 s chunk). Open
  question: only the first MediaRecorder chunk carries the WebM header; either the recorder
  restarts per chunk or AutoLogger prepends the init segment (apps/stt CONTRACT-NOTES item 12).

### Query embeddings

```
POST /v1/embed  { "texts": ["crowd erupts"], "space": "text" | "audio" } → { model, vectors }
```

`space: "audio"` embeds text into the joint audio-text space (CLAP-style) so a typed query can
search audio windows. This can also replace `EMBED_URL` for text later; until then the run's
`textEmbeddings` are optional and the existing embed job keeps working. (Not implemented yet:
501 `embedding_space_unavailable`.)

### Contract rules for `~/stt`

- Times are relative to the submitted audio; never resample time.
- `speakers[].cluster` must be consistent across chunk jobs that chain `prevState`.
- Every run records `model`/`modelVersion`/`profileVersion`.
- Unknown `outputs` are ignored; missing optional outputs are omitted, not nulled.
- A vendor fallback (Deepgram) lives inside `~/stt` and returns the same format (fields it
  can't fill are omitted).
- The zod contract (`transcriptRun.ts`, `sttApi.ts`) is the source of truth;
  `packages/transcripts/schema/transcript-run.v1.json` is generated from it and apps/stt's tests
  validate runs against it. Decision log: `apps/stt/CONTRACT-NOTES.md`.

## Pipelines

**Import / upload (default).** `media.completeUpload` / YouTube import → worker `transcribe` job
→ `POST /v1/jobs` (final) → callback → worker stores `stt_runs`, matches speakers, switches
the active run (`stt_runs.active`, `switched_at`), re-anchors edits, resolves the read model, queues `embed` (now mostly storing
vectors the run already carries).

**Live recording.** Each MediaRecorder chunk upload → `chunk` job chained with `prevState` →
provisional words in the read model within seconds; operators and MCP agents see them flagged
`provisional`. On stop, the chunks are concatenated server-side → one `final` job → it replaces
the chunk runs; edits made live re-anchor.

**Retranscribe.** Creates a new run; nothing is deleted. Edits re-anchor; conflicts show up in
`transcript.review`. `transcript.runs` lists runs; `transcript.setActiveRun` switches back.

## Ops (MCP surface)

| Op                                           | Replaces / notes                                                                                                                                                                                                  |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transcript.text`                            | Same output shape, from turns; speaker names from the registry; `provisional` marker; options `spans: true` (inline `[laughter 2.8s]`), `lowConfidence: true` (mark doubtful words `⟨Ng?⟩`)                       |
| `transcript.edit`                            | Replaces `updateSegment(s)`, `mergeSegments`, `splitSegment`, `renameSpeaker`. `edits: [{ atSec \| fromSec,toSec, find?, replace?, text?, speaker? }]`; `find` scoped to the range; one change-log group per call |
| `transcript.review`                          | `kind: lowConfidence \| conflicts \| unknownSpeakers \| suggestedSpeakers`: the worklist for cleanup agents                                                                                                       |
| `transcript.find`                            | Searches turns; returns `@sec` refs, no ids                                                                                                                                                                       |
| `transcript.spans`                           | Non-speech, quality, emotion, cut points over a range, for clips and audio-issue events                                                                                                                           |
| `transcript.runs`, `transcript.setActiveRun` | Run history and rollback                                                                                                                                                                                          |
| `transcript.promote`                         | Turn an edit (or a find/replace) into team vocabulary/correction → profile sync                                                                                                                                   |
| `transcript.voices`                          | The team's enrolled voices: per speaker, prints, sessions and who consented when (AutoLogger only; the web's Voices dialog)                                                                                       |
| `transcript.forgetVoice`                     | Deletes a team speaker's voiceprints (Study: `recordings.forgetVoice`); enrolling is `transcript.edit` `enrollVoice`                                                                                              |
| `moments.search`                             | Adds audio windows and span kinds to the blend                                                                                                                                                                    |
| `media.retranscribe`                         | New run, never deletes                                                                                                                                                                                            |

Clean break: the old ops are removed in the same change that adds `transcript.edit`, and the
plugins' skills and agents are updated with it (no aliases, so agents never see two ways to do
one thing). Skills (`transcript-cleanup`, `knowledge-graph`, `log-moments`) get
updated: cleanup works from `transcript.review` rather than reading everything, and log-moments
seeds from `transcript.spans` (laughter, applause).

## Downstream effects

- **Events, topics, wiki citations, compilations**: unchanged (session seconds).
- **Embed job / moments search**: reads turns and run vectors; adds audio windows.
- **Dashboards**: talk time by `speaker_id`; new queries over spans (laughter per speaker,
  dead air).
- **Knowledge graph**: person pages ↔ `speakers`; `graph_entities` can count appearances and talk
  time from data.
- **Change log**: entity `transcript_edit` replaces `transcript_segment`; revert = delete or
  restore the edit row, then re-resolve the range.

## Migration

1. Per audio segment, write the current `transcript_segments` **as they were first
   transcribed** into an `imported` run (model `deepgram/nova-3`). Reconstruct the originals from
   the change log's first `before` snapshot of each segment; for segments without history, use
   them as they are.
2. Turn each segment's change-log history into `transcript_edits` (text diffs → `text` edits
   over the changed words' times; speaker changes → `speaker` edits; merge/split → nothing,
   because turns are derived now).
3. Resolve; diff the resolved text against the current `transcript_segments` per session; any
   session that doesn't match exactly keeps its current text as the run (edits baked in) and is
   reported.
4. Existing speaker labels that match a wiki person page title → create `speakers` (no
   voiceprints; those come from the first `~/stt` run + confirmation).
5. Drop `transcript_segments` and `transcript_windows` after one release.

## Phases

1. **Run + edit + read model** with Deepgram data migrated as `imported` runs; new
   `transcript.edit`/`review`; old ops removed and plugins updated in the same release. No `~/stt` needed. This is the riskiest part
   and is independent of the model.
2. **`~/stt` batch** (`final` jobs, profiles with vocabulary/rules). Deepgram adapter in
   `~/stt` until the model is good enough.
3. **Speakers registry + voiceprints + auto-ID.** (Built: see "Phase 3 as built".)
4. **Near-live chunks.**
5. **Spans, cut points, energy, audio embeddings** in search and skills; per-team adapters.

## Risks / open items

- **Re-anchoring false positives** (an edit lands on the wrong repeated phrase). Mitigation:
  tight time windows, conflicts never apply silently, a test corpus of real edited sessions.
- **Timing drift between models** (±0.3 s typical, more on silence trimming): the ±5 s search
  in step 4. Tune it, the re-anchoring distance and the speaker thresholds on the local
  "YMH-import-base" team (18 real episodes) and its cleaned clones.
- **Chunk diarization consistency**: depends on `prevState` + voiceprints; the final pass is
  the backstop.
- **Biometric consent**: decided: a host (any team member with write access to the show) may
  confirm and enroll a guest's voice on their behalf; the consent row records who did. Retention
  and export still need writing down.
- **Read-model rebuild cost**: a 2 h episode is ~20k words, so a full rebuild is fine; range
  rebuilds keep edits fast.
- **Run blob growth with audio embeddings**: ~720 windows × 512 dims × f16 ≈ 0.7 MB per 2 h,
  acceptable.

## Phase 1 as built (differences from the plan above)

Built on branch `transcripts-v2-phase1`. Where it differs from the sections above, this wins:

- **No `transcript_words` table.** `transcript_turns.words` (jsonb `{w, s, e, c?}`) is the
  word-level read model; nothing read words without their turn, and a 20k-row write per edit
  bought nothing. Low-confidence queries run over that jsonb.
- **Active run = `stt_runs.active`** (partial unique index per session + recording), not
  `audio_segments.active_run_id`: session-level imports (no recording) need an active run too.
- **Postgres keeps each run's lexical core** (`stt_runs.words/speakers/spans`, columnar jsonb), so
  resolving never touches S3 and works without storage; the full TranscriptRun goes to S3 at
  `sessions/<id>/runs/<runId>.json.gz` when storage is configured (the media sweep keeps it).
- **Edit kinds are `text` and `speaker`.** Insert and delete are text edits with empty
  `from_text` / `to_text`. Spans are the **midpoints** of the first and last word covered, so
  an edit's words are exactly one contiguous stretch; an insertion sits between two midpoints.
  Edits carry an overlap `lane`. Status `satisfied` = the new run already reads `to_text`.
  Edits the worker makes from the show's rules are "quiet" (do not mark turns edited).
- **Turns keep the transcriber's segmentation**: `WORD_FLAGS.turnStart` marks where Deepgram (an
  utterance) or an imported cue started a segment; turns also break at speaker changes, recording
  boundaries, 2 s pauses, and after 60 s at a sentence end / 120 s anywhere. Turn ids are derived
  from session + lane + start.
- **Overlapping imported lines go to overlap lanes** (`words.lane`), and edits apply per lane.
- **`resolveTranscript(tx, sessionId)` rebuilds the whole session** (in memory, then writes only
  changed turns); no range argument was needed (a 2 h session resolves in well under a second).
- **Undo**: an edit cannot be undone while a later edit covers any of its words (the analogue of
  "only the newest change to an item"). Run switches (`stt_run`) undo by switching back; the run
  switched away from is kept so redo works. An undo is a switch too: it sets `switched_at`, so
  wiki pages citing the session show it as `retranscribed` again.
- **Speakers**: a name in `transcript.edit` finds or creates a team `speakers` row; generic labels
  ("Speaker 3") stay label-only. `speakerLabel` renames map a transcriber's cluster for the session
  (`session_speakers`), carried to a new run by time overlap.
- **Ops**: `transcript.edit` (items `at` | `fromSec`+`toSec` | `speakerLabel`, with `find`/`replace`,
  `text`, `speaker`, `fromText`), `transcript.review`, `transcript.runs`, `transcript.setActiveRun`,
  `transcript.promote`. `transcript.get` stays (the web app). `transcript.find` `idsOnly` became
  `refsOnly`; lines carry `ref` instead of `id`.
- **Migration** (`packages/transcripts/src/migrateV2.ts`): the original transcription comes from each
  segment's first logged `before`; the **net difference** to today's transcript becomes edits
  (per changed stretch, plus session speaker names and speaker edits) rather than one edit per
  historic change. Where lines break follows the original transcription (merges and splits were
  re-segmenting, which turns now derive). Old `transcript_segment` change-log entries stay as
  history; they cannot be undone and the web app shows them without an undo button. Sessions the
  edits can't reproduce exactly are "baked" (today's text as the run, no edits).
  - State per session in `transcript_migrations` (`done` with its outcome, or `failed` with the
    error and `attempts`; tried at most 3 times).
  - **Lazy**: every transcript read or write (`get`, `text`, `find` with sessionId, `review`,
    `runs`, `edit`, `replace`, `import`, `media.retranscribe`, `media.embed`, `media.delete`, the
    transcribe and embed jobs) calls `ensureMigrated` first, under the session's transcript
    lock, so nobody sees an empty transcript for a session with legacy segments. A failure rolls
    back to a savepoint and the session is baked instead; only if that fails is it recorded as
    failed. Show- or team-wide `transcript.find`, `search` and `moments.search` don't migrate:
    sessions not reached yet are missing from them until the background pass gets there.
  - **Background**: the worker starts its job loop, then moves the rest one transaction per
    session, logging progress and stopping between sessions on SIGTERM. One failing session never
    stops the others. `node --env-file-if-exists=../../../.env src/transcript/migrate.ts --dry-run [--session <id>…]`
    (in apps/autologger/server) checks a database by hand and
    exits 1 if any session failed.
  - An embedding that was current before the move is marked current after it, so the move alone
    triggers no re-embed.
- **Locking**: every transcript writer (edit, replace, import, setActiveRun, media.delete, undo
  of transcript changes, the transcribe job, the migration) takes
  `pg_advisory_xact_lock(hashtext('transcript:' || sessionId))` (`lockTranscript`, packages/transcripts). Edit order
  comes from a database sequence (`transcript_edits.seq`).
- **Undo**: `transcript.promote` and `shows.update` are recorded (entity `show_transcription`;
  `shows.update`'s other settings as `show_settings`; needs show management to undo). The worker's rule edits are in the change log as the worker's (one group
  per job). The later-edit check also guards redo and is per lane.

## Module (platform step 3)

Since platform step 3 the code lives in `packages/transcripts` (docs/developers/platform-modules.md,
"Step 3 as built"): its tables are in the `transcripts` Postgres schema, it reaches sessions,
shows and audio segments only through `TranscriptsHost` (apps/autologger/server/src/transcripts.ts), and
the TranscriptRun JSON Schema is `packages/transcripts/schema/transcript-run.v1.json`
(`npm run schema -w @nrvo/transcripts`).

## Phase 2 as built (AutoLogger → apps/stt)

- **Engine per show, overridable.** `shows.transcriptionEngine` (`deepgram` default | `stt`),
  `transcriptionQuality` (`fast` | `accurate`), `transcriptionStyle` (`verbatim` | `clean` | null)
  and `accurateRerun`; sessions carry nullable overrides of the first three, and
  `media.retranscribe` takes one-off `engine`/`quality`/`style`. Choosing `stt` without `STT_URL`
  answers `unavailable`. `stt_runs.quality` records what an stt run was asked for.
- **Client and pipeline** live in the module: `packages/transcripts/src/stt.ts` (HTTP client, retry
  rules, poll backoff) and `src/sttJob.ts` (`runSttJob`: submit, resume, poll, validate;
  `storeTranscribedRun`); `apps/autologger/server/src/media/stt.ts` only binds them to
  `STT_URL`/`STT_TOKEN` and adds `requireStt`. Typed by `sttApi.ts`. The worker **polls**
  `GET /v1/jobs/{id}` (2 s growing to 15 s, or 60 s with callbacks, below). The job payload keeps `stt: {runId, jobId,
  resubmits, submittedAt, callbackSecret?, callbackJobId?}`; job payloads are never returned by
  an op (they hold the callback secret).
- **Callbacks** (`STT_CALLBACK_URL`, optional; `src/sttCallback.ts`). Set, each job asks the
  service to POST to `<STT_CALLBACK_URL>/hooks/stt/<variant job id>` with a per-run secret kept
  in the payload. The app's route (`handleSttCallback`, one line in each variant: the only non-op
  route besides auth, OAuth, MCP, file transfers and sockets) verifies the signature on the raw
  body (constant-time, 300 s window) and, when that job is running and polls that service job,
  NOTIFYs `stt_callbacks`; the worker LISTENs and ends that job's poll wait at once. A callback
  only wakes a poll, so the poll stays the source of truth: lost, repeated or replayed callbacks
  are harmless (a callback that beats the worker saving the service job's id wakes nobody; the
  poll finds the job done). The backoff grows to 60 s instead of 15 s only while the polled
  service job was submitted with a callback. Answers: 204 (verified), 401 (missing or bad
  signature, stale timestamp, or no such job: one answer), 413 (over 16 KiB, streamed bodies
  too). If the service cannot reach `STT_CALLBACK_URL`, jobs still finish, up to 60 s late.
- **Resume vs retry.** _Resume_: the next attempt of a job whose service job is still alive (the
  worker restarted, or more than 10 polls in a row hit transport errors / 5xx) polls the same
  `jobId`, with the same deadline. _Retry_: when the service job ended in `internal` (or an
  unknown code), the payload gets a fresh `runId` and no `jobId`, and the queue's next attempt
  (bounded, with backoff) submits a new service job with a new clock. _Resubmit_ (within one
  attempt, twice at most per run): `profile_not_found` / `profile_stale` re-send the profile,
  and a lost job (`not_found`) is submitted again; `resubmits` is persisted, so the
  idempotency key `jobId:runId:resubmits` stays right across restarts. The deadline
  (`STT_JOB_TIMEOUT_MIN`) runs from the run's first submit (`submittedAt`), not from each
  attempt; past it the service job is cancelled and the job fails for good.
- **Already stored.** An attempt whose `runId` is already in `stt_runs` (stored, then the job
  failed after the commit, e.g. queueing the embed job), or whose insert hits that run id, only
  does what follows the commit (embed job, realtime) and finishes.
- **Deleted meanwhile.** Each poll checks the recording still exists; when it is gone the
  service job is cancelled and the job ends as done ("Audio segment was deleted").
  `media.delete`, `sessions.delete`, `shows.delete` and `teams.delete` also cancel the service
  jobs (`payload.stt.jobId`) of the queued or running transcriptions they remove, after commit.
- **Errors**, per the contract: every job error code but `internal` is permanent
  (`PermanentError`, no retry); `internal`, unknown codes, 5xx/429/408 and transport errors are
  retried (above); a result that fails `TranscriptRun` validation fails for good. A failure
  never touches the active run.
- **Result**: the service PUTs gzip JSON to a presigned URL at `runBlobKey(session, run)`
  (`presignServerPut`, signed Content-Type and Content-Encoding); the worker reads it,
  validates it and feeds the same pipeline as Deepgram (activate, re-anchor edits, show rules as
  edits, embed). The blob is the run's stored copy. The audio GET and result PUT URLs are valid
  for `STT_JOB_TIMEOUT_MIN` + 1 h, at least 12 h: the service downloads the audio when it starts
  the job (after its queue wait, and again if it restarts and re-queues it), and AutoLogger
  cancels a job `STT_JOB_TIMEOUT_MIN` after its first submit; every resubmit signs fresh URLs.
- **Data sent.** What goes to the stt service: to build each team's vocabulary profile, AutoLogger sends it
  the team's show key terms, wiki page titles and aliases (people, bits and topics), speaker names
  and speaker labels, short corrections made in its transcripts (heard → meant), proper nouns from
  chapter (topic) titles, web addresses said in its transcripts, and the text of ad-read events
  (their sponsor names and URLs); with each job, the session's key terms, its episode title and
  names that its YouTube comments mention; since phase 3, the voiceprints people enrolled (below).
  This goes only to the self-hosted service at
  `STT_URL`, which caches the profile (deleting the team deletes it there); no third party
  receives it. Deepgram shows send only their key terms, as before.
- **Profile** (`apps/autologger/server/src/transcription/profile.ts`, one per team, id = team id), following
  `apps/stt/docs/profiles.md`: weight 3 show key terms; weight 2 wiki people and aliases, team
  speakers and named speaker labels, proper nouns in corrected text, **sponsors** (web addresses
  said at least twice in the team's transcripts or corrections, plus names and URLs in messages
  of ad-read events, each URL with a spoken `soundsLike`, "hims dot com slash yannis", and its
  brand); weight 1 wiki bits/topics of ≤ 3 words and proper nouns in chapter titles. Guessed names (from corrections, ad
  reads, chapter titles, bits/topics) are doubtful when every word of them is said in lower case
  in at least 2 of the team's turns ("News", "Move", "Announcement": title-case chapter titles),
  and so is a single plain word from chapter titles or bits/topics ("Holidays", "Padding"); stt's
  name snapping would capitalize them everywhere (seen in the live check). A doubtful term goes
  in only when it has a capital after a lower-case letter ("YouTube") or the team's transcripts
  write it capitalized mid-sentence in at least one turn and at least as often as in lower case
  (which must be under 20 turns): "Comedy Store", "Key West", "Zurich" stay. A possessive is
  checked by its name; stop words count as ordinary. Up to 10,000 distinct words are checked,
  each through the turns' full-text index, 250 per statement (on the dev teams a 228-session
  team builds in about 5 s, no statement over 3.4 s). Known limit: stt's own runs count, so a
  wrong term already boosted (and snapped to a capital) can keep itself in; corrections undo it.
  Corrections:
  a short fix made at least twice whose `heard` is not ordinary for the team (common words, or
  in ≥ 30 turns) nor a vocabulary term. Per job, `sessionTerms` = session terms, show terms,
  title spans and proper nouns the session's YouTube comments name ≥ 3 times. Voiceprints: see
  "Phase 3 as built". The profile is built at most every 5 min per team and worker (cached, so a
  nightly batch builds it once), with a 30 s `statement_timeout` on its queries and its build
  time logged, and PUT only when its hash changed (`stt_profiles`); its queries are ordered and
  its terms and corrections sorted, so the hash is stable. Bounds: 1000 correction pairs looked
  at (kept or not, the "ordinary" check is one query), ad-read events filtered by category in
  SQL, and the spoken-URL regex scans only the team's latest 300 sessions (it has no index; a
  trigram index on `transcript_turns.text` is the follow-up if that ever is too slow or too
  narrow). Deleting a team deletes its profile on the service.
- **Nightly accurate re-run** (`apps/autologger/server/src/worker/rerun.ts`): every 15 min the worker checks
  the window starting at `STT_RERUN_HOUR` (default 2) lasting `STT_RERUN_HOURS` (default 4) and
  queues up to `STT_RERUN_MAX` (default 20) accurate jobs per window (re-runs queued in the last day
  count) for recordings of
  opted-in stt shows whose active run is not accurate, skipping ones with a queued/running
  transcription or a failed re-run in the last week. The window is in the worker's local time
  (`Date.getHours`, its `TZ`). Re-run jobs (`payload.rerun`) are claimed after every other job
  but waveforms, and at most `STT_RERUN_CONCURRENCY` run at once across workers (default one
  less than the transcribe slots), so a batch of re-runs never blocks a user's transcription.
- **Web**: Settings → Show details → Transcriber / Quality / Nightly upgrade; the audio list has
  "Transcribe again with stt, accurate". `/api/capabilities` reports `stt`.
- **Dev**: `compose.dev.yaml --profile stt` (GPU + NVIDIA Container Toolkit) or the venv; see
  `apps/autologger/docs/developers/self-hosting.md`.

## Phase 3 as built (speakers: voiceprints)

Where it differs from "Speakers" above, this wins. AutoLogger's web transcript tab has the
screens: **Remember this voice** in Rename speaker (`enrollVoice`), a **Sounds like** list of
suggested speakers (`transcript.review suggestedSpeakers`; confirming is the rename) and a
**Voices** dialog (`transcript.voices`, with Forget voice). Study has no screen for them.

- **Enrolling** is part of naming: `transcript.edit { speakerLabel, speaker, enrollVoice: true }`
  (session-wide renames to a person's name) stores the voice of each stt cluster with that label
  in `speaker_voiceprints` (`embedding`, `model` = the run's `speakerModel`, now kept in
  `stt_runs.speaker_model`; `source_session_id`, `run_id`, `cluster`, `consented_by`,
  `consented_at`). The caller consents, for a guest too (the biometric consent decision above).
  Only stt runs carry voices; Deepgram, imported transcripts and edit labels answer
  `bad_request`. A speaker keeps its newest 50 prints; the profile sends the newest 20 per
  speaker as `{ v, model }`. No `speakers.confirm` / `speakers.*` ops.
- **Forgetting**: `transcript.forgetVoice { sessionId, speaker }` (Study:
  `recordings.forgetVoice`) deletes every print of that team speaker, erases `embedding` from
  the stored run clusters enrolled for or named that speaker (so no copy in Postgres can enroll
  the voice again; the service's original run JSON in object storage keeps its vectors until
  the run is deleted), and resends the team's profiles after commit (host `voiceprintsChanged`;
  AutoLogger reads prints fresh on every sync, so no worker's cached profile brings a voice
  back). Matches to a speaker with no prints left are ignored (a run made with an older
  profile). Deleting a speaker or the team cascades.
- **Listing**: `transcript.voices { sessionId }` (AutoLogger only; team members: read access to the session
  and membership of its team) lists the team's
  speakers with prints: `prints`, `sessions`, `lastEnrolledAt` and `consents` (each consenting
  user's name and latest time, newest first).
- **Who**: anyone who may edit a session of the team may enroll or forget (the consent decision
  above: a host may consent for a guest; the print records who did).
- **Change log** (`speaker_voiceprint`): an enrollment undoes by deleting the print (and
  resending the profile); undoing only the rename keeps the print. A forget is never undone (a
  voice comes back only with a new consent). Snapshots never hold the embedding.
- **Matching**: when a run becomes active (`activateRun`), after the previous run's names are
  carried over, each still-unnamed cluster the service matched to a voice of the source's own
  team is mapped in `session_speakers`: score ≥ `auto` → source `auto` (named), `suggest`–`auto`
  → `suggested` (transcripts keep the cluster's label; `transcript.review` kind
  `suggestedSpeakers`, and `unknownSpeakers` items carry `suggested { speaker, score }`).
  Confirming is the ordinary rename. Suggestions are not carried to a later run. One cluster per
  speaker per run, best score first.
- **Thresholds**: 0.65 / 0.45 (the service's defaults), AutoLogger `STT_MATCH_AUTO` /
  `STT_MATCH_SUGGEST` (keep them in step with the service's, which decides what it reports);
  Study uses the defaults. Tuned in #549 on the 18 YMH import base episodes (6 shows, fast
  diarization, leave-one-episode-out enrollment of every named person; `apps/stt/docs/models.md`,
  "Voiceprint match thresholds"): no other person's voice scored over 0.44 in 1,919 pairs, and
  the right person scored 0.59 or more against a mean print (0.49 against a single one). 0.65
  keeps a 0.2 margin over the worst other voice and names 96% of enrolled people outright (86%
  from one print); 0.45 suggests every right person in the data, from one print too.
- **Study** gets the same: `recordings.editTranscript` takes `enrollVoice`, its space profiles
  send the space team's voices.
