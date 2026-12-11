# Models: what runs, why, and where we go next

Written 2026-12-10 for phase 2 (batch `final` jobs). Measured results: see "Measurements" at the
end and the commit history.

## Hardware

One NVIDIA GB10 (DGX Spark class): Blackwell GPU (sm_121), 128 GB unified memory shared with the
CPU, 20 Arm cores (aarch64), CUDA 13 driver. 634 GB free disk. Consequences:

- PyTorch comes from the `cu130` aarch64 wheels (torch 2.14). CTranslate2 (faster-whisper,
  WhisperX) ships CPU-only wheels for aarch64, so the Whisper fast path is not available here
  without building it from source; NeMo and Transformers run on plain PyTorch and work.
- The fast pipeline's models together use ~6 GB; accurate mode adds a ~66 GB model (see
  "Accurate mode"). Other services (Ollama embeddings) share the GPU, so we keep the fast
  models small and load them once.

## The pipeline (local backend)

| Stage | Model | Licence | Why |
| --- | --- | --- | --- |
| ASR | `nvidia/parakeet-tdt-0.6b-v2` (NeMo FastConformer + TDT decoder) | CC-BY-4.0 | Best open English model that gives native word timestamps and per-word confidence at very high speed (~6% average WER on the Open ASR leaderboard, ~300× real time here). Punctuation and capitalization built in. |
| Key-term biasing | NeMo GPU phrase-boosting tree (greedy TDT) | | Shallow fusion of profile vocabulary + session terms during decoding; no retraining. |
| Word alternatives | Same model, batched beam search (`malsd_batch`, beam 4, N-best) over ±1.5 s around doubtful words | | Gives real competing spellings ("Har" → "Harr") with posteriors. |
| Speaker embeddings | `nvidia/speakerverification_en_titanet_large` (192-d) | CC-BY-4.0 | Strong, small, not gated; the same vectors serve clustering and voiceprints. |
| Diarization | NeMo multi-scale NME-SC spectral clustering (long-form mode) over TitaNet windows on the ASR's speech regions, then phrase-level voting; short phrases (≤ 2 s) also scored on their own embedding, and margin-aware blip smoothing keeps real interjections (see "Fast turn-taking") | Apache-2.0 code | No speaker-count limit (podcasts have 2-5+), estimates the count itself, needs no gated model, and gives us one embedding per cluster for voiceprint matching. |
| Audio events | `MIT/ast-finetuned-audioset-10-10-0.4593` (AST, AudioSet 527 classes), run on 4 s windows | BSD-3 | Cheap laughter / applause / music tags. Position embeddings cut to 4 s windows (2.5× faster than padding to 10 s). |
| Silence, dead air, energy, cut points | signal levels and word gaps | | No model needed. |

### Candidates considered

ASR
- **Canary-Qwen-2.5B** (NVIDIA, top of the Open ASR leaderboard at ~5.6% WER): a speech-LLM; no
  native word timestamps (needs forced alignment), slower, LLM-style failure modes on 3 h audio.
- **Nemotron 3.5 Transcribe (30B-A4B MoE, Dec 2026)**: prompting with context and vocabulary,
  speaker-attributed output, CTC-aligned word timestamps, 40 languages, up to 1 h per request.
  Strongest candidate for an "accuracy tier" and for vocabulary adaptation by prompt; ~60 GB
  in bf16 and far slower. Built as accurate mode; see "Accurate mode".
- **Parakeet-TDT 0.6B v3**: multilingual (25 European languages); slightly worse English. Switch
  if non-English shows appear (`STT_ASR_MODEL`).
- **Whisper large-v3 / turbo** (faster-whisper, WhisperX): good prompting (`initial_prompt`,
  `hotwords`) but hallucinates on long silence/music, word times need alignment, and the fast
  CTranslate2 build is not available on aarch64+CUDA.
- **Qwen3-ASR**: competitive WER; timestamps via a separate aligner.

Diarization
- **pyannote `speaker-diarization-community-1`**: very good, handles overlap, but the weights are
  gated on Hugging Face (needs an HF token and accepting terms). Easy to add as a backend
  option when a token is configured; its WeSpeaker embeddings would then be the voiceprint space.
