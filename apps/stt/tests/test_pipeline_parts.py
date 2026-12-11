"""CPU tests for the pure parts of the local pipeline (no models)."""

import numpy as np
import pytest

from stt.audio import Audio, quiet_regions, split_points
from stt.backends.asr_nemo import AsrWord, calibrate, collect_alternatives, speech_gaps
from stt.backends.diarize import match_speakers, phrase_vote, smooth_labels, speech_regions, windows
from stt.backends.spans import silence_spans
from stt.run_format import SpeakerCluster, Word, encode_f16


def tone(sec, amp=0.3, sr=16000):
    t = np.arange(int(sec * sr)) / sr
    return (amp * np.sin(2 * np.pi * 220 * t)).astype(np.float32)


def test_alternatives_from_nbest():
    words = [Word("vales", 0, 0.5, 0.9), Word("of", 0.5, 0.6, 0.9), Word("Har", 0.6, 1.0, 0.3)]
    nbest = [("vales of Har", -1.0), ("vales of Harr", -2.0), ("vales of Harry", -3.0)]
    alts = collect_alternatives(words, [0, 1, 2], [2], nbest)
    assert [a for a, _ in alts[2]] == ["Harr", "Harry"]
    assert sum(p for _, p in alts[2]) <= 0.7 + 1e-6  # capped by 1 - conf
    assert collect_alternatives(words, [0, 1, 2], [2], [("vales of Har", -1.0)]) == {}


def test_speech_gaps_find_loud_stretches_without_words():
    x = np.concatenate([tone(5), tone(10), np.zeros(16000 * 5, np.float32)])
    a = Audio(x)
    words = [AsrWord("a", 0.5, 4.5, 1.0)]
    gaps = speech_gaps(a, words)
    assert len(gaps) == 1 and abs(gaps[0][0] - 4.5) < 0.01 and abs(gaps[0][1] - 20.0) < 0.01
    assert speech_gaps(a, [AsrWord("a", 0.5, 4.5, 1.0), AsrWord("b", 5, 14.9, 1.0)]) == []


def test_quiet_regions_and_silence_spans():
    x = np.concatenate([tone(3), np.zeros(16000 * 2, np.float32), tone(3), np.zeros(16000 * 6, np.float32), tone(1)])
    a = Audio(x)
    q = quiet_regions(a)
    assert len(q) == 2
    spans = silence_spans(a, [Word("x", 0.5, 2.9), Word("y", 5.1, 7.9), Word("z", 14.1, 14.9)])
    assert [s.kind for s in spans] == ["silence", "dead_air"]


def test_split_points_land_in_quiet():
    x = np.concatenate([tone(55), np.zeros(8000, np.float32), tone(55)])
    cuts = split_points(Audio(x), 50.0)
    assert len(cuts) == 1 and 55.0 <= cuts[0] <= 55.5


def test_calibration_is_monotonic():
    xs = np.linspace(0, 1, 101)
    ys = [calibrate(x) for x in xs]
    assert all(b >= a for a, b in zip(ys, ys[1:])) and 0 <= ys[0] and ys[-1] <= 1


def test_regions_and_windows():
    ws = [Word("a", 0, 0.5), Word("b", 0.6, 1.0), Word("c", 5.0, 5.2)]
    regs = speech_regions(ws)
    assert regs == [(0, 1.0), (5.0, 5.2)]
    wins = windows([(0.0, 4.0)], 1.5, 0.75)
    assert wins[0] == (0.0, 1.5) and wins[-1] == (2.5, 4.0)


def test_phrase_vote_and_smoothing():
    ws = [Word("Yes.", 0, 0.3), Word("I", 1.0, 1.1), Word("think", 1.1, 1.4), Word("so.", 1.4, 1.6)]
    sims = np.array([[0.9, 0.1], [0.4, 0.5], [0.8, 0.2], [0.9, 0.1]], np.float32)
    assert phrase_vote(ws, sims, [0, 1, 0, 0]) == [0, 0, 0, 0]
    ws2 = [Word(t, i * 0.2, i * 0.2 + 0.15) for i, t in enumerate("a b c d e".split())]
    assert smooth_labels(ws2, [0, 0, 1, 0, 0]) == [0, 0, 0, 0, 0]


def test_voiceprint_matching_one_to_one():
    rng = np.random.default_rng(0)
    a, b = rng.normal(size=192), rng.normal(size=192)
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    cl = [SpeakerCluster(0, 10, a.astype(np.float32)), SpeakerCluster(1, 5, b.astype(np.float32))]
    prof = {"speakers": [{"id": "spk_b", "embeddings": [encode_f16(b)]},
                         {"id": "spk_a", "embeddings": [encode_f16(a), encode_f16(a)]},
                         {"id": "spk_bad", "embeddings": [encode_f16(np.ones(10))]}]}
    match_speakers(cl, prof)
    assert cl[0].match[0] == "spk_a" and cl[0].match[1] > 0.99
    assert cl[1].match[0] == "spk_b"


