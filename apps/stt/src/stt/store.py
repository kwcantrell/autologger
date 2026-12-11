"""Persistence: profiles and jobs in one SQLite file under STT_DATA_DIR.

Profiles are small JSON documents. Jobs keep their request, status and progress so a restart
re-queues work that was in flight.
"""

from __future__ import annotations

import json
import secrets
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

SCHEMA = """
create table if not exists profiles (
  id text primary key,
  version integer not null,
  body text not null,
  updated_at real not null
);
create table if not exists jobs (
  id text primary key,
  idem_key text unique,
  request text not null,
  status text not null,            -- queued | running | done | failed | cancelled
  progress real not null default 0,
  stage text,
  eta_sec real,
  error_code text,
  error_message text,
  model text,
  stats text,
  created_at real not null,
  started_at real,
  finished_at real,
  cancel_requested integer not null default 0
);
create index if not exists jobs_status on jobs(status, created_at);
"""

TERMINAL = ("done", "failed", "cancelled")

# Jobs run in lanes, one job at a time per lane: accurate jobs (a ~66 GB model that loads for
# minutes) have their own lane so they never hold up fast ones.
LANES = ("fast", "accurate")
_LANE_SQL = "(case when json_extract(request, '$.quality') = 'accurate' then 'accurate' else 'fast' end)"


