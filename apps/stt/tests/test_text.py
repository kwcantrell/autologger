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


def test_literal_rule_and_case():
    profile = {"rules": [{"find": "dsdt", "replace": "ds dt"}]}
    out, _ = apply_replacements(ws("Dsdt", "works"), profile_replacements(profile))
    assert [w.text for w in out] == ["Ds", "dt", "works"]


def test_regex_rules_are_skipped():
    assert profile_replacements({"rules": [{"find": "a+", "replace": "b", "regex": True}]}) == []


def test_keyterm_casing_and_flag():
    out = flag_keyterms(ws("met", "tom", "segura,", "today"), ["Tom Segura"])
    assert [w.text for w in out] == ["met", "Tom", "Segura,", "today"]
    assert out[1].flags & FLAG_KEYTERM and out[2].flags & FLAG_KEYTERM and not out[3].flags & FLAG_KEYTERM


def test_key_terms_order_session_first_then_weight():
    p = {"vocabulary": [{"term": "a", "weight": 1}, {"term": "b", "weight": 3}]}
    assert key_terms(p, ["Guest", "b"]) == ["Guest", "b", "a"]
