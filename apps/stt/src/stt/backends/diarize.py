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
from dataclasses import dataclass, field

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
class DiarOptions:
    """Word-assignment options; experiments override them (scripts/diar_runs.py --set key=value).
    Defaults were chosen on the listen-check gold set (docs/models.md, "Fast turn-taking"): short
    phrases get their own embedding and margin-aware smoothing keeps real interjections.
    Sortformer is implemented but off: it did not beat the default and doubles diarization time."""

    phrase_vote: bool = PHRASE_VOTE
    # Short phrases (≤ this many seconds; 0 = off) also get an embedding of their own audio, so a
    # "Yeah." between someone else's sentences is judged on its own voice instead of on 1.5 s
    # windows dominated by the other speaker.
    phrase_embed_max: float = float(os.environ.get("STT_DIAR_PHRASE_EMBED_MAX", "2.0"))
    # Weight of the phrase's own embedding against the base windows around it (0..1).
    phrase_embed_weight: float = 1.0
    # Audio shorter than this is tiled (repeated) to this length before embedding.
    tile_to: float = 1.0
    # Smoothing: a 1-2 word blip keeps its own speaker when its mean similarity to that speaker
    # beats the surrounding speaker by at least this margin (None = always smooth, as before).
    keep_margin: float | None = float(os.environ.get("STT_DIAR_KEEP_MARGIN", "0.05"))
    smooth_max_words: int = 2
    smooth_max_sec: float = 0.6
    # Sortformer (end-to-end, overlap-aware, ≤ 4 speakers): HF name, or "" to keep TitaNet only.
    # Used when TitaNet clustering finds ≤ `sortformer_max_spk` speakers; each word then takes
    # the speaker with the highest mean frame probability over the word.
    sortformer: str = ""
    sortformer_max_spk: int = 4
    sortformer_pad: float = 0.04  # seconds added around a word when averaging frame posteriors
    sortformer_min_prob: float = 0.2  # below this the word keeps the TitaNet-derived label
    # "segments": Sortformer only decides where turns change; each of its segments takes the
    # TitaNet cluster with the highest similarity over its words (identity stays with the
    # episode-wide clustering, which streaming Sortformer drifts on in long episodes).
    # "labels": Sortformer's own speaker ids label the words.
    sortformer_mode: str = "segments"
    sortformer_keep_short: float = 0.0  # segments mode: see segment_labels(keep_short)
    extra: dict = field(default_factory=dict)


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


FRAME_SEC = 0.08  # Sortformer output frame (8× subsampled 10 ms features)


class SortformerModel:
    """NVIDIA Sortformer speaker-activity model: per 80 ms frame, the probability that each of 4
    speakers talks (several may at once). Streaming variants keep speaker identities over long
    audio with a speaker cache."""

    def __init__(self, model_name: str, device: str = "cuda"):
        self.model_name = model_name
        self.device = device
        self._model = None

    def load(self):
        if self._model is None:
            from nemo.collections.asr.models import SortformerEncLabelModel

            m = SortformerEncLabelModel.from_pretrained(self.model_name, map_location=self.device)
            m.eval()
            sm = getattr(m, "sortformer_modules", None)
            if getattr(m, "streaming_mode", False) and sm is not None:
                # Batch jobs: the model card's "very high latency" setting (best accuracy).
                for k, v in {"chunk_len": 340, "chunk_right_context": 40, "fifo_len": 40,
                             "spkcache_update_period": 300, "spkcache_len": 188}.items():
                    if hasattr(sm, k):
                        setattr(sm, k, v)
                if hasattr(sm, "_check_streaming_parameters"):
                    sm._check_streaming_parameters()
            self._model = m
        return self._model

    def probs(self, audio: Audio) -> np.ndarray:
        """(frames, speakers) activity probabilities for the whole audio."""
        import torch

        m = self.load()
        with torch.inference_mode():
            sig = torch.from_numpy(np.ascontiguousarray(audio.samples, np.float32))[None].to(self.device)
            lens = torch.tensor([sig.shape[1]], device=self.device)
            preds = m.forward(audio_signal=sig, audio_signal_length=lens)
        return preds[0].float().cpu().numpy()


def word_posteriors(words: list[Word], probs: np.ndarray, pad: float = 0.04) -> np.ndarray:
    """Mean frame probability per speaker over each word (± pad), shape (words, speakers)."""
    out = np.zeros((len(words), probs.shape[1]), np.float32)
    n = len(probs)
    for i, w in enumerate(words):
        a = max(0, int((w.start - pad) / FRAME_SEC))
        z = min(n, max(a + 1, int(np.ceil((w.end + pad) / FRAME_SEC))))
        if a < n:
            out[i] = probs[a:z].mean(0)
    return out


def sortformer_labels(post: np.ndarray, fallback: list[int], min_prob: float) -> list[int]:
    """Word labels from Sortformer posteriors: the most active speaker, or the fallback label
    (offset past Sortformer's speaker ids) when no speaker reaches `min_prob`."""
    out = []
    k = post.shape[1]
    for i, p in enumerate(post):
        j = int(np.argmax(p))
        out.append(j if p[j] >= min_prob else (k + fallback[i] if fallback[i] >= 0 else -1))
    return out


