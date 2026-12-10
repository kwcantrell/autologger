"""Audio input: download from a presigned URL, decode anything ffmpeg reads (PyAV bundles ffmpeg)
to 16 kHz mono float32, and cheap signal analysis (energy curve, silence)."""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import av
import httpx
import numpy as np

SR = 16000


@dataclass
class Audio:
    samples: np.ndarray  # float32 mono, SR Hz
    sr: int = SR

    @property
    def duration(self) -> float:
        return len(self.samples) / self.sr


def download(url: str, dest: Path, max_bytes: int, cancelled: Callable[[], bool] = lambda: False) -> int:
    """Stream a presigned GET URL to `dest`. Returns the byte count."""
    n = 0
    with httpx.stream("GET", url, timeout=httpx.Timeout(60.0, read=300.0), follow_redirects=True) as r:
        if r.status_code >= 400:
            raise PermanentJobError("audio_fetch_failed", f"audio URL answered {r.status_code}")
        with open(dest, "wb") as f:
            for chunk in r.iter_bytes(1 << 20):
                n += len(chunk)
                if n > max_bytes:
                    raise PermanentJobError("audio_too_large", f"audio is over {max_bytes} bytes")
                if cancelled():
                    raise JobCancelled()
                f.write(chunk)
    return n


def decode(path: str | Path, sr: int = SR) -> Audio:
    """Decode the first audio stream to mono float32 at `sr`.

    Time zero is the first decoded sample, so times match what a player shows for files that
    start at 0. (A stream whose first packet has a positive timestamp is padded with silence up to
    it, so the clock still matches the container.)"""
    try:
        container = av.open(str(path))
    except av.error.FFmpegError as e:  # type: ignore[attr-defined]
        raise PermanentJobError("audio_unreadable", f"cannot open audio: {e}") from e
    with container:
        streams = container.streams.audio
        if not streams:
            raise PermanentJobError("audio_unreadable", "no audio stream")
        stream = streams[0]
        resampler = av.AudioResampler(format="flt", layout="mono", rate=sr)
        parts: list[np.ndarray] = []
        lead = 0
        first = True
        try:
            for frame in container.decode(stream):
                if first:
                    first = False
                    if frame.pts is not None and frame.time_base is not None and stream.start_time is not None:
                        t0 = float(frame.pts * frame.time_base)
                        if 0 < t0 < 10:  # positive start offset (e.g. encoder delay padding)
                            lead = int(round(t0 * sr))
                for out in resampler.resample(frame):
                    parts.append(out.to_ndarray().reshape(-1))
            for out in resampler.resample(None):
                parts.append(out.to_ndarray().reshape(-1))
        except av.error.FFmpegError as e:  # type: ignore[attr-defined]
            if not parts:
                raise PermanentJobError("audio_unreadable", f"cannot decode audio: {e}") from e
            # A truncated tail (common for recorder chunks) keeps what decoded.
    x = np.concatenate(parts).astype(np.float32) if parts else np.zeros(0, np.float32)
    if lead:
        x = np.concatenate([np.zeros(lead, np.float32), x])
    return Audio(x, sr)


def frame_db(audio: Audio, hop: float = 0.05) -> np.ndarray:
    """RMS level in dBFS per `hop` seconds."""
    h = max(1, int(audio.sr * hop))
    n = len(audio.samples) // h
    if n == 0:
        return np.zeros(0, np.float32)
    x = audio.samples[: n * h].reshape(n, h)
    rms = np.sqrt(np.mean(x.astype(np.float64) ** 2, axis=1) + 1e-12)
    return (20 * np.log10(rms)).astype(np.float32)


def energy_curve(audio: Audio, hop: float = 1.0) -> list[float]:
    """Loudness per second, 0..1 (dBFS mapped linearly from -60..0). A cheap stand-in for the
    contract's loudness/arousal curve."""
    db = frame_db(audio, hop)
    return [float(min(1.0, max(0.0, (d + 60) / 60))) for d in db]


def quiet_regions(audio: Audio, min_sec: float = 1.0, hop: float = 0.05) -> list[tuple[float, float, float]]:
    """Stretches at least `min_sec` long whose level stays well below the file's speech level.
    Returns (start, end, mean dBFS). The threshold adapts to the recording: 30 dB under the 90th
    percentile frame level, but never above -40 dBFS."""
    db = frame_db(audio, hop)
    if len(db) == 0:
        return []
    ref = float(np.percentile(db, 90))
    thr = min(-40.0, ref - 30.0)
    quiet = db < thr
    out: list[tuple[float, float, float]] = []
    i = 0
    n = len(db)
    while i < n:
        if not quiet[i]:
            i += 1
            continue
        j = i
        while j < n and quiet[j]:
            j += 1
        if (j - i) * hop >= min_sec:
            out.append((i * hop, j * hop, float(np.mean(db[i:j]))))
        i = j
    return out


def split_points(audio: Audio, target_sec: float, search_sec: float = 20.0) -> list[float]:
    """Where to cut long audio into ~target_sec pieces for the ASR model: the quietest 0.2 s
    inside ±search_sec of each nominal boundary, so a cut rarely lands inside a word."""
    dur = audio.duration
    if dur <= target_sec * 1.2:
        return []
    db = frame_db(audio, 0.1)
    cuts: list[float] = []
    t = target_sec
    while t < dur - target_sec * 0.3:
        lo = max(0, int((t - search_sec) / 0.1))
        hi = min(len(db), int((t + search_sec) / 0.1))
        if hi - lo < 3:
            break
        k = lo + int(np.argmin(np.convolve(db[lo:hi], np.ones(3) / 3, mode="same")))
        cut = k * 0.1 + 0.05
        cuts.append(cut)
        t = cut + target_sec
    return cuts


def rtf(elapsed: float, audio_sec: float) -> float:
    return elapsed / audio_sec if audio_sec > 0 else math.nan


class PermanentJobError(Exception):
    """A failure retrying won't fix (unreadable audio, bad URL, …)."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class JobCancelled(Exception):
    pass
