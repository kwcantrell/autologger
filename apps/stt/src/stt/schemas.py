"""Request and response bodies of the HTTP API (see AutoLogger docs/developers/transcripts-v2.md,
"`~/stt` API")."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class VocabularyTerm(BaseModel):
    term: str = Field(min_length=1, max_length=200)
    soundsLike: list[str] = Field(default_factory=list, max_length=20)
    weight: float = 1.0


class Voiceprint(BaseModel):
    v: str  # base64 little-endian f16, L2-normalized
    model: str | None = None  # speaker embedding model it came from


class ProfileSpeaker(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    # base64 f16 strings (model from `model` below) or {v, model} objects
    embeddings: list[str | Voiceprint] = Field(default_factory=list, max_length=50)
    model: str | None = None  # speaker embedding model of the plain-string prints


class Correction(BaseModel):
    heard: str = Field(min_length=1, max_length=200)
    meant: str = Field(max_length=200)
    context: str | None = None


class Rule(BaseModel):
    find: str = Field(min_length=1, max_length=200)
    replace: str = Field(max_length=200)
    regex: bool | None = None
    wholeWord: bool | None = None
    caseSensitive: bool | None = None
    preserveCase: bool | None = None


class ProfileIn(BaseModel):
    vocabulary: list[VocabularyTerm] = Field(default_factory=list, max_length=5000)
    speakers: list[ProfileSpeaker] = Field(default_factory=list, max_length=1000)
    corrections: list[Correction] = Field(default_factory=list, max_length=5000)
    rules: list[Rule] = Field(default_factory=list, max_length=500)


class AudioChannel(BaseModel):
    index: int
    speakerId: str | None = None


class AudioIn(BaseModel):
    url: str
    mimeType: str | None = None
    channels: list[AudioChannel] | None = None


class VideoIn(BaseModel):
    url: str


class ProfileRef(BaseModel):
    id: str
    version: int | None = None


class ChunkIn(BaseModel):
    index: int
    offsetSec: float = 0.0
    prevState: str | None = None


class ResultIn(BaseModel):
    putUrl: str


class CallbackIn(BaseModel):
    url: str
    secret: str


class JobIn(BaseModel):
    mode: Literal["final", "chunk"] = "final"
    audio: AudioIn
    video: VideoIn | None = None
    profile: ProfileRef | None = None
    sessionTerms: list[str] = Field(default_factory=list, max_length=200)
    chunk: ChunkIn | None = None
    outputs: list[str] = Field(default_factory=lambda: ["words", "speakers", "spans"])
    result: ResultIn
    callback: CallbackIn | None = None
    # Extensions (see CONTRACT-NOTES.md): pick a backend, and make retried POSTs idempotent.
    engine: Literal["auto", "local", "deepgram"] | None = None
    # Proposed extensions (CONTRACT-NOTES.md 16): model tier and wording style.
    quality: Literal["fast", "accurate"] = "fast"
    style: Literal["verbatim", "clean"] | None = None
    idempotencyKey: str | None = Field(default=None, max_length=200)


class EmbedIn(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=256)
    space: Literal["text", "audio"] = "text"
