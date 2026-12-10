import numpy as np
from conftest import assert_schema_valid

from stt.run_format import (
    FLAG_FILLER,
    FLAG_KEYTERM,
    FLAG_PROFANITY,
    FLAG_PUNCT_FINAL,
    Run,
    Span,
    SpeakerCluster,
    Word,
    cut_points,
    decode_f16,
    encode_f16,
    validate_run,
    word_flags,
)


def sample_run() -> Run:
    words = [Word("So", 0.5, 0.7, 0.98, 0), Word("Dr.", 0.75, 1.0, 0.61, 0), Word("Ng", 1.0, 1.3, 0.44, 0, flags=8),
             Word("Yeah.", 2.0, 2.3, 0.9, 1, flags=8)]
    return Run(model="stt-v1", model_version="0.1.0+x", duration_sec=3.0, profile_version=4, words=words,
               alternatives=[(2, [("Ning", 0.31)])],
               speakers=[SpeakerCluster(0, 0.8, np.ones(192) / np.sqrt(192), ("spk_tom", 0.91)),
                         SpeakerCluster(1, 0.3)],
               spans=[Span("silence", 1.3, 2.0, 0.9), Span("laughter", 2.3, 2.9, 0.8, spk=1)],
               cut_points=cut_points(words), energy=(1.0, [0.2, 0.5, 0.1]))


def test_serializes_contract_shape():
    d = sample_run().to_dict()
    assert_schema_valid(d)
    assert d["schema"] == "transcript-run/1"
    assert d["profileVersion"] == 4
    assert set(d["words"]) == {"text", "start", "end", "conf", "spk", "lane", "flags"}
    assert d["words"]["text"] == ["So", "Dr.", "Ng", "Yeah."]
    assert d["alternatives"] == [{"i": 2, "alts": [["Ning", 0.31]]}]
    assert d["speakers"][0]["match"] == {"speakerId": "spk_tom", "score": 0.91}
    assert "match" not in d["speakers"][1] and "embedding" not in d["speakers"][1]
    assert d["spans"][1] == {"kind": "laughter", "start": 2.3, "end": 2.9, "conf": 0.8, "spk": 1}
    assert d["cutPoints"] == {"at": [1.65], "gapSec": [0.7]}


def test_unrequested_outputs_are_omitted_not_null():
    d = sample_run().to_dict(["words"])
    assert "speakers" not in d and "spans" not in d and "alternatives" not in d and "energy" not in d
    assert all(v is not None for v in d.values())
    assert_schema_valid(d)


def test_unknown_outputs_are_ignored():
    d = sample_run().to_dict(["words", "spans", "somethingNew"])
    assert "spans" in d and "somethingNew" not in d


def test_embedding_is_little_endian_f16_base64():
    v = np.linspace(-1, 1, 192).astype(np.float32)
    back = decode_f16(encode_f16(v))
    assert back.shape == (192,) and np.allclose(back, v, atol=1e-3)
    assert len(encode_f16(v)) == 4 * ((192 * 2 + 2) // 3)


def test_validate_catches_problems():
    d = sample_run().to_dict()
    d["words"]["conf"] = d["words"]["conf"][:-1]
    assert any("conf" in e for e in validate_run(d))
    d = sample_run().to_dict()
    d["words"]["spk"][0] = 5
    assert any("speaker cluster" in e for e in validate_run(d))
    d = sample_run().to_dict()
    d["spans"].append({"kind": "explosion", "start": 0, "end": 1})
    assert any("explosion" in e for e in validate_run(d))
    d = sample_run().to_dict()
    d["energy"] = None
    assert any("null" in e for e in validate_run(d))


def test_word_flags():
    assert word_flags("um,") & FLAG_FILLER
    assert word_flags("Right.") & FLAG_PUNCT_FINAL
    assert word_flags("Why?") & FLAG_PUNCT_FINAL
    assert not word_flags("Dr") & FLAG_PUNCT_FINAL
    assert word_flags("shit") & FLAG_PROFANITY
    assert word_flags("Ng", keyterm=True) & FLAG_KEYTERM
