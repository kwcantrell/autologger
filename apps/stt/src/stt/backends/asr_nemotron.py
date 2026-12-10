"""Accurate-mode ASR: NVIDIA Nemotron 3.5 Transcribe (30B-A4B speech LLM, Transformers).

A speech LLM that follows a transcription instruction: verbatim or clean wording, and "context
terms" for names and jargon (no decoding-graph biasing needed). Word times come from the model's
CTC timestamp head (`processor.align_word_timestamps`). Word confidence is the geometric mean of
the probabilities of the word's generated tokens.

Audio is cut at quiet points into pieces of ~PIECE_SEC (the model takes up to an hour; shorter
pieces bound memory and keep a runaway generation local). Speakers still come from the shared
TitaNet diarizer so voiceprints stay in one embedding space.
"""

from __future__ import annotations

import logging
import os
import re
import threading

import numpy as np

from ..audio import Audio, split_points
from .asr_nemo import AsrWord

log = logging.getLogger(__name__)

PIECE_SEC = float(os.environ.get("STT_ACCURATE_PIECE_SEC", "600"))
BATCH = int(os.environ.get("STT_ACCURATE_BATCH", "4"))
MAX_CONTEXT_TERMS = 150
TOKENS_PER_SEC = 6  # generous upper bound for max_new_tokens (fast speech ≈ 4 tokens/s)

WORDING = {
    "verbatim": "verbatim, including fillers and repetitions",
    "clean": "omit fillers and accidental repetitions; keep the remaining spoken wording unchanged",
}

_CHAR_RUN = re.compile(r"(.)\1{20,}", re.DOTALL)
_BLOCK_RUN = re.compile(r"(.{1,4096}?)\1{19,}", re.DOTALL)


def cleanup_generation_loops(text: str) -> str:
    """The model card's guardrail (adapted from Qwen3-ASR, Apache-2.0): collapse a character
    repeated ≥ 21 times and a block repeated ≥ 20 times."""
    text = _CHAR_RUN.sub(lambda m: m.group(1), text)
    return _BLOCK_RUN.sub(lambda m: m.group(1), text)


def build_prompt(style: str, terms: list[str]) -> str:
    p = (f"Audio transcription. Language: English. Wording: {WORDING.get(style, WORDING['verbatim'])}. "
         "Formatting: punctuation and capitalization.")
    terms = [t.replace(",", " ").strip() for t in terms if t.strip()][:MAX_CONTEXT_TERMS]
    if terms:
        p += " Context terms: " + ", ".join(terms) + "."
    return p + " Output: transcript only."