- **Sortformer v2 streaming** (NVIDIA): end-to-end, best DER in recent benchmarks on meetings,
  handles overlap, and streams (good for chunk mode), but limited to 4 speakers. Measured on our
  episodes (see "Fast turn-taking"): its speaker ids drift over long episodes and it does not
  beat the default on short turns. Implemented behind `DiarOptions.sortformer`, off. Still the
  candidate for chunk mode and as an overlap detector (`lane`s, `crosstalk` spans) in phase 4/5.
- **pyannote 3.1 / community-1**: not tried; gated (`gated: auto`, needs an HF token).
- **DiariZen** (WavLM + pyannote): strong open DER but CC-BY-NC weights.

Audio events / embeddings
- **CLAP** (`laion/clap-htsat-unfused`, Apache-2.0) for `audioEmbeddings` and `/v1/embed`
  `space: "audio"`: planned for phase 5; same 10 s windows the contract's example uses.
- **BEATs / PANNs**: alternatives to AST for tagging; AST is good enough to start.

## Accurate mode (`quality: "accurate"`)

| | Fast (default) | Accurate |
| --- | --- | --- |
| ASR | Parakeet-TDT 0.6B v2 | Nemotron 3.5 Transcribe 30B-A4B (bf16, Transformers) |
| Wording | clean (drops repetitions, many backchannels) | `style: "verbatim"` (default) or `"clean"` by instruction |
| Vocabulary | phrase-boosting tree | "Context terms" in the instruction (first 150) |
| Word times | TDT timestamps | CTC timestamp head + forced alignment |
| Word confidence | calibrated entropy confidence (AUROC ~0.84) | token probabilities, uncalibrated (AUROC ~0.63) |
| Alternatives | N-best re-decoding | none |
| ASR real-time factor | 0.003 (whole pipeline ~0.013) | 0.14-0.19 in batches of four 10 min pieces |
| Memory | ~6 GB | ~66 GB of weights in unified memory; model load ~8 min from this disk |

Accurate mode loads the model on demand and unloads it after the job unless
`STT_ACCURATE_KEEP_LOADED=1` (the GPU is shared with Ollama); with it kept loaded a 3 h episode
takes ~25-35 min. Diarization, spans and voiceprints run the same shared path.

- **Own lane.** Accurate jobs run in their own worker lane, one at a time, so a model load or a
  long accurate job never holds up fast jobs (which use ~6 GB beside it).
- **Weights.** `STT_ACCURATE_MODEL` unset means `<STT_DATA_DIR>/models/nemotron-3.5-transcribe`
  (where `scripts/fetch_model.py` puts them) when it exists, else the Hugging Face id, which
  downloads 67 GB.
- **Load.** The load runs in a thread: a cancel ends the job at once and the finished load is
  unloaded again (the wait checks for a cancel every second). Before loading, the job fails
  with an `internal` error when `MemAvailable` is under `STT_ACCURATE_MIN_FREE_GB` (72), or,
  with engine `auto` and a Deepgram key configured, falls back to Deepgram like any local
  failure. Generation checks for a cancel every
  16 tokens. `python -m stt` enables `faulthandler`, so a native crash prints a stack.
- **Known problem: the load can take the machine down.** Twice in the Study pilot the service
  died silently ~4 min into loading, and a later load from the local weights froze the whole
  machine into a reboot with ~107 GB reported available beforehand. The likely cause is unified
  memory: `from_pretrained` reads the 63 GB of safetensors through the page cache while copying
  them to GPU memory, and both come out of the same 121 GB (`MemAvailable` counts page cache as
  free, so the guard above cannot see it). Earlier accurate runs (the `accv` tags) loaded fine
  on a quieter machine. Until the load is reworked (e.g. shard by shard with the page cache
  dropped behind it) and verified, treat accurate mode on this machine as unsafe.

Canary-Qwen-2.5B was also tried (text only: no word times, ≤ 40 s per request): 4.3% / 8.8% WER
against Deepgram on Tom Talks 18 / 2 Bears 30 vs Parakeet's 4.4% / 9.3%, at 10× Parakeet's time
and 7 GB. Not worth a tier: no timestamps and no verbatim control.

