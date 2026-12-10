"""Score speaker turns of stt runs against the hand-checked listen-check set.

    python scripts/score_listen_check.py --tag base [--runs data/runs] [--lc data/listen-check] \
        [--refs data/eval] [--json out.json]

The listen-check set (never committed) is `clips.json` (40 short clips with each source's turns)
plus `judgments/<clip>.json` from the listening page: `pickedSources` (versions judged right),
`noneRight` and `note` (for most failing clips, the correct transcript typed as `Name: text`
lines). Gold turns per clip:

1. a note with `Name: text` lines → those turns;
2. else a picked non-Deepgram version → its turns;
3. else a text-only note on a clip where every named version has one speaker → one turn;
4. else `OVERRIDES` (speaker-only fixes for notes in prose) or the clip is skipped.

Scoring, per clip, on `<tag>_<episode>.json` (a full-episode run with `spk`):
- stt clusters are mapped to people once per episode: the best one-to-one mapping against the
  episode's agent-corrected reference (`eval/<episode>/clean.json`), as `evaluate.diarization`.
- gold tokens are aligned to the run's words inside the clip window (difflib on normalized
  tokens); a gold turn's speaker is the duration-weighted majority mapped speaker of its aligned
  words.
- turn accuracy = turns whose speaker is right / gold turns; interjection recall = the same over
  gold turns of ≤ 3 words that sit between other speakers' turns (a "Yeah." between two of the
  host's sentences). Unaligned turns count as wrong; `interRecallAligned` leaves out interjections
  the ASR never wrote (fast mode drops many backchannels), which no speaker assignment can fix.
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from evaluate import diarization, norm_tokens, run_words  # noqa: E402

LINE = re.compile(r"^\s*([A-Z][\w.'\- ]{1,40}?)\s*[:;]\s*(.*)$")
# Notes written as prose name the speaker only; the text comes from the reference version.
OVERRIDES = {"lc11_speaker": "Nadav"}
SKIP_NAMES = {"version", "http", "https", "note"}


def _data(sub: str) -> Path:
    """data/<sub> here, else the retired ~/stt checkout's (where the evaluation data still lives)."""
    here = ROOT / "data" / sub
    return here if here.exists() else Path.home() / "stt" / "data" / sub


def canon(name: str) -> str:
    n = name.strip().lower()
    n = re.sub(r"^guest\s*:\s*", "", n)
    return re.sub(r"[^a-z]", "", n)


def same_person(a: str, b: str) -> bool:
    ca, cb = canon(a), canon(b)
    if not ca or not cb:
        return False
    if ca == cb or ca in cb or cb in ca:
        return True
    import jellyfish

    return jellyfish.jaro_winkler_similarity(ca, cb) >= 0.9


def note_turns(note: str) -> list[dict] | None:
    turns = []
    for raw in note.splitlines():
        if not raw.strip():
            continue
        m = LINE.match(raw)
        if m and m.group(1).split()[0].lower() not in SKIP_NAMES and len(m.group(1).split()) <= 4:
            turns.append({"speaker": m.group(1).strip(), "text": m.group(2).strip()})
        elif turns:
            turns[-1]["text"] += " " + raw.strip()
        else:
            return None
    return turns or None


def gold_for(clip: dict, j: dict) -> tuple[list[dict] | None, str]:
    note = (j.get("note") or "").strip()
    if clip["id"] in OVERRIDES:
        ref = clip["reference"]["turns"]
        return [{"speaker": OVERRIDES[clip["id"]], "text": " ".join(t["text"] for t in ref)}], "override"
    if note:
        t = note_turns(note)
        if t:
            return t, "note"
    for src in j.get("pickedSources") or []:
        if src != "deepgram" and clip.get(src):
            return [dict(x) for x in clip[src]["turns"]], f"picked:{src}"
    names = {t["speaker"] for s in ("reference", "sttFast", "sttAccurate") if clip.get(s)
             for t in clip[s]["turns"]}
    if note and len(names) == 1:
        return [{"speaker": names.pop(), "text": note}], "note-text"
    return None, "skip"


def interjections(turns: list[dict]) -> list[bool]:
    out = []
    for i, t in enumerate(turns):
        short = len(norm_tokens(t["text"])) <= 3
        prev_other = i > 0 and not same_person(turns[i - 1]["speaker"], t["speaker"])
        next_other = i + 1 < len(turns) and not same_person(turns[i + 1]["speaker"], t["speaker"])
        out.append(short and (prev_other or next_other) and len(turns) > 1)
    return out


