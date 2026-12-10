"""Word-level speaker assignment helpers (pure; no models)."""

import numpy as np

from stt.backends.diarize import (
    FRAME_SEC,
    phrases,
    smooth_labels,
    sortformer_labels,
    word_posteriors,
)
from stt.run_format import Word


def W(t, s, e):
    return Word(text=t, start=s, end=e)


# A: "I went to the store." · B: "Yeah." · A: "And then I left."
WORDS = [W("I", 0.0, 0.2), W("went", 0.2, 0.4), W("to", 0.4, 0.5), W("the", 0.5, 0.6), W("store.", 0.6, 1.0),
         W("Yeah.", 1.3, 1.6),
         W("And", 1.9, 2.0), W("then", 2.0, 2.2), W("I", 2.2, 2.3), W("left.", 2.3, 2.7)]
LABELS = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0]


def test_blip_is_smoothed_without_evidence():
    assert smooth_labels(WORDS, LABELS) == [0] * 10


def test_interjection_kept_when_it_sounds_like_its_own_speaker():
    sims = np.array([[0.9, 0.1]] * 10, np.float32)
    sims[5] = [0.2, 0.8]  # "Yeah." is clearly speaker 1
    assert smooth_labels(WORDS, LABELS, sims=sims, keep_margin=0.1) == LABELS


def test_interjection_smoothed_when_margin_too_small():
    sims = np.array([[0.9, 0.1]] * 10, np.float32)
    sims[5] = [0.48, 0.52]
    assert smooth_labels(WORDS, LABELS, sims=sims, keep_margin=0.1) == [0] * 10


def test_phrases_split_at_sentence_end_and_pause():
    assert phrases(WORDS) == [(0, 5), (5, 6), (6, 10)]


def test_word_posteriors_average_frames_over_each_word():
    n = int(3.0 / FRAME_SEC)
    probs = np.zeros((n, 4), np.float32)
    probs[:, 0] = 0.9
    a, z = int(1.3 / FRAME_SEC), int(np.ceil(1.6 / FRAME_SEC))
    probs[a:z, 0] = 0.1
    probs[a:z, 1] = 0.95
    post = word_posteriors(WORDS, probs, pad=0.0)
    assert post.shape == (10, 4)
    assert np.argmax(post[5]) == 1
    assert np.argmax(post[0]) == 0 and np.argmax(post[9]) == 0


def test_sortformer_labels_fall_back_below_min_prob():
    post = np.array([[0.9, 0.0, 0, 0], [0.05, 0.1, 0, 0], [0.0, 0.7, 0, 0]], np.float32)
    # word 1 is below min_prob: it keeps its fallback cluster 0, offset past the 4 Sortformer ids
    assert sortformer_labels(post, [0, 0, -1], min_prob=0.2) == [0, 4, 1]
    assert sortformer_labels(post, [0, -1, 0], min_prob=0.2) == [0, -1, 1]


def test_segment_labels_take_identity_from_similarity():
    from stt.backends.diarize import segment_labels

    # Sortformer: speaker 2 everywhere except "Yeah." (speaker 3); TitaNet sims: cluster 0 for the
    # main speaker, cluster 1 for "Yeah." — Sortformer's ids never reach the output.
    post = np.zeros((10, 4), np.float32)
    post[:, 2] = 0.9
    post[5] = [0, 0, 0.1, 0.8]
    sims = np.array([[0.8, 0.2]] * 10, np.float32)
    sims[5] = [0.4, 0.6]
    assert segment_labels(WORDS, post, sims, [0] * 10, min_prob=0.2) == LABELS
