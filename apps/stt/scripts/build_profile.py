"""Build a profile vocabulary per evaluated episode from AutoLogger's dev data (read-only), the way
AutoLogger's profile builder should (see docs/profiles.md):

- the show's and the session's key terms (weight 3: someone typed them for transcription)
- wiki pages of kind person (title without "(producer)"-style notes, plus aliases; weight 2)
- wiki pages of kind bit / topic with short titles and aliases (≤ 3 words; weight 1): long
  descriptive titles ("Bert's racism jokes") are never said verbatim and only add bleed risk
- speaker names from corrected transcripts of the show (weight 2; "Guest: X" → "X")
- with --sources (comma list, default "wiki,speakers,title,edits,topics,comments"):
  - title: capitalized spans of the episode title ("Tom Schaar", "Paris Olympics"; weight 3)
  - edits: proper nouns that agents wrote into corrected transcripts of the show's OTHER
    episodes (sponsors, recurring people; weight 2): AutoLogger's promoted vocabulary
  - topics: proper nouns in chapter titles of the show's OTHER episodes (weight 1)
  - comments: proper nouns viewers write in this episode's YouTube comments, ≥ 3 times (weight 1)
- with --corrections: "heard → meant" corrections learned from stt runs of the show's OTHER
  episodes (leave-one-out), aligned against their corrected transcripts: where the reference
  says a vocabulary term and stt wrote something else, that something else becomes `heard`.
  This simulates AutoLogger promoting agents' edits of stt output.

    python scripts/build_profile.py [names...] [--corrections RUN_TAG]

Writes data/eval/<name>/profile.json (a PUT /v1/profiles body).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
DB = os.environ.get("AUTOLOGGER_DB", "postgresql://autologger:autologger@localhost:54329/autologger")
NOT_NAMES = {"crew", "clip", "music", "producer", "audience", "unknown", "speaker", "host", "guest", "caller",
             "ad", "ad read", "intro", "outro", "voice", "video", "both", "all", "everyone"}


def clean_title(t: str) -> str:
    t = re.sub(r"\s*\([^)]*\)", "", t).strip()
    return re.sub(r"^(guest|host|co-host|producer)\s*:\s*", "", t, flags=re.I).strip()


def is_name_label(t: str) -> bool:
    low = t.lower()
    return bool(t) and low not in NOT_NAMES and not re.match(r"^speaker\s*\d+$", low) and len(t) <= 40


STOP = {"i", "i'm", "i've", "i'll", "i'd", "ok", "okay", "oh", "yeah", "the", "a", "an", "and", "but", "so", "or",
        "mr", "mrs", "ms", "dr", "ep", "episode", "w", "with", "of", "in", "on", "at", "to", "for", "is", "it",
        "god", "jesus", "christ", "lord", "america", "american", "english", "youtube", "instagram", "twitter",
        "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february",
        "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"}
_WORD = re.compile(r"[A-Za-z][A-Za-z'’.-]*[A-Za-z]|[A-Z]")


def proper_nouns(texts: list[str], min_count: int, lower_corpus: list[str] | None = None) -> dict[str, int]:
    """Capitalized words and runs of them that are not sentence-initial, seen ≥ min_count times,
    whose lower-case form is rare in `lower_corpus` (so "Sober" in a title is not a name but
    "Kreischer" is). Returns span → count."""
    caps: dict[str, int] = defaultdict(int)
    for t in texts:
        toks = _WORD.findall(t)
        # sentence starts: after . ? ! or at the start
        starts = set()
        pos = 0
        for m in re.finditer(r"(^|[.?!]\s+)([A-Za-z])", t):
            starts.add(m.start(2))
        idx = []
        for m in _WORD.finditer(t):
            idx.append((m.group(0).replace("’", "'"), m.start() in starts))
        span: list[str] = []
        for tok, initial in [*idx, ("", True)]:
            if tok and tok[0].isupper() and not initial and tok.lower().strip("'.") not in STOP and len(tok) >= 3:
                span.append(tok.strip("."))
                continue
            if span:
                for k in range(len(span)):
                    caps[span[k]] += 1
                if 1 < len(span) <= 3:
                    caps[" ".join(span)] += 1
                span = []
            if tok and tok[0].isupper() and not initial:
                pass
        _ = pos, toks
    lower: Counter = Counter()
    for t in lower_corpus or []:
        lower.update(w for w in _WORD.findall(t) if w.islower())
    out = {}
    for w, c in caps.items():
        if c < min_count:
            continue
        if " " not in w and lower.get(w.lower(), 0) > 0.2 * c:
            continue
        out[w] = c
    return out


def title_terms(title: str, show_name: str) -> list[str]:
    """Capitalized spans in an episode title, minus the show's own name."""
    out = []
    show_low = show_name.lower()
    for part in re.split(r"[|:–—]|\bw/|\bwith\b|\bft\.?|\bfeat\.?", title):
        part = part.strip()
        if not part or part.lower() in show_low or show_low in part.lower():
            continue
        for m in re.finditer(r"(?:[A-Z][\w'’.-]+\s?){1,4}", part):
            span = m.group(0).strip().strip(".")
            if span.lower() not in STOP and not re.match(r"^(Ep|Episode)\b", span) and len(span) >= 3:
                out.append(span)
    return out


