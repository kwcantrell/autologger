from conftest import assert_schema_valid

from stt.backends.deepgram import deepgram_url, map_deepgram, select_key_terms
from stt.run_format import FLAG_FILLER, FLAG_PUNCT_FINAL, validate_run

RESP = {
    "metadata": {"duration": 12.5, "models": ["u1"],
                 "model_info": {"u1": {"name": "general-nova-3", "version": "2025-04-17.21547", "arch": "nova-3"}}},
    "results": {"channels": [{"alternatives": [{
        "transcript": "Hey Tom. Um, hi.",
        "words": [
            {"word": "hey", "punctuated_word": "Hey", "start": 0.5, "end": 0.7, "confidence": 0.99, "speaker": 1},
            {"word": "tom", "punctuated_word": "Tom.", "start": 0.7, "end": 1.0, "confidence": 0.8, "speaker": 1},
            {"word": "um", "punctuated_word": "Um,", "start": 2.0, "end": 2.2, "confidence": 0.7, "speaker": 0},
            {"word": "hi", "punctuated_word": "hi.", "start": 2.2, "end": 2.5, "confidence": 0.95, "speaker": 0},
        ]}]}]},
}


def test_maps_words_speakers_and_model():
    run = map_deepgram(RESP, profile_version=3)
    d = run.to_dict()
    assert_schema_valid(d)
    assert d["model"] == "deepgram/nova-3" and d["modelVersion"] == "2025-04-17.21547"
    assert d["profileVersion"] == 3 and d["durationSec"] == 12.5
    assert d["words"]["text"] == ["Hey", "Tom.", "Um,", "hi."]
    assert d["words"]["conf"] == [0.99, 0.8, 0.7, 0.95]
    # Deepgram speaker 1 talks first, so it becomes cluster 0
    assert d["words"]["spk"] == [0, 0, 1, 1]
    assert [s["cluster"] for s in d["speakers"]] == [0, 1]
    assert abs(d["speakers"][0]["talkSec"] - 0.5) < 0.01
    assert "embedding" not in d["speakers"][0]  # Deepgram has no speaker embeddings
    assert "alternatives" not in d
    assert d["words"]["flags"][1] & FLAG_PUNCT_FINAL and d["words"]["flags"][2] & FLAG_FILLER


def test_empty_response():
    d = map_deepgram({"metadata": {"duration": 3.0}, "results": {"channels": []}}).to_dict()
    assert validate_run(d) == [] and d["words"]["text"] == [] and "speakers" not in d


def test_key_terms_capped_like_autologger():
    terms = ["Guest", "Guest", " "] + [f"term{i:03d}" for i in range(100)]
    sel = select_key_terms(terms)
    assert sel[0] == "Guest" and len(sel) == 50
    url = deepgram_url(["Dr. Ng", "Tom Segura"])
    assert "keyterm=Dr.+Ng" in url and "keyterm=Tom+Segura" in url and "diarize_model=latest" in url
