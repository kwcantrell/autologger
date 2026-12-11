"""ASR with an NVIDIA NeMo transducer (default: Parakeet-TDT 0.6B v2, English).

Long audio is cut at quiet points into pieces of ~CHUNK_SEC and transcribed in batches; word
times are offset back to the file clock. Word confidence comes from NeMo's entropy-based
confidence estimation, mapped through a calibration curve so `conf` reads like a probability that
the word is right. Key terms bias decoding with NeMo's GPU phrase-boosting tree.
"""

from __future__ import annotations

import logging
import os
import threading
from contextlib import contextmanager
from dataclasses import dataclass

import numpy as np

from ..audio import Audio, frame_db, split_points
from ..run_format import Word, word_flags

log = logging.getLogger(__name__)

CHUNK_SEC = float(os.environ.get("STT_ASR_CHUNK_SEC", "60"))
BATCH = 4
# Boost strength for key phrases (NeMo boosting tree, greedy TDT). Higher pushes terms harder and
# raises the risk of forcing a term onto audio that doesn't say it ("key-term bleed").
BOOST_ALPHA = float(os.environ.get("STT_BOOST_ALPHA", "0.5"))
# Extra strength for the job's own key terms (`sessionTerms`), as a multiple of BOOST_ALPHA: a few
# terms named for this recording are safe to push harder than a long profile vocabulary.
SESSION_BOOST = float(os.environ.get("STT_SESSION_BOOST", "2"))


@dataclass
class AsrWord:
    text: str
    start: float
    end: float
    conf: float


def calibrate(raw: float) -> float:
    """Raw NeMo confidence (Tsallis entropy, exp-normalized, mean over tokens) → estimated
    probability the word is right. Piecewise linear fit from scripts/calibrate_conf.py on
    LibriSpeech and podcast audio; see docs/models.md. Monotonic, so ranking is unchanged."""
    xs = CAL_X
    ys = CAL_Y
    return float(np.interp(raw, xs, ys))


# Fitted 2026-12-10 with scripts/calibrate_conf.py on 55k words: a 30 min LibriSpeech mix (exact
# reference) and four podcast episodes scored against Deepgram nova-3 (so Deepgram's own errors
# and style differences count as ours: these values are, if anything, pessimistic).
CAL_X = [0.0, 0.069, 0.43, 0.589, 0.69, 0.762, 0.818, 0.862, 0.896, 0.922, 0.942, 0.958, 0.97, 0.981, 0.993, 1.0]
CAL_Y = [0.198, 0.571, 0.873, 0.929, 0.948, 0.959, 0.969, 0.976, 0.985, 0.987, 0.987, 0.991, 0.993, 0.994, 0.995, 0.995]