def show_vocab(cur, show_name: str, session_terms: list[str], show_terms: list[str],
               sources: set[str] | None = None, title: str = "", raw_session: str = "") -> list[dict]:
    sources = sources if sources is not None else {"wiki", "speakers"}
    weights: dict[str, float] = {}
    cased: dict[str, str] = {}

    def add(term: str, w: float) -> None:
        term = term.strip()
        if not term or len(term) > 50:
            return
        k = term.lower()
        if weights.get(k, 0) < w:
            weights[k] = w
            cased[k] = term

    for t in [*session_terms, *show_terms]:
        add(t, 3)
    if "title" in sources:
        for t in title_terms(title, show_name):
            add(t, 3)
    if "edits" in sources or "topics" in sources:
        # the show's OTHER episodes (any team's copy), never this one
        cur.execute("select s.id from sessions s join shows sh on sh.id = s.show_id where sh.name = %s and s.title <> %s",
                    (show_name, title))
        others = [r[0] for r in cur.fetchall()]
        cur.execute("select text, edited from transcript_segments where session_id = any(%s)", (others,))
        rows = cur.fetchall()
        corpus = [t for t, _ in rows]
        if "edits" in sources:
            for w, _c in proper_nouns([t for t, e in rows if e], 2, corpus).items():
                add(w, 2)
        if "topics" in sources:
            cur.execute("select title from topics where session_id = any(%s)", (others,))
            for w in proper_nouns([r[0] for r in cur.fetchall()], 1, corpus):
                add(w, 1)
    if "comments" in sources and raw_session:
        cur.execute("select text from youtube_comments where session_id = %s", (raw_session,))
        texts = [r[0] for r in cur.fetchall()]
        for w in proper_nouns(texts, 3, texts):
            add(w, 1)
    if "wiki" not in sources:
        return [{"term": cased[k], "weight": w} for k, w in sorted(weights.items(), key=lambda kv: -kv[1])]
    cur.execute(
        "select w.kind, w.title, w.aliases from wiki_pages w left join shows sh on sh.id = w.show_id "
        "where w.deleted_at is null and w.kind in ('person','bit','topic') and "
        "(sh.name = %s or (w.team_id is not null and w.team_id in (select team_id from shows where name = %s)))",
        (show_name, show_name))
    for kind, title, aliases in cur.fetchall():
        names = [clean_title(title), *[clean_title(a) for a in aliases or []]]
        for n in names:
            if kind == "person":
                add(n, 2)
            elif len(n.split()) <= 3:
                add(n, 1)
    if "speakers" not in sources:
        return [{"term": cased[k], "weight": w} for k, w in sorted(weights.items(), key=lambda kv: -kv[1])]
    cur.execute(
        "select t.speaker, count(*) from transcript_segments t join sessions s on s.id = t.session_id "
        "join shows sh on sh.id = s.show_id where sh.name = %s and t.edited group by 1", (show_name,))
    for spk, n in cur.fetchall():
        lab = clean_title(spk)
        if is_name_label(lab) and n >= 2:
            add(lab, 2)
    return [{"term": cased[k], "weight": w} for k, w in sorted(weights.items(), key=lambda kv: -kv[1])]