class NemotronAsr:
    def __init__(self, model_name: str, device: str = "cuda"):
        self.model_name = model_name
        self.device = device
        self._model = None
        self._proc = None
        self._lock = threading.Lock()

    @property
    def version(self) -> str:
        return self.model_name.split("/")[-1]

    def load(self):
        if self._model is None:
            import torch
            from transformers import AutoModelForMultimodalLM, AutoProcessor

            self._proc = AutoProcessor.from_pretrained(self.model_name)
            self._model = AutoModelForMultimodalLM.from_pretrained(
                self.model_name, dtype=torch.bfloat16, device_map=self.device)
            self._model.eval()
        return self._model

    def unload(self) -> None:
        import gc

        import torch

        self._model = None
        self._proc = None
        gc.collect()
        torch.cuda.empty_cache()

    def transcribe(self, audio: Audio, phrases: list[str], style: str = "verbatim", progress=lambda f: None,
                   check=lambda: None) -> list[AsrWord]:
        with self._lock:
            self.load()
            cuts = [0.0, *split_points(audio, PIECE_SEC, search_sec=30.0), audio.duration]
            pieces = [(cuts[i], cuts[i + 1]) for i in range(len(cuts) - 1) if cuts[i + 1] - cuts[i] > 0.3]
            prompt = build_prompt(style, phrases)
            words: list[AsrWord] = []
            for k in range(0, len(pieces), BATCH):
                check()
                batch = pieces[k:k + BATCH]
                xs = [audio.samples[int(s * audio.sr):int(e * audio.sr)] for s, e in batch]
                for b, ws in enumerate(self._pieces(xs, prompt)):
                    off = batch[b][0]
                    words += [AsrWord(w.text, w.start + off, w.end + off, w.conf) for w in ws]
                progress(min(1.0, (k + len(batch)) / len(pieces)))
            return words

    def _pieces(self, xs: list[np.ndarray], prompt: str) -> list[list[AsrWord]]:
        """Transcribe pieces in one batched generate call; word times relative to each piece."""
        import torch

        m, proc = self._model, self._proc
        inputs = proc.apply_transcription_request(xs, prompt=[prompt] * len(xs)).to(m.device)
        max_new = int(max(len(x) for x in xs) / 16000 * TOKENS_PER_SEC) + 64
        with torch.inference_mode():
            out = m.generate(**inputs, max_new_tokens=max_new, do_sample=False,
                             return_word_timestamp_logits=True, output_scores=True)
        gen = out.sequences[:, inputs.input_ids.shape[1]:]
        pad = proc.tokenizer.pad_token or ""
        texts = [cleanup_generation_loops(t.replace(pad, "") if pad else t)
                 for t in proc.decode(gen, skip_special_tokens=False)]
        try:
            aligned = proc.align_word_timestamps(texts, out.word_timestamp_logits, inputs.input_features_mask)
            all_chunks = [a["chunks"] for a in aligned]
        except Exception:  # alignment is best effort: fall back to spreading words over each piece
            log.exception("word timestamp alignment failed; spreading words evenly")
            all_chunks = []
            for x, text in zip(xs, texts):
                toks = [t for t in re.sub(r"<[^>]+>", " ", text).split() if t]
                dur, n = len(x) / 16000, max(len(toks), 1)
                all_chunks.append([{"text": t, "timestamp": (i * dur / n, (i + 1) * dur / n)}
                                   for i, t in enumerate(toks)])
        return [self._to_words(chunks, self._word_confidences(gen[b], [sc[b] for sc in out.scores],
                                                               [c["text"] for c in chunks]))
                for b, chunks in enumerate(all_chunks)]

    @staticmethod
    def _to_words(chunks: list[dict], confs: list[float]) -> list[AsrWord]:
        offset = 0.0
        res = []
        for c, conf in zip(chunks, confs):
            t = c["text"].strip()
            if not t or re.fullmatch(r"<[^>]+>", t):
                continue
            st, en = c["timestamp"]
            st = float(st if st is not None else 0.0)
            en = float(en if en is not None else st)
            res.append(AsrWord(t, offset + st, offset + max(en, st), conf))
        return res

    def _word_confidences(self, gen_ids, scores, words: list[str]) -> list[float]:
        """Geometric mean probability of the generated tokens of each word, matching words to the
        decoded token stream by characters. Falls back to 0.9 when the mapping fails."""
        import torch

        if not scores or not words:
            return [0.9] * len(words)
        tok = self._proc.tokenizer
        n = min(len(scores), len(gen_ids))
        logp = []
        for i in range(n):
            lp = torch.log_softmax(scores[i].float(), -1)[gen_ids[i]].item()
            logp.append(lp)
        pieces = [tok.decode([int(t)], skip_special_tokens=True) for t in gen_ids[:n]]
        # character stream of non-space chars with the token index that produced each
        owner: list[int] = []
        for i, p in enumerate(pieces):
            owner += [i] * len(re.sub(r"\s", "", p))
        out: list[float] = []
        pos = 0
        stream = "".join(re.sub(r"\s", "", p) for p in pieces)
        for w in words:
            core = re.sub(r"\s", "", w)
            j = stream.find(core, pos) if core else -1
            if j < 0 or j - pos > 200:
                out.append(0.9)
                continue
            toks = sorted(set(owner[j:j + len(core)]))
            out.append(float(np.exp(np.mean([logp[t] for t in toks]))) if toks else 0.9)
            pos = j + len(core)
        return out
