# Models: what runs, why, and where we go next

Written 2026-12-10 for phase 2 (batch `final` jobs). Measured results: see "Measurements" at the
end and the commit history.

## Hardware

One NVIDIA GB10 (DGX Spark class): Blackwell GPU (sm_121), 128 GB unified memory shared with the
CPU, 20 Arm cores (aarch64), CUDA 13 driver. 634 GB free disk. Consequences:

- PyTorch comes from the `cu130` aarch64 wheels (torch 2.14). CTranslate2 (faster-whisper,
  WhisperX) ships CPU-only wheels for aarch64, so the Whisper fast path is not available here
  without building it from source; NeMo and Transformers run on plain PyTorch and work.
- Memory is not the constraint (all models together use ~6 GB); other services (Ollama
  embeddings) share the GPU, so we keep models small and load them once.

## The pipeline (local backend)

| Stage | Model | Licence | Why |
| --- | --- | --- | --- |
| ASR | `nvidia/parakeet-tdt-0.6b-v2` (NeMo FastConformer + TDT decoder) | CC-BY-4.0 | Best open English model that gives native word timestamps and per-word confidence at very high speed (~6% average WER on the Open ASR leaderboard, ~300× real time here). Punctuation and capitalization built in. |
| Key-term biasing | NeMo GPU phrase-boosting tree (greedy TDT) | | Shallow fusion of profile vocabulary + session terms during decoding; no retraining. |
| Word alternatives | Same model, batched beam search (`malsd_batch`, beam 4, N-best) over ±1.5 s around doubtful words | | Gives real competing spellings ("Har" → "Harr") with posteriors. |
| Speaker embeddings | `nvidia/speakerverification_en_titanet_large` (192-d) | CC-BY-4.0 | Strong, small, not gated; the same vectors serve clustering and voiceprints. |
| Diarization | NeMo multi-scale NME-SC spectral clustering (long-form mode) over TitaNet windows on the ASR's speech regions, then phrase-level voting | Apache-2.0 code | No speaker-count limit (podcasts have 2-5+), estimates the count itself, needs no gated model, and gives us one embedding per cluster for voiceprint matching. |
| Audio events | `MIT/ast-finetuned-audioset-10-10-0.4593` (AST, AudioSet 527 classes), run on 4 s windows | BSD-3 | Cheap laughter / applause / music tags. Position embeddings cut to 4 s windows (2.5× faster than padding to 10 s). |
| Silence, dead air, energy, cut points | signal levels and word gaps | | No model needed. |

### Candidates considered

ASR
- **Canary-Qwen-2.5B** (NVIDIA, top of the Open ASR leaderboard at ~5.6% WER): a speech-LLM; no
  native word timestamps (needs forced alignment), slower, LLM-style failure modes on 3 h audio.
- **Nemotron 3.5 Transcribe (30B-A4B MoE, Dec 2026)**: prompting with context and vocabulary,
  speaker-attributed output, CTC-aligned word timestamps, 40 languages, up to 1 h per request.
  Strongest candidate for an "accuracy tier" and for vocabulary adaptation by prompt; ~60 GB
  in bf16 and far slower. Worth an A/B once phase 2 is integrated (it fits in 128 GB).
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
  handles overlap, and streams (good for chunk mode), but limited to 4 speakers. Candidate for
  chunk mode and as an overlap detector (`chan` lanes, `crosstalk` spans) in phase 4/5.
- **DiariZen** (WavLM + pyannote): strong open DER but CC-BY-NC weights.

Audio events / embeddings
- **CLAP** (`laion/clap-htsat-unfused`, Apache-2.0) for `audioEmbeddings` and `/v1/embed`
  `space: "audio"`: planned for phase 5; same 10 s windows the contract's example uses.
- **BEATs / PANNs**: alternatives to AST for tagging; AST is good enough to start.

## Adaptation per team

AutoLogger owns the profile (vocabulary, voiceprints, corrections, rules) and PUTs it; `~/stt`
uses it at three levels, cheapest first:

1. **Decode-time biasing (now).** Session terms and profile vocabulary (by weight) go into the
   phrase-boosting tree (`BOOST_ALPHA` 0.5). Then deterministic word-level fixes: corrections
   (`heard` → `meant`), vocabulary `soundsLike`, literal rules; key-term casing; flag 16 on
   key-term words. Watch for "key-term bleed" (a term forced onto audio that doesn't say it):
   compare term counts across runs, as AutoLogger already does for Deepgram.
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

1. **Collect**: every agent/human correction in AutoLogger's edit layer is a (audio span, wrong
   words, right words) triple; confirmed speaker names give diarization labels. Keep consent and
   the team's data boundaries (only train a team's adapter on its own data; a shared model only
   on data teams opt in to).
2. **Fine-tune Parakeet-TDT** on podcast audio with corrected transcripts (NeMo fine-tuning
   recipes; 0.6B trains comfortably on one GB10). Target the measured gaps: names/jargon,
   backchannels and verbatim disfluencies ("I I", "yeah" under the other speaker), crosstalk.
3. **Verbatim vs clean**: Parakeet drops repetitions and many backchannels (the main source of
   "deletions" against Deepgram, see below). Decide which AutoLogger wants; fine-tuning on
   verbatim targets would add them back.
4. **Overlap**: add an overlap-aware diarizer (Sortformer or pyannote) to fill `chan` lanes and
   `crosstalk` spans.
5. Evaluate every candidate with `scripts/evaluate.py` on the same episodes before switching
   the default; the run's `model`/`modelVersion` keep runs comparable.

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
