#!/usr/bin/env python3
"""Lightweight, memory-bounded HTTP server for SlopTotal Plagiarism Check.

Runs on 127.0.0.1:8095 (proxied by wake_proxy.py at /api/plagiarism/* with zero Docker wake).
"""

from __future__ import annotations

import json
import os
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from plagiarism_engine import DEFAULT_DB_PATH, check_plagiarism, get_stats

HOST = os.getenv("PLAGIARISM_HOST", "127.0.0.1")
PORT = int(os.getenv("PLAGIARISM_PORT", "8095"))
DB_PATH = Path(os.getenv("PLAGIARISM_DB_PATH", str(DEFAULT_DB_PATH)))
MAX_TEXT_CHARS = 120000


def _is_indexer_running() -> bool:
    try:
        out = subprocess.check_output(["pgrep", "-f", "plagiarism_indexer.py"], timeout=2)
        return bool(out.strip())
    except Exception:
        return False


class PlagiarismHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        pass

    def _send_json(self, code: int, obj: dict) -> None:
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path in ("/api/plagiarism/stats", "/stats", "/health"):
            st = get_stats(DB_PATH)
            st["indexing_active"] = _is_indexer_running()
            self._send_json(200, st)
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if path not in ("/api/plagiarism/check", "/check"):
            self._send_json(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 2 * 1024 * 1024:
                self._send_json(400, {"error": "Invalid request body size"})
                return
            req = json.loads(self.rfile.read(length).decode("utf-8"))
            text = str(req.get("text") or "")
            if len(text.strip()) < 20:
                self._send_json(400, {"error": "Please enter at least 20 characters."})
                return
            if len(text) > MAX_TEXT_CHARS:
                text = text[:MAX_TEXT_CHARS]
            ref_text = str(req.get("reference_text") or "")[:MAX_TEXT_CHARS]
            sources = req.get("sources")
            if not isinstance(sources, list):
                sources = None
            min_match = max(8, min(30, int(req.get("min_match_chars") or 13)))
            enable_online = bool(req.get("enable_online", True))
            cross_lingual = bool(req.get("cross_lingual", True))
            result = check_plagiarism(
                text=text,
                db_path=DB_PATH,
                reference_text=ref_text,
                sources=sources,
                min_match_chars=min_match,
                enable_online=enable_online,
                cross_lingual=cross_lingual,
            )
            result["corpus_stats"]["indexing_active"] = _is_indexer_running()
            self._send_json(200, result)
        except Exception as e:
            self._send_json(500, {"error": f"Plagiarism check failed: {e}"})


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), PlagiarismHandler)
    server.daemon_threads = True
    print(f"[plagiarism] listening on http://{HOST}:{PORT} (db={DB_PATH})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
