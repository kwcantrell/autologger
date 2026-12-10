"""Check the Deepgram adapter against the live API: transcribe a file with the same request the
backend makes, keep the raw response (data/deepgram_raw/, gitignored), map it to a
TranscriptRun, validate it, and compare it with AutoLogger's stored Deepgram transcript of the
same episode (data/eval/<name>/deepgram.json).

    DEEPGRAM_API_KEY=… python scripts/deepgram_check.py data/eval/tomtalks18 [--terms "A,B"]

`--env-file PATH` reads DEEPGRAM_API_KEY from AutoLogger's .env at runtime (never stored).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "tests"))

from stt.audio import decode  # noqa: E402
from stt.backends.deepgram import deepgram_url, map_deepgram  # noqa: E402
from stt.run_format import validate_run  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("episode_dir")
    ap.add_argument("--terms", default=None, help="default: meta.json keyTerms")
    ap.add_argument("--env-file", default="")
    ap.add_argument("--reuse", action="store_true", help="map a saved raw response instead of calling")
    a = ap.parse_args()
    if a.env_file and "DEEPGRAM_API_KEY" not in os.environ:
        for line in Path(a.env_file).read_text().splitlines():
            if line.startswith("DEEPGRAM_API_KEY="):
                os.environ["DEEPGRAM_API_KEY"] = line.split("=", 1)[1].strip().strip('"').strip("'")
    d = Path(a.episode_dir)
    name = d.name
    audio_path = next(d.glob("audio.*"))
    meta = json.loads((d / "meta.json").read_text()) if (d / "meta.json").exists() else {}
    terms = a.terms.split(",") if a.terms is not None else meta.get("keyTerms", [])
    raw_dir = ROOT / "data" / "deepgram_raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    raw_path = raw_dir / f"{name}.json"
    if not a.reuse:
        key = os.environ["DEEPGRAM_API_KEY"]
        t = time.time()
        with open(audio_path, "rb") as f:
            r = httpx.post(deepgram_url(terms), content=f, timeout=httpx.Timeout(60, read=3600),
                           headers={"Authorization": f"Token {key}", "Content-Type": "audio/mp4"})
        r.raise_for_status()
        raw_path.write_text(r.text)
        print(f"deepgram answered in {time.time() - t:.1f}s")
    resp = json.loads(raw_path.read_text())
    audio = decode(audio_path)
    run = map_deepgram(resp, duration_sec=audio.duration)
    body = run.to_dict()
    errs = validate_run(body)
    from conftest import assert_schema_valid

    assert_schema_valid(body)
    w = body["words"]
    # Compare with AutoLogger's stored mapping (same model, its own request options).
    stored = json.loads((d / "deepgram.json").read_text())
    sw = [x for s in stored["segments"] for x in s.get("words") or []]
    import difflib

    sm = difflib.SequenceMatcher(a=[t.lower() for t in w["text"]], b=[x["w"].lower() for x in sw], autojunk=False)
    pairs = [(i + k, j + k) for i, j, size in sm.get_matching_blocks() for k in range(size)]
    same_text = len(pairs) / max(len(sw), 1)
    dt = sorted(abs(w["start"][i] - sw[j]["s"]) for i, j in pairs)
    # speaker agreement on matched words (best mapping of their cluster ids to the stored labels)
    from collections import Counter

    seg_of = {}
    k = 0
    for s in stored["segments"]:
        for _ in s.get("words") or []:
            seg_of[k] = s["speaker"]
            k += 1
    cm = Counter((w["spk"][i], seg_of[j]) for i, j in pairs)
    best = {}
    for (h, r), _c in cm.most_common():
        if h not in best and r not in best.values():
            best[h] = r
    spk_agree = sum(c for (h, r), c in cm.items() if best.get(h) == r) / max(len(pairs), 1)
    print(json.dumps({
        "valid": not errs, "errors": errs[:5], "durationSec": body["durationSec"],
        "metadataDuration": (resp.get("metadata") or {}).get("duration"),
        "words": len(w["text"]), "storedWords": len(sw), "matchedWordsFrac": round(same_text, 3),
        "medianStartDiff": round(dt[len(dt) // 2], 3) if dt else None,
        "p95StartDiff": round(dt[int(len(dt) * 0.95)], 3) if dt else None, "speakerAgreement": round(spk_agree, 3), "speakers": len(body.get("speakers", [])),
        "meanConf": round(sum(w["conf"]) / max(len(w["conf"]), 1), 3),
        "unassigned": sum(1 for s in w["spk"] if s < 0),
        "flags": {b: sum(1 for f in w["flags"] if f & b) for b in (1, 2, 4, 8, 16)},
        "model": body["model"], "modelVersion": body["modelVersion"],
    }, indent=1))


if __name__ == "__main__":
    main()
