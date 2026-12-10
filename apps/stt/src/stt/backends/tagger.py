"""Audio event spans (laughter, applause, music) with an AudioSet tagger.

Default model: MIT/ast-finetuned-audioset-10-10-0.4593 (Audio Spectrogram Transformer, BSD-3,
527 AudioSet classes). Windows of WIN_SEC every HOP_SEC; a class is "on" in a window when the
summed probability of its AudioSet labels passes its threshold; consecutive "on" windows merge
into one span (trimmed to the middle half of the edge windows so spans don't overhang).
"""

from __future__ import annotations

import logging
import threading

import numpy as np

from ..audio import Audio
from ..run_format import Span, Word

log = logging.getLogger(__name__)

WIN_SEC = 4.0
HOP_SEC = 2.0
BATCH = 64

# span kind → (AudioSet labels, threshold)
CLASSES: dict[str, tuple[tuple[str, ...], float]] = {
    "laughter": (("Laughter", "Giggle", "Chuckle, chortle", "Belly laugh", "Snicker", "Baby laughter"), 0.25),
    "applause": (("Applause", "Clapping", "Cheering"), 0.3),
    "music": (("Music",), 0.5),
}


class Tagger:
    def __init__(self, model_name: str, device: str = "cuda"):
        self.model_name = model_name
        self.device = device
        self._model = None
        self._fe = None
        self._idx: dict[str, list[int]] = {}
        self._lock = threading.Lock()

    def load(self):
        if self._model is None:
            import torch
            from transformers import ASTFeatureExtractor, ASTForAudioClassification

            frames = int(WIN_SEC * 100) + 2  # 10 ms fbank hop
            self._fe = ASTFeatureExtractor.from_pretrained(self.model_name, max_length=frames)
            m = ASTForAudioClassification.from_pretrained(self.model_name, torch_dtype=torch.float16)
            _shorten_ast(m, frames)
            m.to(self.device).eval()
            labels = m.config.label2id
            self._idx = {k: [labels[n] for n in names if n in labels] for k, (names, _) in CLASSES.items()}
            self._model = m
        return self._model

    def probs(self, audio: Audio, check=lambda: None) -> tuple[np.ndarray, np.ndarray]:
        """Window start times and per-window probabilities (windows × kinds, in CLASSES order)."""
        import torch

        with self._lock:
            m = self.load()
            sr = audio.sr
            w, h = int(WIN_SEC * sr), int(HOP_SEC * sr)
            n = len(audio.samples)
            starts = list(range(0, max(1, n - w + h), h))
            out = np.zeros((len(starts), len(CLASSES)), np.float32)
            for b in range(0, len(starts), BATCH):
                check()
                chunk = [audio.samples[s:s + w] for s in starts[b:b + BATCH]]
                feats = self._fe(chunk, sampling_rate=sr, return_tensors="pt")["input_values"]
                with torch.inference_mode():
                    logits = m(feats.to(self.device, torch.float16)).logits.float()
                p = torch.sigmoid(logits).cpu().numpy()
                for j, kind in enumerate(CLASSES):
                    idx = self._idx[kind]
                    # union of the labels, capped at 1
                    out[b:b + len(chunk), j] = np.clip(p[:, idx].max(1) if idx else 0, 0, 1)
            return np.array(starts, np.float32) / sr, out

    def spans(self, audio: Audio, words: list[Word], check=lambda: None) -> list[Span]:
        t0, p = self.probs(audio, check)
        spans: list[Span] = []
        for j, (kind, (_, thr)) in enumerate(CLASSES.items()):
            on = p[:, j] >= thr
            i = 0
            while i < len(on):
                if not on[i]:
                    i += 1
                    continue
                k = i
                while k < len(on) and on[k]:
                    k += 1
                s = float(t0[i]) + (WIN_SEC - HOP_SEC) / 2 if i > 0 else 0.0
                e = float(t0[k - 1]) + WIN_SEC - (WIN_SEC - HOP_SEC) / 2
                e = min(e, audio.duration)
                spans.append(Span(kind, s, e, conf=float(p[i:k, j].max()), spk=_speaker_at(words, s, e)
                                  if kind == "laughter" else None))
                i = k
        return spans


def _shorten_ast(m, frames: int) -> None:
    """Run AST on WIN_SEC windows instead of padding every window to 10.24 s: keep the first
    time columns of the (frequency × time) position embedding grid, as the AST authors do for
    shorter clips. ~2.5× faster for 4 s windows."""
    import torch

    cfg = m.config
    emb = m.audio_spectrogram_transformer.embeddings
    f = (cfg.num_mel_bins - cfg.patch_size) // cfg.frequency_stride + 1
    t_old = (cfg.max_length - cfg.patch_size) // cfg.time_stride + 1
    t_new = (frames - cfg.patch_size) // cfg.time_stride + 1
    if t_new >= t_old:
        return
    pos = emb.position_embeddings.data
    grid = pos[:, 2:].reshape(1, f, t_old, -1)[:, :, :t_new]
    emb.position_embeddings = torch.nn.Parameter(torch.cat([pos[:, :2], grid.reshape(1, f * t_new, -1)], 1))
    cfg.max_length = frames


def _speaker_at(words: list[Word], s: float, e: float) -> int | None:
    """The cluster that talks most inside [s, e], if one clearly dominates."""
    talk: dict[int, float] = {}
    for w in words:
        if w.end > s and w.start < e and w.spk >= 0:
            talk[w.spk] = talk.get(w.spk, 0) + min(w.end, e) - max(w.start, s)
    if not talk:
        return None
    best = max(talk, key=talk.__getitem__)
    return best if talk[best] >= 0.6 * sum(talk.values()) else None
