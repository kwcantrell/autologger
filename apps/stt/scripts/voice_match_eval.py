"""Voiceprint match thresholds: how well cluster voices match enrolled people (#549).

    python scripts/voice_match_eval.py --tag d1        # after scripts/diar_runs.py --tag d1

Leave one episode out: every cluster of the other episodes whose majority reference speaker
(agent-corrected `clean.json`) is a person is enrolled under that name, as someone naming it
with `enrollVoice` would; the held-out episode's clusters are then matched like
`match_speakers` (the person's mean print, cosine clipped to 0..1, one cluster per person, best
score first). A match is right when it names the cluster's majority reference speaker.

Prints, per threshold, the clusters named right and wrong; then the score distributions of every
(cluster, person) pair, against the mean print and against each single print (a team that has
enrolled someone once), so a threshold can be chosen with its margin over the closest other
voice. Reads data/runs/<tag>_*.json and data/eval/<name>/clean.json; writes nothing.
"""

from __future__ import annotations

import argparse
import base64
import collections
import json
import re
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]

NOT_A_PERSON = re.compile(r"^(clip|music|producer|crew|speaker \d+|unknown)$", re.I)
THRESHOLDS = [round(t, 2) for t in np.arange(0.30, 0.91, 0.05)]


def _data(sub: str) -> Path:
    """data/<sub> here, else the retired ~/stt checkout's (as score_listen_check.py)."""
    here = ROOT / "data" / sub
    return here if here.exists() else Path.home() / "stt" / "data" / sub


def person(label: str | None) -> str | None:
    s = re.sub(r"^guest:\s*", "", label or "", flags=re.I).strip()
    return None if not s or NOT_A_PERSON.match(s) else s


def vec(b64: str) -> np.ndarray:
    v = np.frombuffer(base64.b64decode(b64), "<f2").astype(np.float32)
    return v / (np.linalg.norm(v) or 1.0)


def unit(v: np.ndarray) -> np.ndarray:
    return v / (np.linalg.norm(v) or 1.0)


