"""Speaker diarization by clustering speaker embeddings over the speech the ASR found.

1. Speech regions = runs of ASR words (gaps < 0.6 s joined), so music and silence are skipped.
2. Windows at two scales (3.0 s / hop 1.5 s and 1.5 s / hop 0.75 s) inside regions; short
   regions get one window covering them.
3. TitaNet-large embeddings (192-d) per window.
4. NeMo's multi-scale NME-SC spectral clustering (estimates the speaker count; long-form mode
   for long episodes).
5. Clusters under MIN_CLUSTER_SEC of talk are folded into their nearest neighbour.
6. Each word gets the cluster whose centroid is most similar to the average embedding of the
   base windows around it, then 1-2 word blips are smoothed.

Cluster embeddings (mean of the cluster's long windows, L2-normalized) go into the run and are
matched against the profile's voiceprints.
"""

from __future__ import annotations

import logging
import os
import threading
from dataclasses import dataclass

import numpy as np

from ..audio import Audio
from ..run_format import SpeakerCluster, Word

log = logging.getLogger(__name__)

SCALES = ((3.0, 1.5), (1.5, 0.75))  # (window, hop), coarse → fine; the last is the base scale
REGION_GAP = 0.6
MIN_WIN = 0.5
MAX_SPEAKERS = 10
MIN_CLUSTER_SEC = 8.0
MERGE_COS = float(os.environ.get("STT_DIAR_MERGE_COS", "0.7"))
EMBED_BATCH = 256
PHRASE_VOTE = os.environ.get("STT_DIAR_PHRASE_VOTE", "1") == "1"


@dataclass
class DiarResult:
    labels: list[int]  # per word, -1 when unassigned
    clusters: list[SpeakerCluster]


def speech_regions(words: list[Word], gap: float = REGION_GAP) -> list[tuple[float, float]]:
    regs: list[tuple[float, float]] = []
    for w in words:
        if regs and w.start - regs[-1][1] < gap:
            regs[-1] = (regs[-1][0], max(regs[-1][1], w.end))
        else:
            regs.append((w.start, w.end))
    return regs


def windows(regions: list[tuple[float, float]], win: float, hop: float) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for s, e in regions:
        if e - s < MIN_WIN:
            c = (s + e) / 2
            s, e = c - MIN_WIN / 2, c + MIN_WIN / 2
        if e - s <= win:
            out.append((s, e))
            continue
        t = s
        while t + win < e:
            out.append((t, t + win))
            t += hop
        out.append((e - win, e))
    return out


def _norm(x: np.ndarray) -> np.ndarray:
    return x / (np.linalg.norm(x, axis=-1, keepdims=True) + 1e-9)


