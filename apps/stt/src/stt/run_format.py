"""TranscriptRun v1: the document a job writes to `result.putUrl`.

The format is defined in AutoLogger's docs/developers/transcripts-v2.md ("Run format"). All times
are seconds from the start of the submitted audio. Word arrays are columnar. Optional parts are
omitted, never null.

This module is pure (no models, no I/O) so the format and the backend mappings can be unit tested.
"""

from __future__ import annotations

import base64
import math
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

import numpy as np

SCHEMA = "transcript-run/1"

# words.flags bitset
FLAG_FILLER = 1
FLAG_FALSE_START = 2
FLAG_PROFANITY = 4
FLAG_PUNCT_FINAL = 8  # the word ends a sentence (., ?, !)
FLAG_KEYTERM = 16  # the word is (part of) a profile vocabulary term or session term

# Spans the contract knows. Anything else is dropped by validate_run.
SPAN_KINDS = {
    "laughter", "applause", "music", "silence", "crosstalk", "noise", "clipping",
    "level_drop", "dead_air", "shot_change", "face", "on_screen_text", "language", "emotion",
}

# All outputs a job may ask for (anything else is ignored, per the contract).
ALL_OUTPUTS = (
    "words", "alternatives", "speakers", "spans", "cutPoints", "energy",
    "textEmbeddings", "audioEmbeddings",
)

_ROUND = 3  # millisecond precision for times
_CONF_ROUND = 3


def r3(x: float) -> float:
    return round(float(x), _ROUND)


def encode_f16(v: np.ndarray | Iterable[float]) -> str:
    """Base64 of a little-endian float16 vector (the contract's "<base64 f16>")."""
    a = np.asarray(v, dtype="<f2")
    return base64.b64encode(a.tobytes()).decode("ascii")


def decode_f16(s: str) -> np.ndarray:
    return np.frombuffer(base64.b64decode(s), dtype="<f2").astype(np.float32)


@dataclass
class Word:
    text: str
    start: float
    end: float
    conf: float = 1.0
    spk: int = -1  # -1: no speaker assigned (no diarization, or the word fell outside every turn)
    chan: int = 0
    flags: int = 0


@dataclass
class Span:
    kind: str
    start: float
    end: float
    conf: float | None = None
    spk: int | None = None
    value: str | None = None

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"kind": self.kind, "start": r3(self.start), "end": r3(self.end)}
        if self.conf is not None:
            d["conf"] = round(float(self.conf), _CONF_ROUND)
        if self.spk is not None:
            d["spk"] = int(self.spk)
        if self.value is not None:
            d["value"] = self.value
        return d


@dataclass
class SpeakerCluster:
    cluster: int
    talk_sec: float
    embedding: np.ndarray | None = None
    match: tuple[str, float] | None = None  # (speakerId, score)

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"cluster": self.cluster, "talkSec": round(float(self.talk_sec), 1)}
        if self.embedding is not None:
            d["embedding"] = encode_f16(self.embedding)
        if self.match is not None:
            d["match"] = {"speakerId": self.match[0], "score": round(float(self.match[1]), 3)}
        return d


@dataclass
class Run:
    model: str
    model_version: str
    duration_sec: float
    profile_version: int | None = None
    language: str = "en"
    words: list[Word] = field(default_factory=list)
    alternatives: list[tuple[int, list[tuple[str, float]]]] = field(default_factory=list)
    speakers: list[SpeakerCluster] | None = None
    spans: list[Span] | None = None
    cut_points: tuple[list[float], list[float]] | None = None
    energy: tuple[float, list[float]] | None = None
    embeddings: dict[str, Any] | None = None
    speaker_model: str | None = None

    def to_dict(self, outputs: Iterable[str] | None = None) -> dict[str, Any]:
        """Serialize, keeping only the requested outputs (all when None). Words are always written:
        every other output refers to them or to the audio clock."""
        want = set(ALL_OUTPUTS if outputs is None else outputs)
        d: dict[str, Any] = {
            "schema": SCHEMA,
            "model": self.model,
            "modelVersion": self.model_version,
        }
        if self.profile_version is not None:
            d["profileVersion"] = self.profile_version
        d["durationSec"] = r3(self.duration_sec)
        d["language"] = self.language
        ws = self.words
        d["words"] = {
            "text": [w.text for w in ws],
            "start": [r3(w.start) for w in ws],
            "end": [r3(w.end) for w in ws],
            "conf": [round(float(w.conf), _CONF_ROUND) for w in ws],
            "spk": [int(w.spk) for w in ws],
            # "lane" in AutoLogger's apps/autologger/contract (the design doc's draft called it "chan")
            "lane": [int(w.chan) for w in ws],
            "flags": [int(w.flags) for w in ws],
        }
        if "alternatives" in want and self.alternatives:
            d["alternatives"] = [
                {"i": i, "alts": [[t, round(float(p), _CONF_ROUND)] for t, p in alts]}
                for i, alts in self.alternatives
            ]
        if "speakers" in want and self.speakers is not None:
            d["speakers"] = [s.to_dict() for s in self.speakers]
            if self.speaker_model:
                d["speakerModel"] = self.speaker_model  # extension, see CONTRACT-NOTES.md
        if "spans" in want and self.spans is not None:
            d["spans"] = [s.to_dict() for s in sorted(self.spans, key=lambda s: (s.start, s.kind))]
        if "cutPoints" in want and self.cut_points is not None:
            at, gap = self.cut_points
            d["cutPoints"] = {"at": [r3(x) for x in at], "gapSec": [r3(x) for x in gap]}
        if "energy" in want and self.energy is not None:
            hop, values = self.energy
            d["energy"] = {"hopSec": hop, "values": [round(float(v), 3) for v in values]}
        if self.embeddings:
            emb = {k: v for k, v in self.embeddings.items()
                   if (k == "text" and "textEmbeddings" in want)
                   or (k == "audio" and "audioEmbeddings" in want)}
            if emb:
                d["embeddings"] = emb
        return d


