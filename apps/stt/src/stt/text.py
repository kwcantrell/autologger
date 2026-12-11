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


def _plain_cap(tok: str) -> bool:
    """"Because", "Claude": capitalized, the rest lower case, letters only (no "MCP", "OpenClaw",
    "GPT-5"). Such a word is a name or an ordinary word at a sentence start; only use tells."""
    return len(tok) > 1 and tok[0].isupper() and tok[1:].islower() and tok.replace("'", "").isalpha()


def _usage(words: list[Word]) -> tuple[dict[str, int], dict[str, int]]:
    """How the ASR wrote each word: lower-case count and capitalized mid-sentence count."""
    lower: dict[str, int] = {}
    cap: dict[str, int] = {}
    for i, w in enumerate(words):
        core = _LEAD.sub("", _TRAIL.sub("", w.text))
        if not core:
            continue
        k = core.lower()
        if core[:1].islower():
            lower[k] = lower.get(k, 0) + 1
        elif i > 0 and not words[i - 1].text.endswith((".", "?", "!", "…")):
            cap[k] = cap.get(k, 0) + 1
    return lower, cap


def flag_keyterms(words: list[Word], terms: list[str]) -> list[Word]:
    """Set FLAG_KEYTERM on words that spell a key term and give them the term's casing
    ("dr. ng" → "Dr. Ng"). Matching ignores case and surrounding punctuation.

    Casing is only applied where it is safe: a lower-case term ("agent") never lowers a word, a
    sentence-case phrase ("Cost and latency") keeps the word's casing for its first word, and a
    one-word term in plain capitals ("Because", "Data", from a profile that took sentence starts
    for names) recases nothing when the transcript writes the word in lower case more often than
    capitalized mid-sentence: that word is an ordinary word, so those occurrences are not flagged."""
    tl = sorted({tuple(tokens(t)): t for t in terms if tokens(t)}.items(), key=lambda kv: -len(kv[0]))
    if not tl:
        return words
    lower, cap = _usage(words)
    normed = [norm(w.text) for w in words]
    i = 0
    while i < len(words):
        for toks, term in tl:
            n = len(toks)
            if tuple(normed[i:i + n]) == toks:
                written = term.split()
                if len(written) == n:
                    if (n == 1 and _plain_cap(written[0]) and words[i].text[:1].islower()
                            and lower.get(toks[0], 0) > cap.get(toks[0], 0)):
                        break  # an ordinary word here, not the name
                    sentence_case = n > 1 and any(t[:1].islower() for t in written[1:])
                    for k in range(n):
                        w = words[i + k]
                        trail = _TRAIL.search(w.text)
                        lead = _LEAD.match(w.text)
                        core = written[k]
                        cur = _LEAD.sub("", _TRAIL.sub("", w.text))
                        if core.islower() or (k == 0 and sentence_case and _plain_cap(core)):
                            core = cur  # keep the word's own casing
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


def snap_phrases(words: list[Word], terms: list[str]) -> list[Word]:
    """Respell a run of words that matches a multi-word key term in every word but one or two
    names that sound alike ("cloud code" / "Cloud Code" → "Claude Code", "Claus Desktop" →
    "Claude Desktop"). At least one word must match exactly, and each differing word must be a
    name token of the term (capitalized, ≥ 4 letters, not common) that sounds like it. Unlike
    `snap_names` this also fixes lower-case and sentence-initial words: the matching neighbour
    makes the phrase specific enough."""
    multi = []
    for t in terms:
        written = t.split()
        toks = tokens(t)
        if 2 <= len(toks) <= 4 and len(written) == len(toks):
            multi.append((toks, written, _name_tokens([t])))
    if not multi:
        return words
    multi.sort(key=lambda m: -len(m[0]))
    normed = [norm(w.text) for w in words]
    out: list[Word] = []
    i = 0
    while i < len(words):
        hit = None
        for toks, written, names in multi:
            n = len(toks)
            got = normed[i:i + n]
            if len(got) < n or got == toks or not any(a == b for a, b in zip(got, toks)):
                continue
            if all(a == b or (b in names and a.isalpha() and len(a) >= 4 and _similar(a, b) > 0)
                   for a, b in zip(got, toks)):
                hit = (n, written)
                break
        if hit is None:
            out.append(words[i])
            i += 1
            continue
        n, written = hit
        for k in range(n):
            w = words[i + k]
            trail = _TRAIL.search(w.text)
            lead = _LEAD.match(w.text)
            text = (lead.group(0) if lead else "") + written[k] + (trail.group(0) if trail else "")
            out.append(Word(text, w.start, w.end, w.conf, w.spk, w.chan, word_flags(text, True)))
        i += n
    return out


