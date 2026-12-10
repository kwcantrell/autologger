"""Transcribe and score every episode fetched into data/eval (see fetch_eval.py), and print one
summary table. Long logs go to data/runs/<name>.log, not the terminal.

    python scripts/run_eval.py [names...] [--tag final] [--no-terms] [--skip-run]

Per episode: WER against the raw Deepgram transcript; WER on agent-corrected segments for us and
for Deepgram (when clean.json exists); diarization agreement with the corrected speaker labels
(ours and Deepgram's); real-time factor.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PY = sys.executable


def sh(args: list[str], log: Path | None = None) -> str:
    r = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
    if log:
        log.write_text(r.stdout + r.stderr)
    if r.returncode != 0:
        raise SystemExit(f"failed: {' '.join(args)} (see {log})\n{r.stderr[-2000:]}")
    return r.stdout


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("names", nargs="*")
    ap.add_argument("--tag", default="eval")
    ap.add_argument("--no-terms", action="store_true")
    ap.add_argument("--skip-run", action="store_true", help="only score existing runs")
    ap.add_argument("--profile", default="", help="send data/eval/<name>/<PROFILE> (e.g. profile_all.json) as the profile")
    ap.add_argument("--terms-file", default="profile_all.json", help="vocabulary file for name recall (same for all runs)")
    ap.add_argument("--extra", default="", help="extra args for stt.cli, e.g. '--outputs words'")
    a = ap.parse_args()
    ev = ROOT / "data/eval"
    runs = ROOT / "data/runs"
    runs.mkdir(parents=True, exist_ok=True)
    names = a.names or sorted(p.name for p in ev.iterdir() if (p / "deepgram.json").exists())
    rows = []
    for n in names:
        d = ev / n
        audio = next(d.glob("audio.*"))
        out = runs / f"{a.tag}_{n}.json"
        meta = json.loads((d / "meta.json").read_text()) if (d / "meta.json").exists() else {}
        if not a.skip_run:
            cmd = [PY, "-m", "stt.cli", str(audio), "--backend", "local", "--out", str(out)]
            if meta.get("keyTerms") and not a.no_terms:
                cmd += ["--terms", ",".join(meta["keyTerms"])]
            if a.profile:
                cmd += ["--profile", str(d / a.profile)]
            cmd += a.extra.split()
            sh(cmd, runs / f"{a.tag}_{n}.log")
        stats = json.loads(Path(str(out) + ".stats.json").read_text())
        ev_args = [PY, "scripts/evaluate.py", str(out), str(d / "deepgram.json"), "--baseline", str(d / "deepgram.json")]
        clean = d / "clean.json"
        if clean.exists():
            ev_args += ["--diar-ref", str(clean)]
        terms = d / a.terms_file
        if terms.exists():
            ev_args += ["--terms", str(terms)]
        full = json.loads(sh(ev_args))
        row = {"episode": n, "min": round(stats["audioSec"] / 60), "rtf": stats["rtf"],
               "werVsDeepgram": full["wer"]["wer"], "cleanWerVsDeepgram": full["wer"].get("werClean"),
               "speakers": stats["speakers"], "confAuroc": full["confidence"].get("errorAuroc")}
        if full.get("terms"):
            row.update({"termRecall": full["terms"].get("recall"), "dgTermRecall": full["baselineTerms"].get("recall"),
                        "termPrecision": full["terms"].get("precision"), "termRefN": full["terms"].get("refOccurrences")})
        if clean.exists():
            ed_args = [PY, "scripts/evaluate.py", str(out), str(clean), "--edited-only",
                       "--baseline", str(d / "deepgram.json")]
            if terms.exists():
                ed_args += ["--terms", str(terms)]
            ed = json.loads(sh(ed_args))
            row.update({"editedWords": ed["wer"]["refWords"], "werEdited": ed["wer"]["wer"],
                        "dgWerEdited": ed["baselineWer"]["wer"], "cleanWerEdited": ed["wer"].get("werClean"),
                        "dgCleanWerEdited": ed["baselineWer"].get("werClean"),
                        "termRecallEdited": (ed.get("terms") or {}).get("recall"),
                        "dgTermRecallEdited": (ed.get("baselineTerms") or {}).get("recall"),
                        "termRefNEdited": (ed.get("terms") or {}).get("refOccurrences"),
                        "diarAgree": full.get("diarization", {}).get("accuracy"),
                        "dgDiarAgree": full.get("baselineDiarization", {}).get("accuracy"),
                        "refSpk": full.get("diarization", {}).get("refSpeakersOver2pct")})
        rows.append(row)
        print(json.dumps(row), flush=True)
    (runs / f"{a.tag}_summary.json").write_text(json.dumps(rows, indent=1))
    keys = list(dict.fromkeys(k for r in rows for k in r))
    print("\n| " + " | ".join(keys) + " |\n|" + "---|" * len(keys))
    for r in rows:
        print("| " + " | ".join(str(r.get(k, "")) for k in keys) + " |")


if __name__ == "__main__":
    main()
