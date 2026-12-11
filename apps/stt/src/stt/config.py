"""Settings, all from the environment."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _bool(name: str, default: bool) -> bool:
    v = os.environ.get(name)
    return default if v is None else v.strip().lower() in ("1", "true", "yes", "on")


ACCURATE_HF_ID = "nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B"
ACCURATE_LOCAL_DIR = "nemotron-3.5-transcribe"


@dataclass
class Settings:
    # Bearer token AutoLogger sends. Empty disables auth (development only; logged loudly).
    token: str = field(default_factory=lambda: os.environ.get("STT_TOKEN", ""))
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("STT_DATA_DIR", "./data")))
    host: str = field(default_factory=lambda: os.environ.get("STT_HOST", "0.0.0.0"))
    port: int = field(default_factory=lambda: int(os.environ.get("STT_PORT", "8090")))
    # local | deepgram | auto (auto: local when the GPU models load, else Deepgram when keyed)
    backend: str = field(default_factory=lambda: os.environ.get("STT_BACKEND", "auto"))
    deepgram_api_key: str = field(default_factory=lambda: os.environ.get("DEEPGRAM_API_KEY", ""))
    device: str = field(default_factory=lambda: os.environ.get("STT_DEVICE", "cuda"))
    asr_model: str = field(default_factory=lambda: os.environ.get("STT_ASR_MODEL", "nvidia/parakeet-tdt-0.6b-v2"))
    # quality "accurate": a speech LLM, loaded on demand (~60 GB in bf16) and unloaded after the job
    # unless STT_ACCURATE_KEEP_LOADED=1, since the GPU memory is shared with other services.
    # Unset: the local copy scripts/fetch_model.py writes (<data_dir>/models/nemotron-3.5-transcribe)
    # when it is there, else the Hugging Face id (a 67 GB download).
    accurate_model: str = field(default_factory=lambda: os.environ.get("STT_ACCURATE_MODEL", ""))
    accurate_keep_loaded: bool = field(default_factory=lambda: _bool("STT_ACCURATE_KEEP_LOADED", False))
    speaker_model: str = field(default_factory=lambda: os.environ.get(
        "STT_SPEAKER_MODEL", "nvidia/speakerverification_en_titanet_large"))
    tagger_model: str = field(default_factory=lambda: os.environ.get(
        "STT_TAGGER_MODEL", "MIT/ast-finetuned-audioset-10-10-0.4593"))
    enable_tagger: bool = field(default_factory=lambda: _bool("STT_ENABLE_TAGGER", True))
    # Load models at startup instead of on the first job.
    preload: bool = field(default_factory=lambda: _bool("STT_PRELOAD", False))
    # Voiceprint match thresholds (cosine, 0..1). `match` is emitted at or above `suggest`;
    # AutoLogger auto-applies at or above `auto`. Tuned on the YMH import base (#549, docs/models.md
    # "Voiceprint match thresholds"): no other person's voice scored over 0.44.
    match_auto: float = field(default_factory=lambda: float(os.environ.get("STT_MATCH_AUTO", "0.65")))
    match_suggest: float = field(default_factory=lambda: float(os.environ.get("STT_MATCH_SUGGEST", "0.45")))
    max_audio_bytes: int = field(default_factory=lambda: int(os.environ.get("STT_MAX_AUDIO_BYTES", str(4 << 30))))
    callback_timeout: float = 15.0
    callback_retries: int = 5

    def __post_init__(self) -> None:
        if not self.accurate_model:
            local = self.data_dir / "models" / ACCURATE_LOCAL_DIR
            self.accurate_model = str(local) if (local / "config.json").is_file() else ACCURATE_HF_ID

    @property
    def db_path(self) -> Path:
        return self.data_dir / "stt.sqlite3"

    @property
    def work_dir(self) -> Path:
        return self.data_dir / "work"


settings = Settings()
