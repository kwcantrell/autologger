"""The local GPU backend: NeMo Parakeet ASR → profile text adaptation → TitaNet clustering
diarization + voiceprint matching → spans (silence, dead air, laughter/applause/music) → cut
points and energy."""

from __future__ import annotations

import logging
import time

from .. import __version__
from ..audio import Audio, energy_curve
from ..config import Settings
from ..run_format import Run, cut_points
from ..text import adapt, key_terms
from .asr_nemo import NemoAsr, to_words
from .base import JobContext
from .diarize import Diarizer, match_speakers
from .spans import silence_spans
from .tagger import Tagger

log = logging.getLogger(__name__)

MAX_BOOST_PHRASES = 500


class LocalBackend:
    name = "local"

    def __init__(self, s: Settings):
        self.settings = s
        self.asr = NemoAsr(s.asr_model, s.device)
        self.diar = Diarizer(s.speaker_model, s.device)
        self.tagger = Tagger(s.tagger_model, s.device) if s.enable_tagger else None
        self.accurate = None  # NemotronAsr, created on the first accurate job
        self._ok: bool | None = None

    @property
    def model_version(self) -> str:
        parts = [self.asr.version, self.diar.version]
        if self.tagger:
            parts.append(self.tagger.model_name.split("/")[-1])
        return f"{__version__}+" + "+".join(parts)

    @property
    def speaker_model(self) -> str:
        return self.settings.speaker_model

    def available(self) -> bool:
        if self._ok is None:
            try:
                import torch

                self._ok = (not self.settings.device.startswith("cuda")) or torch.cuda.is_available()
                import nemo.collections.asr  # noqa: F401
            except Exception:  # pragma: no cover - depends on the install
                log.exception("local backend unavailable")
                self._ok = False
        return self._ok

    def preload(self) -> None:
        self.asr.load()
        self.diar.load()
        if self.tagger:
            self.tagger.load()

    def estimate_sec(self, audio_sec: float) -> float:
        return 20 + audio_sec * 0.03

    def transcribe(self, audio: Audio, ctx: JobContext) -> Run:
        timings: dict[str, float] = {}
        t = time.time()
        phrases = key_terms(ctx.profile, ctx.session_terms)[:MAX_BOOST_PHRASES]
        ctx.report("transcribing", 0.05)
        prog = lambda f: ctx.report("transcribing", 0.05 + 0.55 * f)  # noqa: E731
        accurate = ctx.quality == "accurate"
        if accurate:
            from .asr_nemotron import NemotronAsr

            if self.accurate is None:
                self.accurate = NemotronAsr(self.settings.accurate_model, self.settings.device)
            if not self.accurate.loaded:
                ctx.report("loading model", 0.05)
            try:
                aw = self.accurate.transcribe(audio, phrases, style=ctx.style or "verbatim", progress=prog,
                                              check=ctx.check)
            finally:
                if not self.settings.accurate_keep_loaded:
                    self.accurate.unload()
            words = adapt(to_words(aw, calibrated=False), ctx.profile, ctx.session_terms)
        else:
            aw = self.asr.transcribe(audio, phrases, progress=prog, check=ctx.check,
                                     strong=[t.strip() for t in ctx.session_terms or []])
            words = adapt(to_words(aw), ctx.profile, ctx.session_terms)
        timings["asr"] = time.time() - t
        ctx.check()

        version = self.model_version
        if accurate:
            version = version.replace(self.asr.version, self.accurate.version)
        run = Run(model="stt-v1", model_version=version, duration_sec=audio.duration,
                  profile_version=ctx.profile_version, words=words)

        if "alternatives" in ctx.outputs and words and not accurate:
            t = time.time()
            ctx.report("alternatives", 0.6)
            run.alternatives = self.asr.alternatives(audio, words, check=ctx.check)
            timings["alternatives"] = time.time() - t
        ctx.check()

        if "speakers" in ctx.outputs and words:
            t = time.time()
            ctx.report("diarizing", 0.65)
            d = self.diar.diarize(audio, words, check=ctx.check)
            for w, lab in zip(words, d.labels):
                w.spk = lab
            match_speakers(d.clusters, ctx.profile, self.settings.match_suggest, self.speaker_model)
            run.speakers = d.clusters
            run.speaker_model = self.speaker_model
            timings["diarize"] = time.time() - t
        ctx.check()

        if "spans" in ctx.outputs:
            t = time.time()
            ctx.report("tagging", 0.85)
            spans = silence_spans(audio, words)
            if self.tagger:
                spans += self.tagger.spans(audio, words, check=ctx.check)
            run.spans = spans
            timings["spans"] = time.time() - t

        if "cutPoints" in ctx.outputs:
            run.cut_points = cut_points(words)
        if "energy" in ctx.outputs:
            run.energy = (1.0, energy_curve(audio))
        # TODO(phase 5): embeddings (text windows; CLAP audio windows) and a calibrated
        # loudness/arousal energy curve. TODO(phase 4): chunk mode with chunkState.
        log.info("local backend timings %s for %.1fs audio", {k: round(v, 2) for k, v in timings.items()},
                 audio.duration)
        ctx.timings.update(timings)
        return run
