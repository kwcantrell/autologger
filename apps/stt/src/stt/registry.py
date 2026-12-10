"""Backend selection. `auto`: the local GPU backend when it can run, else Deepgram when
DEEPGRAM_API_KEY is set."""

from __future__ import annotations

import functools

from .backends.base import Backend
from .config import settings


@functools.cache
def _local():
    from .backends.local import LocalBackend

    return LocalBackend(settings)


@functools.cache
def _deepgram():
    from .backends.deepgram import DeepgramBackend

    return DeepgramBackend(settings.deepgram_api_key)


class NoBackend(Exception):
    pass


def get_backend(name: str | None = None) -> Backend:
    name = name or settings.backend
    if name == "local":
        return _local()
    if name == "deepgram":
        if not settings.deepgram_api_key:
            raise NoBackend("Deepgram backend requested but DEEPGRAM_API_KEY is not set")
        return _deepgram()
    if _local().available():
        return _local()
    if settings.deepgram_api_key:
        return _deepgram()
    raise NoBackend("no backend available: the GPU models cannot load and DEEPGRAM_API_KEY is not set")


def available_backends() -> list[str]:
    out = []
    if _local().available():
        out.append("local")
    if settings.deepgram_api_key:
        out.append("deepgram")
    return out
