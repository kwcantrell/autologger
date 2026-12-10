"""End to end on the real GPU models: the API with the local backend transcribes the fixture
clip served over HTTP, and the run is checked against the clip's ground truth. Run with
`pytest -m gpu -s` (loads ~3 GB of models; prints the real-time factor)."""

from __future__ import annotations

import json
import time

import numpy as np
import pytest
from conftest import FIXTURES, assert_schema_valid

pytestmark = pytest.mark.gpu

torch = pytest.importorskip("torch")
if not torch.cuda.is_available():  # pragma: no cover
    pytest.skip("no CUDA device", allow_module_level=True)


def _wer(ref: str, hyp: str) -> float:
    import jiwer
    from whisper_normalizer.english import EnglishTextNormalizer

    n = EnglishTextNormalizer()
    return jiwer.wer(n(ref), n(hyp))


def test_final_job_on_fixture(tmp_path, fake_s3):
    from fastapi.testclient import TestClient

    from stt.api import create_app
    from stt.config import Settings
    from stt.run_format import FLAG_KEYTERM, decode_f16, encode_f16

    truth = json.loads((FIXTURES / "dialog3.json").read_text())
    fake_s3.files["/a.webm"] = (FIXTURES / "dialog3.webm").read_bytes()
    s = Settings(token="t", data_dir=tmp_path, backend="local", preload=True)
    h = {"Authorization": "Bearer t"}
    with TestClient(create_app(s)) as c:
        # 1) no profile: words, speakers, spans
        body = {"audio": {"url": f"{fake_s3.url}/a.webm", "mimeType": "audio/webm"},
                "outputs": ["words", "speakers", "spans", "cutPoints", "energy"],
                "result": {"putUrl": f"{fake_s3.url}/run1.json"},
                "callback": {"url": f"{fake_s3.url}/hook", "secret": "k"}}
        t0 = time.time()
        jid = c.post("/v1/jobs", json=body, headers=h).json()["jobId"]
        st = _wait(c, jid, h)
        assert st["status"] == "done", st
        run = fake_s3.run_json("/run1.json")
        assert_schema_valid(run)
        ref = " ".join(sg["text"] for sg in truth["segments"])
        hyp = " ".join(run["words"]["text"])
        wer = _wer(ref, hyp)
        print(f"\nfixture {truth['durationSec']}s: WER {wer:.3f}, speakers {len(run['speakers'])}, "
              f"job stats {st['stats']}, wall {time.time() - t0:.1f}s")
        assert wer < 0.08
        assert 2 <= len(run["speakers"]) <= 4
        assert all(len(decode_f16(sp["embedding"])) == 192 for sp in run["speakers"])
        assert abs(run["durationSec"] - truth["durationSec"]) < 0.1
        assert run["words"]["start"][0] < 1.0
        assert "cutPoints" in run and "energy" in run

        # 2) a profile with a voiceprint taken from cluster 0 and a correction: the match comes
        # back for that cluster and the correction is applied and flagged.
        emb0 = decode_f16(run["speakers"][0]["embedding"])
        prof = {"speakers": [{"id": "spk_first", "embeddings": [encode_f16(emb0)]}],
                "corrections": [{"heard": "mistress", "meant": "Mistress Thel"}]}
        v = c.put("/v1/profiles/team_t", json=prof, headers=h).json()["version"]
        body2 = dict(body, profile={"id": "team_t", "version": v}, sessionTerms=["Har"],
                     result={"putUrl": f"{fake_s3.url}/run2.json"})
        jid = c.post("/v1/jobs", json=body2, headers=h).json()["jobId"]
        assert _wait(c, jid, h)["status"] == "done"
        run2 = fake_s3.run_json("/run2.json")
        assert_schema_valid(run2)
        assert run2["profileVersion"] == v
        m = run2["speakers"][0].get("match")
        assert m and m["speakerId"] == "spk_first" and m["score"] > 0.9
        text = run2["words"]["text"]
        i = text.index("Thel")
        assert text[i - 1] == "Mistress" and run2["words"]["flags"][i] & FLAG_KEYTERM
        assert np.mean(run2["words"]["conf"]) > 0.5


def _wait(c, jid, h, timeout=600):
    t = time.time()
    while time.time() - t < timeout:
        st = c.get(f"/v1/jobs/{jid}", headers=h).json()
        if st["status"] in ("done", "failed", "cancelled"):
            return st
        time.sleep(0.2)
    raise AssertionError("timeout")