class Diarizer:
    def __init__(self, model_name: str, device: str = "cuda"):
        self.model_name = model_name
        self.device = device
        self._model = None
        self._lock = threading.Lock()

    @property
    def version(self) -> str:
        return self.model_name.split("/")[-1]

    def load(self):
        if self._model is None:
            from nemo.collections.asr.models import EncDecSpeakerLabelModel

            m = EncDecSpeakerLabelModel.from_pretrained(self.model_name, map_location=self.device)
            m.eval()
            self._model = m
        return self._model

    def embed(self, audio: Audio, wins: list[tuple[float, float]]) -> np.ndarray:
        """L2-normalized embeddings, one per window."""
        import torch

        m = self.load()
        sr = audio.sr
        n = len(audio.samples)
        # Batch windows of similar length together to limit padding.
        order = sorted(range(len(wins)), key=lambda i: wins[i][1] - wins[i][0])
        embs = np.zeros((len(wins), 192), np.float32)
        for b in range(0, len(order), EMBED_BATCH):
            idx = order[b:b + EMBED_BATCH]
            segs = []
            for i in idx:
                s, e = wins[i]
                a, z = max(0, int(s * sr)), min(n, int(e * sr))
                segs.append(audio.samples[a:max(z, a + 160)])
            L = max(len(x) for x in segs)
            x = np.zeros((len(segs), L), np.float32)
            for k, sgm in enumerate(segs):
                x[k, : len(sgm)] = sgm
            with torch.inference_mode():
                sig = torch.from_numpy(x).to(self.device)
                lens = torch.tensor([len(s) for s in segs], device=self.device)
                _, e = m.forward(input_signal=sig, input_signal_length=lens)
            embs[idx] = e.float().cpu().numpy()
        return _norm(embs)

    def diarize(self, audio: Audio, words: list[Word], check=lambda: None,
                num_speakers: int | None = None) -> DiarResult:
        import torch

        if not words:
            return DiarResult([], [])
        regions = speech_regions(words)
        with self._lock:
            scale_wins = [windows(regions, w, h) for w, h in SCALES]
            scale_embs = []
            for wins in scale_wins:
                check()
                scale_embs.append(self.embed(audio, wins))
        base_wins = np.array(scale_wins[-1], np.float32)
        base_embs = scale_embs[-1]
        nb = len(base_wins)

        if nb < 6:
            labels = np.zeros(nb, np.int64)
        else:
            from nemo.collections.asr.parts.utils.longform_clustering import LongFormSpeakerClustering

            cuda = self.device.startswith("cuda")
            clus = LongFormSpeakerClustering(cuda=cuda)
            emb_t = torch.cat([torch.from_numpy(e) for e in scale_embs]).float()
            ts_t = torch.cat([torch.tensor(w, dtype=torch.float32) for w in scale_wins])
            counts = torch.tensor([len(w) for w in scale_wins], dtype=torch.long)
            weights = torch.ones(len(SCALES), dtype=torch.float32)
            labels = clus.forward_infer(
                embeddings_in_scales=emb_t, timestamps_in_scales=ts_t,
                multiscale_segment_counts=counts, multiscale_weights=weights,
                oracle_num_speakers=int(num_speakers or -1), max_num_speakers=MAX_SPEAKERS,
                max_rp_threshold=0.15, sparse_search_volume=30,
                chunk_cluster_count=50, embeddings_per_chunk=10000,
            ).cpu().numpy().astype(np.int64)

        # Centroids on the base scale, fold tiny clusters, then refine by nearest centroid.
        labels = self._fold_small(labels, base_wins, base_embs)
        k = int(labels.max()) + 1 if len(labels) else 0
        cent = _norm(np.stack([base_embs[labels == c].mean(0) for c in range(k)])) if k else np.zeros((0, 192))

        # Word labels: average base-window embedding around each word, nearest centroid.
        starts = base_wins[:, 0]
        ends = base_wins[:, 1]
        sims = np.zeros((len(words), max(k, 1)), np.float32)
        for wi, w in enumerate(words):
            mid = (w.start + w.end) / 2
            hit = np.nonzero((starts <= mid) & (ends >= mid))[0]
            if len(hit) == 0:
                hit = np.array([int(np.argmin(np.abs((starts + ends) / 2 - mid)))])
            if k:
                sims[wi] = cent @ _norm(base_embs[hit].mean(0))
        word_labels = [int(np.argmax(sims[i])) if k else -1 for i in range(len(words))]
        if PHRASE_VOTE and k:
            word_labels = phrase_vote(words, sims, word_labels)
        word_labels = smooth_labels(words, word_labels)

        # Cluster order: by first appearance, so cluster 0 speaks first.
        first: dict[int, int] = {}
        for lab in word_labels:
            if lab >= 0 and lab not in first:
                first[lab] = len(first)
        word_labels = [first.get(lab, -1) for lab in word_labels]

        # Cluster embeddings from the coarse windows (longer windows, steadier prints).
        coarse_w = np.array(scale_wins[0], np.float32)
        coarse_e = scale_embs[0]
        clusters: list[SpeakerCluster] = []
        talk = np.zeros(len(first))
        for w, lab in zip(words, word_labels):
            if lab >= 0:
                talk[lab] += w.end - w.start
        word_mid = np.array([(w.start + w.end) / 2 for w in words])
        wl = np.array(word_labels)
        for old, new in sorted(first.items(), key=lambda kv: kv[1]):
            # coarse windows whose words are (mostly) this cluster's
            sel = []
            for j, (s, e) in enumerate(coarse_w):
                m = (word_mid >= s) & (word_mid <= e)
                if m.sum() >= 2 and (wl[m] == new).mean() >= 0.8:
                    sel.append(j)
            vec = _norm(coarse_e[sel].mean(0)) if sel else cent[old]
            clusters.append(SpeakerCluster(cluster=new, talk_sec=float(talk[new]), embedding=vec))
        return DiarResult(word_labels, clusters)

    @staticmethod
    def _fold_small(labels: np.ndarray, wins: np.ndarray, embs: np.ndarray) -> np.ndarray:
        labels = labels.copy()
        # Merge clusters whose centroids are as close as one voice usually is to itself (the
        # spectral clustering over-splits a speaker whose sound changes: mic distance, a laugh).
        while True:
            ks = sorted(set(labels.tolist()))
            if len(ks) <= 1:
                break
            cents = np.stack([_norm(embs[labels == c].mean(0)) for c in ks])
            sim = cents @ cents.T - 2 * np.eye(len(ks))
            i, j = divmod(int(np.argmax(sim)), len(ks))
            if sim[i, j] < MERGE_COS:
                break
            labels[labels == ks[j]] = ks[i]
        while True:
            ks = sorted(set(labels.tolist()))
            if len(ks) <= 1:
                break
            # talk time per cluster ≈ windows × hop of the base scale
            hop = SCALES[-1][1]
            talk = {c: float((labels == c).sum()) * hop for c in ks}
            small = min(ks, key=lambda c: talk[c])
            if talk[small] >= MIN_CLUSTER_SEC:
                break
            cents = {c: _norm(embs[labels == c].mean(0)) for c in ks}
            other = max((c for c in ks if c != small), key=lambda c: float(cents[c] @ cents[small]))
            labels[labels == small] = other
        # renumber 0..k-1
        uniq = {c: i for i, c in enumerate(sorted(set(labels.tolist())))}
        return np.array([uniq[c] for c in labels], np.int64)


