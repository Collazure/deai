#!/usr/bin/env python3
"""Lightweight, memory-bounded HTTP server for SlopTotal Plagiarism Check.

Runs on 127.0.0.1:8095 (proxied by wake_proxy.py at /api/plagiarism/* with zero Docker wake).

Async job flow (mirrors the /detect UX): POST /check/start -> {job_id} immediately,
poll /check/progress?id=..., then GET /report?id=... once status is "done".
Reports are persisted to disk so a finished report survives service restarts and
direct links. The legacy synchronous POST /check is kept for scripts.
"""

from __future__ import annotations

import json
import os
import secrets
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from plagiarism_engine import DEFAULT_DB_PATH, check_plagiarism, get_stats

HOST = os.getenv("PLAGIARISM_HOST", "127.0.0.1")
PORT = int(os.getenv("PLAGIARISM_PORT", "8095"))
DB_PATH = Path(os.getenv("PLAGIARISM_DB_PATH", str(DEFAULT_DB_PATH)))
REPORTS_DIR = Path(os.getenv("PLAGIARISM_REPORTS_DIR", "/var/lib/sloptotal/plag_reports"))
MAX_TEXT_CHARS = 120000
MAX_ACTIVE_JOBS = 3          # extra submissions queue instead of piling onto the CPU
JOB_TTL_S = 24 * 3600        # in-memory bookkeeping; disk reports are swept separately
REPORT_TTL_S = 14 * 24 * 3600

_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()
_slots = threading.Semaphore(MAX_ACTIVE_JOBS)


def _is_indexer_running() -> bool:
    try:
        out = subprocess.check_output(["pgrep", "-f", "plagiarism_indexer.py"], timeout=2)
        return bool(out.strip())
    except Exception:
        return False


def _report_path(job_id: str) -> Path:
    # job ids are generated here (alnum + dash only) but stay defensive
    safe = "".join(c for c in job_id if c.isalnum() or c == "-")
    return REPORTS_DIR / f"{safe}.json"


def _sweep_old_reports() -> None:
    try:
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        cutoff = time.time() - REPORT_TTL_S
        for f in REPORTS_DIR.glob("*.json"):
            try:
                if f.stat().st_mtime < cutoff:
                    f.unlink()
            except OSError:
                pass
        with _jobs_lock:
            stale = [j for j, v in _jobs.items() if time.time() - v.get("created", 0) > JOB_TTL_S]
            for j in stale:
                _jobs.pop(j, None)
    except Exception:
        pass


def _validate_and_extract(req: dict) -> tuple[dict, str | None]:
    text = str(req.get("text") or "")
    if len(text.strip()) < 20:
        return {}, "Please enter at least 20 characters."
    if len(text) > MAX_TEXT_CHARS:
        text = text[:MAX_TEXT_CHARS]
    ref_text = str(req.get("reference_text") or "")[:MAX_TEXT_CHARS]
    sources = req.get("sources")
    if not isinstance(sources, list):
        sources = None
    try:
        min_match = max(8, min(30, int(req.get("min_match_chars") or 13)))
    except (TypeError, ValueError):
        min_match = 13
    raw_prefs = req.get("private_refs")
    private_refs = []
    if isinstance(raw_prefs, list):
        for pr in raw_prefs[:20]:
            if isinstance(pr, dict) and str(pr.get("text") or "").strip():
                private_refs.append({
                    "title": str(pr.get("title") or "Private Reference")[:160],
                    "text": str(pr.get("text") or "")[:300000],
                })
    params = {
        "text": text,
        "reference_text": ref_text,
        "private_refs": private_refs,
        "sources": sources,
        "min_match_chars": min_match,
        "enable_online": bool(req.get("enable_online", True)),
        "cross_lingual": bool(req.get("cross_lingual", True)),
    }
    return params, None