def lane_of(request: dict[str, Any]) -> str:
    return "accurate" if request.get("quality") == "accurate" else "fast"


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self._db.execute("pragma journal_mode=wal")
        self._db.executescript(SCHEMA)
        self._lock = threading.Lock()

    def _q(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        with self._lock:
            cur = self._db.execute(sql, args)
            return cur.fetchall()

    # ---------------------------------------------------------------- profiles

    def put_profile(self, pid: str, body: dict[str, Any]) -> int:
        """Store a profile; returns its new version (1, 2, …). The version only moves when the
        content changes, so a debounced re-PUT of the same profile is a no-op."""
        text = json.dumps(body, sort_keys=True, separators=(",", ":"))
        with self._lock:
            row = self._db.execute("select version, body from profiles where id=?", (pid,)).fetchone()
            if row and row[1] == text:
                return int(row[0])
            v = (int(row[0]) + 1) if row else 1
            self._db.execute(
                "insert into profiles(id, version, body, updated_at) values(?,?,?,?) "
                "on conflict(id) do update set version=excluded.version, body=excluded.body, updated_at=excluded.updated_at",
                (pid, v, text, time.time()))
            return v

    def get_profile(self, pid: str) -> tuple[int, dict[str, Any]] | None:
        rows = self._q("select version, body from profiles where id=?", (pid,))
        if not rows:
            return None
        return int(rows[0][0]), json.loads(rows[0][1])

    def delete_profile(self, pid: str) -> bool:
        """Remove the profile with its voiceprints, corrections and vocabulary. Adapters built
        from it live under data/adapters/<id> and are removed by the caller."""
        with self._lock:
            cur = self._db.execute("delete from profiles where id=?", (pid,))
            return cur.rowcount > 0

    # -------------------------------------------------------------------- jobs

    def create_job(self, request: dict[str, Any], idem_key: str | None) -> tuple[str, bool]:
        """Returns (jobId, created). With an idempotency key already used, the existing job."""
        if idem_key:
            rows = self._q("select id from jobs where idem_key=?", (idem_key,))
            if rows:
                return rows[0][0], False
        jid = "job_" + secrets.token_hex(8)
        self._q("insert into jobs(id, idem_key, request, status, created_at) values(?,?,?,?,?)",
                (jid, idem_key, json.dumps(request), "queued", time.time()))
        return jid, True

    def get_job(self, jid: str) -> dict[str, Any] | None:
        rows = self._q("select id, request, status, progress, stage, eta_sec, error_code, error_message, "
                       "model, stats, created_at, started_at, finished_at, cancel_requested from jobs where id=?", (jid,))
        if not rows:
            return None
        r = rows[0]
        return {"id": r[0], "request": json.loads(r[1]), "status": r[2], "progress": r[3], "stage": r[4],
                "etaSec": r[5], "errorCode": r[6], "errorMessage": r[7], "model": r[8],
                "stats": json.loads(r[9]) if r[9] else None, "createdAt": r[10], "startedAt": r[11],
                "finishedAt": r[12], "cancelRequested": bool(r[13])}

    def next_queued(self, lane: str | None = None) -> str | None:
        """Claim the oldest queued job, of `lane` when given (marks it running)."""
        where = f" and {_LANE_SQL} = ?" if lane else ""
        with self._lock:
            row = self._db.execute(f"select id from jobs where status='queued'{where} order by created_at limit 1",
                                   (lane,) if lane else ()).fetchone()
            if not row:
                return None
            self._db.execute("update jobs set status='running', started_at=?, stage='starting' where id=?",
                             (time.time(), row[0]))
            return row[0]

    def queued_ahead(self, jid: str) -> int:
        """Jobs before `jid` in its lane, queued or running."""
        rows = self._q(f"select count(*) from jobs j, jobs me where me.id=? and j.status in ('queued','running') "
                       f"and j.created_at < me.created_at and {_LANE_SQL.replace('request', 'j.request')} = "
                       f"{_LANE_SQL.replace('request', 'me.request')}", (jid,))
        return int(rows[0][0])

    def update_job(self, jid: str, **fields: Any) -> None:
        cols = {"progress": "progress", "stage": "stage", "etaSec": "eta_sec", "status": "status",
                "errorCode": "error_code", "errorMessage": "error_message", "model": "model"}
        sets, args = [], []
        for k, v in fields.items():
            if k == "stats":
                sets.append("stats=?")
                args.append(json.dumps(v))
            elif k in cols:
                sets.append(f"{cols[k]}=?")
                args.append(v)
        if fields.get("status") in TERMINAL:
            sets.append("finished_at=?")
            args.append(time.time())
        if sets:
            self._q(f"update jobs set {', '.join(sets)} where id=?", (*args, jid))

    def request_cancel(self, jid: str) -> str | None:
        """Flag a job for cancellation. A queued job is cancelled at once; a running one stops at
        its next checkpoint. Returns the status after the call, or None for an unknown job."""
        with self._lock:
            row = self._db.execute("select status from jobs where id=?", (jid,)).fetchone()
            if not row:
                return None
            if row[0] == "queued":
                self._db.execute("update jobs set status='cancelled', cancel_requested=1, finished_at=? where id=?",
                                 (time.time(), jid))
                return "cancelled"
            if row[0] == "running":
                self._db.execute("update jobs set cancel_requested=1 where id=?", (jid,))
            return row[0]

    def cancel_requested(self, jid: str) -> bool:
        rows = self._q("select cancel_requested from jobs where id=?", (jid,))
        return bool(rows and rows[0][0])

    def requeue_interrupted(self) -> tuple[int, list[str]]:
        """Jobs left `running` by a crash or restart go back to the queue, except those whose
        cancel was requested: they end `cancelled`. Returns (requeued, cancelled job ids)."""
        with self._lock:
            now = time.time()
            ids = [r[0] for r in self._db.execute(
                "select id from jobs where status='running' and cancel_requested=1").fetchall()]
            self._db.execute("update jobs set status='cancelled', stage=null, finished_at=? "
                             "where status='running' and cancel_requested=1", (now,))
            n = self._db.execute("update jobs set status='queued', progress=0, stage=null "
                                 "where status='running'").rowcount
            return n, ids

    def purge_finished(self, older_than_sec: float) -> int:
        """Forget finished jobs (their requests hold presigned URLs and callback secrets)."""
        with self._lock:
            return self._db.execute("delete from jobs where status in ('done','failed','cancelled') and finished_at < ?",
                                    (time.time() - older_than_sec,)).rowcount
