"""Score a TranscriptRun against a reference.

    python scripts/evaluate.py RUN.json REF.json [--baseline DEEPGRAM.json] [--edited-only]
           [--calib out.json]

REF is either a fixture (`{segments: [{start, end, speaker, text}]}` from make_dialog.py) or an
AutoLogger export from fetch_eval.py (same shape plus `words` and `edited`). With --edited-only,
WER is computed only inside segments an agent corrected (closer to ground truth); --baseline
scores AutoLogger's raw Deepgram transcript the same way for comparison.

Reports WER (Whisper English normalizer), speaker counts, diarization accuracy (word-time-weighted,
best one-to-one mapping of clusters to reference speakers) and confidence calibration.
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict

import jiwer
import numpy as np
from scipy.optimize import linear_sum_assignment
from whisper_normalizer.english import EnglishTextNormalizer

NORM = EnglishTextNormalizer()
NON_PEOPLE = {"clip", "music", "crew", "producer", "", "unknown", "audio"}


# Spelling-style differences that are not recognition errors (Deepgram and the agent-corrected
# transcripts write "gonna", Parakeet writes "going to"), applied to both sides.
STYLE = {"gonna": "going to", "wanna": "want to", "gotta": "got to", "kinda": "kind of",
         "sorta": "sort of", "cause": "because", "cuz": "because", "ok": "okay", "yeah": "yes",
         "yep": "yes", "alright": "all right"}


def norm_tokens(t: str) -> list[str]:
    out: list[str] = []
    for tok in NORM(t.replace("/", " / ")).split():
        out.extend(STYLE.get(tok, tok).split())
    return out


def run_words(run: dict) -> list[dict]:
    w = run["words"]
    return [{"text": w["text"][i], "start": w["start"][i], "end": w["end"][i], "conf": w["conf"][i],
             "spk": w["spk"][i]} for i in range(len(w["text"]))]


def dg_words(ref: dict) -> list[dict]:
    """Raw Deepgram words from an AutoLogger export (segment speaker labels as spk)."""
    out = []
    for s in ref["segments"]:
        for w in s.get("words") or []:
            out.append({"text": w["w"], "start": w["s"] - (s.get("_off") or 0), "end": w["e"], "conf": 1.0,
                        "spk": s["speaker"]})
    return out


def in_ranges(words: list[dict], ranges: list[tuple[float, float]]) -> list[dict]:
    out = []
    j = 0
    rs = sorted(ranges)
    for w in sorted(words, key=lambda w: w["start"]):
        mid = (w["start"] + w["end"]) / 2
        while j < len(rs) and rs[j][1] < mid:
            j += 1
        if j < len(rs) and rs[j][0] <= mid <= rs[j][1]:
            out.append(w)
    return out


def wer(ref_text: str, hyp_text: str) -> dict:
    r, h = " ".join(norm_tokens(ref_text)), " ".join(norm_tokens(hyp_text))
    if not r:
        return {"wer": None, "refWords": 0}
    o = jiwer.process_words(r, h)
    return {"wer": round(o.wer, 4), "refWords": len(r.split()), "sub": o.substitutions, "del": o.deletions,
            "ins": o.insertions}


def word_correctness(ref_text: str, words: list[dict]) -> list[bool | None]:
    """Per hyp word: whether every normalized token it produced aligned as `equal`."""
    owner: list[int] = []
    toks: list[str] = []
    for i, w in enumerate(words):
        for t in norm_tokens(w["text"]):
            toks.append(t)
            owner.append(i)
    r = " ".join(norm_tokens(ref_text))
    if not toks or not r:
        return [None] * len(words)
    o = jiwer.process_words(r, " ".join(toks))
    ok = [True] * len(toks)
    for chunk in o.alignments[0]:
        if chunk.type in ("substitute", "insert"):
            for k in range(chunk.hyp_start_idx, chunk.hyp_end_idx):
                ok[k] = False
    res: list[bool | None] = [None] * len(words)
    for k, i in enumerate(owner):
        res[i] = ok[k] if res[i] is None else (res[i] and ok[k])
    return res


def diarization(ref: dict, words: list[dict]) -> dict:
    segs = [s for s in ref["segments"] if s["speaker"].strip().lower() not in NON_PEOPLE]
    starts = np.array([s["start"] for s in segs])
    cm: dict[tuple, float] = defaultdict(float)
    total = 0.0
    for w in words:
        mid = (w["start"] + w["end"]) / 2
        k = int(np.searchsorted(starts, mid, side="right")) - 1
        if k < 0 or not (segs[k]["start"] <= mid <= segs[k]["end"]):
            continue
        d = max(0.05, w["end"] - w["start"])
        cm[(w["spk"], segs[k]["speaker"])] += d
        total += d
    hs = sorted({h for h, _ in cm}, key=str)
    rs = sorted({r for _, r in cm})
    if not hs or not rs:
        return {}
    m = np.array([[cm.get((h, r), 0.0) for r in rs] for h in hs])
    hi, ri = linear_sum_assignment(-m)
    acc = m[hi, ri].sum() / total
    ref_talk = m.sum(0)
    return {"accuracy": round(float(acc), 4), "refSpeakers": len(rs),
            "refSpeakersOver2pct": int((ref_talk / total > 0.02).sum()),
            "hypClusters": len(hs), "hypClustersOver2pct": int((m.sum(1) / total > 0.02).sum()),
            "mapping": {str(hs[a]): rs[b] for a, b in zip(hi, ri)}}


def calibration(conf: list[float], ok: list[bool | None], bins: int = 10) -> dict:
    pairs = [(c, o) for c, o in zip(conf, ok) if o is not None]
    if not pairs:
        return {}
    c = np.array([p[0] for p in pairs])
    o = np.array([p[1] for p in pairs], float)
    edges = np.linspace(0, 1, bins + 1)
    rows = []
    ece = 0.0
    for a, b in zip(edges, edges[1:]):
        m = (c >= a) & (c < b if b < 1 else c <= b)
        if m.sum():
            rows.append([round(a, 1), int(m.sum()), round(float(c[m].mean()), 3), round(float(o[m].mean()), 3)])
            ece += m.sum() / len(c) * abs(c[m].mean() - o[m].mean())
    # AUROC of conf for detecting errors
    from sklearn.metrics import roc_auc_score

    auc = roc_auc_score(1 - o, -c) if 0 < o.mean() < 1 else None
    return {"ece": round(float(ece), 4), "errorAuroc": round(float(auc), 4) if auc else None,
            "accuracy": round(float(o.mean()), 4), "bins[lo,n,meanConf,acc]": rows,
            "_raw": (c.tolist(), o.tolist())}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("run")
    ap.add_argument("ref")
    ap.add_argument("--baseline", help="AutoLogger export whose words are a baseline (raw Deepgram)")
    ap.add_argument("--edited-only", action="store_true")
    ap.add_argument("--calib", help="write (conf, correct) pairs here")
    ap.add_argument("--diar-ref", help="reference for speakers (default REF)")
    a = ap.parse_args()
    run = json.load(open(a.run))
    ref = json.load(open(a.ref))
    words = run_words(run)
    segs = ref["segments"]
    if a.edited_only:
        segs = [s for s in segs if s.get("edited")]
    ranges = [(s["start"], s["end"]) for s in segs]
    hyp = in_ranges(words, ranges) if a.edited_only else words
    ref_text = " ".join(s["text"] for s in segs)
    out: dict = {"run": a.run, "model": run.get("model"), "durationSec": run.get("durationSec"),
                 "segments": len(segs)}
    out["wer"] = wer(ref_text, " ".join(w["text"] for w in hyp))
    ok = word_correctness(ref_text, hyp)
    cal = calibration([w["conf"] for w in hyp], ok)
    if a.calib and cal:
        json.dump({"conf": cal["_raw"][0], "ok": cal["_raw"][1]}, open(a.calib, "w"))
    cal.pop("_raw", None)
    out["confidence"] = cal
    if a.baseline:
        base = json.load(open(a.baseline))
        bw = dg_words(base)
        bh = in_ranges(bw, ranges) if a.edited_only else bw
        out["baselineWer"] = wer(ref_text, " ".join(w["text"] for w in bh))
    dref = json.load(open(a.diar_ref)) if a.diar_ref else ref
    if "speakers" in run:
        out["diarization"] = diarization(dref, words)
        if a.baseline:
            out["baselineDiarization"] = diarization(dref, dg_words(json.load(open(a.baseline))))
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