def test_voiceprints_of_another_model_are_ignored_and_threshold_applies():
    rng = np.random.default_rng(1)
    a = rng.normal(size=192)
    a /= np.linalg.norm(a)
    noise = rng.normal(size=192)
    near = a + 0.9 * noise / np.linalg.norm(noise)
    near /= np.linalg.norm(near)  # cosine with a ≈ 0.74
    prof = {"speakers": [{"id": "spk_a", "embeddings": [{"v": encode_f16(a), "model": "other/model"}]},
                         {"id": "spk_b", "model": "titanet", "embeddings": [encode_f16(near)]}]}
    cl = [SpeakerCluster(0, 10, a.astype(np.float32))]
    match_speakers(cl, prof, min_score=0.5, model="titanet")
    assert cl[0].match[0] == "spk_b" and 0.6 < cl[0].match[1] < 0.85
    cl = [SpeakerCluster(0, 10, a.astype(np.float32))]
    match_speakers(cl, prof, min_score=0.9, model="titanet")
    assert cl[0].match is None


def test_accurate_prompt_and_loop_guardrail():
    from stt.backends.asr_nemotron import build_prompt, cleanup_generation_loops

    p = build_prompt("verbatim", ["Tom Segura", "Kreischer, Bert"])
    assert "verbatim, including fillers and repetitions" in p
    assert "Context terms: Tom Segura, Kreischer  Bert." in p and p.endswith("Output: transcript only.")
    assert "omit fillers" in build_prompt("clean", [])
    assert "Context terms" not in build_prompt("clean", [])
    assert cleanup_generation_loops("ha" * 30 + " ok") == "ha ok"


def test_accurate_load_can_be_cancelled_and_drops_an_orphaned_load(monkeypatch):
    """The Nemotron load runs in a thread: a cancelled wait raises at once, the finished load is
    dropped when no job wants it, and a job that calls load() meanwhile joins the running load.
    The real load and free are faked (no torch, no weights)."""
    import threading
    import time

    from stt.audio import JobCancelled
    from stt.backends import asr_nemotron
    from stt.backends.asr_nemotron import NemotronAsr

    monkeypatch.setattr(asr_nemotron, "mem_available_gb", lambda: 500.0)
    gate = threading.Event()
    loads = []

    def fake_load(self):
        loads.append(1)
        gate.wait(5)
        self._proc, self._model = object(), object()

    monkeypatch.setattr(NemotronAsr, "_load_now", fake_load)
    monkeypatch.setattr(NemotronAsr, "_free", staticmethod(lambda: None))
    m = NemotronAsr("fake")

    def cancel():
        raise JobCancelled()

    t = time.time()
    with pytest.raises(JobCancelled):
        m.load(cancel)
    assert time.time() - t < 2 and m._loader is not None
    gate.set()
    while m._loader is not None:
        time.sleep(0.01)
    assert not m.loaded  # nobody wanted it any more

    gate.clear()
    with pytest.raises(JobCancelled):
        m.load(cancel)
    got = []
    waiter = threading.Thread(target=lambda: got.append(m.load()))  # a new job joins the same load
    waiter.start()
    time.sleep(0.1)
    gate.set()
    waiter.join(5)
    assert got and got[0] is not None and m.loaded and len(loads) == 2
    m.unload()
    assert not m.loaded


def test_accurate_load_refuses_when_memory_is_short(monkeypatch):
    from stt.backends import asr_nemotron
    from stt.backends.asr_nemotron import NemotronAsr

    monkeypatch.setattr(asr_nemotron, "mem_available_gb", lambda: 20.0)
    with pytest.raises(RuntimeError, match="memory available"):
        NemotronAsr("fake").load()


def test_weighted_build_scales_only_weighted_phrases():
    from stt.backends.asr_nemo import phrase_weights, weighted_build

    calls = []

    class Graph:
        context_score = 1.5

    def build(graph, token_ids, phrases=None, scores=None, uniform_weights=False):
        calls.append((phrases, scores, uniform_weights))

    weighted_build(build, {"Claude": 4.0})(Graph(), [[1], [2]], ["Claude", "Tom Segura"], [0.0, 0.0],
                                           uniform_weights=True)
    assert calls[-1] == (["Claude", "Tom Segura"], [6.0, 1.5], True)
    weighted_build(build, {})(Graph(), [[1]], ["Claude"], [0.0])  # no weights: NeMo's own scores
    assert calls[-1] == (["Claude"], [0.0], False)
    with phrase_weights({"Claude": 1.0}):  # all default: nothing to patch, NeMo never imported
        pass


def test_boost_plan_adds_plain_plurals_boosted_like_the_term():
    from stt.backends.asr_nemo import boost_plan

    phrases, strong = boost_plan(["Mennonite", "Claude Code", "India", "YMH", "Bears", "Claude", "Company",
                                  "Olympic", "Olympics", "Bush", "Fox", "Ian"], ["Mennonite", "Claude", "Sora"])
    assert phrases[12:] == ("Mennonites", "Claudes", "Ians")
    assert strong == {"Mennonite", "Mennonites", "Claude", "Claudes"}  # "Sora" was not boosted at all
