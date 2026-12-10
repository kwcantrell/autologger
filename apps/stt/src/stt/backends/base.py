"""The backend interface: something that turns decoded audio plus a job context into a Run.

Backends are swappable (local GPU models, Deepgram, a future fine-tuned model). The job runner
owns download, decoding, profile lookup, upload and callbacks; a backend only transcribes.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Protocol

from ..audio import Audio, JobCancelled
from ..run_format import Run


@dataclass
class JobContext:
    outputs: set[str]
    profile: dict | None = None
    profile_version: int | None = None
    session_terms: list[str] = field(default_factory=list)
    audio_path: str | None = None  # the downloaded file, for backends that upload it as is
    mime_type: str | None = None
    report: Callable[[str, float], None] = lambda stage, progress: None
    cancelled: Callable[[], bool] = lambda: False
    quality: str = "fast"  # "fast" | "accurate"
    style: str | None = None  # "verbatim" | "clean"; None = the engine's default
    timings: dict[str, float] = field(default_factory=dict)  # stage → seconds, filled by the backend

    def check(self) -> None:
        if self.cancelled():
            raise JobCancelled()


class Backend(Protocol):
    name: str

    def available(self) -> bool:
        """Whether the backend can run here (models load, key configured, …)."""
        ...

    def transcribe(self, audio: Audio, ctx: JobContext) -> Run:
        ...

    def estimate_sec(self, audio_sec: float) -> float:
        """Rough processing time, for etaSec."""
        ...
