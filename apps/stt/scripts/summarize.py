"""Compare run tags scored by run_eval.py (data/runs/<tag>_summary.json): word-weighted WER on
corrected segments, mean WER vs Deepgram, and pooled name recall/precision.

    python scripts/summarize.py base wiki all allsnap
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def agg(rows: list[dict]) -> dict:
    def wavg(k: str, w: str = "editedWords") -> float | None:
        rs = [r for r in rows if r.get(k) is not None and r.get(w)]
        return round(sum(r[k] * r[w] for r in rs) / sum(r[w] for r in rs), 4) if rs else None

    def mean(k: str) -> float | None:
        rs = [r[k] for r in rows if r.get(k) is not None]
        return round(sum(rs) / len(rs), 4) if rs else None

    def pooled(rk: str, nk: str) -> float | None:
        rs = [r for r in rows if r.get(rk) is not None and r.get(nk)]
        return round(sum(r[rk] * r[nk] for r in rs) / sum(r[nk] for r in rs), 4) if rs else None

    return {"episodes": len(rows), "werEdited": wavg("werEdited"), "dgWerEdited": wavg("dgWerEdited"),
            "cleanWerEdited": wavg("cleanWerEdited"), "dgCleanWerEdited": wavg("dgCleanWerEdited"),
            "werVsDeepgram": mean("werVsDeepgram"), "cleanWerVsDeepgram": mean("cleanWerVsDeepgram"),
            "termRecall": pooled("termRecall", "termRefN"), "termPrecision": mean("termPrecision"),
            "termRecallEdited": pooled("termRecallEdited", "termRefNEdited"),
            "dgTermRecallEdited": pooled("dgTermRecallEdited", "termRefNEdited"),
            "diarAgree": mean("diarAgree"), "dgDiarAgree": mean("dgDiarAgree"), "rtf": mean("rtf")}


def main() -> None:
    out = {}
    for tag in sys.argv[1:]:
        rows = json.loads((ROOT / f"data/runs/{tag}_summary.json").read_text())
        out[tag] = agg(rows)
    keys = list(next(iter(out.values())))
    print("| tag | " + " | ".join(keys) + " |\n|---|" + "---|" * len(keys))
    for tag, a in out.items():
        print(f"| {tag} | " + " | ".join(str(a[k]) for k in keys) + " |")


if __name__ == "__main__":
    main()