class NemoAsr:
    def __init__(self, model_name: str, device: str = "cuda"):
        self.model_name = model_name
        self.device = device
        self._model = None
        self._lock = threading.Lock()
        self._boost_key: tuple[tuple[str, ...], frozenset[str], bool] | None = None

    @property
    def version(self) -> str:
        return self.model_name.split("/")[-1]

    def load(self):
        if self._model is None:
            import nemo.collections.asr as nemo_asr  # heavy import, only when needed

            from . import nemo_nvrtc

            nemo_nvrtc.install()  # before the first decode; see nemo_nvrtc.py
            m =nemo_asr.models.ASRModel.from_pretrained(self.model_name, map_location=self.device)
            m.eval()
            self._model = m
            self._configure(())
        return self._model

    def _configure(self, phrases: tuple[str, ...], strong: frozenset[str] = frozenset(),
                   confidence: bool = True) -> None:
        """Greedy batched TDT decoding with word confidence, and phrase boosting when `phrases`;
        the `strong` ones are boosted SESSION_BOOST times harder."""
        from omegaconf import open_dict

        key = (phrases, strong if phrases else frozenset(), confidence)
        if key == self._boost_key:
            return
        m = self._model
        cfg = m.cfg.decoding
        with open_dict(cfg):
            cfg.strategy = "greedy_batch"
            cfg.confidence_cfg = {
                "preserve_word_confidence": confidence, "preserve_token_confidence": False,
                "aggregation": "mean", "exclude_blank": True, "tdt_include_duration": False,
                "method_cfg": {"name": "entropy", "entropy_type": "tsallis", "alpha": 0.5, "entropy_norm": "exp"},
            }
            if phrases:
                cfg.greedy.boosting_tree = {"key_phrases_list": list(phrases), "context_score": 1.0,
                                            "depth_scaling": 2.0}
                cfg.greedy.boosting_tree_alpha = BOOST_ALPHA
            else:
                cfg.greedy.boosting_tree = None
                cfg.greedy.boosting_tree_alpha = 0.0
        self._boost_key = None  # a failed rebuild must not look configured to the fallback
        with phrase_weights({p: SESSION_BOOST for p in strong} if phrases else {}):
            m.change_decoding_strategy(cfg, verbose=False)
        self._boost_key = key

    def transcribe(self, audio: Audio, phrases: list[str], progress=lambda f: None,
                   check=lambda: None, strong: list[str] | None = None) -> list[AsrWord]:
        """`phrases` bias decoding; those also in `strong` (the job's own key terms) more so."""
        with self._lock:
            self.load()
            try:
                self._configure(*boost_plan(phrases, strong or []))
            except Exception:  # boosting is best effort: a bad phrase list must not fail the job
                log.exception("phrase boosting setup failed; decoding without it")
                self._configure(())
            cuts = [0.0, *split_points(audio, CHUNK_SEC), audio.duration]
            pieces = [(cuts[i], cuts[i + 1]) for i in range(len(cuts) - 1) if cuts[i + 1] - cuts[i] > 0.05]
            words = self._decode_pieces(audio, pieces, progress, check)
            # Parakeet-TDT sometimes stops emitting partway through a piece and returns nothing for
            # the rest (it depends on where the piece starts). Re-decode speech with no words,
            # with different boundaries, and splice in what comes back.
            gaps = speech_gaps(audio, words)
            if gaps:
                redo = [(max(0.0, a - GAP_CONTEXT_SEC), min(audio.duration, b + GAP_CONTEXT_SEC)) for a, b in gaps]
                extra = [w for w in self._decode_pieces(audio, redo, lambda f: None, check)
                         if any(a <= (w.start + w.end) / 2 <= b for a, b in gaps)]
                log.info("re-decoded %d gap(s) (%.0f s of speech without words), recovered %d words",
                         len(gaps), sum(b - a for a, b in gaps), len(extra))
                words = sorted(words + extra, key=lambda w: w.start)
            return words

    def _decode_pieces(self, audio: Audio, pieces: list[tuple[float, float]], progress, check) -> list[AsrWord]:
        import torch

        m = self._model
        words: list[AsrWord] = []
        for b in range(0, len(pieces), BATCH):
            check()
            batch = pieces[b:b + BATCH]
            arrays = [audio.samples[int(s * audio.sr): int(e * audio.sr)] for s, e in batch]

            def run(arrays=arrays):
                with torch.inference_mode(), torch.autocast("cuda", dtype=torch.bfloat16,
                                                            enabled=self.device.startswith("cuda")):
                    return m.transcribe(arrays, batch_size=len(arrays), timestamps=True, verbose=False)

            try:
                hyps = run()
            except RuntimeError as e:
                # NeMo's word-confidence aggregation can fail on boosted hypotheses (token/word
                # mismatch). Decode this batch again without word confidence rather than failing.
                if "confidence" not in str(e):
                    raise
                log.warning("word confidence failed (%s); decoding %d piece(s) without it", e, len(batch))
                phrases, strong = self._boost_key[:2] if self._boost_key else ((), frozenset())
                self._configure(phrases, strong, confidence=False)
                try:
                    hyps = run()
                finally:
                    self._configure(phrases, strong, confidence=True)
            for (s, _e), h in zip(batch, hyps):
                ts = (h.timestamp or {}).get("word") or []
                confs = h.word_confidence or []
                if confs and len(confs) != len(ts):
                    log.warning("word confidence count %d != word count %d", len(confs), len(ts))
                for k, w in enumerate(ts):
                    raw = confs[k] if k < len(confs) else NO_CONF
                    raw = float(raw.item() if hasattr(raw, "item") else raw)
                    words.append(AsrWord(w["word"], s + float(w["start"]), s + float(w["end"]), raw))
            progress(min(1.0, (b + len(batch)) / len(pieces)))
        return words


def boost_plan(phrases: list[str], strong: list[str]) -> tuple[tuple[str, ...], frozenset[str]]:
    """The phrases to boost (with plurals) and which of them are strong: the job's own terms,
    matched to `phrases` by exact spelling (`key_terms` keeps session terms' spelling)."""
    out, strong_set = with_plurals(phrases, frozenset(strong) & frozenset(phrases))
    return tuple(out), strong_set


