"""Cheap non-lexical spans from the signal and the words: silence and dead air."""

from __future__ import annotations

import bisect

from ..audio import Audio, quiet_regions
from ..run_format import Span, Word

SILENCE_MIN_SEC = 1.0
DEAD_AIR_MIN_SEC = 5.0


def silence_spans(audio: Audio, words: list[Word]) -> list[Span]:
    """`silence`: the level stays far below the recording's speech level for ≥ 1 s and no word
    overlaps it. Stretches of ≥ 5 s become `dead_air` instead (what an editor cuts)."""
    starts = [w.start for w in words]
    out: list[Span] = []
    for s, e, db in quiet_regions(audio, SILENCE_MIN_SEC):
        # Trim the quiet stretch to the gap between words around it.
        i = bisect.bisect_left(starts, e)
        if i > 0 and words[i - 1].end > s:
            s = max(s, words[i - 1].end)
        if e - s < SILENCE_MIN_SEC:
            continue
        kind = "dead_air" if e - s >= DEAD_AIR_MIN_SEC else "silence"
        # conf: how far below -40 dBFS the stretch sits, as a rough 0.5..1
        conf = min(1.0, 0.5 + max(0.0, (-40 - db) / 40))
        out.append(Span(kind, s, e, conf=conf))
    return out