def score_clip(clip: dict, gold: list[dict], words: list[dict], mapping: dict[str, str]) -> dict:
    s, e = clip["start"] - 0.3, clip["end"] + 0.3
    win = [w for w in words if s <= (w["start"] + w["end"]) / 2 <= e]
    hyp_tok, hyp_idx = [], []
    for k, w in enumerate(win):
        for t in norm_tokens(w["text"]):
            hyp_tok.append(t)
            hyp_idx.append(k)
    gold_tok, gold_turn = [], []
    for ti, t in enumerate(gold):
        for tok in norm_tokens(t["text"]):
            gold_tok.append(tok)
            gold_turn.append(ti)
    aligned: dict[int, set[int]] = defaultdict(set)
    sm = difflib.SequenceMatcher(a=gold_tok, b=hyp_tok, autojunk=False)
    for a, b, n in sm.get_matching_blocks():
        for k in range(n):
            aligned[gold_turn[a + k]].add(hyp_idx[b + k])
    inter = interjections(gold)
    rows = []
    for ti, t in enumerate(gold):
        votes: dict[str, float] = defaultdict(float)
        for k in aligned.get(ti, ()):
            w = win[k]
            name = mapping.get(str(w["spk"]), f"cluster{w['spk']}")
            votes[name] += max(0.05, w["end"] - w["start"])
        got = max(votes, key=votes.get) if votes else None
        rows.append({"speaker": t["speaker"], "words": len(norm_tokens(t["text"])), "got": got,
                     "ok": bool(got and same_person(got, t["speaker"])), "interjection": inter[ti],
                     "aligned": len(aligned.get(ti, ()))})
    return {"turns": rows, "multiSpeaker": len({canon(t["speaker"]) for t in gold}) > 1}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", required=True)
    ap.add_argument("--runs", default=str(ROOT / "data" / "runs"))
    ap.add_argument("--lc", default=str(_data("listen-check")))
    ap.add_argument("--refs", default=str(_data("eval")), help="episode references (eval dir)")
    ap.add_argument("--json", default="")
    ap.add_argument("--quiet", action="store_true")
    a = ap.parse_args()
    lc = Path(a.lc)
    clips = json.load(open(lc / "clips.json"))["clips"]
    maps: dict[str, tuple[list[dict], dict]] = {}
    per = []
    tot = {"turns": 0, "ok": 0, "inter": 0, "interOk": 0, "interUnaligned": 0, "clips": 0, "skipped": []}
    for c in clips:
        jp = lc / "judgments" / f"{c['id']}.json"
        if not jp.exists():
            continue
        j = json.load(open(jp))
        j = j.get("data", j)
        gold, how = gold_for(c, j)
        run_p = Path(a.runs) / f"{a.tag}_{c['episode']}.json"
        if not gold or not run_p.exists():
            tot["skipped"].append(c["id"])
            continue
        if c["episode"] not in maps:
            run = json.load(open(run_p))
            words = run_words(run)
            ref = json.load(open(Path(a.refs) / c["episode"] / "clean.json"))
            maps[c["episode"]] = (words, diarization(ref, words).get("mapping", {}))
        words, mapping = maps[c["episode"]]
        r = score_clip(c, gold, words, mapping)
        n_ok = sum(t["ok"] for t in r["turns"])
        inter = [t for t in r["turns"] if t["interjection"]]
        per.append({"clip": c["id"], "gold": how, "turns": len(r["turns"]), "ok": n_ok,
                    "inter": len(inter), "interOk": sum(t["ok"] for t in inter),
                    "multi": r["multiSpeaker"], "detail": r["turns"]})
        tot["clips"] += 1
        tot["turns"] += len(r["turns"])
        tot["ok"] += n_ok
        tot["inter"] += len(inter)
        tot["interOk"] += sum(t["ok"] for t in inter)
        tot["interUnaligned"] += sum(not t["aligned"] for t in inter)
    multi = [p for p in per if p["multi"]]
    summary = {
        "tag": a.tag, "clips": tot["clips"], "skipped": tot["skipped"],
        "turnAcc": round(tot["ok"] / max(1, tot["turns"]), 3), "turns": tot["turns"],
        "interRecall": round(tot["interOk"] / max(1, tot["inter"]), 3), "interjections": tot["inter"],
        # interjections the ASR wrote at all: what diarization can be judged on
        "interRecallAligned": round(tot["interOk"] / max(1, tot["inter"] - tot["interUnaligned"]), 3),
        "interUnaligned": tot["interUnaligned"],
        "multiTurnAcc": round(sum(p["ok"] for p in multi) / max(1, sum(p["turns"] for p in multi)), 3),
        "clipsAllRight": sum(p["ok"] == p["turns"] for p in per),
    }
    if not a.quiet:
        for p in per:
            print(f"{p['clip']:16} {p['gold']:16} {p['ok']}/{p['turns']} inter {p['interOk']}/{p['inter']}")
    print(json.dumps(summary))
    if a.json:
        json.dump({"summary": summary, "clips": per}, open(a.json, "w"), indent=1)


if __name__ == "__main__":
    main()