def with_plurals(phrases: list[str], strong: frozenset[str]) -> tuple[list[str], frozenset[str]]:
    """Add the "+s" plural of each one-word phrase ending in a lower-case consonant or "e", other
    than s, x, z, h or y ("Mennonite" → "Mennonites"), boosted like the phrase. Boosting only the
    singular makes the decoder drop a spoken plural ending ("Mennonites" → "Mennonite"); boosting
    both leaves that to the audio. Other vowel endings (India, Tripoli) are mostly names nobody
    pluralizes; sibilants and "y" take other plurals."""
    seen = {p.lower() for p in phrases}
    out, extra = list(phrases), set()
    for p in phrases:
        last = p[-1:]
        if (" " not in p and last.isalpha() and last.islower() and last not in "aiousxzhy"
                and (p + "s").lower() not in seen):
            seen.add((p + "s").lower())
            out.append(p + "s")
            if p in strong:
                extra.add(p + "s")
    return out, strong | extra


def weighted_build(build, weights: dict[str, float]):
    """Wrap NeMo's `ContextGraph.build` so each phrase's token score is the graph's context score
    times its weight in `weights` (default 1). NeMo's boosting config has one score for every
    phrase; its graph builder already takes one per phrase, so this only fills that in."""
    def wrapped(graph, token_ids, phrases=None, scores=None, *args, **kwargs):
        if phrases is not None and weights:
            scores = [graph.context_score * weights.get(p, 1.0) for p in phrases]
        return build(graph, token_ids, phrases, scores, *args, **kwargs)
    return wrapped


@contextmanager
def phrase_weights(weights: dict[str, float]):
    """While active, boosting trees NeMo builds give the phrases in `weights` that multiple of the
    usual score. Used only around `change_decoding_strategy`, under the model lock."""
    if not weights or all(w == 1.0 for w in weights.values()):
        yield
        return
    from nemo.collections.asr.parts.context_biasing.context_graph_universal import ContextGraph

    orig = ContextGraph.build
    ContextGraph.build = weighted_build(orig, weights)
    try:
        yield
    finally:
        ContextGraph.build = orig


NO_CONF = 0.6  # raw confidence for words decoded without it (≈ 0.93 after calibration)
GAP_MIN_SEC = 4.0  # a stretch without words this long…
GAP_SPEECH_FRAC = 0.5  # …that is mostly loud (speech level) gets decoded again
GAP_CONTEXT_SEC = 3.0


def speech_gaps(audio: Audio, words: list[AsrWord]) -> list[tuple[float, float]]:
    """Stretches of ≥ GAP_MIN_SEC between words where most 0.1 s frames are within 20 dB of the
    recording's speech level: probably speech the decoder skipped (or music/laughter, which
    re-decoding simply leaves empty)."""
    db = frame_db(audio, 0.1)
    if len(db) == 0:
        return []
    loud = db > float(np.percentile(db, 90)) - 20
    edges = [0.0, *[x for w in sorted(words, key=lambda w: w.start) for x in (w.start, w.end)], audio.duration]
    out = []
    for a, b in zip(edges[0::2], edges[1::2]):
        if b - a >= GAP_MIN_SEC and loud[int(a * 10):int(b * 10)].mean() >= GAP_SPEECH_FRAC:
            out.append((a, b))
    return out


RAW_CONF = os.environ.get("STT_RAW_CONF", "") == "1"  # for scripts/calibrate_conf.py


def to_words(asr_words: list[AsrWord], calibrated: bool = not RAW_CONF) -> list[Word]:
    out = []
    for w in asr_words:
        if not w.text.strip():
            continue
        conf = calibrate(w.conf) if calibrated else w.conf
        out.append(Word(w.text, w.start, max(w.end, w.start), conf, -1, 0, word_flags(w.text)))
    return out


# ---------------------------------------------------------------------------------------------
# Alternatives for low-confidence words: re-decode a short window around each doubtful word with
# batched beam search (malsd, beam 4, N-best), align every hypothesis to the main transcript and
# collect what the other hypotheses say at that word, weighted by hypothesis probability.

ALT_MAX_CONF = 0.85  # words under this (calibrated) confidence get alternatives (~8% of podcast words)
ALT_MAX_WORDS = 3000
ALT_PAD_SEC = 1.5
ALT_BEAM = 4
ALT_BATCH = 32
ALT_MIN_P = 0.05


