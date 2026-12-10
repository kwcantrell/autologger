"""Offline use: transcribe a local file to a TranscriptRun JSON (no server, no callbacks).

    python -m stt.cli FILE [--out run.json] [--backend local|deepgram] [--profile profile.json]
                      [--terms "Dr. Ng,Tom Segura"] [--outputs words,speakers,spans,...]
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time

from .audio import decode
from .backends.base import JobContext
from .config import settings
from .registry import get_backend
from .run_format import ALL_OUTPUTS, validate_run


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="stt.cli")
    ap.add_argument("file")
    ap.add_argument("--out", default="-")
    ap.add_argument("--backend", default=None)
    ap.add_argument("--profile", default=None, help="profile JSON (the PUT /v1/profiles body)")
    ap.add_argument("--terms", default="", help="comma-separated session terms")
    ap.add_argument("--outputs", default=",".join(ALL_OUTPUTS))
    ap.add_argument("--quality", default="fast", choices=["fast", "accurate"])
    ap.add_argument("--style", default=None, choices=["verbatim", "clean"])
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    profile = json.load(open(a.profile)) if a.profile else None
    backend = get_backend(a.backend or settings.backend)
    t0 = time.time()
    audio = decode(a.file)
    t_dec = time.time() - t0
    ctx = JobContext(outputs=set(a.outputs.split(",")), profile=profile,
                     session_terms=[t for t in a.terms.split(",") if t.strip()], audio_path=a.file,
                     report=lambda st, p: logging.info("%s %.0f%%", st, p * 100),
                     quality=a.quality, style=a.style)
    if hasattr(backend, "preload") and a.quality == "fast":
        tl = time.time()
        backend.preload()
        logging.info("models loaded in %.1fs", time.time() - tl)
    t1 = time.time()
    run = backend.transcribe(audio, ctx)
    el = time.time() - t1
    d = run.to_dict(ctx.outputs)
    errs = validate_run(d)
    if errs:
        logging.error("run is invalid: %s", errs)
    stats = {"audioSec": round(audio.duration, 1), "decodeSec": round(t_dec, 2), "processSec": round(el, 2),
             "rtf": round(el / max(audio.duration, 1e-9), 4), "words": len(run.words),
             "speakers": len(run.speakers or []), "timings": {k: round(v, 2) for k, v in ctx.timings.items()}}
    logging.info("stats %s", json.dumps(stats))
    text = json.dumps(d, separators=(",", ":"))
    if a.out == "-":
        sys.stdout.write(text + "\n")
    else:
        with open(a.out, "w") as f:
            f.write(text)
        with open(a.out + ".stats.json", "w") as f:
            json.dump(stats, f)
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(main())
