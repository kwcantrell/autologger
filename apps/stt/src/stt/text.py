"""Word-level text adaptation from a team profile: corrections ("heard" → "meant"), vocabulary
`soundsLike` spellings, literal replacement rules, key-term casing and the key-term flag.

Everything works on the word list so timings stay attached: a replaced run of words gets the
time span of the words it replaces, split across the new words by character length.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from .run_format import FLAG_KEYTERM, Word, word_flags

_TRAIL = re.compile(r"[.,!?;:…\"')\]]+$")
_LEAD = re.compile(r"^[\"'(\[]+")


def norm(t: str) -> str:
    """Comparison form of one word: lower case, no surrounding punctuation."""
    return _LEAD.sub("", _TRAIL.sub("", t)).lower()


def tokens(phrase: str) -> list[str]:
    return [n for n in (norm(t) for t in phrase.split()) if n]


@dataclass
class Replacement:
    find: list[str]  # normalized tokens
    to: str  # replacement text as written (may be several words, or empty to delete)
    keyterm: bool = False
    preserve_case: bool = False
    source: str = ""


def _case_like(match: str, repl: str) -> str:
    """Capitalise a lower-case replacement when the match started with a capital (as AutoLogger's
    preserveCase rules do); a replacement with inner capitals goes in as written."""
    if not repl or any(c.isupper() for c in repl[1:]):
        return repl
    if match[:1].isupper() and repl[:1].islower():
        return repl[0].upper() + repl[1:]
    return repl


def apply_replacements(words: list[Word], reps: list[Replacement]) -> tuple[list[Word], dict[str, int]]:
    """Apply replacements left to right, longest match first at each position. Returns the new
    word list and how often each replacement (by `source`) applied."""
    if not reps or not words:
        return words, {}
    by_first: dict[str, list[Replacement]] = {}
    for r in reps:
        if r.find:
            by_first.setdefault(r.find[0], []).append(r)
    for lst in by_first.values():
        lst.sort(key=lambda r: -len(r.find))
    normed = [norm(w.text) for w in words]
    out: list[Word] = []
    counts: dict[str, int] = {}
    i = 0
    while i < len(words):
        hit = None
        for r in by_first.get(normed[i], ()):
            n = len(r.find)
            if normed[i:i + n] == r.find:
                hit = r
                break
        if hit is None:
            out.append(words[i])
            i += 1
            continue
        n = len(hit.find)
        span = words[i:i + n]
        counts[hit.source] = counts.get(hit.source, 0) + 1
        text = _case_like(span[0].text, hit.to) if hit.preserve_case else hit.to
        # Keep sentence punctuation that followed the last replaced word.
        trail = _TRAIL.search(span[-1].text)
        new = text.split()
        if new and trail and not _TRAIL.search(new[-1]):
            new[-1] += trail.group(0)
        if new:
            start, end = span[0].start, span[-1].end
            total = sum(len(t) for t in new) or 1
            t = start
            conf = min(w.conf for w in span)
            for tok in new:
                d = (end - start) * len(tok) / total
                out.append(Word(tok, t, t + d, conf, span[0].spk, span[0].chan,
                                word_flags(tok, hit.keyterm)))
                t += d
        i += n
    return out, counts


def flag_keyterms(words: list[Word], terms: list[str]) -> list[Word]:
    """Set FLAG_KEYTERM on words that spell a key term and give them the term's casing
    ("dr. ng" → "Dr. Ng"). Matching ignores case and surrounding punctuation."""
    tl = sorted({tuple(tokens(t)): t for t in terms if tokens(t)}.items(), key=lambda kv: -len(kv[0]))
    if not tl:
        return words
    normed = [norm(w.text) for w in words]
    i = 0
    while i < len(words):
        for toks, term in tl:
            n = len(toks)
            if tuple(normed[i:i + n]) == toks:
                written = term.split()
                if len(written) == n:
                    for k in range(n):
                        w = words[i + k]
                        trail = _TRAIL.search(w.text)
                        lead = _LEAD.match(w.text)
                        core = written[k]
                        if trail and not core.endswith(trail.group(0)):
                            core += trail.group(0)
                        if lead:
                            core = lead.group(0) + core
                        w.text = core
                        w.flags |= FLAG_KEYTERM
                i += n - 1
                break
        i += 1
    return words


def profile_replacements(profile: dict | None) -> list[Replacement]:
    """Corrections, vocabulary soundsLike spellings and literal rules, in that order of
    precedence. Regex rules are not applied here (see CONTRACT-NOTES.md)."""
    if not profile:
        return []
    reps: list[Replacement] = []
    for c in profile.get("corrections") or []:
        reps.append(Replacement(tokens(c["heard"]), c["meant"], True, True, f"correction:{c['heard']}"))
    for v in profile.get("vocabulary") or []:
        for s in v.get("soundsLike") or []:
            reps.append(Replacement(tokens(s), v["term"], True, False, f"soundsLike:{s}"))
    for r in profile.get("rules") or []:
        if r.get("regex"):
            continue
        # Literal rules are matched on whole words here; AutoLogger's rules may also match inside
        # words (wholeWord false), which AutoLogger can keep applying in its read model.
        reps.append(Replacement(tokens(r["find"]), r.get("replace", ""), False,
                                r.get("preserveCase", True) and not r.get("caseSensitive"),
                                f"rule:{r['find']}"))
    return [r for r in reps if r.find]


def key_terms(profile: dict | None, session_terms: list[str] | None) -> list[str]:
    """Session terms first (they are the most specific), then profile vocabulary by weight."""
    out: list[str] = []
    seen: set[str] = set()
    vocab = sorted((profile or {}).get("vocabulary") or [], key=lambda v: -float(v.get("weight", 1)))
    for t in [*(session_terms or []), *(v["term"] for v in vocab)]:
        t = t.strip()
        if t and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out


def adapt(words: list[Word], profile: dict | None, session_terms: list[str] | None) -> list[Word]:
    words, _ = apply_replacements(words, profile_replacements(profile))
    return flag_keyterms(words, key_terms(profile, session_terms))