def _windows_for(words: list[Word], idx: list[int], dur: float) -> list[tuple[float, float, list[int]]]:
    wins: list[tuple[float, float, list[int]]] = []
    for i in idx:
        s, e = max(0.0, words[i].start - ALT_PAD_SEC), min(dur, words[i].end + ALT_PAD_SEC)
        if wins and s < wins[-1][1] and e - wins[-1][0] < 8.0:
            wins[-1] = (wins[-1][0], e, wins[-1][2] + [i])
        else:
            wins.append((s, e, [i]))
    return wins


def collect_alternatives(words: list[Word], win_words: list[int], targets: list[int],
                         nbest: list[tuple[str, float]]) -> dict[int, list[tuple[str, float]]]:
    """Pure part, unit-tested: `win_words` are indexes of the main words inside the window,
    `nbest` the window's hypotheses (text, log score). Returns {word index: [(alt, p), ...]}."""
    import difflib

    from ..text import norm

    if not nbest or not win_words:
        return {}
    scores = np.array([s for _, s in nbest], np.float64)
    p = np.exp(scores - scores.max())
    p /= p.sum()
    main = [norm(words[i].text) for i in win_words]
    acc: dict[int, dict[str, float]] = {}
    for (text, _), ph in zip(nbest, p):
        toks = text.split()
        ntoks = [norm(t) for t in toks]
        sm = difflib.SequenceMatcher(a=main, b=ntoks, autojunk=False)
        for tag, a0, a1, b0, b1 in sm.get_opcodes():
            if tag != "replace":
                continue
            for k in range(a0, a1):
                wi = win_words[k]
                if wi not in targets:
                    continue
                if a1 - a0 == b1 - b0:
                    alt = toks[b0 + (k - a0)]
                elif a1 - a0 == 1:
                    alt = " ".join(toks[b0:b1])
                else:
                    continue
                alt = alt.strip()
                if alt and norm(alt) != norm(words[wi].text):
                    d = acc.setdefault(wi, {})
                    d[alt] = d.get(alt, 0.0) + float(ph)
    out: dict[int, list[tuple[str, float]]] = {}
    for wi, d in acc.items():
        # The N-best posterior is relative to the window's hypotheses; keep the alternatives' total
        # within what the word's own confidence leaves (1 - conf), so p reads like a probability.
        room = max(0.0, 1.0 - words[wi].conf)
        tot = sum(d.values())
        scale = min(1.0, room / tot) if tot > 0 else 0.0
        alts = sorted(((t, q * scale) for t, q in d.items() if q * scale >= ALT_MIN_P), key=lambda kv: -kv[1])[:3]
        if alts:
            out[wi] = alts
    return out


def _alternatives(self: NemoAsr, audio: Audio, words: list[Word], check=lambda: None) -> list[tuple[int, list[tuple[str, float]]]]:
    import torch
    from omegaconf import open_dict

    idx = [i for i, w in enumerate(words) if w.conf < ALT_MAX_CONF]
    idx = sorted(sorted(idx, key=lambda i: words[i].conf)[:ALT_MAX_WORDS])
    if not idx:
        return []
    wins = _windows_for(words, idx, audio.duration)
    starts = np.array([w.start for w in words])
    result: dict[int, list[tuple[str, float]]] = {}
    with self._lock:
        m = self.load()
        cfg = m.cfg.decoding
        with open_dict(cfg):
            cfg.strategy = "malsd_batch"
            cfg.beam.beam_size = ALT_BEAM
            cfg.beam.return_best_hypothesis = False
        m.change_decoding_strategy(cfg, verbose=False)
        self._boost_key = None  # force greedy reconfiguration on the next transcribe
        try:
            for b in range(0, len(wins), ALT_BATCH):
                check()
                batch = wins[b:b + ALT_BATCH]
                clips = [audio.samples[int(s * audio.sr):int(e * audio.sr)] for s, e, _ in batch]
                with torch.inference_mode():
                    hyps = m.transcribe(clips, batch_size=len(clips), verbose=False)
                for (s, e, targets), nb in zip(batch, hyps):
                    nb = nb if isinstance(nb, list) else [nb]
                    lo, hi = np.searchsorted(starts, s - 0.05), np.searchsorted(starts, e)
                    win_words = [i for i in range(lo, hi) if words[i].end <= e + 0.05]
                    result.update(collect_alternatives(words, win_words, targets,
                                                       [(h.text, float(h.score)) for h in nb]))
        finally:
            self._configure(())
    return sorted(result.items())


NemoAsr.alternatives = _alternatives  # type: ignore[attr-defined]
