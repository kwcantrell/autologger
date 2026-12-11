from stt.run_format import FLAG_KEYTERM, Word
from stt.text import adapt, apply_replacements, flag_keyterms, key_terms, profile_replacements


def ws(*items):
    return [Word(t, i * 1.0, i * 1.0 + 0.8, 0.9, 0) for i, t in enumerate(items)]


def test_correction_replaces_words_and_keeps_time_span():
    profile = {"corrections": [{"heard": "doctor ing", "meant": "Dr. Ng"}]}
    out, counts = apply_replacements(ws("So", "doctor", "ing.", "said"), profile_replacements(profile))
    assert [w.text for w in out] == ["So", "Dr.", "Ng.", "said"]
    assert out[1].start == 1.0 and abs(out[2].end - 2.8) < 1e-9
    assert out[1].flags & FLAG_KEYTERM
    assert counts == {"correction:doctor ing": 1}


def test_sounds_like_maps_to_vocabulary_term():
    profile = {"vocabulary": [{"term": "Kreischer", "soundsLike": ["krai sure"]}]}
    out = adapt(ws("Bert", "krai", "sure", "is"), profile, [])
    assert [w.text for w in out] == ["Bert", "Kreischer", "is"]


def test_rules_are_not_applied_only_used_as_phrases():
    profile = {"rules": [{"find": "dsdt", "replace": "ds dt"}, {"find": "a+", "replace": "b", "regex": True}]}
    assert profile_replacements(profile) == []
    assert key_terms(profile, []) == ["ds dt"]


def test_keyterm_casing_and_flag():
    out = flag_keyterms(ws("met", "tom", "segura,", "today"), ["Tom Segura"])
    assert [w.text for w in out] == ["met", "Tom", "Segura,", "today"]
    assert out[1].flags & FLAG_KEYTERM and out[2].flags & FLAG_KEYTERM and not out[3].flags & FLAG_KEYTERM


def test_key_terms_order_session_first_then_weight():
    p = {"vocabulary": [{"term": "a", "weight": 1}, {"term": "b", "weight": 3}]}
    assert key_terms(p, ["Guest", "b"]) == ["Guest", "b", "a"]


def test_snap_names_respells_capitalized_lookalikes_only():
    from stt.text import snap_names

    out = snap_names(ws("I", "told", "Leanne,", "and", "Burt", "saw", "a", "bird", "and", "Lee", "Ann", "agreed"),
                     ["LeeAnn", "Bert Kreischer"])
    assert [w.text for w in out] == ["I", "told", "LeeAnn,", "and", "Bert", "saw", "a", "bird", "and", "LeeAnn", "agreed"]
    assert out[2].flags & FLAG_KEYTERM
    # unrelated capitalized words stay
    assert [w.text for w in snap_names(ws("Deanne", "Netflix"), ["LeeAnn"])] == ["Deanne", "Netflix"]


def test_snap_names_leaves_ordinary_and_initial_words():
    from stt.text import snap_names

    words = ws("Like,", "I", "said.", "And", "then", "Theo", "and", "Tom", "left", "like", "that")
    assert [w.text for w in snap_names(words, ["Andy", "Tommy", "Lake Tahoe", "Theo"])] == [w.text for w in words]


def test_keyterm_casing_leaves_ordinary_words_alone():
    # A profile that took sentence starts for names ("Because", "Data") must not title-case them.
    words = ws("because", "the", "data", "is", "here,", "because", "Claude", "reads", "claude", "data.")
    out = flag_keyterms(words, ["Because", "Data", "Claude"])
    assert [w.text for w in out] == ["because", "the", "data", "is", "here,", "because", "Claude", "reads",
                                     "Claude", "data."]
    assert not out[0].flags & FLAG_KEYTERM and out[8].flags & FLAG_KEYTERM


def test_keyterm_casing_lower_case_and_sentence_case_terms():
    out = flag_keyterms(ws("Agent", "loops", "and", "cost", "and", "latency"), ["agent", "Cost and latency"])
    assert [w.text for w in out] == ["Agent", "loops", "and", "cost", "and", "latency"]
    assert all(w.flags & FLAG_KEYTERM for w in out[:1] + out[3:])


def test_snap_phrases_fixes_sound_alike_words_of_multi_word_terms():
    words = ws("So", "cloud", "code", "and", "Cloud", "Desktop.", "Cloud", "Code", "runs", "in", "the", "cloud")
    out = adapt(words, {"vocabulary": [{"term": "Claude Desktop"}]}, ["Claude Code"])
    assert [w.text for w in out] == ["So", "Claude", "Code", "and", "Claude", "Desktop.", "Claude", "Code", "runs",
                                     "in", "the", "cloud"]
    assert out[1].flags & FLAG_KEYTERM


def test_snap_phrases_needs_an_exact_word_and_a_name():
    # no exact neighbour, or the differing word is not a name token of the term: unchanged
    words = ws("loud", "coda", "and", "cost", "and", "patency")
    out = adapt(words, None, ["Claude Code", "Cost and latency"])
    assert [w.text for w in out] == ["loud", "coda", "and", "cost", "and", "patency"]
