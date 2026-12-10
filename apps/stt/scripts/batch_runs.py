"""Run the local backend on many episodes in one process (models load once), for experiments.

    python scripts/batch_runs.py --tag vocab --profile profile_all.json [--outputs words] [--no-snap] [names...]

Writes data/runs/<tag>_<name>.json and .stats.json like stt.cli, using each episode's
meta.json key terms as session terms. Score with: scripts/run_eval.py --tag <tag> --skip-run.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from stt import text as text_mod  # noqa: E402
from stt.audio import decode  # noqa: E402
from stt.backends.base import JobContext  # noqa: E402
from stt.registry import get_backend  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("names", nargs="*")
    ap.add_argument("--tag", required=True)
    ap.add_argument("--profile", default="")
    ap.add_argument("--outputs", default="words")
    ap.add_argument("--no-snap", action="store_true")
    ap.add_argument("--quality", default="fast")
    ap.add_argument("--style", default=None)
    a = ap.parse_args()
    logging.basicConfig(level=logging.WARNING)
    text_mod.SNAP_NAMES = not a.no_snap
    ev = ROOT / "data/eval"
    names = a.names or sorted(p.name for p in ev.iterdir() if (p / "meta.json").exists())
    backend = get_backend("local")
    if a.quality == "fast":
        backend.preload()
    for n in names:
        d = ev / n
        meta = json.loads((d / "meta.json").read_text())
        profile = json.loads((d / a.profile).read_text()) if a.profile and (d / a.profile).exists() else None
        t0 = time.time()
        audio = decode(next(d.glob("audio.*")))
        ctx = JobContext(outputs=set(a.outputs.split(",")), profile=profile, session_terms=meta.get("keyTerms", []),
                         quality=a.quality, style=a.style)
        t1 = time.time()
        run = backend.transcribe(audio, ctx)
        el = time.time() - t1
        out = ROOT / f"data/runs/{a.tag}_{n}.json"
        out.write_text(json.dumps(run.to_dict(ctx.outputs), separators=(",", ":")))
        stats = {"audioSec": round(audio.duration, 1), "decodeSec": round(t1 - t0, 1), "processSec": round(el, 1),
                 "rtf": round(el / audio.duration, 4), "words": len(run.words), "speakers": len(run.speakers or []),
                 "timings": {k: round(v, 2) for k, v in ctx.timings.items()}}
        Path(str(out) + ".stats.json").write_text(json.dumps(stats))
        print(n, json.dumps(stats), flush=True)


if __name__ == "__main__":
    main()
