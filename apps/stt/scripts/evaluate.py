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


# Disfluencies and backchannels removed for the "clean" WER (both sides): fillers, short
# acknowledgements, and immediate repeats of 1-6 words ("I I", "she doesn't she doesn't").
DISFLUENT = {"um", "uh", "uhm", "umm", "erm", "er", "ah", "hmm", "hm", "mm", "mhm", "mhmm", "mmhmm", "uh-huh",
             "uhhuh", "huh", "oh", "yes", "okay", "right", "wow", "whoa"}


def clean_tokens(toks: list[str]) -> list[str]:
    out = [t for t in toks if t not in DISFLUENT]
    changed = True
    while changed:
        changed = False
        for n in (6, 5, 4, 3, 2, 1):
            i = 0
            res: list[str] = []
            while i < len(out):
                if i + 2 * n <= len(out) and out[i:i + n] == out[i + n:i + 2 * n]:
                    i += n  # drop the first copy
                    changed = True
                    continue
                res.append(out[i])
                i += 1
            out = res
    return out


def wer(ref_text: str, hyp_text: str) -> dict:
    rt, ht = norm_tokens(ref_text), norm_tokens(hyp_text)
    if not rt:
        return {"wer": None, "refWords": 0}
    o = jiwer.process_words(" ".join(rt), " ".join(ht) or "x")
    rc, hc = clean_tokens(rt), clean_tokens(ht)
    oc = jiwer.process_words(" ".join(rc), " ".join(hc) or "x") if rc else None
    return {"wer": round(o.wer, 4), "werClean": round(oc.wer, 4) if oc else None, "refWords": len(rt),
            "sub": o.substitutions, "del": o.deletions, "ins": o.insertions}


def _clean_masked(pairs: list[tuple[str, bool]]) -> list[tuple[str, bool]]:
    out = [p for p in pairs if p[0] not in DISFLUENT]
    changed = True
    while changed:
        changed = False
        for n in (6, 5, 4, 3, 2, 1):
            i = 0
            res: list[tuple[str, bool]] = []
            while i < len(out):
                if i + 2 * n <= len(out) and [t for t, _ in out[i:i + n]] == [t for t, _ in out[i + n:i + 2 * n]]:
                    i += n
                    changed = True
                    continue
                res.append(out[i])
                i += 1
            out = res
    return out


def subset_wer(segs: list[dict], hyp_text: str, clean: bool = False) -> dict:
    """WER over the reference words of edited segments only, from ONE alignment of the whole
    transcript against the whole reference, so word timing differences at segment edges don't
    count (they would for a time-window cut). Insertions count when next to an edited word."""
    pairs = [(t, bool(sg.get("edited"))) for sg in segs for t in norm_tokens(sg["text"])]
    hyp = norm_tokens(hyp_text)
    if clean:
        pairs = _clean_masked(pairs)
        hyp = clean_tokens(hyp)
    ref = [t for t, _ in pairs]
    mask = [m for _, m in pairs]
    n = sum(mask)
    if not n:
        return {"wer": None, "refWords": 0}
    o = jiwer.process_words(" ".join(ref), " ".join(hyp) or "x")
    sub = dele = ins = 0
    for c in o.alignments[0]:
        if c.type == "substitute":
            sub += sum(mask[c.ref_start_idx:c.ref_end_idx])
        elif c.type == "delete":
            dele += sum(mask[c.ref_start_idx:c.ref_end_idx])
        elif c.type == "insert":
            left = mask[c.ref_start_idx - 1] if c.ref_start_idx > 0 else False
            right = mask[c.ref_start_idx] if c.ref_start_idx < len(mask) else False
            if left or right:
                ins += c.hyp_end_idx - c.hyp_start_idx
    return {"wer": round((sub + dele + ins) / n, 4), "refWords": n, "sub": sub, "del": dele, "ins": ins}


def term_scores(segs: list[dict], words: list[dict], terms: list[str], pad: float = 1.0) -> dict:
    """Name/term accuracy: for each reference segment, occurrences of each vocabulary term in it
    vs in the words within ±pad s. recall = found / in reference; precision = found / all the
    occurrences the transcript has (unmatched ones are misplaced or bled terms)."""
    tl = {tuple(norm_tokens(t)) for t in terms}
    tl = {t for t in tl if t and len(" ".join(t)) >= 3}
    if not tl:
        return {}

    def count(toks: list[str]) -> dict[tuple, int]:
        c: dict[tuple, int] = {}
        for t in tl:
            n = len(t)
            k = sum(1 for i in range(len(toks) - n + 1) if tuple(toks[i:i + n]) == t)
            if k:
                c[t] = k
        return c

    ws = sorted(words, key=lambda w: w["start"])
    starts = np.array([w["start"] for w in ws])
    ref_n = found = 0
    per_term: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for s in segs:
        rc = count(norm_tokens(s["text"]))
        if not rc:
            continue
        lo, hi = np.searchsorted(starts, s["start"] - pad), np.searchsorted(starts, s["end"] + pad)
        hc = count([t for w in ws[lo:hi] for t in norm_tokens(w["text"])])
        for t, k in rc.items():
            f = min(k, hc.get(t, 0))
            ref_n += k
            found += f
            per_term[" ".join(t)][0] += k
            per_term[" ".join(t)][1] += f
    total_h = sum(count([t for w in ws for t in norm_tokens(w["text"])]).values())
    missed = sorted(((t, r - f) for t, (r, f) in per_term.items() if r > f), key=lambda kv: -kv[1])[:8]
    return {"refOccurrences": ref_n, "recall": round(found / ref_n, 4) if ref_n else None,
            "precision": round(found / total_h, 4) if total_h else None, "topMissed": missed}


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
    ap.add_argument("--terms", help="profile.json (or a JSON list of terms) for name/term recall")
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
    if a.edited_only:
        all_text = " ".join(w["text"] for w in words)
        sw = subset_wer(ref["segments"], all_text)
        swc = subset_wer(ref["segments"], all_text, clean=True)
        out["wer"] = {**sw, "werClean": swc["wer"], "werWindow": out["wer"]["wer"]}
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
        if a.edited_only:
            all_b = " ".join(w["text"] for w in bw)
            sw = subset_wer(ref["segments"], all_b)
            out["baselineWer"] = {**sw, "werClean": subset_wer(ref["segments"], all_b, clean=True)["wer"],
                                  "werWindow": out["baselineWer"]["wer"]}
    if a.terms:
        tj = json.load(open(a.terms))
        terms = tj if isinstance(tj, list) else [v["term"] for v in tj.get("vocabulary", [])]
        out["terms"] = term_scores(segs, hyp, terms)
        if a.baseline:
            out["baselineTerms"] = term_scores(segs, bh, terms)
    dref = json.load(open(a.diar_ref)) if a.diar_ref else ref
    if "speakers" in run:
        out["diarization"] = diarization(dref, words)
        if a.baseline:
            out["baselineDiarization"] = diarization(dref, dg_words(json.load(open(a.baseline))))
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