def learned_corrections(names: list[str], vocab: list[dict], tag: str) -> list[dict]:
    """heard → meant pairs from runs of the given episodes against their corrected transcripts."""
    import difflib

    from evaluate import norm_tokens

    terms = {tuple(norm_tokens(v["term"])): v["term"] for v in vocab if norm_tokens(v["term"])}
    by_first = defaultdict(list)
    for toks in terms:
        by_first[toks[0]].append(toks)
    pairs: Counter = Counter()
    for n in names:
        run_p = ROOT / f"data/runs/{tag}_{n}.json"
        ref_p = ROOT / f"data/eval/{n}/clean.json"
        if not run_p.exists() or not ref_p.exists():
            continue
        w = json.loads(run_p.read_text())["words"]
        ref = json.loads(ref_p.read_text())["segments"]
        hyp_tok, hyp_raw = [], []
        for t in w["text"]:
            for x in norm_tokens(t):
                hyp_tok.append(x)
                hyp_raw.append(t)
        ref_tok = [x for s in ref for x in norm_tokens(s["text"])]
        sm = difflib.SequenceMatcher(a=ref_tok, b=hyp_tok, autojunk=False)
        for tag_, a0, a1, b0, b1 in sm.get_opcodes():
            if tag_ != "replace" or a1 - a0 > 4 or b1 - b0 > 4:
                continue
            seg = tuple(ref_tok[a0:a1])
            for toks in by_first.get(seg[0], []):
                if seg == toks:
                    heard = " ".join(dict.fromkeys(hyp_raw[b0:b1])).strip(".,!?;:")
                    if heard and heard.lower() != terms[toks].lower():
                        pairs[(heard.lower(), terms[toks])] += 1
    # Keep pairs seen at least twice, and never a "heard" that is a common word on its own.
    # A "heard" that is an ordinary word or another vocabulary term would rewrite correct text
    # ("skull" in "Laughing Skull", "rogan" → "Rogaine"): keep only heard forms that are rare as
    # lower-case words in the show's reference transcripts and are not vocabulary themselves.
    lower: Counter = Counter()
    for n in names:
        ref_p = ROOT / f"data/eval/{n}/deepgram.json"
        if ref_p.exists():
            for sg in json.loads(ref_p.read_text())["segments"]:
                lower.update(w for w in re.findall(r"[a-z][a-z']*", sg["text"]))
    vocab_low = {v["term"].lower() for v in vocab} | {t.lower() for v in vocab for t in v["term"].split()}
    out = []
    for (h, m), c in pairs.most_common():
        toks = h.split()
        if c < 2 or h in vocab_low or any(t in vocab_low for t in toks):
            continue
        if len(toks) == 1 and lower.get(h, 0) >= 3:
            continue
        out.append({"heard": h, "meant": m})
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("names", nargs="*")
    ap.add_argument("--corrections", default="", help="run tag to learn corrections from (leave-one-out)")
    ap.add_argument("--sources", default="wiki,speakers,title,edits,topics,comments")
    ap.add_argument("--out-name", default="profile.json")
    a = ap.parse_args()
    ev = ROOT / "data/eval"
    names = a.names or sorted(p.name for p in ev.iterdir() if (p / "meta.json").exists())
    metas = {n: json.loads((ev / n / "meta.json").read_text()) for n in names}
    # Read-only before the first query: every transaction on this connection is read-only
    # (server-side default via the startup options, and psycopg's own flag).
    with psycopg.connect(DB, options="-c default_transaction_read_only=on") as conn:
        conn.read_only = True
        cur = conn.cursor()
        show_of: dict[str, str] = {}
        for n, m in metas.items():
            cur.execute("select sh.name, s.key_terms, sh.key_terms from sessions s join shows sh on sh.id = s.show_id "
                        "where s.id = %s", (m["rawSession"],))
            show, sterms, shterms = cur.fetchone()
            show_of[n] = show
            vocab = show_vocab(cur, show, sterms or [], shterms or [], set(a.sources.split(",")),
                               m.get("title", ""), m["rawSession"])
            profile: dict = {"vocabulary": vocab}
            if a.corrections:
                others = [o for o in names if o != n]
                same_show = [o for o in others if _show(cur, metas[o]) == show]
                profile["corrections"] = learned_corrections(same_show, vocab, a.corrections)
            (ev / n / a.out_name).write_text(json.dumps(profile, indent=1))
            print(n, show, len(vocab), "terms", len(profile.get("corrections", [])), "corrections")


def _show(cur, meta: dict) -> str:
    cur.execute("select sh.name from sessions s join shows sh on sh.id = s.show_id where s.id = %s", (meta["rawSession"],))
    return cur.fetchone()[0]


if __name__ == "__main__":
    main()