def clusters(run: dict, ref: list[dict]) -> list[dict]:
    """The run's clusters with an embedding, each with its majority reference person and purity
    (share of its word time spoken by that person)."""
    starts = np.array([s["start"] for s in ref])
    w = run["words"]
    talk: dict[int, collections.Counter] = collections.defaultdict(collections.Counter)
    for i in range(len(w["text"])):
        mid = (w["start"][i] + w["end"][i]) / 2
        j = int(np.searchsorted(starts, mid, "right")) - 1
        who = person(ref[j]["speaker"]) if j >= 0 and mid <= ref[j]["end"] + 0.5 else None
        talk[w["spk"][i]][who] += w["end"][i] - w["start"][i]
    out = []
    for c in run["speakers"]:
        if not c.get("embedding"):
            continue
        cnt = talk[c["cluster"]]
        gold, sec = cnt.most_common(1)[0] if cnt else (None, 0.0)
        out.append({"cluster": c["cluster"], "talk": c.get("talkSec", 0.0), "emb": vec(c["embedding"]),
                    "gold": gold, "purity": sec / (sum(cnt.values()) or 1)})
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", required=True)
    ap.add_argument("--runs", default=str(_data("runs")))
    ap.add_argument("--refs", default=str(_data("eval")))
    ap.add_argument("--verbose", action="store_true", help="print every cluster's best match")
    a = ap.parse_args()
    runs, refs = Path(a.runs), Path(a.refs)
    eps = {}
    for p in sorted(runs.glob(f"{a.tag}_*.json")):
        name = p.stem[len(a.tag) + 1:]
        if (refs / name / "clean.json").exists():
            eps[name] = clusters(json.load(open(p)), json.load(open(refs / name / "clean.json"))["segments"])
    if not eps:
        sys.exit(f"no runs {runs}/{a.tag}_*.json with a reference in {refs}")

    best: list[dict] = []  # each cluster's greedy match
    pairs = {"mean": ([], []), "single": ([], [])}  # (right person, other person) scores
    worst_other = (0.0, "")
    for name, cl in eps.items():
        pool: dict[str, list[np.ndarray]] = collections.defaultdict(list)
        for other, ocl in eps.items():
            if other != name:
                for c in ocl:
                    if c["gold"] and c["purity"] >= 0.5:
                        pool[c["gold"]].append(c["emb"])
        people = sorted(pool)
        prints = [unit(np.mean(pool[n], 0)) for n in people]
        sim = np.array([[float(np.clip(c["emb"] @ p, 0, 1)) for p in prints] for c in cl])
        for c, row in zip(cl, sim):
            for n, s in zip(people, row):
                pairs["mean"][0 if n == c["gold"] else 1].append(s)
                if n != c["gold"] and s > worst_other[0]:
                    worst_other = (s, f"{name} {c['gold']} ~ {n}")
                for v in pool[n]:
                    pairs["single"][0 if n == c["gold"] else 1].append(float(np.clip(c["emb"] @ v, 0, 1)))
        used_c: set[int] = set()
        used_p: set[int] = set()
        for flat in np.argsort(-sim, axis=None):
            ci, pi = divmod(int(flat), len(people))
            if ci in used_c or pi in used_p:
                continue
            used_c.add(ci)
            used_p.add(pi)
            c = cl[ci]
            best.append({"ep": name, "score": sim[ci, pi], "match": people[pi], **c, "known": c["gold"] in pool})
        best += [{"ep": name, "score": 0.0, "match": None, **c, "known": c["gold"] in pool}
                 for ci, c in enumerate(cl) if ci not in used_c]

    known = [b for b in best if b["known"]]
    print(f"{len(eps)} episodes, {len(best)} clusters, {len(known)} of a person enrolled from other episodes")
    if a.verbose:
        for b in sorted(best, key=lambda b: -b["score"]):
            ok = "right" if b["match"] == b["gold"] else "wrong" if b["match"] else "-"
            print(f"  {b['score']:.3f} {ok:<5} {b['ep']:<20} {b['gold']!s:<22} -> {b['match']!s:<22} "
                  f"{b['talk']:.0f}s purity {b['purity']:.2f}")
    print("\n| threshold | named right | named wrong (talk min) | enrolled people not named |\n|---|---|---|---|")
    for t in THRESHOLDS:
        hit = [b for b in best if b["match"] and b["score"] >= t]
        wrong = [b for b in hit if b["match"] != b["gold"]]
        print(f"| {t:.2f} | {len(hit) - len(wrong)}/{len(known)} | {len(wrong)} ({sum(b['talk'] for b in wrong) / 60:.1f}) "
              f"| {len(known) - (len(hit) - len(wrong))} |")
    print(f"\nclosest other voice: {worst_other[0]:.3f} ({worst_other[1]})")
    print("\n| prints | right n | right min | right p5 | right p50 | other n | other max | other p99 |\n|---|---|---|---|---|---|---|---|")
    for k, (right, other) in pairs.items():
        r, o = np.array(right), np.array(other)
        print(f"| {k} | {len(r)} | {r.min():.3f} | {np.percentile(r, 5):.3f} | {np.median(r):.3f} | {len(o)} | "
              f"{o.max():.3f} | {np.percentile(o, 99):.3f} |")
    print("\n| threshold | right kept (mean print) | right kept (single print) | others over (mean / single) |\n|---|---|---|---|")
    for t in THRESHOLDS:
        (rm, om), (rs, os_) = (np.array(x) for x in pairs["mean"]), (np.array(x) for x in pairs["single"])
        print(f"| {t:.2f} | {np.mean(rm >= t):.1%} | {np.mean(rs >= t):.1%} | {int((om >= t).sum())} / {int((os_ >= t).sum())} |")


if __name__ == "__main__":
    main()
