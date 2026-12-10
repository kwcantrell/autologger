"""Fit the word-confidence calibration table (stt/backends/asr_nemo.py CAL_X/CAL_Y) from
(raw confidence, correct) pairs written by `evaluate.py --calib` on runs made with
calibration off (STT_RAW_CONF=1).

    python scripts/calibrate_conf.py data/runs/*.calib.json
"""

from __future__ import annotations

import json
import sys

import numpy as np
from sklearn.isotonic import IsotonicRegression


def main() -> None:
    c, o = [], []
    for p in sys.argv[1:]:
        d = json.load(open(p))
        c += d["conf"]
        o += d["ok"]
    c, o = np.array(c), np.array(o, float)
    iso = IsotonicRegression(y_min=0.02, y_max=0.995, out_of_bounds="clip").fit(c, o)
    xs = np.unique(np.concatenate([[0.0], np.quantile(c, np.linspace(0.01, 0.99, 14)), [1.0]]))
    ys = np.maximum.accumulate(iso.predict(xs))
    print(f"n={len(c)} accuracy={o.mean():.3f}")
    print("CAL_X =", [round(float(x), 3) for x in xs])
    print("CAL_Y =", [round(float(y), 3) for y in ys])


if __name__ == "__main__":
    main()
