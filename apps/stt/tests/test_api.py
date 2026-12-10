"""API and job flow without the GPU: a fake backend stands in for the models. Covers profiles,
job submission, audio download, the gzip result PUT, the signed callback, cancel and errors."""

from __future__ import annotations

import json
import time

import pytest
from conftest import FIXTURES, assert_schema_valid
from fastapi.testclient import TestClient

from stt import jobs as jobs_mod
from stt.api import create_app
from stt.config import Settings
from stt.jobs import SIGNATURE_HEADER, TIMESTAMP_HEADER, verify
from stt.run_format import Run, SpeakerCluster, Word

TOKEN = "test-token"
H = {"Authorization": f"Bearer {TOKEN}"}


class FakeBackend:
    name = "fake"
    seen: dict = {}

    def available(self):
        return True

    def estimate_sec(self, s):
        return 1.0

    def transcribe(self, audio, ctx):
        FakeBackend.seen = {"profile": ctx.profile, "terms": ctx.session_terms, "outputs": ctx.outputs,
                            "duration": audio.duration}
        return Run("fake", "1", audio.duration, ctx.profile_version,
                   words=[Word("hello", 0.1, 0.4, 0.9, 0), Word("world.", 0.5, 0.9, 0.8, 0, flags=8)],
                   speakers=[SpeakerCluster(0, 0.7)])


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs_mod, "get_backend", lambda name=None: FakeBackend())
    s = Settings(token=TOKEN, data_dir=tmp_path)
    with TestClient(create_app(s)) as c:
        yield c


def wait_status(client, jid, timeout=20.0):
    t = time.time()
    while time.time() - t < timeout:
        st = client.get(f"/v1/jobs/{jid}", headers=H).json()
        if st["status"] in ("done", "failed", "cancelled"):
            return st
        time.sleep(0.05)
    raise AssertionError("job did not finish")


def test_auth_required(client):
    assert client.get("/v1/profiles/x").status_code == 401
    assert client.get("/v1/profiles/x", headers={"Authorization": "Bearer nope"}).status_code == 401
    h = client.get("/healthz")
    assert h.status_code == 200 and h.json()["matchThresholds"] == {"auto": 0.7, "suggest": 0.5}


def test_profile_versions_and_delete(client):
    body = {"vocabulary": [{"term": "Dr. Ng", "soundsLike": ["doctor ing"], "weight": 2}],
            "speakers": [{"id": "spk_tom", "embeddings": [], "model": "titanet"},
                         {"id": "spk_x", "embeddings": [{"v": "AAA=", "model": "titanet"}]}],
            "corrections": [{"heard": "doctor ing", "meant": "Dr. Ng"}], "rules": [{"find": "a", "replace": "b"}]}
    assert client.put("/v1/profiles/team_x", json=body, headers=H).json() == {"version": 1}
    assert client.put("/v1/profiles/team_x", json=body, headers=H).json() == {"version": 1}  # unchanged
    body["vocabulary"].append({"term": "Kreischer"})
    assert client.put("/v1/profiles/team_x", json=body, headers=H).json() == {"version": 2}
    got = client.get("/v1/profiles/team_x", headers=H).json()
    assert got["version"] == 2 and got["adapterStatus"] == "none"
    assert client.delete("/v1/profiles/team_x", headers=H).status_code == 204
    assert client.get("/v1/profiles/team_x", headers=H).status_code == 404


def job_body(s3, **kw):
    body = {"mode": "final", "audio": {"url": f"{s3.url}/audio.webm", "mimeType": "audio/webm"},
            "outputs": ["words", "speakers", "nonsense"], "result": {"putUrl": f"{s3.url}/runs/1.json"},
            "callback": {"url": f"{s3.url}/hooks/stt", "secret": "s3cret"}}
    body.update(kw)
    return body


def test_job_end_to_end_with_fake_backend(client, fake_s3):
    fake_s3.files["/audio.webm"] = (FIXTURES / "dialog3.webm").read_bytes()
    client.put("/v1/profiles/team_x", json={"vocabulary": [{"term": "Dr. Ng"}]}, headers=H)
    r = client.post("/v1/jobs", json=job_body(fake_s3, profile={"id": "team_x", "version": 1},
                                              sessionTerms=["Guest Name"]), headers=H)
    assert r.status_code == 202
    jid = r.json()["jobId"]
    assert r.json()["etaSec"] > 0
    st = wait_status(client, jid)
    assert st["status"] == "done", st
    run = fake_s3.run_json("/runs/1.json")
    assert_schema_valid(run)
    assert run["profileVersion"] == 1 and run["words"]["text"] == ["hello", "world."]
    assert run["stats"]["words"] == 2 and run["stats"]["backend"] == "fake"
    assert fake_s3.put_headers["/runs/1.json"]["Content-Encoding"] == "gzip"
    assert FakeBackend.seen["terms"] == ["Guest Name"]
    assert FakeBackend.seen["profile"]["vocabulary"][0]["term"] == "Dr. Ng"
    assert "nonsense" not in FakeBackend.seen["outputs"]
    assert abs(FakeBackend.seen["duration"] - 65.3) < 0.5
    assert fake_s3.got_callback.wait(5)
    headers, body = fake_s3.callbacks[0]
    assert json.loads(body) == {"jobId": jid, "status": "done"}
    assert verify("s3cret", headers[TIMESTAMP_HEADER], body, headers[SIGNATURE_HEADER])
    assert not verify("wrong", headers[TIMESTAMP_HEADER], body, headers[SIGNATURE_HEADER])


def test_idempotency_key_returns_same_job(client, fake_s3):
    fake_s3.files["/audio.webm"] = (FIXTURES / "dialog3.webm").read_bytes()
    a = client.post("/v1/jobs", json=job_body(fake_s3, idempotencyKey="seg_1:run_1"), headers=H).json()
    b = client.post("/v1/jobs", json=job_body(fake_s3, idempotencyKey="seg_1:run_1"), headers=H).json()
    assert a["jobId"] == b["jobId"]


def test_missing_profile_and_bad_audio_fail_with_codes(client, fake_s3):
    r = client.post("/v1/jobs", json=job_body(fake_s3, profile={"id": "nope"}), headers=H).json()
    st = wait_status(client, r["jobId"])
    assert st["status"] == "failed" and st["error"]["code"] == "profile_not_found"
    fake_s3.files["/audio.webm"] = b"not audio at all"
    r = client.post("/v1/jobs", json=job_body(fake_s3), headers=H).json()
    st = wait_status(client, r["jobId"])
    assert st["status"] == "failed" and st["error"]["code"] == "audio_unreadable"
    r = client.post("/v1/jobs", json=job_body(fake_s3, audio={"url": f"{fake_s3.url}/missing"}), headers=H).json()
    assert wait_status(client, r["jobId"])["error"]["code"] == "audio_fetch_failed"


def test_chunk_mode_not_yet_supported(client, fake_s3):
    r = client.post("/v1/jobs", json=job_body(fake_s3, mode="chunk", chunk={"index": 0}), headers=H)
    assert r.status_code == 422 and r.json()["error"]["code"] == "unsupported_mode"


def test_cancel_unknown_and_embed_stub(client):
    assert client.post("/v1/jobs/job_nope/cancel", headers=H).status_code == 404
    r = client.post("/v1/embed", json={"texts": ["crowd erupts"], "space": "audio"}, headers=H)
    assert r.status_code == 501
