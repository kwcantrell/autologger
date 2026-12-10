"""Re-run only diarization on the words of existing runs (models load once), for speaker
experiments: ASR is the slow, unchanged part.

    python scripts/diar_runs.py [names...] --tag d1 --from-tag base [--from-runs DIR] [--set KEY=VAL ...]

Writes data/runs/<tag>_<name>.json (words with the new `spk`, plus speakers) and prints, per
episode, diarization agreement with the agent-corrected reference and the diarization real-time
factor. `--set` overrides Diarizer options (see `DiarOptions` in stt/backends/diarize.py).
Score the listen-check gold with scripts/score_listen_check.py --tag <tag>.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT / "scripts"))

from evaluate import diarization, run_words  # noqa: E402
from score_listen_check import _data  # noqa: E402

from stt.audio import decode  # noqa: E402
from stt.backends.diarize import Diarizer, DiarOptions  # noqa: E402
from stt.config import Settings  # noqa: E402
from stt.run_format import Word  # noqa: E402


def parse_set(items: list[str]) -> dict:
    out = {}
    for it in items:
        k, v = it.split("=", 1)
        out[k] = json.loads(v) if v[:1] in "0123456789-[{tf\"" else v
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("names", nargs="*")
    ap.add_argument("--tag", required=True)
    ap.add_argument("--from-tag", default="base")
    ap.add_argument("--from-runs", default=str(_data("runs")))
    ap.add_argument("--refs", default=str(_data("eval")))
    ap.add_argument("--set", nargs="+", action="extend", default=[], metavar="KEY=VALUE",
                    help="repeatable; put episode names before it")
    a = ap.parse_args()
    out_dir = ROOT / "data" / "runs"
    out_dir.mkdir(parents=True, exist_ok=True)
    refs = Path(a.refs)
    names = a.names or sorted(p.name for p in refs.iterdir()
                              if (p / "clean.json").exists() and (Path(a.from_runs) / f"{a.from_tag}_{p.name}.json").exists())
    s = Settings()
    opts = DiarOptions(**parse_set(a.set))
    diar = Diarizer(s.speaker_model, s.device, opts)
    diar.load()
    rows = []
    for name in names:
        src = json.load(open(Path(a.from_runs) / f"{a.from_tag}_{name}.json"))
        audio_p = next(p for p in (refs / name).iterdir() if p.name.startswith("audio."))
        audio = decode(audio_p)
        w = src["words"]
        words = [Word(text=w["text"][i], start=w["start"][i], end=w["end"][i], conf=(w.get("conf") or [1] * len(w["text"]))[i])
                 for i in range(len(w["text"]))]
        t = time.time()
        d = diar.diarize(audio, words)
        dt = time.time() - t
        src["words"]["spk"] = list(d.labels)
        src["speakers"] = [c.to_dict() for c in d.clusters]
        json.dump(src, open(out_dir / f"{a.tag}_{name}.json", "w"))
        agree = diarization(json.load(open(refs / name / "clean.json")), run_words(src))
        row = {"name": name, "min": round(audio.duration / 60, 1), "diarRtf": round(dt / audio.duration, 4),
               "agree": agree.get("accuracy"), "clusters": agree.get("hypClustersOver2pct"),
               "refSpk": agree.get("refSpeakersOver2pct")}
        rows.append(row)
        print(json.dumps(row), flush=True)
    tot_min = sum(r["min"] for r in rows)
    print(json.dumps({"tag": a.tag, "set": parse_set(a.set),
                      "agreeMean": round(sum(r["agree"] or 0 for r in rows) / max(1, len(rows)), 4),
                      "agreeMinWeighted": round(sum((r["agree"] or 0) * r["min"] for r in rows) / max(1, tot_min), 4),
                      "diarRtf": round(sum(r["diarRtf"] * r["min"] for r in rows) / max(1, tot_min), 4)}))


if __name__ == "__main__":
    main()
