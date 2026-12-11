"""Job execution: one worker thread per lane runs jobs from the SQLite queue one at a time (the GPU
is the bottleneck; models stay loaded between jobs). Accurate jobs have their own lane, so a long
accurate job (or its minutes-long model load) never holds up fast jobs.

Per job: download the audio from the presigned URL → decode → resolve the profile → run the
backend → serialize the TranscriptRun → gzip and PUT it to `result.putUrl` → mark done → send
the HMAC-signed callback. Callbacks are retried in the background and never block the queue.
"""

from __future__ import annotations

import gzip
import hashlib
import hmac
import json
import logging
import shutil
import threading
import time
import traceback
from pathlib import Path
from typing import Any

import httpx

from .audio import JobCancelled, PermanentJobError, decode, download
from .backends.base import JobContext
from .config import Settings
from .registry import NoBackend, get_backend
from .run_format import ALL_OUTPUTS, mean_conf, validate_run
from .store import LANES, Store, lane_of

log = logging.getLogger(__name__)

SIGNATURE_HEADER = "X-STT-Signature"
TIMESTAMP_HEADER = "X-STT-Timestamp"


def sign(secret: str, timestamp: str, body: bytes) -> str:
    """`sha256=<hex HMAC-SHA256(secret, "<timestamp>." + body)>`. The receiver recomputes it over
    the raw body and rejects timestamps more than a few minutes old (replay protection)."""
    mac = hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256)
    return "sha256=" + mac.hexdigest()


def verify(secret: str, timestamp: str, body: bytes, signature: str, max_age: float = 300) -> bool:
    try:
        if abs(time.time() - int(timestamp)) > max_age:
            return False
    except ValueError:
        return False
    return hmac.compare_digest(sign(secret, timestamp, body), signature)


def job_view(job: dict[str, Any]) -> dict[str, Any]:
    """GET /v1/jobs/{id} body: { status, progress, etaSec, error? } plus a few extras."""
    out: dict[str, Any] = {"jobId": job["id"], "status": job["status"], "progress": round(job["progress"] or 0, 3)}
    if job["etaSec"] is not None and job["status"] in ("queued", "running"):
        out["etaSec"] = round(job["etaSec"], 1)
    if job["stage"] and job["status"] == "running":
        out["stage"] = job["stage"]
    if job["errorCode"]:
        out["error"] = {"code": job["errorCode"], "message": job["errorMessage"] or ""}
    if job["model"]:
        out["model"] = job["model"]
    if job["stats"]:
        out["stats"] = job["stats"]
    return out


