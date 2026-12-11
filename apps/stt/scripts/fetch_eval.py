"""Copy evaluation audio and reference transcripts out of a local AutoLogger dev stack (read-only:
SELECTs and S3 GETs only) into data/eval/<name>/.

    S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… python scripts/fetch_eval.py name=ses_raw[:ses_clean] ...

For each episode it writes:
  audio.<ext>         the session's audio (first audio segment)
  deepgram.json       raw Deepgram segments of `ses_raw` (start, end, speaker, text, words)
  clean.json          segments of `ses_clean` (agent-corrected copy of the same episode), when given
  meta.json           title and key terms (session terms first, then the show's: what Deepgram got)

Credentials come from the environment (or AutoLogger's .env via --env-file); nothing is stored.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import boto3
import psycopg

DB = os.environ.get("AUTOLOGGER_DB", "postgresql://autologger:autologger@localhost:54329/autologger")
EXT = {"audio/mp4": "m4a", "audio/webm": "webm", "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/wav": "wav"}


def load_env(path: str) -> None:
    for line in Path(path).read_text().splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            k = k.strip()
            if k in ("S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY") and k not in os.environ:
                os.environ[k] = v.strip().strip('"').strip("'")


def segments(cur, session_id: str) -> list[dict]:
    cur.execute(
        "select t.start_sec, t.end_sec, t.speaker, t.text, t.words, t.edited, a.start_sec "
        "from transcript_segments t join audio_segments a on a.id = t.audio_segment_id "
        "where t.session_id = %s order by t.start_sec", (session_id,))
    return [{"start": s - off, "end": e - off, "speaker": sp, "text": tx, "words": w or [], "edited": ed}
            for s, e, sp, tx, w, ed, off in cur.fetchall()]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("episodes", nargs="+", help="name=ses_raw[:ses_clean]")
    ap.add_argument("--out", default="data/eval")
    ap.add_argument("--env-file", default="")
    a = ap.parse_args()
    if a.env_file:
        load_env(a.env_file)
    s3 = boto3.client("s3", endpoint_url=os.environ.get("S3_ENDPOINT", "http://localhost:9000"),
                      region_name="us-east-1", aws_access_key_id=os.environ["S3_ACCESS_KEY_ID"],
                      aws_secret_access_key=os.environ["S3_SECRET_ACCESS_KEY"],
                      config=boto3.session.Config(s3={"addressing_style": "path"}))
    # Read-only before the first query: every transaction on this connection is read-only
    # (server-side default via the startup options, and psycopg's own flag).
    # AutoLogger keeps its own tables in `public` and the kernel's and modules' in their own Postgres
    # schemas (transcripts.transcript_segments, media.audio_segments); a plain connection only
    # searches `public`, so name them all.
    with psycopg.connect(
        DB,
        options="-c default_transaction_read_only=on -c search_path=public,kernel,media,transcripts",
    ) as conn:
        conn.read_only = True
        cur = conn.cursor()
        for spec in a.episodes:
            name, ids = spec.split("=", 1)
            raw, _, clean = ids.partition(":")
            d = Path(a.out) / name
            d.mkdir(parents=True, exist_ok=True)
            cur.execute("select object_key, mime_type, duration_sec from audio_segments where session_id = %s "
                        "order by start_sec limit 1", (raw,))
            key, mime, dur = cur.fetchone()
            ext = EXT.get(mime.split(";")[0], "bin")
            dest = d / f"audio.{ext}"
            if not dest.exists():
                s3.download_file(os.environ.get("S3_BUCKET", "autologger"), key, str(dest))
            cur.execute("select s.title, s.key_terms, sh.key_terms from sessions s join shows sh on sh.id = s.show_id "
                        "where s.id = %s", (raw,))
            title, sterms, shterms = cur.fetchone()
            (d / "meta.json").write_text(json.dumps({"title": title, "rawSession": raw, "cleanSession": clean or None,
                                                     "keyTerms": [*(sterms or []), *(shterms or [])]}))
            (d / "deepgram.json").write_text(json.dumps({"session": raw, "durationSec": dur, "segments": segments(cur, raw)}))
            if clean:
                (d / "clean.json").write_text(json.dumps({"session": clean, "segments": segments(cur, clean)}))
            print(name, dest, f"{dur:.0f}s")


if __name__ == "__main__":
    main()