## Adaptation per team

The app owns the profile (vocabulary, voiceprints, corrections, rules) and PUTs it; `~/stt`
uses it at three levels, cheapest first:

1. **Decode-time biasing (now).** Session terms and profile vocabulary (by weight) go into the
   phrase-boosting tree (`STT_BOOST_ALPHA` 0.5, session terms ×`STT_SESSION_BOOST` 2). Then
   deterministic word-level fixes: corrections (`heard` → `meant`), vocabulary `soundsLike`,
   literal rules; then, behind `STT_SNAP_NAMES`, compound joining, phrase and name snapping
   (`join_compounds`, `snap_phrases`, `snap_names`, in that order); key-term casing; flag 16 on key-term words. Watch for
   "key-term bleed" (a term forced onto audio that doesn't say it): compare term counts across
   runs, as AutoLogger already does for Deepgram.
   - **Boost strength.** Profile vocabulary is boosted at α 0.5 (`STT_BOOST_ALPHA`) and the job's
     `sessionTerms` twice as hard (`STT_SESSION_BOOST` 2, so α 1.0): NeMo's config has one score
     for every phrase, but its graph builder takes one per phrase, and `asr_nemo.phrase_weights`
     fills that in while the decoder is configured (#526). Each one-word phrase ending in a
     lower-case consonant or "e" (not s, x, z, h or y) also gets its "+s" plural, boosted like the
     phrase ("Mennonites"): boosting only the singular made the decoder drop a spoken "-s"
     (History Hyenas' Rumspringa episode: 16 "Mennonite" for "Mennonites" at ×2, 2 at ×1, none
     with plurals). Phrases that share leading tokens share tree nodes, which keep the higher
     score, so a profile phrase that starts like a session term gets the session boost on that
     prefix. On the 18 podcast episodes (term = an episode's session terms; ref = corrected
     Deepgram):

     | Boost | Term recall | Term precision | WER, corrected segments |
     | --- | --- | --- | --- |
     | profile + session terms, α 0.5 for all | 0.907 | 0.811 | 0.1035 |
     | profile + session terms ×2 + plurals (default) | 0.912 | 0.809 | 0.1036 |
     | profile + session terms ×4 | 0.919 | 0.783 | 0.1034 |
     | session terms only, α 0.5 | 0.910 | 0.900 | 0.1068 |
     | session terms only, α 1.0 | 0.923 | 0.878 | 0.1076 |
     | session terms only, ×2 + plurals | 0.922 | 0.888 | 0.1073 |
     | session terms only, α 2.0 | 0.925 | 0.792 | 0.1083 |

     Bleed comes from α itself, not only from long lists: with only an episode's 3-10 session
     terms, precision falls from 0.90 to 0.79 at α 2.0. At ×4 "Bob Woodward" became "Bob Woodward
     and Bernstein" 12 times. On two Study talks (the talks' key terms only) α 0.5 wrote 3
     "Claude" to 11 "cloud" and 59 to 12; α 1.0, what session terms now get, 7 to 7 and 69 to 2;
     α 2.0 10 to 4 (one a real "cloud") and 72 to 0. Phrase snapping (`snap_phrases`) fixes the
     multi-word cases ("cloud code" → "Claude Code") without touching α.
   - **Product names in the Study pilot (#478, #526).** The ten pilot talks re-run in fast mode
     with the space's current profile (336 names) and each talk's session terms. Cause per term:
     - *Not in the profile or session terms at all:* METR ("meter" ×3), Zed ("Z editor"),
       OpenClaw ("open claw"), "dangerously skip permissions" ("dangerously skipped
       permissions" ×5). No claim, page title or document title in the space writes them, so
       they never reach `~/stt`. Given as session terms, boosting fixes "dangerously skip
       permissions" (0:5 → 5:0) and one of three METR; Zed stays "Z editor"; "open claw" is then
       joined to "OpenClaw" (`join_compounds`). Names from the space's document bodies would carry
       OpenClaw and Codex, but those bodies are mostly papers ("Table", "Figure", "Wang": 5,594
       names), too noisy for a profile.
     - *In the profile, fixed by current code:* Datadog (the stored stt 0.1.0 runs had 3 "Data
       Dog"; now 8:0) and Managed Agents (8:0 in the long-horizon talk). Boosting Datadog harder as
       a session term brought back 3 lower-case "data dog", which joining leaves alone (see below).
     - *Common-word collisions, not fixed:* Codex as "codecs" (1, still there at ×2), METR as
       "meter", threads as "threats" (1:3 in the MCP talk; 3:1 when "threads" is a session term).
       "meter", "codecs" and "threats" are real words (the podcast references have as many
       "threat" as "thread"), so snapping refuses lower-case words; only an explicit term or a
       `soundsLike` the app chooses can change them.
   - **Joining split names** (`join_compounds`, stt 0.2.2). A one-word key term the ASR wrote as
     2-3 words or hyphenated is joined when the pieces spell it and are all capitalized or split
     at the term's own capitals: "open hands" → "OpenHands", "Claude MD" → "CLAUDE.md" in the
     talks; "Blue Chew" → "BlueChew" (4) and "Red Man" → "Redman" in the podcasts. A first version
     that also joined plain lower-case pieces wrote "a good man" as "a Goodman", hence the rule.
     It never joins across speakers, channels or a pause over 0.5 s, and keeps a span that spells
     a multi-word or hyphenated key term as written (these guards were added after the
     measurements below; they only narrow what joins).
     18 podcast episodes, against `p05final2`: WER on corrected segments 0.1036 → 0.1031, term
     recall on corrected segments 0.833 → 0.845, whole-episode term recall 0.912 → 0.911 and
     precision 0.809 → 0.808 (5 words changed in 18 episodes). The whole-episode numbers score
     against raw Deepgram, which writes "Blue Chew" 3 times; the corrected transcript writes
     "BlueChew" 10 times and never "Blue Chew" (Your Mom's House 884: WER on corrected segments
     0.139 → 0.122). "Red Man" → "Redman" is a toss-up: the episode's own reference has 2
     "Redman" and 1 "red man".
   - **Casing is guarded.** A one-word term in plain capitals ("Because", "Data") recases
     nothing when the ASR writes the word in lower case more often than capitalized
     mid-sentence; a lower-case term never lowers a word; a sentence-case phrase ("Cost and
     latency") keeps the first word's casing. A profile that took sentence starts for names
     (#465, #478) no longer title-cases ordinary words.
2. **Voiceprints (now).** Cluster embeddings are matched to profile voiceprints (cosine, one
   cluster per person). AutoLogger enrolls prints from confirmed clusters (the run's
   `speakers[].embedding`), so prints are always in the model's own space.
3. **Adapters (later).** Promoted corrections and confirmed transcripts are training data:
   - per-team **LoRA/linear adapters** on the Parakeet encoder (NeMo supports adapter modules;
     a few MB per team, trained in minutes on the GB10, swapped per job by `profile.id`);
     `adapterStatus` in `GET /v1/profiles/{id}` reports `none | training | ready`;
   - per-team **word-boosting lists with weights learned** from which terms were corrected;
   - a **text-only adaptation** path (NeMo's text-to-speech-free LM fusion or a small n-gram
     LM from the show's wiki and corrected transcripts) for names and jargon.
   `DELETE /v1/profiles/{id}` removes `data/adapters/<id>` with the profile.

## Our own model, later

1. **Collect**: every agent/human correction in the transcripts module's edit layer is a (audio
   span, wrong words, right words) triple; confirmed speaker names give diarization labels. Keep
   consent and the team's data boundaries (only train a team's adapter on its own data; a shared
   model only on data teams opt in to).
2. **Fine-tune Parakeet-TDT** on podcast audio with corrected transcripts (NeMo fine-tuning
   recipes; 0.6B trains comfortably on one GB10). Target the measured gaps: names/jargon,
   backchannels and verbatim disfluencies ("I I", "yeah" under the other speaker), crosstalk.
3. **Verbatim vs clean**: Parakeet drops repetitions and many backchannels (the main source of
   "deletions" against Deepgram, see below). Decide which the apps want; fine-tuning on
   verbatim targets would add them back.
4. **Overlap**: add an overlap-aware diarizer (Sortformer or pyannote) to fill `chan` lanes and
   `crosstalk` spans.
5. Evaluate every candidate with `scripts/evaluate.py` on the same episodes before switching
   the default; the run's `model`/`modelVersion` keep runs comparable.

## Closing the gap with Deepgram (2026-12-10)

Measured on all 18 episodes of the YMH import base (6 shows × 3), against agent-corrected copies
(see `apps/stt/docs/profiles.md` for the profile recipe and the per-step table). WER on corrected
segments, word-weighted:

| Setup | 18 episodes | 5 episodes with accurate runs |
| --- | --- | --- |
| Fast, key terms only (before) | 10.7% (clean 9.6%) | 11.4% (clean 10.5%) |
| Fast + full profile, name snapping, learned corrections | 10.3% (clean 9.3%) | 10.5% (clean 9.6%) |
| Accurate, verbatim, same profile | – | **8.4%** (clean 8.5%) |
| Deepgram nova-3 | 5.3% | 4.7% |

- The biggest gap was **wording style, not recognition**: the corrected transcripts are
  near-verbatim (they were made from Deepgram's verbatim output), and Parakeet writes clean text.
  Two thirds of its deletions on corrected segments were repetitions, false starts and
  backchannels. Removing fillers, backchannels and repeats from both sides ("clean WER") only
  closes part of it, because false starts ("was like the I remember I was like") don't
  normalize away. A verbatim-capable model is the lever: Nemotron verbatim halves deletions.
- **Names** were the other visible error class (BlueChew, Skoal, Macroom, LeeAnn). Name recall on
  corrected segments rose from 66.9% to 83.1% (Deepgram's original output: 62.2%), mostly from
  the episode title, proper nouns from other episodes' corrections, and learned corrections.
- Deepgram's numbers here are flattering by construction: corrections were made on its output, so
  every word an agent left alone counts as right for Deepgram. The remaining 3-4 points are an upper
  bound on the real gap.
- Boost strength 0.5 is the default for the profile: 1.0 raises name recall to 84.7% but costs
  precision (0.76) and WER (+0.2); 0.25 is within noise of 0.5. Session terms get twice that
  (#526, "Adaptation per team").
- Diarization agreement with the corrected labels averages 93.7% (Deepgram 97.0%, but the labels
  are Deepgram's own, renamed). On History Hyenas (two hosts) stt disagrees on 14-25% of words;
  long segments labelled "Chris" whose content is Yannis's history narration (Kierkegaard
  episode, e.g. @1030 s, @1236 s) suggest reference errors, but this needs a listen.

## Fast turn-taking (2026-12-10)

The user's listen-check (40 hard clips judged by ear; gold in `~/stt/data/listen-check`, never
committed) showed every system merging quick interjections ("Yeah.", "It is.") and rapid
two-host alternation into the dominant speaker's turn. `scripts/score_listen_check.py` scores
speaker turns against it: gold turns are the user's typed `Name: text` notes (or the version they
picked), aligned to the run's words; stt clusters are mapped to people once per episode against
the agent-corrected reference. 36 of 40 clips are scorable (75 turns, 18 interjections ≤ 3 words
between other speakers). `scripts/diar_runs.py` re-runs only diarization on cached ASR words.

| variant | turn acc. | multi-speaker clips | interjections | interj. the ASR wrote | clips all right | 18-episode agreement | diar. RTF |
| --- | --- | --- | --- | --- | --- | --- | --- |
| before (TitaNet, phrase vote, blip smoothing) | 74.7% | 67.3% | 6/18 | 6/13 | 24 | 93.78% | 0.0035 |
| + margin-aware smoothing only | 76.0% | 69.2% | 7/18 | 7/13 | 24 | ≈ | 0.0036 |
| + phrase embeddings only (≤ 2 s) | 77.3% | 71.2% | 6/18 | 6/13 | 24 | ≈ | 0.0040 |
| **both (new default)** | **85.3%** | **82.7%** | **11/18** | **11/13** | **27** | **93.84%** | **0.0040** |
| Sortformer v2.1 labels | 69.3% | 71.2% | 10/18 | 10/13 | 19 | 86.9%* | 0.0060 |
| Sortformer segments + TitaNet identity | 74.7% | 67.3% | 8/18 | 8/13 | 24 | 93.4%* | 0.0063 |
| … + short phrases keep their own label | 85.3% | 82.7% | 11/18 | 11/13 | 27 | 93.3%* | 0.0063 |

\* mean over the 14 listen-check episodes (93.44% for the old default on the same 14).

- **Why it works.** A "Yeah." was scored on 1.5 s windows dominated by the other speaker, and
  blip smoothing then folded any 1-2 word run back into the surrounding speaker. Now every
  phrase of ≤ 2 s (phrases end at a 0.3 s pause or sentence punctuation) is also embedded on
  its own audio (tiled to 1 s for TitaNet), and a blip is kept when it sounds like its own
  speaker by ≥ 0.05 cosine over the surrounding one. Margins 0.02-0.05 and phrase lengths
  1-3 s give the same result; 0.10 loses interjections.
- **Sortformer** (`nvidia/diar_streaming_sortformer_4spk-v2.1`, offline "very high latency"
  setting): its own ids drift in long episodes (ari28: one host's id is replaced after ~75 min;
  agreement 96.8% → 65.4%). Used only for turn boundaries with TitaNet identity it folds short
  interjections into segments; with short phrases keeping their own label it ties the default
  at 1.6× the diarization time and a second model. Off by default.
- **What remains is mostly ASR.** 5 of the 18 interjections never appear in fast-mode words
  (Parakeet drops backchannels), so no speaker assignment can label them. Accurate mode
  (Nemotron, verbatim) writes some of them: on the 9 clips of its 3 episodes interjections go
  2/6 → 3/6 with the same diarization. Its episode agreement is lower (89.3% vs ~91.6% fast on
  those episodes), which needs a look before accurate runs are diarized by default.
- Still wrong: Chris Distefano / Yannis Pappas (History Hyenas) are close voices for TitaNet;
  History Hyenas agreement stays at 74.6-86.4% (the reference also has errors there).
- Overlap lanes (`lane` 1+) were not tried: no model we kept produces overlap.

## Voiceprint match thresholds (2026-12-11)

A run's cluster that sounds like an enrolled person carries `match { speakerId, score }`, the
cosine of the cluster's voice with the person's mean print (clipped to 0..1). The apps name the
speaker from `STT_MATCH_AUTO` and only suggest it from `STT_MATCH_SUGGEST` (#549 tuned both).
`scripts/voice_match_eval.py` measures them on fresh fast-mode diarization
(`diar_runs.py --tag vp549`) of the 18 YMH import base episodes (6 shows, 43 clusters, 28 of a
person heard in another episode): leave one episode out, enroll every named person's clusters
from the others (guests too, as distractors), match the held-out clusters as `match_speakers`
does, and score against the agent-corrected speaker names.

| prints | right person: min / p5 / median | any other person: max / p99 |
| --- | --- | --- |
| mean of the other episodes' prints (28 pairs / 592) | 0.586 / 0.717 / 0.944 | 0.433 / 0.372 |
| one print (a person enrolled once; 128 / 1,327) | 0.494 / 0.561 / 0.868 | 0.442 / 0.389 |

| threshold | right person kept (mean / one print) | other people over it |
| --- | --- | --- |
| 0.45 | 100% / 100% | 0 |
| 0.50 (old suggest) | 100% / 99.2% | 0 |
| 0.60 | 96.4% / 89.8% | 0 |
| **0.65 (auto)** | **96.4% / 85.9%** | **0** |
| 0.70 (old auto) | 92.9% / 81.2% | 0 |

- **Defaults now 0.65 auto, 0.45 suggest** (were 0.70 / 0.50, untuned). No cluster was ever
  named wrong at 0.35 or above; 0.65 keeps a 0.2 margin over the closest other voice (Chris
  Distefano vs Yannis Pappas, the History Hyenas pair TitaNet confuses in turn-taking, 0.433) and
  names 27 of 28 known people outright. 0.45 suggests everyone the data has, but sits only 0.008
  above the closest other voice against a single print (0.442), so with other voices a
  suggestion from one print could be someone else: it waits for a person to confirm it.
- The misses are mixed clusters (a 131 s cluster that is half Tom Segura scored 0.678) and a
  person's second, small cluster in one run (one cluster per person per run: the 61 s second
  Yannis cluster in ypp29 matched nobody, as it should).
- Limits: one team's shows (mostly male comedians on podcast mics), about 30 people. Same-family
  or impersonated voices were not in the data; a team that sees wrong names can raise
  `STT_MATCH_AUTO` (in both the service and the app).

## Measurements

Measured 2026-12-10 on the GB10 with `scripts/run_eval.py` (models loaded; the GPU shared with
an idle Ollama). Episodes are real podcasts from the AutoLogger dev stack, transcribed with the
same key terms Deepgram got. Reference for diarization: an agent-corrected copy of the episode.

| episode | min | RTF | WER vs Deepgram | WER on corrected segments (stt / Deepgram) | diarization agreement (stt / Deepgram) | clusters |
| --- | --- | --- | --- | --- | --- | --- |
| Tom Talks 18 (interview) | 48 | 0.012 | 4.4% | 8.5% / 4.8% (331 words) | 99.6% / 100% | 2 (ref 2) |
| History Hyenas, Watergate | 70 | 0.014 | 8.7% | 10.4% / 6.2% (1011 words) | 86.3% / 100% | 2 (ref 2) |
| 2 Bears 1 Cave 30 | 83 | 0.013 | 9.3% | 9.1% / 3.0% (1436 words) | 94.5% / 97.6% | 2 (ref 2 + clips) |
| Your Mom's House 884 | 70 | 0.013 | 13.1% | 14.0% / 6.0% (480 words) | 93.7% / 75.9% | 6 (ref 3 + clips) |
| LibriSpeech mix, 5 readers (exact reference) | 30 | 0.012 | WER 1.5% | | 100% | 5 (ref 5) |
| Fixture, 3 readers | 1 | 0.025 | WER 0% | | 100% | 3 (ref 3) |

Speed: the whole pipeline runs at ~75-85× real time (RTF 0.012-0.014): a 3 h episode takes
~2.5 min. Per 83 min episode: ASR 17 s (RTF 0.003 alone), alternatives 10 s, diarization 17 s,
AST tags 22 s, plus ~5 s decoding the m4a. Model load ~50 s once per process.

How to read these:
- **Against Deepgram, most differences are style, not errors.** Parakeet writes clean
  (non-verbatim) text: it drops repetitions ("I I", "she doesn't she doesn't"), many
  backchannels said under the other speaker ("yeah", "mhmm"), and the false starts Deepgram
  keeps with "...". On 2 Bears 30, two thirds of the deletion runs are single words, led by i, yes, like,
  it, mhmm. The corrected segments were edited from Deepgram's output, so they keep Deepgram's
  verbatim style, which is why Deepgram scores 3-6% there and we score 8-14%.
- **Real errors we saw**: names without a profile entry (LeeAnn → "Leanne", "Bert-ism" →
  "burden", Skoal → "Skull"), and some boundary words. Key-term boosting helps (Bert 11 → 15,
  Burt 5 → 1, Kreischer 3 → 5 of Deepgram's 17/0/6 on 2 Bears 30) but cannot respell a
  correctly-recognized common spelling ("Leanne"); that is what `soundsLike` / corrections in
  the profile are for.
- **Diarization**: the reference labels are Deepgram's segment-level speakers renamed by agents,
  so Deepgram scores ~100% by construction, and segments holding two speakers count against
  word-level diarization. On History Hyenas most disagreements we inspected were such
  segments. On the crowded episode (YMH 884, hosts + guest + clips) we agree with the
  corrected labels more than Deepgram does (93.7% vs 75.9%).
- **Confidence**: errors-vs-Deepgram are separated from correct words with AUROC 0.82-0.87;
  after calibration the expected calibration error is 0.04 on the LibriSpeech mix.
- **Laughter/music**: no ground truth yet; spot checks only. Thresholds are untuned.