# ---------------------------------------------------------------------------------------------
# Shared post-processing used by every backend


FILLERS = {"um", "uh", "uhm", "umm", "erm", "er", "hmm", "mm", "mhm", "ah", "eh", "uh-huh"}
PROFANITY = {
    "fuck", "fucking", "fucked", "fucker", "motherfucker", "shit", "shitty", "bullshit",
    "bitch", "asshole", "dick", "cunt", "bastard", "damn", "goddamn", "piss", "pissed",
}


def _bare(t: str) -> str:
    return t.strip(".,!?;:\"'()[]…").lower()


def word_flags(text: str, keyterm: bool = False) -> int:
    b = _bare(text)
    f = 0
    if b in FILLERS:
        f |= FLAG_FILLER
    if b in PROFANITY or "*" in text:
        f |= FLAG_PROFANITY
    if text.endswith((".", "?", "!", "…")):
        f |= FLAG_PUNCT_FINAL
    if text.endswith("-") and len(b) > 0:
        f |= FLAG_FALSE_START
    if keyterm:
        f |= FLAG_KEYTERM
    return f


def cut_points(words: list[Word], min_gap: float = 0.25) -> tuple[list[float], list[float]]:
    """Clean edit points: the middle of every pause between consecutive words of at least
    `min_gap` seconds (any speaker), with the pause length."""
    at: list[float] = []
    gap: list[float] = []
    for a, b in zip(words, words[1:]):
        g = b.start - a.end
        if g >= min_gap:
            at.append((a.end + b.start) / 2)
            gap.append(g)
    return at, gap


def mean_conf(words: list[Word]) -> float:
    return float(np.mean([w.conf for w in words])) if words else math.nan


def validate_run(d: dict[str, Any]) -> list[str]:
    """Problems with a serialized run (empty list when it is valid). Used by tests and as a
    last check before a result is uploaded."""
    errs: list[str] = []
    if d.get("schema") != SCHEMA:
        errs.append("schema")
    for k in ("model", "modelVersion", "durationSec", "language", "words"):
        if k not in d:
            errs.append(f"missing {k}")
    for k, v in d.items():
        if v is None:
            errs.append(f"{k} is null (omit instead)")
    w = d.get("words") or {}
    cols = ("text", "start", "end", "conf", "spk", "lane", "flags")
    n = len(w.get("text", []))
    for c in cols:
        if len(w.get(c, [])) != n:
            errs.append(f"words.{c} length {len(w.get(c, []))} != {n}")
    if not errs:
        dur = float(d["durationSec"])
        prev = -1.0
        for i in range(n):
            s, e = w["start"][i], w["end"][i]
            if not (0 <= s <= e <= dur + 0.05):
                errs.append(f"word {i} times {s}-{e} outside 0-{dur}")
                break
            if s < prev - 1e-6:
                errs.append(f"word {i} starts before word {i - 1}")
                break
            prev = s
            if not 0 <= w["conf"][i] <= 1:
                errs.append(f"word {i} conf {w['conf'][i]}")
                break
        nspk = len(d.get("speakers", []))
        if "speakers" in d and any(s >= nspk or s < -1 for s in w["spk"]):
            errs.append("words.spk refers to a missing speaker cluster")
    for a in d.get("alternatives", []):
        if not 0 <= a["i"] < n:
            errs.append(f"alternative index {a['i']}")
    for s in d.get("spans", []):
        if s["kind"] not in SPAN_KINDS:
            errs.append(f"span kind {s['kind']}")
        if s["end"] < s["start"]:
            errs.append(f"span {s['kind']} ends before it starts")
    return errs