def _run_job(job_id: str, params: dict) -> None:
    def set_state(**kw) -> None:
        with _jobs_lock:
            job = _jobs.get(job_id)
            if job:
                job.update(kw)

    def progress_cb(pct: int, stage: str, detail: str = "") -> None:
        set_state(status="running", pct=min(94, int(pct)), stage=stage, detail=detail[:120])

    acquired = _slots.acquire(timeout=3600)
    if not acquired:
        set_state(status="error", error="Server busy, job expired in queue.", pct=0)
        return
    try:
        set_state(status="running", pct=2, stage="start", detail="")
        result = check_plagiarism(db_path=DB_PATH, progress_cb=progress_cb, **params)
        result["corpus_stats"]["indexing_active"] = _is_indexer_running()
        payload = {
            "job_id": job_id,
            "created": time.time(),
            "options": {k: v for k, v in params.items() if k not in ("text", "reference_text")},
            "rawText": params["text"],
            "refText": params["reference_text"],
            "data": result,
        }
        try:
            REPORTS_DIR.mkdir(parents=True, exist_ok=True)
            tmp = _report_path(job_id).with_suffix(".json.tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            tmp.replace(_report_path(job_id))
        except Exception:
            pass  # report persistence is best-effort; in-memory copy still serves
        set_state(status="done", pct=100, stage="done", detail="", result=payload)
    except Exception as e:
        set_state(status="error", error=str(e), pct=0)
    finally:
        _slots.release()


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

    def _query_id(self) -> str:
        qs = parse_qs(urlparse(self.path).query)
        return (qs.get("id") or [""])[0]

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path in ("/api/plagiarism/stats", "/stats", "/health"):
            st = get_stats(DB_PATH)
            st["indexing_active"] = _is_indexer_running()
            self._send_json(200, st)
            return
        if path in ("/api/plagiarism/check/progress", "/check/progress"):
            job_id = self._query_id()
            with _jobs_lock:
                job = _jobs.get(job_id)
            if not job:
                # Memory lost (restart)? A finished job's report file still answers.
                p = _report_path(job_id) if job_id else None
                if p and p.is_file():
                    self._send_json(200, {"status": "done", "pct": 100, "stage": "done"})
                else:
                    self._send_json(404, {"error": "Unknown job id"})
                return
            out = {k: job.get(k) for k in ("status", "pct", "stage", "detail", "error")}
            self._send_json(200, out)
            return
        if path in ("/api/plagiarism/report", "/report"):
            job_id = self._query_id()
            with _jobs_lock:
                job = dict(_jobs.get(job_id) or {})
            if job.get("status") == "done" and job.get("result"):
                self._send_json(200, {"status": "done", "report": job["result"]})
                return
            p = _report_path(job_id) if job_id else None
            if job.get("status") == "error":
                self._send_json(500, {"status": "error", "error": job.get("error") or "check failed"})
                return
            if p and p.is_file():
                try:
                    self._send_json(200, {"status": "done", "report": json.loads(p.read_text(encoding="utf-8"))})
                except Exception:
                    self._send_json(500, {"status": "error", "error": "corrupt report"})
                return
            if job.get("status") in ("queued", "running"):
                self._send_json(202, {"status": job["status"], "pct": job.get("pct", 0)})
                return
            self._send_json(404, {"error": "Report not found"})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if path in ("/api/plagiarism/extract-file", "/extract-file"):
            try:
                import base64 as _b64, io as _io, zipfile as _zf, xml.etree.ElementTree as _ET
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 16 * 1024 * 1024:
                    self._send_json(400, {"error": "Invalid file payload size"})
                    return
                req = json.loads(self.rfile.read(length).decode("utf-8"))
                fname = str(req.get("filename") or "file.txt")
                b64 = str(req.get("content_b64") or "")
                raw_bytes = _b64.b64decode(b64) if b64 else b""
                if fname.lower().endswith(".docx"):
                    with _zf.ZipFile(_io.BytesIO(raw_bytes)) as zf:
                        xml_bytes = zf.read("word/document.xml")
                    root = _ET.fromstring(xml_bytes)
                    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
                    paras = []
                    for p_el in root.findall(".//w:body/w:p", ns):
                        t = "".join(x.text or "" for x in p_el.findall(".//w:t", ns)).strip()
                        if t:
                            paras.append(t)
                    text = "\n".join(paras)
                else:
                    text = raw_bytes.decode("utf-8", errors="replace")
                self._send_json(200, {"filename": fname, "text": text, "chars": len(text)})
            except Exception as e:
                self._send_json(400, {"error": f"Failed to extract file: {e}"})
            return
        if path not in ("/api/plagiarism/check", "/check", "/api/plagiarism/check/start", "/check/start"):
            self._send_json(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 16 * 1024 * 1024:
                self._send_json(400, {"error": "Invalid request body size"})
                return
            req = json.loads(self.rfile.read(length).decode("utf-8"))
            params, err = _validate_and_extract(req)
            if err:
                self._send_json(400, {"error": err})
                return
            job_id = time.strftime("%Y%m%d%H%M%S") + "-" + secrets.token_hex(4)
            if path.endswith("start"):
                with _jobs_lock:
                    _jobs[job_id] = {"status": "queued", "pct": 0, "stage": "queued",
                                     "detail": "", "created": time.time()}
                threading.Thread(target=_run_job, args=(job_id, params), daemon=True).start()
                self._send_json(200, {"job_id": job_id})
                return
            # Legacy synchronous path for scripts/curl
            result = check_plagiarism(db_path=DB_PATH, **params)
            result["corpus_stats"]["indexing_active"] = _is_indexer_running()
            self._send_json(200, result)
        except Exception as e:
            self._send_json(500, {"error": f"Plagiarism check failed: {e}"})


def main() -> None:
    _sweep_old_reports()
    threading.Timer(3600, _sweep_loop).start()
    server = ThreadingHTTPServer((HOST, PORT), PlagiarismHandler)
    server.daemon_threads = True
    print(f"[plagiarism] listening on http://{HOST}:{PORT} (db={DB_PATH})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


def _sweep_loop() -> None:
    while True:
        _sweep_old_reports()
        time.sleep(3600)


if __name__ == "__main__":
    main()