def phrases(words: list[Word], gap: float = 0.3) -> list[tuple[int, int]]:
    """Split words into phrases at pauses ≥ `gap` and after sentence-final punctuation: speaker
    changes almost always fall on these boundaries."""
    out: list[tuple[int, int]] = []
    i0 = 0
    for i in range(1, len(words) + 1):
        if i == len(words) or words[i].start - words[i - 1].end >= gap or words[i - 1].text.endswith((".", "?", "!")):
            out.append((i0, i))
            i0 = i
    return out


def phrase_vote(words: list[Word], sims: np.ndarray, labels: list[int], max_sec: float = 12.0) -> list[int]:
    """Give every word of a phrase the cluster with the highest duration-weighted similarity over
    the phrase. Phrases longer than `max_sec` keep per-word labels (a turn change may hide in a
    run-on without a pause)."""
    out = list(labels)
    for a, b in phrases(words):
        if words[b - 1].end - words[a].start > max_sec:
            continue
        dur = np.array([max(0.05, words[i].end - words[i].start) for i in range(a, b)])
        lab = int(np.argmax((sims[a:b] * dur[:, None]).sum(0)))
        for i in range(a, b):
            out[i] = lab
    return out


def smooth_labels(words: list[Word], labels: list[int], max_words: int = 2, max_sec: float = 0.6) -> list[int]:
    """A run of ≤ 2 words shorter than 0.6 s between two runs of the same other speaker takes
    their speaker (one-word diarization blips)."""
    out = list(labels)
    runs: list[list[int]] = []  # [label, i0, i1)
    for i, lab in enumerate(out):
        if runs and runs[-1][0] == lab:
            runs[-1][2] = i + 1
        else:
            runs.append([lab, i, i + 1])
    for r in range(1, len(runs) - 1):
        lab, i0, i1 = runs[r]
        if (i1 - i0 <= max_words and words[i1 - 1].end - words[i0].start < max_sec
                and runs[r - 1][0] == runs[r + 1][0]):
            for i in range(i0, i1):
                out[i] = runs[r - 1][0]
    return out


def profile_prints(profile: dict | None, model: str | None = None, dim: int = 192) -> list[tuple[str, np.ndarray]]:
    """(speakerId, mean voiceprint) per profile speaker, using only prints made with our speaker
    model. A print is a base64 f16 string (model given by `speakers[].model`) or
    `{"v": "<b64>", "model": "..."}`; prints with another model or dimension are skipped, prints
    without any model are assumed to be ours."""
    from ..run_format import decode_f16

    out: list[tuple[str, np.ndarray]] = []
    for sp in (profile or {}).get("speakers") or []:
        vs = []
        for e in sp.get("embeddings") or []:
            b64, m = (e.get("v"), e.get("model")) if isinstance(e, dict) else (e, None)
            m = m or sp.get("model")
            if not b64 or (model and m and m != model):
                continue
            v = decode_f16(b64)
            if v.shape == (dim,):
                vs.append(v)
        if vs:
            out.append((sp["id"], _norm(_norm(np.stack(vs)).mean(0))))
    return out


def match_speakers(clusters: list[SpeakerCluster], profile: dict | None, min_score: float = 0.5,
                   model: str | None = None) -> None:
    """Match cluster embeddings to profile voiceprints, one cluster per profile speaker (greedy on
    the best score). Score is the cosine similarity of the cluster embedding with the speaker's
    mean voiceprint, clipped to 0..1. Sets `match` on clusters scoring at least `min_score`
    (STT_MATCH_SUGGEST; AutoLogger auto-applies from STT_MATCH_AUTO, see /healthz)."""
    prints = profile_prints(profile, model)
    cl = [c for c in clusters if c.embedding is not None]
    if not prints or not cl:
        return
    sim = np.array([[float(np.clip(c.embedding @ p, 0, 1)) for _, p in prints] for c in cl])
    used_c: set[int] = set()
    used_p: set[int] = set()
    for flat in np.argsort(-sim, axis=None):
        ci, pi = divmod(int(flat), len(prints))
        if ci in used_c or pi in used_p or sim[ci, pi] < min_score:
            continue
        cl[ci].match = (prints[pi][0], float(sim[ci, pi]))
        used_c.add(ci)
        used_p.add(pi)
