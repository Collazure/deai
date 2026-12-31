"""SQLite-backed persistent Job Store + SSE EventBus + Background Batch Queue."""

from __future__ import annotations

import json
import queue
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Callable


class JobEventBus:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: dict[str, list[queue.Queue]] = {}

    def subscribe(self, job_id: str) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=128)
        with self._lock:
            self._subs.setdefault(job_id, []).append(q)
        return q

    def unsubscribe(self, job_id: str, q: queue.Queue) -> None:
        with self._lock:
            lst = self._subs.get(job_id)
            if not lst:
                return
            try:
                lst.remove(q)
            except ValueError:
                pass
            if not lst:
                self._subs.pop(job_id, None)

    def publish(self, job_id: str, payload: dict) -> None:
        with self._lock:
            lst = list(self._subs.get(job_id, []))
        for q in lst:
            try:
                q.put_nowait(payload)
            except queue.Full:
                try:
                    q.get_nowait()
                    q.put_nowait(payload)
                except Exception:
                    pass


class JobStore:
    def __init__(self, db_path: Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self.bus = JobEventBus()
        self._init_db()

    def _conn(self) -> sqlite3.Connection:
        c = sqlite3.connect(str(self.db_path), timeout=15.0, check_same_thread=False)
        c.row_factory = sqlite3.Row
        return c

    def _init_db(self) -> None:
        with self._lock, self._conn() as c:
            c.execute("PRAGMA journal_mode=WAL")
            c.execute(
                """
                CREATE TABLE IF NOT EXISTS jobs (
                    job_id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL DEFAULT 'polish',
                    status TEXT NOT NULL DEFAULT 'queued',
                    filename TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    input_text TEXT NOT NULL DEFAULT '',
                    output_text TEXT NOT NULL DEFAULT '',
                    paragraphs_json TEXT NOT NULL DEFAULT '[]',
                    progress_json TEXT NOT NULL DEFAULT '{}',
                    options_json TEXT NOT NULL DEFAULT '{}',
                    meta_json TEXT NOT NULL DEFAULT '{}',
                    docx_path TEXT NOT NULL DEFAULT ''
                )
                """
            )
            c.execute("CREATE INDEX IF NOT EXISTS idx_jobs_updated ON jobs(updated_at DESC)")

    @staticmethod
    def _row_to_dict(row: sqlite3.Row | None) -> dict | None:
        if row is None:
            return None
        d = dict(row)
        for jkey, outkey, default in (
            ("paragraphs_json", "paragraphs", []),
            ("progress_json", "progress", {}),
            ("options_json", "options", {}),
            ("meta_json", "meta", {}),
        ):
            try:
                d[outkey] = json.loads(d.pop(jkey) or json.dumps(default))
            except Exception:
                d[outkey] = default
        return d

    def create_job(
        self,
        kind: str = "polish",
        input_text: str = "",
        filename: str = "",
        options: dict | None = None,
        meta: dict | None = None,
        docx_path: str = "",
        status: str = "queued",
        job_id: str | None = None,
    ) -> dict:
        jid = job_id or f"{kind}-{int(time.time())}-{uuid.uuid4().hex[:8]}"
        now = time.time()
        prog = {"phase": status, "percent": 0.0, "completed": 0, "total": 0}
        with self._lock, self._conn() as c:
            c.execute(
                """
                INSERT INTO jobs (
                    job_id, kind, status, filename, created_at, updated_at,
                    input_text, output_text, paragraphs_json, progress_json,
                    options_json, meta_json, docx_path
                ) VALUES (?, ?, ?, ?, ?, ?, ?, '', '[]', ?, ?, ?, ?)
                """,
                (
                    jid, kind, status, filename, now, now, input_text,
                    json.dumps(prog, ensure_ascii=False),
                    json.dumps(options or {}, ensure_ascii=False),
                    json.dumps(meta or {}, ensure_ascii=False),
                    docx_path,
                ),
            )
        job = self.get_job(jid) or {"job_id": jid, "status": status, "progress": prog}
        self.bus.publish(jid, {"event": "created", "job": self.slim_snapshot(job)})
        return job

    @staticmethod
    def slim_snapshot(job: dict) -> dict:
        return {
            "job_id": job.get("job_id"),
            "kind": job.get("kind"),
            "status": job.get("status"),
            "filename": job.get("filename"),
            "created_at": job.get("created_at"),
            "updated_at": job.get("updated_at"),
            "progress": job.get("progress") or {},
            "meta": job.get("meta") or {},
            "paragraphs_count": len(job.get("paragraphs") or []),
            "output_ready": bool(job.get("output_text")),
        }

    def update_progress(self, job_id: str, progress: dict, status: str | None = None) -> None:
        now = time.time()
        with self._lock, self._conn() as c:
            if status:
                c.execute(
                    "UPDATE jobs SET status = ?, progress_json = ?, updated_at = ? WHERE job_id = ?",
                    (status, json.dumps(progress, ensure_ascii=False), now, job_id),
                )
            else:
                c.execute(
                    "UPDATE jobs SET progress_json = ?, updated_at = ? WHERE job_id = ?",
                    (json.dumps(progress, ensure_ascii=False), now, job_id),
                )
        self.bus.publish(job_id, {"event": "progress", "job_id": job_id, "status": status, "progress": progress, "updated_at": now})

    def save_paragraph_result(self, job_id: str, para_item: dict) -> None:
        now = time.time()
        with self._lock, self._conn() as c:
            row = c.execute("SELECT paragraphs_json FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            if not row:
                return
            try:
                paras = json.loads(row["paragraphs_json"] or "[]")
            except Exception:
                paras = []
            idx = para_item.get("index")
            replaced = False
            for i, existing in enumerate(paras):
                if existing.get("index") == idx:
                    paras[i] = para_item
                    replaced = True
                    break
            if not replaced:
                paras.append(para_item)
            c.execute(
                "UPDATE jobs SET paragraphs_json = ?, updated_at = ? WHERE job_id = ?",
                (json.dumps(paras, ensure_ascii=False), now, job_id),
            )
        self.bus.publish(job_id, {"event": "paragraph", "job_id": job_id, "paragraph": para_item})

    def complete_job(
        self,
        job_id: str,
        output_text: str,
        paragraphs: list[dict] | None = None,
        meta: dict | None = None,
        status: str = "completed",
    ) -> None:
        now = time.time()
        with self._lock, self._conn() as c:
            row = c.execute("SELECT meta_json, progress_json FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            merged_meta = {}
            prog = {}
            if row:
                try:
                    merged_meta = json.loads(row["meta_json"] or "{}")
                except Exception:
                    pass
                try:
                    prog = json.loads(row["progress_json"] or "{}")
                except Exception:
                    pass
            if meta:
                merged_meta.update(meta)
            prog["phase"] = status
            prog["percent"] = 100.0 if status == "completed" else prog.get("percent", 0.0)
            if paragraphs is not None:
                c.execute(
                    """
                    UPDATE jobs SET status = ?, output_text = ?, paragraphs_json = ?,
                    progress_json = ?, meta_json = ?, updated_at = ? WHERE job_id = ?
                    """,
                    (
                        status, output_text, json.dumps(paragraphs, ensure_ascii=False),
                        json.dumps(prog, ensure_ascii=False), json.dumps(merged_meta, ensure_ascii=False),
                        now, job_id,
                    ),
                )
            else:
                c.execute(
                    """
                    UPDATE jobs SET status = ?, output_text = ?, progress_json = ?,
                    meta_json = ?, updated_at = ? WHERE job_id = ?
                    """,
                    (
                        status, output_text, json.dumps(prog, ensure_ascii=False),
                        json.dumps(merged_meta, ensure_ascii=False), now, job_id,
                    ),
                )
        self.bus.publish(job_id, {"event": "done", "job_id": job_id, "status": status, "progress": prog, "meta": merged_meta})

    def fail_job(self, job_id: str, error: str) -> None:
        now = time.time()
        with self._lock, self._conn() as c:
            row = c.execute("SELECT meta_json FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            meta = {}
            if row:
                try:
                    meta = json.loads(row["meta_json"] or "{}")
                except Exception:
                    pass
            meta["error"] = error
            c.execute(
                "UPDATE jobs SET status = 'failed', meta_json = ?, updated_at = ? WHERE job_id = ?",
                (json.dumps(meta, ensure_ascii=False), now, job_id),
            )
        self.bus.publish(job_id, {"event": "error", "job_id": job_id, "status": "failed", "error": error})

    def get_job(self, job_id: str) -> dict | None:
        with self._lock, self._conn() as c:
            row = c.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
        return self._row_to_dict(row)

    def list_jobs(self, limit: int = 50) -> list[dict]:
        lim = max(1, min(int(limit or 50), 200))
        with self._lock, self._conn() as c:
            rows = c.execute(
                """
                SELECT job_id, kind, status, filename, created_at, updated_at,
                       progress_json, options_json, meta_json, docx_path,
                       length(input_text) AS input_chars, length(output_text) AS output_chars
                FROM jobs
                ORDER BY updated_at DESC
                LIMIT ?
                """,
                (lim,),
            ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            for jkey, outkey, default in (
                ("progress_json", "progress", {}),
                ("options_json", "options", {}),
                ("meta_json", "meta", {}),
            ):
                try:
                    d[outkey] = json.loads(d.pop(jkey) or json.dumps(default))
                except Exception:
                    d[outkey] = default
            out.append(d)
        return out

    def delete_job(self, job_id: str) -> bool:
        with self._lock, self._conn() as c:
            cur = c.execute("DELETE FROM jobs WHERE job_id = ?", (job_id,))
            return cur.rowcount > 0


class BatchQueueWorker:
    def __init__(self, store: JobStore, runner: Callable[[dict], None]) -> None:
        self.store = store
        self.runner = runner
        self._q: queue.Queue[str] = queue.Queue()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def enqueue(self, job_id: str) -> None:
        self._q.put(job_id)

    def _loop(self) -> None:
        while True:
            jid = self._q.get()
            try:
                job = self.store.get_job(jid)
                if not job or job.get("status") in ("cancelled", "completed"):
                    continue
                self.runner(job)
            except Exception as e:
                self.store.fail_job(jid, str(e))
            finally:
                self._q.task_done()
