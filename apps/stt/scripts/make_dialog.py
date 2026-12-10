"""Build a multi-speaker "conversation" from LibriSpeech utterances, with ground truth.

LibriSpeech (CC BY 4.0; audio from public-domain LibriVox recordings, text from public-domain
Project Gutenberg books) is read speech, so this tests timing, WER and speaker clustering, not
crosstalk or laughter.

    python scripts/make_dialog.py test_clean.parquet out_stem --speakers 3 --seconds 80

writes out_stem.webm (Opus, mono 48 kHz) and out_stem.json ({segments: [{start, end, speaker,
text}]}).
"""

from __future__ import annotations

import argparse
import io
import json
import random
import sys
from pathlib import Path

import av
import numpy as np
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from stt.audio import decode  # noqa: E402

SR = 16000


def decode_bytes(b: bytes) -> np.ndarray:
    tmp = io.BytesIO(b)
    with av.open(tmp) as c:
        rs = av.AudioResampler(format="flt", layout="mono", rate=SR)
        parts = [o.to_ndarray().reshape(-1) for f in c.decode(audio=0) for o in rs.resample(f)]
        parts += [o.to_ndarray().reshape(-1) for o in rs.resample(None)]
    return np.concatenate(parts)


def encode_opus(x: np.ndarray, path: Path) -> None:
    with av.open(str(path), "w", format="webm") as out:
        st = out.add_stream("libopus", rate=48000, layout="mono")
        st.bit_rate = 32000
        rs = av.AudioResampler(format="flt", layout="mono", rate=48000)
        step = SR  # 1 s frames in
        for i in range(0, len(x), step):
            fr = av.AudioFrame.from_ndarray(x[i:i + step].reshape(1, -1).astype(np.float32), format="flt", layout="mono")
            fr.sample_rate = SR
            for o in rs.resample(fr):
                for p in st.encode(o):
                    out.mux(p)
        for o in rs.resample(None):
            for p in st.encode(o):
                out.mux(p)
        for p in st.encode(None):
            out.mux(p)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("parquet")
    ap.add_argument("out_stem")
    ap.add_argument("--speakers", type=int, default=3)
    ap.add_argument("--seconds", type=float, default=80)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--max-chars", type=int, default=0, help="skip utterances with longer text")
    a = ap.parse_args()
    rnd = random.Random(a.seed)
    t = pq.read_table(a.parquet, columns=["audio", "text", "speaker_id"]).to_pandas()
    if a.max_chars:
        t = t[t.text.str.len() <= a.max_chars]
    spk_ids = sorted(t.speaker_id.unique().tolist())
    rnd.shuffle(spk_ids)
    chosen = spk_ids[: a.speakers]
    pools = {s: t[t.speaker_id == s].sample(frac=1, random_state=a.seed).to_dict("records") for s in chosen}
    audio: list[np.ndarray] = []
    segs = []
    pos = 0.0
    turn = 0
    while pos < a.seconds:
        s = chosen[turn % len(chosen)] if turn < len(chosen) else rnd.choice(chosen)
        if not pools[s]:
            break
        # One to three utterances per turn, like a person talking for a while.
        for _ in range(rnd.randint(1, 3)):
            if not pools[s]:
                break
            row = pools[s].pop()
            x = decode_bytes(row["audio"]["bytes"])
            segs.append({"start": round(pos, 3), "end": round(pos + len(x) / SR, 3),
                         "speaker": f"ls{s}", "text": row["text"].lower()})
            audio.append(x)
            pos += len(x) / SR
            gap = rnd.uniform(0.25, 0.6)
            audio.append(np.zeros(int(gap * SR), np.float32))
            pos += gap
        gap = rnd.uniform(0.4, 1.2)
        audio.append(np.zeros(int(gap * SR), np.float32))
        pos += gap
        turn += 1
    x = np.concatenate(audio)
    stem = Path(a.out_stem)
    stem.parent.mkdir(parents=True, exist_ok=True)
    encode_opus(x, stem.with_suffix(".webm"))
    dur = decode(stem.with_suffix(".webm")).duration
    stem.with_suffix(".json").write_text(json.dumps(
        {"source": "LibriSpeech test-clean (CC BY 4.0)", "durationSec": round(dur, 3),
         "speakers": [f"ls{s}" for s in chosen], "segments": segs}, indent=1))
    print(f"{stem}.webm {dur:.1f}s, {len(segs)} utterances, speakers {chosen}")


if __name__ == "__main__":
    main()