class Worker:
    def __init__(self, settings: Settings, store: Store):
        self.s = settings
        self.store = store
        self._wake = {lane: threading.Event() for lane in LANES}
        self._stop = threading.Event()
        self._threads: list[threading.Thread] = []
        self._avg_rtf = 0.03

    def start(self) -> None:
        n, cancelled = self.store.requeue_interrupted()
        if n:
            log.warning("re-queued %d interrupted job(s)", n)
        for jid in cancelled:  # cancel requested before the restart: never run again
            log.info("job %s cancelled (interrupted by a restart)", jid)
            shutil.rmtree(self.s.work_dir / jid, ignore_errors=True)
            job = self.store.get_job(jid)
            if job:
                self._callback(job["request"], jid, "cancelled")
        for lane in LANES:
            t = threading.Thread(target=self._loop, args=(lane,), name=f"stt-worker-{lane}", daemon=True)
            t.start()
            self._threads.append(t)

    def stop(self) -> None:
        self._stop.set()
        self.notify()

    def notify(self) -> None:
        for ev in self._wake.values():
            ev.set()

    def eta_for_new(self, jid: str) -> float:
        ahead = self.store.queued_ahead(jid)
        job = self.store.get_job(jid)
        if job and lane_of(job["request"]) == "accurate":
            return 600.0 + ahead * 1800.0  # model load, then ~0.15-0.2× real time per job
        return 30.0 + ahead * 180.0

    def _loop(self, lane: str) -> None:
        last_purge = 0.0
        while not self._stop.is_set():
            if lane == LANES[0] and time.time() - last_purge > 3600:
                self.store.purge_finished(7 * 86400)
                last_purge = time.time()
            jid = self.store.next_queued(lane)
            if not jid:
                self._wake[lane].wait(2.0)
                self._wake[lane].clear()
                continue
            try:
                self.run_job(jid)
            except Exception:  # never let the loop die
                log.exception("worker crashed on %s", jid)

    # ------------------------------------------------------------------ one job

    def run_job(self, jid: str) -> None:
        job = self.store.get_job(jid)
        if not job:
            return
        req = job["request"]
        work = self.s.work_dir / jid
        work.mkdir(parents=True, exist_ok=True)
        t_start = time.time()

        def report(stage: str, progress: float) -> None:
            self.store.update_job(jid, stage=stage, progress=progress)

        def cancelled() -> bool:
            return self.store.cancel_requested(jid)

        try:
            if req.get("mode", "final") != "final":
                raise PermanentJobError("unsupported_mode", "only mode 'final' is implemented")
            profile, pversion = self._profile(req)
            report("downloading", 0.0)
            src = work / "audio"
            download(req["audio"]["url"], src, self.s.max_audio_bytes, cancelled)
            if cancelled():
                raise JobCancelled()
            report("decoding", 0.02)
            audio = decode(src)
            if audio.duration < 0.1:
                raise PermanentJobError("audio_empty", "the audio has no samples")
            backend = get_backend(req.get("engine") or None)
            self.store.update_job(jid, etaSec=backend.estimate_sec(audio.duration), model=backend.name)
            outputs = {o for o in req.get("outputs") or ["words"] if o in ALL_OUTPUTS} | {"words"}
            ctx = JobContext(outputs=outputs, profile=profile, profile_version=pversion,
                             session_terms=req.get("sessionTerms") or [], audio_path=str(src),
                             mime_type=req["audio"].get("mimeType"), report=report, cancelled=cancelled,
                             quality=req.get("quality") or "fast", style=req.get("style"))
            t0 = time.time()
            try:
                run = backend.transcribe(audio, ctx)
            except (PermanentJobError, JobCancelled):
                raise
            except Exception:
                # The local GPU path failed: fall back to Deepgram when allowed and configured.
                if (req.get("engine") in (None, "auto") and backend.name == "local"
                        and self.s.deepgram_api_key):
                    log.exception("local backend failed on %s; falling back to Deepgram", jid)
                    backend = get_backend("deepgram")
                    run = backend.transcribe(audio, ctx)
                else:
                    raise
            proc = time.time() - t0
            stats = {"durationSec": round(audio.duration, 1), "processSec": round(proc, 1),
                     "rtf": round(proc / audio.duration, 4), "words": len(run.words),
                     "meanConf": round(mean_conf(run.words), 3) if run.words else 0.0,
                     "speakers": len(run.speakers or []), "backend": backend.name,
                     "timings": {k: round(v, 2) for k, v in ctx.timings.items()}}
            body = run.to_dict(outputs)
            body["stats"] = stats
            errs = validate_run(body)
            if errs:
                raise RuntimeError(f"invalid run: {errs[:5]}")
            report("uploading", 0.97)
            self._put_result(req["result"]["putUrl"], body)
            stats = {**stats, "totalSec": round(time.time() - t_start, 1)}
            self.store.update_job(jid, status="done", progress=1.0, stage=None, stats=stats,
                                  model=f"{body['model']}@{body['modelVersion']}")
            self._avg_rtf = 0.8 * self._avg_rtf + 0.2 * stats["rtf"]
            log.info("job %s done: %s", jid, stats)
            self._callback(req, jid, "done")
        except JobCancelled:
            self.store.update_job(jid, status="cancelled", stage=None)
            log.info("job %s cancelled", jid)
            self._callback(req, jid, "cancelled")
        except PermanentJobError as e:
            self.store.update_job(jid, status="failed", stage=None, errorCode=e.code, errorMessage=e.message)
            log.warning("job %s failed: %s %s", jid, e.code, e.message)
            self._callback(req, jid, "failed", {"code": e.code, "message": e.message})
        except NoBackend as e:
            self.store.update_job(jid, status="failed", stage=None, errorCode="no_backend", errorMessage=str(e))
            self._callback(req, jid, "failed", {"code": "no_backend", "message": str(e)})
        except Exception as e:
            log.error("job %s failed:\n%s", jid, traceback.format_exc())
            msg = f"{type(e).__name__}: {e}"[:500]
            self.store.update_job(jid, status="failed", stage=None, errorCode="internal", errorMessage=msg)
            self._callback(req, jid, "failed", {"code": "internal", "message": msg})
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def _profile(self, req: dict) -> tuple[dict | None, int | None]:
        ref = req.get("profile")
        if not ref:
            return None, None
        got = self.store.get_profile(ref["id"])
        if not got:
            raise PermanentJobError("profile_not_found", f"profile {ref['id']} is not on this server; PUT it first")
        version, body = got
        want = ref.get("version")
        if want is not None and version < int(want):
            raise PermanentJobError("profile_stale",
                                    f"profile {ref['id']} is at version {version}, job asked for {want}; PUT it again")
        return body, version

    def _put_result(self, url: str, body: dict) -> None:
        data = gzip.compress(json.dumps(body, separators=(",", ":")).encode(), compresslevel=6)
        last: Exception | None = None
        for attempt in range(4):
            try:
                r = httpx.put(url, content=data, timeout=120.0,
                              headers={"Content-Type": "application/json", "Content-Encoding": "gzip"})
                if r.status_code < 300:
                    return
                if 400 <= r.status_code < 500 and r.status_code not in (408, 429):
                    raise PermanentJobError("result_upload_rejected",
                                            f"result PUT answered {r.status_code}: {r.text[:200]}")
                last = RuntimeError(f"result PUT answered {r.status_code}")
            except httpx.HTTPError as e:
                last = e
            time.sleep(2 ** attempt)
        raise RuntimeError(f"result upload failed: {last}")

    def _callback(self, req: dict, jid: str, status: str, error: dict | None = None) -> None:
        cb = req.get("callback")
        if not cb:
            return
        payload: dict[str, Any] = {"jobId": jid, "status": status}
        if error:
            payload["error"] = error
        body = json.dumps(payload, separators=(",", ":")).encode()

        def send() -> None:
            for attempt in range(self.s.callback_retries):
                ts = str(int(time.time()))
                try:
                    r = httpx.post(cb["url"], content=body, timeout=self.s.callback_timeout, headers={
                        "Content-Type": "application/json", TIMESTAMP_HEADER: ts,
                        SIGNATURE_HEADER: sign(cb["secret"], ts, body)})
                    if r.status_code < 300:
                        return
                    if 400 <= r.status_code < 500 and r.status_code not in (408, 429):
                        log.warning("callback for %s rejected: %s", jid, r.status_code)
                        return
                except httpx.HTTPError as e:
                    log.warning("callback for %s failed: %s", jid, e)
                time.sleep(min(60, 2 ** attempt * 2))
            log.warning("gave up on callback for %s (AutoLogger polls GET /v1/jobs as a fallback)", jid)

        threading.Thread(target=send, name=f"cb-{jid}", daemon=True).start()


def purge_profile_artifacts(data_dir: Path, profile_id: str) -> None:
    """Delete anything built from a profile (adapters, caches)."""
    safe = "".join(c for c in profile_id if c.isalnum() or c in "-_")
    shutil.rmtree(data_dir / "adapters" / safe, ignore_errors=True)
