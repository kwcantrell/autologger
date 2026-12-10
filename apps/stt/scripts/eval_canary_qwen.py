"""Text-only trial of nvidia/canary-qwen-2.5b (NeMo SALM) on an episode, for the accurate-mode
comparison. Canary-Qwen takes ≤ 40 s per request and has no word timestamps, so the audio is cut
at quiet points into ~30 s pieces and only full-episode WER is comparable; each piece's words are
spread evenly over the piece so the run file still loads in evaluate.py (timing is approximate).

    python scripts/eval_canary_qwen.py data/eval/<name> --out data/runs/canaryqwen_<name>.json
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from stt.audio import decode, split_points  # noqa: E402
from stt.run_format import Run, Word  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("episode_dir")
    ap.add_argument("--out", required=True)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--terms", action="store_true", help="put meta.json key terms in the prompt")
    a = ap.parse_args()
    from nemo.collections.speechlm2.models import SALM

    d = Path(a.episode_dir)
    audio = decode(next(d.glob("audio.*")))
    terms = json.loads((d / "meta.json").read_text()).get("keyTerms", []) if a.terms else []
    t0 = time.time()
    m = SALM.from_pretrained("nvidia/canary-qwen-2.5b").bfloat16().eval().cuda()
    load = time.time() - t0
    cuts = [0.0, *split_points(audio, 30.0, search_sec=8.0), audio.duration]
    pieces = [(cuts[i], cuts[i + 1]) for i in range(len(cuts) - 1) if cuts[i + 1] - cuts[i] > 0.3]
    prompt = f"Transcribe the following: {m.audio_locator_tag}"
    if terms:
        prompt = f"Transcribe the following. Names and terms that may occur: {', '.join(terms)}. {m.audio_locator_tag}"
    torch.cuda.reset_peak_memory_stats()
    t1 = time.time()
    words: list[Word] = []
    for b in range(0, len(pieces), a.batch):
        batch = pieces[b:b + a.batch]
        xs = [torch.from_numpy(audio.samples[int(s * 16000):int(e * 16000)]) for s, e in batch]
        lens = torch.tensor([len(x) for x in xs])
        pad = torch.zeros(len(xs), int(lens.max()))
        for i, x in enumerate(xs):
            pad[i, :len(x)] = x
        with torch.inference_mode():
            ids = m.generate(prompts=[[{"role": "user", "content": prompt}]] * len(xs),
                             audios=pad.cuda(), audio_lens=lens.cuda(), max_new_tokens=256)
        for (s, e), row in zip(batch, ids):
            text = m.tokenizer.ids_to_text(row.cpu()).strip()
            toks = text.split()
            for k, t in enumerate(toks):
                ws = s + (e - s) * k / max(len(toks), 1)
                words.append(Word(t, ws, ws + (e - s) / max(len(toks), 1), 0.9))
    el = time.time() - t1
    run = Run("canary-qwen-2.5b", "trial", audio.duration, words=words)
    Path(a.out).write_text(json.dumps(run.to_dict(["words"])))
    stats = {"audioSec": round(audio.duration, 1), "processSec": round(el, 1), "rtf": round(el / audio.duration, 4),
             "loadSec": round(load, 1), "peakGpuGB": round(torch.cuda.max_memory_allocated() / 1e9, 1),
             "words": len(words), "speakers": 0}
    Path(a.out + ".stats.json").write_text(json.dumps(stats))
    print(json.dumps(stats))


if __name__ == "__main__":
    main()