def segment_labels(words: list[Word], post: np.ndarray, sims: np.ndarray, labels: list[int],
                   min_prob: float, max_gap: float = 2.0, keep_short: float = 0.0,
                   keep_margin: float = 0.05) -> list[int]:
    """Cut the words into segments where Sortformer's most active speaker stays the same (and no
    pause over `max_gap`), then give each segment the cluster with the highest duration-weighted
    similarity over its words. Words where no Sortformer speaker reaches `min_prob` keep `labels`.
    With `keep_short`, a phrase of at most that many seconds whose own label beats the segment's
    by `keep_margin` keeps its own label (an interjection Sortformer folded into the segment)."""
    out = list(labels)
    best = post.argmax(1)
    ok = post.max(1) >= min_prob
    i = 0
    n = len(words)
    while i < n:
        if not ok[i]:
            i += 1
            continue
        j = i + 1
        while j < n and ok[j] and best[j] == best[i] and words[j].start - words[j - 1].end <= max_gap:
            j += 1
        dur = np.array([max(0.05, words[t].end - words[t].start) for t in range(i, j)])
        lab = int(np.argmax((sims[i:j] * dur[:, None]).sum(0)))
        for t in range(i, j):
            out[t] = lab
        i = j
    if keep_short > 0:
        for a, b in phrases(words):
            if words[b - 1].end - words[a].start > keep_short:
                continue
            own = labels[a]
            if own < 0 or any(labels[t] != own for t in range(a, b)) or out[a] == own:
                continue
            if float(sims[a:b, own].mean() - sims[a:b, out[a]].mean()) >= keep_margin:
                for t in range(a, b):
                    out[t] = own
    return out


class Diarizer:
    def __init__(self, model_name: str, device: str = "cuda", opts: DiarOptions | None = None):
        self.model_name = model_name
        self.device = device
        self.opts = opts or DiarOptions()
        self._sortformer = SortformerModel(self.opts.sortformer, device) if self.opts.sortformer else None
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

    def embed(self, audio: Audio, wins: list[tuple[float, float]], tile_to: float = 0.0) -> np.ndarray:
        """L2-normalized embeddings, one per window. With `tile_to`, a window shorter than that is
        repeated end to end up to that length (TitaNet is unreliable on a few hundred ms)."""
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
                seg = audio.samples[a:max(z, a + 160)]
                need = int(tile_to * sr)
                if tile_to and len(seg) < need:
                    seg = np.tile(seg, need // len(seg) + 1)[:need]
                segs.append(seg)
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
        o = self.opts
        if k and o.phrase_embed_max > 0:
            short = [(a, b) for a, b in phrases(words)
                     if words[b - 1].end - words[a].start <= o.phrase_embed_max]
            if short:
                pe = self.embed(audio, [(words[a].start, words[b - 1].end) for a, b in short], tile_to=o.tile_to)
                for (a, b), e in zip(short, pe):
                    ps = cent @ e
                    for i in range(a, b):
                        sims[i] = o.phrase_embed_weight * ps + (1 - o.phrase_embed_weight) * sims[i]
        word_labels = [int(np.argmax(sims[i])) if k else -1 for i in range(len(words))]
        if o.phrase_vote and k:
            word_labels = phrase_vote(words, sims, word_labels)
        word_labels = smooth_labels(words, word_labels, o.smooth_max_words, o.smooth_max_sec,
                                    sims=sims if (k and o.keep_margin is not None) else None,
                                    keep_margin=o.keep_margin or 0.0)
        if self._sortformer and 0 < k <= o.sortformer_max_spk:
            check()
            with self._lock:
                probs = self._sortformer.probs(audio)
            post = word_posteriors(words, probs, o.sortformer_pad)
            if o.sortformer_mode == "segments":
                word_labels = segment_labels(words, post, sims, word_labels, o.sortformer_min_prob,
                                             keep_short=o.sortformer_keep_short,
                                             keep_margin=o.keep_margin or 0.0)
            else:
                word_labels = sortformer_labels(post, word_labels, o.sortformer_min_prob)
        if self._sortformer and 0 < k <= o.sortformer_max_spk and o.sortformer_mode != "segments":
            # Sortformer ids → fresh cluster ids; centroids recomputed from the base windows.
            k = int(max(word_labels)) + 1 if word_labels else 0
            wm = np.array([(w.start + w.end) / 2 for w in words])
            wl0 = np.array(word_labels)
            cents = []
            for c in range(k):
                sel = [j for j, (s0, e0) in enumerate(base_wins) if ((wm >= s0) & (wm <= e0) & (wl0 == c)).sum() >= 2]
                cents.append(base_embs[sel].mean(0) if sel else np.zeros(base_embs.shape[1], np.float32))
            cent = _norm(np.stack(cents)) if k else cent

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


def smooth_labels(words: list[Word], labels: list[int], max_words: int = 2, max_sec: float = 0.6,
                  sims: np.ndarray | None = None, keep_margin: float = 0.0) -> list[int]:
    """A run of ≤ 2 words shorter than 0.6 s between two runs of the same other speaker takes
    their speaker (one-word diarization blips) — unless `sims` (word × cluster similarity) says
    the run sounds like its own speaker by at least `keep_margin` over the surrounding one: then
    it is a real interjection ("Yeah." between someone else's sentences) and stays."""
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
            other = runs[r - 1][0]
            if sims is not None and lab >= 0 and other >= 0:
                margin = float(sims[i0:i1, lab].mean() - sims[i0:i1, other].mean())
                if margin >= keep_margin:
                    continue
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


def match_speakers(clusters: list[SpeakerCluster], profile: dict | None, min_score: float = 0.45,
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
