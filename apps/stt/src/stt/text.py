"""Word-level text adaptation from a team profile: corrections ("heard" → "meant"), vocabulary
`soundsLike` spellings, key-term casing and the key-term flag.

Show replacement `rules` are applied by AutoLogger (as edits in its read model, accepted in
CONTRACT-NOTES.md); here they only contribute their replacement text as biasing phrases.

Everything works on the word list so timings stay attached: a replaced run of words gets the
time span of the words it replaces, split across the new words by character length.
"""

from __future__ import annotations

import os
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
    """Corrections, then vocabulary soundsLike spellings. Show `rules` are not applied: AutoLogger
    owns them (CONTRACT-NOTES.md, accepted)."""
    if not profile:
        return []
    reps: list[Replacement] = []
    for c in profile.get("corrections") or []:
        reps.append(Replacement(tokens(c["heard"]), c["meant"], True, True, f"correction:{c['heard']}"))
    for v in profile.get("vocabulary") or []:
        for s in v.get("soundsLike") or []:
            reps.append(Replacement(tokens(s), v["term"], True, False, f"soundsLike:{s}"))
    return [r for r in reps if r.find]


def key_terms(profile: dict | None, session_terms: list[str] | None) -> list[str]:
    """Phrases to bias decoding toward: session terms first (the most specific), then profile
    vocabulary by weight, then the replacement text of literal show rules (what the show wants
    written, e.g. a name a rule fixes)."""
    out: list[str] = []
    seen: set[str] = set()
    vocab = sorted((profile or {}).get("vocabulary") or [], key=lambda v: -float(v.get("weight", 1)))
    rule_terms = [r.get("replace", "") for r in (profile or {}).get("rules") or [] if not r.get("regex")]
    for t in [*(session_terms or []), *(v["term"] for v in vocab), *rule_terms]:
        t = t.strip()
        if t and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out


SNAP_NAMES = os.environ.get("STT_SNAP_NAMES", "1") == "1"  # off for experiments

COMMON = {"the", "and", "that", "this", "with", "from", "have", "what", "when", "where", "there", "their", "they",
          "about", "would", "could", "should", "like", "just", "know", "think", "right", "yeah", "okay", "show",
          "story", "house", "comedy", "store", "cave", "bears", "mom's", "your", "talks", "hour", "history",
          "trippin", "studios", "doctor", "uncle", "jesus", "christ", "texas", "religion", "judaism"}


def _name_tokens(terms: list[str]) -> dict[str, str]:
    """Proper-noun tokens of the key terms (capitalized, ≥ 4 letters, not common words):
    lower-case form → spelling."""
    out: dict[str, str] = {}
    for t in terms:
        for tok in t.split():
            core = norm(tok)
            core_cased = _LEAD.sub("", _TRAIL.sub("", tok))
            if len(core) >= 4 and core_cased[:1].isupper() and core not in COMMON and core.replace("'", "").isalpha():
                out.setdefault(core, core_cased)
    return out


def _similar(a: str, b: str) -> float:
    """Spelling similarity for name snapping: Jaro-Winkler, accepted when the Metaphone codes match
    (sounds alike) at ≥ 0.84 or when the spellings are nearly equal (≥ 0.93)."""
    import jellyfish

    jw = jellyfish.jaro_winkler_similarity(a, b)
    if jw >= 0.93 or (jw >= 0.84 and jellyfish.metaphone(a) == jellyfish.metaphone(b)):
        return jw
    return 0.0


def snap_names(words: list[Word], terms: list[str]) -> list[Word]:
    """Respell capitalized mid-sentence words (and capitalized pairs, "Lee Ann") that look and
    sound like a key-term name but are spelled differently: "Leanne" → "LeeAnn", "Kreisher" →
    "Kreischer". Left alone: sentence-initial words, words shorter than 4 letters, words that also
    occur in lower case in the same transcript (ordinary words: "Like", "Well", "God"), and
    variants of each other ("Tom"/"Tommy", "Frank"/"Frank's")."""
    names = _name_tokens(terms)
    if not names:
        return words
    lower_seen = {w.text.strip(".,!?;:\"'()").lower() for w in words if w.text[:1].islower()}

    def variant(a: str, b: str) -> bool:
        return a.startswith(b) or b.startswith(a)

    out: list[Word] = []
    i = 0
    while i < len(words):
        w = words[i]
        core = _LEAD.sub("", _TRAIL.sub("", w.text))
        low = core.lower()
        initial = i == 0 or words[i - 1].text.endswith((".", "?", "!", "…"))
        cand = None
        span = 1
        if (core[:1].isupper() and not initial and low not in names and low not in lower_seen
                and low.replace("'", "").isalpha()):
            best = (0.0, "")
            if len(low) >= 4:
                best = max(((_similar(low, n), n) for n in names if not variant(low, n)), default=(0.0, ""))
            if best[0] > 0:
                cand = names[best[1]]
            elif i + 1 < len(words):
                nxt = _LEAD.sub("", _TRAIL.sub("", words[i + 1].text))
                if nxt[:1].isupper() and not _TRAIL.search(w.text) and nxt.lower() not in lower_seen:
                    joined = low + nxt.lower()
                    best = max(((_similar(joined, n), n) for n in names), default=(0.0, ""))
                    if best[0] >= 0.9:
                        cand, span = names[best[1]], 2
        if cand is None:
            out.append(w)
            i += 1
            continue
        last = words[i + span - 1]
        trail = _TRAIL.search(last.text)
        lead = _LEAD.match(w.text)
        text = (lead.group(0) if lead else "") + cand + (trail.group(0) if trail else "")
        out.append(Word(text, w.start, last.end, min(x.conf for x in words[i:i + span]), w.spk, w.chan,
                        word_flags(text, True)))
        i += span
    return out


def adapt(words: list[Word], profile: dict | None, session_terms: list[str] | None) -> list[Word]:
    words, _ = apply_replacements(words, profile_replacements(profile))
    terms = key_terms(profile, session_terms)
    if SNAP_NAMES:
        words = snap_names(words, terms)
    return flag_keyterms(words, terms)