# Pieces of a split name further apart than this (seconds) are separate words.
JOIN_GAP_SEC = 0.5


def _pieces(span: list[Word]) -> list[str]:
    """The letters of each word of a span, as written; a single hyphenated word gives its parts."""
    texts = span[0].text.split("-") if len(span) == 1 else [w.text for w in span]
    return [re.sub(r"[^A-Za-z]", "", t) for t in texts]


def join_compounds(words: list[Word], terms: list[str]) -> list[Word]:
    """Respell a one-word name that the ASR split into two or three words, or hyphenated: "Data
    Dog" → "Datadog", "open claw" / "open-claw" → "OpenClaw", "Claude MD" → "CLAUDE.md".

    Only one-word key terms with a capital letter, at least 6 letters, at most one other character
    and no hyphen ("Claude-built" would join "that Claude built"). The words' letters must spell
    the term (any case), each piece with 2+ letters and no punctuation between them, and either
    every piece is capitalized (the ASR took it for a name) or the pieces split where the term's
    own capitals do ("open claw" for "OpenClaw"; not "a good man" for "Goodman"). The words must
    be one speaker's on one channel, at most JOIN_GAP_SEC apart, with no quote or bracket before
    a later one; a span that spells a multi-word or hyphenated key term as written is kept. The
    joined word spans the pieces' times and takes their lowest confidence."""
    kept = {norm(t) for t in terms if " " in t.strip() or "-" in t.strip()}
    names: dict[str, str] = {}
    for t in terms:
        t = t.strip()
        letters = re.sub(r"[^A-Za-z]", "", t)
        if (" " not in t and "-" not in t and len(letters) >= 6 and any(c.isupper() for c in t)
                and len(letters) >= len(t) - 1):
            names.setdefault(letters.lower(), t)
    if not names:
        return words

    def joins(span: list[Word]) -> str | None:
        if len(span) == 1 and "-" not in span[0].text.strip("-"):
            return None
        if any(_TRAIL.search(w.text) for w in span[:-1]) or any(_LEAD.match(w.text) for w in span[1:]):
            return None
        if any(w.spk != span[0].spk or w.chan != span[0].chan for w in span[1:]):
            return None
        if any(b.start - a.end > JOIN_GAP_SEC for a, b in zip(span, span[1:])):
            return None
        if norm(" ".join(w.text for w in span)) in kept or (len(span) == 1 and norm(span[0].text) in kept):
            return None
        inner = [_LEAD.sub("", _TRAIL.sub("", w.text)) for w in span]
        if any(not re.fullmatch(r"[A-Za-z]+(-[A-Za-z]+)*", t) for t in inner):
            return None
        pieces = _pieces(span)
        if len(pieces) < 2 or any(len(p) < 2 for p in pieces):
            return None
        term = names.get("".join(pieces).lower())
        if term is None:
            return None
        if all(p[:1].isupper() for p in pieces):
            return term
        letters = re.sub(r"[^A-Za-z]", "", term)
        humps = {k for k in range(1, len(letters)) if letters[k].isupper() and letters[k - 1].islower()}
        cuts, at = set(), 0
        for p in pieces[:-1]:
            at += len(p)
            cuts.add(at)
        return term if cuts <= humps else None

    out: list[Word] = []
    i = 0
    while i < len(words):
        hit, term = 0, None
        for n in (3, 2, 1):
            if i + n <= len(words) and (term := joins(words[i:i + n])):
                hit = n
                break
        if not hit:
            out.append(words[i])
            i += 1
            continue
        span = words[i:i + hit]
        trail = _TRAIL.search(span[-1].text)
        lead = _LEAD.match(span[0].text)
        text = (lead.group(0) if lead else "") + term + (trail.group(0) if trail else "")
        out.append(Word(text, span[0].start, span[-1].end, min(w.conf for w in span), span[0].spk, span[0].chan,
                        word_flags(text, True)))
        i += hit
    return out


def adapt(words: list[Word], profile: dict | None, session_terms: list[str] | None) -> list[Word]:
    words, _ = apply_replacements(words, profile_replacements(profile))
    terms = key_terms(profile, session_terms)
    if SNAP_NAMES:
        words = join_compounds(words, terms)
        words = snap_phrases(words, terms)
        words = snap_names(words, terms)
    return flag_keyterms(words, terms)

