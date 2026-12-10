"""Download a Hugging Face model repo into a local directory with parallel HTTP range requests.

The hf_xet client stalls on this machine (aarch64) for very large files and plain
`hf_hub_download` refuses files over 50 GB, so large files are fetched here in parallel ranges
(resumable: finished parts are kept).

    python scripts/fetch_model.py nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B data/models/nemotron-3.5-transcribe
"""

from __future__ import annotations

import argparse
import concurrent.futures as cf
import os
import sys
import time
from pathlib import Path

import httpx

os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
PART = 256 << 20


def files(repo: str) -> list[tuple[str, int]]:
    r = httpx.get(f"https://huggingface.co/api/models/{repo}/tree/main?recursive=true", timeout=30)
    r.raise_for_status()
    return [(f["path"], int(f.get("size", 0))) for f in r.json() if f["type"] == "file"]


def fetch_range(url: str, dest: Path, start: int, end: int) -> int:
    part = dest.with_name(f"{dest.name}.part{start}")
    want = end - start + 1
    if part.exists() and part.stat().st_size == want:
        return want
    for attempt in range(6):
        try:
            with httpx.stream("GET", url, headers={"Range": f"bytes={start}-{end}"}, follow_redirects=True,
                              timeout=httpx.Timeout(30, read=120)) as r:
                r.raise_for_status()
                with open(part, "wb") as f:
                    for chunk in r.iter_bytes(1 << 20):
                        f.write(chunk)
            if part.stat().st_size == want:
                return want
        except httpx.HTTPError:
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"range {start}-{end} failed")


def fetch_file(repo: str, path: str, size: int, out: Path, workers: int) -> None:
    dest = out / path
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size == size:
        return
    url = f"https://huggingface.co/{repo}/resolve/main/{path}"
    if size < PART:
        r = httpx.get(url, follow_redirects=True, timeout=120)
        r.raise_for_status()
        dest.write_bytes(r.content)
        return
    ranges = [(s, min(s + PART, size) - 1) for s in range(0, size, PART)]
    done = 0
    t = time.time()
    with cf.ThreadPoolExecutor(workers) as ex:
        for n in ex.map(lambda r: fetch_range(url, dest, *r), ranges):
            done += n
            print(f"\r{path}: {done / 1e9:.1f}/{size / 1e9:.1f} GB {done / 1e6 / (time.time() - t):.0f} MB/s",
                  end="", file=sys.stderr, flush=True)
    with open(dest, "wb") as f:
        for s, _e in ranges:
            p = dest.with_name(f"{dest.name}.part{s}")
            f.write(p.read_bytes())
            p.unlink()
    print(file=sys.stderr)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("repo")
    ap.add_argument("out")
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--skip", nargs="*", default=[], help="path prefixes to skip")
    a = ap.parse_args()
    out = Path(a.out)
    for path, size in sorted(files(a.repo), key=lambda x: x[1]):
        if any(path.startswith(s) for s in a.skip):
            continue
        fetch_file(a.repo, path, size, out, a.workers)
        print(f"{path} {size / 1e6:.1f} MB", flush=True)


if __name__ == "__main__":
    main()
