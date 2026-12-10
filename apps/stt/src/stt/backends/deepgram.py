"""Deepgram fallback: send the audio to Deepgram nova-3 (the request AutoLogger makes today, see
apps/autologger/server/src/media/deepgram.ts) and map the response into a TranscriptRun.

Deepgram gives words with confidence and a diarized speaker index, but no speaker embeddings,
word alternatives or non-speech tags; those parts are omitted (silence, energy and cut points are
computed locally from the decoded audio, which needs no GPU).
"""

from __future__ import annotations

from typing import Any
from urllib.parse import urlencode

import httpx

from ..audio import Audio, PermanentJobError, energy_curve
from ..run_format import Run, SpeakerCluster, Word, cut_points, word_flags
from ..text import adapt, key_terms
from .base import JobContext
from .spans import silence_spans

LISTEN = "https://api.deepgram.com/v1/listen"
MAX_KEY_TERMS = 50
MAX_KEY_TERM_LENGTH = 50
MAX_KEY_TERMS_TOTAL_CHARS = 1000


def select_key_terms(terms: list[str]) -> list[str]:
    """Same rule as AutoLogger's selectKeyTerms: trimmed, de-duplicated, capped by count, per-term
    length and total length; earlier terms win."""
    out: list[str] = []
    budget = MAX_KEY_TERMS_TOTAL_CHARS
    for raw in terms:
        t = raw.strip()[:MAX_KEY_TERM_LENGTH]
        if not t or t in out:
            continue
        if len(t) > budget or len(out) >= MAX_KEY_TERMS:
            break
        out.append(t)
        budget -= len(t)
    return out


def deepgram_url(terms: list[str]) -> str:
    q: list[tuple[str, str]] = [("model", "nova-3"), ("smart_format", "true"), ("diarize_model", "latest"),
                                ("punctuate", "true"), ("utterances", "false"), ("filler_words", "true")]
    q += [("keyterm", t) for t in select_key_terms(terms)]
    return f"{LISTEN}?{urlencode(q)}"


def _model_version(resp: dict[str, Any]) -> str:
    meta = resp.get("metadata") or {}
    info = meta.get("model_info") or {}
    for uuid in meta.get("models") or []:
        if uuid in info:
            return str(info[uuid].get("version") or "unknown")
    return "unknown"


def map_deepgram(resp: dict[str, Any], *, profile_version: int | None = None,
                 duration_sec: float | None = None) -> Run:
    """Map a Deepgram pre-recorded response (channel 0, first alternative) to a Run.

    Speaker clusters are Deepgram's speaker indexes renumbered by first appearance, so cluster 0
    is whoever speaks first (as in the local backend)."""
    meta = resp.get("metadata") or {}
    chans = (resp.get("results") or {}).get("channels") or []
    alt = ((chans[0].get("alternatives") or [{}])[0]) if chans else {}
    dg_words = alt.get("words") or []
    remap: dict[int, int] = {}
    words: list[Word] = []
    for w in dg_words:
        text = w.get("punctuated_word") or w.get("word") or ""
        if not text:
            continue
        spk = -1
        if isinstance(w.get("speaker"), int):
            spk = remap.setdefault(w["speaker"], len(remap))
        words.append(Word(text=text, start=float(w["start"]), end=float(w["end"]),
                          conf=float(w.get("confidence", 1.0)), spk=spk, flags=word_flags(text)))
    words.sort(key=lambda w: w.start)
    dur = float(duration_sec if duration_sec is not None else meta.get("duration") or (words[-1].end if words else 0))
    speakers = None
    if remap:
        talk = [0.0] * len(remap)
        for w in words:
            if w.spk >= 0:
                talk[w.spk] += w.end - w.start
        speakers = [SpeakerCluster(cluster=i, talk_sec=talk[i]) for i in range(len(remap))]
    lang = alt.get("languages", [None])[0] if alt.get("languages") else None
    return Run(model="deepgram/nova-3", model_version=_model_version(resp), duration_sec=dur,
               profile_version=profile_version, language=lang or "en", words=words, speakers=speakers)


class DeepgramBackend:
    name = "deepgram"

    def __init__(self, api_key: str):
        self.api_key = api_key

    def available(self) -> bool:
        return bool(self.api_key)

    def estimate_sec(self, audio_sec: float) -> float:
        return 10 + audio_sec * 0.02

    def transcribe(self, audio: Audio, ctx: JobContext) -> Run:
        if not ctx.audio_path:
            raise PermanentJobError("internal", "Deepgram backend needs the audio file")
        ctx.report("transcribing (deepgram)", 0.2)
        terms = key_terms(ctx.profile, ctx.session_terms)
        mime = (ctx.mime_type or "application/octet-stream").split(";")[0].strip()
        with open(ctx.audio_path, "rb") as f:
            r = httpx.post(deepgram_url(terms), content=f,
                           headers={"Authorization": f"Token {self.api_key}", "Content-Type": mime},
                           timeout=httpx.Timeout(60.0, read=3600.0))
        if r.status_code >= 400:
            detail = r.text.strip()[:300]
            if 400 <= r.status_code < 500 and r.status_code not in (408, 429):
                raise PermanentJobError("deepgram_rejected", f"Deepgram rejected the request ({r.status_code}): {detail}")
            raise RuntimeError(f"Deepgram answered {r.status_code}: {detail}")
        ctx.check()
        run = map_deepgram(r.json(), profile_version=ctx.profile_version, duration_sec=audio.duration)
        run.words = adapt(run.words, ctx.profile, ctx.session_terms)
        run.spans = silence_spans(audio, run.words)
        run.cut_points = cut_points(run.words)
        run.energy = (1.0, energy_curve(audio))
        return run
