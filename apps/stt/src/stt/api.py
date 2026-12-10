"""HTTP API (FastAPI). See AutoLogger docs/developers/transcripts-v2.md, "`~/stt` API"."""

from __future__ import annotations

import hmac
import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request, Response
from fastapi.responses import JSONResponse

from . import __version__
from .config import Settings
from .config import settings as default_settings
from .jobs import Worker, job_view, purge_profile_artifacts
from .registry import available_backends
from .schemas import EmbedIn, JobIn, ProfileIn
from .store import Store

log = logging.getLogger(__name__)


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


def create_app(s: Settings | None = None, start_worker: bool = True) -> FastAPI:
    s = s or default_settings
    store = Store(s.db_path)
    worker = Worker(s, store)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if not s.token:
            log.warning("STT_TOKEN is not set: the API accepts unauthenticated requests")
        if s.preload:
            from .registry import get_backend

            b = get_backend()
            if hasattr(b, "preload"):
                b.preload()
        if start_worker:
            worker.start()
        yield
        worker.stop()

    app = FastAPI(title="stt", version=__version__, lifespan=lifespan)
    app.state.store = store
    app.state.worker = worker

    @app.exception_handler(ApiError)
    async def _api_error(_req: Request, e: ApiError):
        return JSONResponse(status_code=e.status, content={"error": {"code": e.code, "message": e.message}})

    def auth(request: Request) -> None:
        if not s.token:
            return
        h = request.headers.get("authorization", "")
        if not h.lower().startswith("bearer ") or not hmac.compare_digest(h[7:].strip(), s.token):
            raise ApiError(401, "unauthorized", "missing or wrong bearer token")

    deps = [Depends(auth)]

    @app.get("/healthz")
    def healthz():
        return {"ok": True, "version": __version__, "backends": available_backends(),
                "speakerModel": s.speaker_model,
                "matchThresholds": {"auto": s.match_auto, "suggest": s.match_suggest}}

    # ---------------------------------------------------------------- profiles

    @app.put("/v1/profiles/{profile_id}", dependencies=deps)
    def put_profile(profile_id: str, body: ProfileIn):
        return {"version": store.put_profile(profile_id, body.model_dump(exclude_none=True))}

    @app.get("/v1/profiles/{profile_id}", dependencies=deps)
    def get_profile(profile_id: str):
        got = store.get_profile(profile_id)
        if not got:
            raise ApiError(404, "not_found", "no such profile")
        version, body = got
        return {"version": version, "adapterStatus": "none",
                "counts": {k: len(body.get(k) or []) for k in ("vocabulary", "speakers", "corrections", "rules")}}

    @app.delete("/v1/profiles/{profile_id}", dependencies=deps, status_code=204)
    def delete_profile(profile_id: str):
        store.delete_profile(profile_id)
        purge_profile_artifacts(s.data_dir, profile_id)
        return Response(status_code=204)

    # -------------------------------------------------------------------- jobs

    @app.post("/v1/jobs", dependencies=deps, status_code=202)
    def create_job(body: JobIn):
        if body.mode != "final":
            raise ApiError(422, "unsupported_mode", "only mode 'final' is implemented so far")
        if body.engine == "deepgram" and not s.deepgram_api_key:
            raise ApiError(422, "engine_unavailable", "DEEPGRAM_API_KEY is not set on this server")
        jid, _created = store.create_job(body.model_dump(exclude_none=True), body.idempotencyKey)
        worker.notify()
        job = store.get_job(jid)
        return {"jobId": jid, "etaSec": round(job["etaSec"] if job and job["etaSec"] else worker.eta_for_new(jid), 1)}

    @app.get("/v1/jobs/{job_id}", dependencies=deps)
    def get_job(job_id: str):
        job = store.get_job(job_id)
        if not job:
            raise ApiError(404, "not_found", "no such job")
        return job_view(job)

    @app.post("/v1/jobs/{job_id}/cancel", dependencies=deps)
    def cancel_job(job_id: str):
        st = store.request_cancel(job_id)
        if st is None:
            raise ApiError(404, "not_found", "no such job")
        return job_view(store.get_job(job_id))

    # --------------------------------------------------------------- embedding

    @app.post("/v1/embed", dependencies=deps)
    def embed(body: EmbedIn):
        # TODO(phase 5): text space (a sentence embedding model shared with the run's text windows)
        # and audio space (CLAP text tower, matching the run's audio windows).
        raise ApiError(501, "embedding_space_unavailable",
                       f"no {body.space} embedding model is configured on this server yet")

    return app

