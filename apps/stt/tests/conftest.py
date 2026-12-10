"""Shared test helpers: a tiny HTTP server standing in for S3 presigned URLs and the AutoLogger
callback endpoint."""

from __future__ import annotations

import gzip
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parent / "fixtures"


class FakeS3:
    def __init__(self):
        self.files: dict[str, bytes] = {}
        self.puts: dict[str, bytes] = {}
        self.put_headers: dict[str, dict] = {}
        self.callbacks: list[tuple[dict, bytes]] = []
        self.got_callback = threading.Event()
        s = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                body = s.files.get(self.path)
                if body is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _read(self):
                return self.rfile.read(int(self.headers.get("Content-Length", 0)))

            def do_PUT(self):
                s.puts[self.path] = self._read()
                s.put_headers[self.path] = dict(self.headers)
                self.send_response(200)
                self.end_headers()

            def do_POST(self):
                s.callbacks.append((dict(self.headers), self._read()))
                s.got_callback.set()
                self.send_response(204)
                self.end_headers()

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def run_json(self, path: str) -> dict:
        return json.loads(gzip.decompress(self.puts[path]))


@pytest.fixture
def fake_s3():
    s = FakeS3()
    yield s
    s.server.shutdown()


# Generated from AutoLogger's zod contract (npm run schema -w @autologger/transcripts).
SCHEMA_PATH = Path(__file__).resolve().parents[3] / "packages" / "transcripts" / "schema" / "transcript-run.v1.json"


def assert_schema_valid(run: dict) -> None:
    """Validate against packages/transcripts/schema/transcript-run.v1.json (generated from the zod
    contract AutoLogger reads runs with) plus the cross-field checks of validate_run."""
    import jsonschema

    from stt.run_format import validate_run

    jsonschema.validate(run, json.loads(SCHEMA_PATH.read_text()))
    assert validate_run(run) == []
