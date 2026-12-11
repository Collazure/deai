#!/usr/bin/env python3
"""Resumable, low-memory background indexer for SlopTotal plagiarism corpora.

Indexes corpora on /home/collazure/storage/ into SQLite WAL in priority order:
  1. CSL Chinese academic papers (csl_public.zip) — ~10s, immediate ZH coverage
  2. Common-Pile arXiv papers (arxiv/common-pile-arxiv_papers/*.jsonl.gz)
  3. MNBVC patents (zh_papers/mnbvc_patent/*.jsonl.gz)
  4. arXiv OAI metadata snapshot (arxiv/arxiv-metadata-oai-snapshot.zip, when valid)

Commits every 400 docs so the plagiarism server can query live while indexing continues.
"""

from __future__ import annotations

import argparse
import csv
import glob
import gzip
import json
import os
import sys
import time
import zipfile
import zlib
from pathlib import Path

csv.field_size_limit(10 * 1024 * 1024)

from plagiarism_engine import DEFAULT_DB_PATH, MAX_DOC_CHARS_INDEX, extract_fingerprints, open_db

STORAGE_ROOT = Path(os.getenv("PLAGIARISM_STORAGE_ROOT", "/home/collazure/storage"))
BATCH_SIZE = 400


def _already_indexed(conn, path_key: str, mtime: float) -> bool:
    row = conn.execute(
        "SELECT mtime, status FROM indexed_files WHERE path = ?", (path_key,)
    ).fetchone()
    return bool(row and row[1] == "done" and abs(row[0] - mtime) < 1.0)


def _insert_batch(conn, batch: list[tuple[str, str, str, str, str, set[int]]]) -> tuple[int, int]:
    if not batch:
        return 0, 0
    cur = conn.cursor()
    docs_added = 0
    fps_added = 0
    cur.execute("BEGIN")
    try:
        for source, ext_id, title, url, text, fps in batch:
            text_trim = text[:MAX_DOC_CHARS_INDEX]
            text_z = zlib.compress(text_trim.encode("utf-8"), level=6)
            cur.execute(
                "INSERT INTO docs(source, ext_id, title, url, char_len, text_z) VALUES (?, ?, ?, ?, ?, ?)",
                (source, ext_id, title[:300], url[:300], len(text_trim), text_z),
            )
            doc_id = cur.lastrowid
            if fps:
                cur.executemany(
                    "INSERT OR IGNORE INTO fps(fp, doc_id) VALUES (?, ?)",
                    [(fp, doc_id) for fp in fps],
                )
                fps_added += len(fps)
            docs_added += 1
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return docs_added, fps_added


def _mark_file(conn, path_key: str, mtime: float, docs: int, fps: int, status: str = "done") -> None:
    conn.execute(
        """
        INSERT INTO indexed_files(path, mtime, docs, fps, status, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET
            mtime=excluded.mtime, docs=excluded.docs, fps=excluded.fps,
            status=excluded.status, updated_at=excluded.updated_at
        """,
        (path_key, mtime, docs, fps, status, time.time()),
    )
    conn.commit()
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    except Exception:
        pass


def index_csl(conn, max_docs: int = 0) -> None:
    zpath = STORAGE_ROOT / "zh_papers" / "csl_public.zip"
    if not zpath.is_file():
        return
    mtime = zpath.stat().st_mtime
    key = str(zpath)
    if _already_indexed(conn, key, mtime):
        print(f"[indexer] skip already indexed: {zpath.name}", flush=True)
        return
    print(f"[indexer] indexing CSL: {zpath}", flush=True)
    batch = []
    total_docs = 0
    total_fps = 0
    with zipfile.ZipFile(zpath) as zf:
        for name in sorted(zf.namelist()):
            if not name.endswith(".json") or "__MACOSX" in name:
                continue
            with zf.open(name) as fh:
                for raw_line in fh:
                    try:
                        obj = json.loads(raw_line.decode("utf-8", errors="replace"))
                    except Exception:
                        continue
                    title = str(obj.get("title") or "").strip()
                    abst = str(obj.get("abst") or "").strip()
                    text = (title + "\n" + abst).strip() if title else abst
                    if len(text) < 30:
                        continue
                    fps = extract_fingerprints(text)
                    if not fps:
                        continue
                    ext_id = f"csl:{name}:{obj.get('id', total_docs)}"
                    batch.append(("csl", ext_id, title or f"CSL Paper #{obj.get('id', total_docs)}", "", text, fps))
                    if len(batch) >= BATCH_SIZE:
                        d, f = _insert_batch(conn, batch)
                        total_docs += d
                        total_fps += f
                        batch.clear()
                    if max_docs and total_docs >= max_docs:
                        break
    if batch:
        d, f = _insert_batch(conn, batch)
        total_docs += d
        total_fps += f
    _mark_file(conn, key, mtime, total_docs, total_fps, "done")
    print(f"[indexer] CSL done: docs={total_docs} fps={total_fps}", flush=True)


def index_arxiv_papers(conn, max_files: int = 0, max_docs_per_file: int = 0) -> None:
    files = sorted(glob.glob(str(STORAGE_ROOT / "arxiv" / "common-pile-arxiv_papers" / "*.jsonl.gz")))
    if max_files:
        files = files[:max_files]
    for fp in files:
        p = Path(fp)
        mtime = p.stat().st_mtime
        if _already_indexed(conn, str(p), mtime):
            continue
        print(f"[indexer] indexing arXiv shard: {p.name}", flush=True)
        batch = []
        total_docs = 0
        total_fps = 0
        try:
            with gzip.open(p, "rt", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    text = str(obj.get("text") or "").strip()
                    if len(text) < 200:
                        continue
                    meta = obj.get("metadata") or {}
                    url = str(meta.get("url") or "")
                    ext_id = str(obj.get("id") or p.stem)
                    first_line = next((ln.strip() for ln in text.splitlines() if len(ln.strip()) >= 8), ext_id)
                    title = first_line[:160]
                    fps = extract_fingerprints(text)
                    if not fps:
                        continue
                    batch.append(("arxiv", ext_id, title, url, text, fps))
                    if len(batch) >= BATCH_SIZE:
                        d, f = _insert_batch(conn, batch)
                        total_docs += d
                        total_fps += f
                        batch.clear()
                        print(f"  [arxiv:{p.name}] docs={total_docs} fps={total_fps}", flush=True)
                    if max_docs_per_file and total_docs >= max_docs_per_file:
                        break
        except EOFError:
            print(f"[indexer] partial gzip (still downloading?): {p.name}", flush=True)
            if batch:
                d, f = _insert_batch(conn, batch)
                total_docs += d
                total_fps += f
            _mark_file(conn, str(p), mtime, total_docs, total_fps, "partial")
            continue
        if batch:
            d, f = _insert_batch(conn, batch)
            total_docs += d
            total_fps += f
        _mark_file(conn, str(p), mtime, total_docs, total_fps, "done")
        print(f"[indexer] arXiv shard done {p.name}: docs={total_docs} fps={total_fps}", flush=True)


def _index_mnbvc_dir(
    conn,
    dir_glob: str,
    source_name: str,
    max_files: int = 0,
    max_docs_per_file: int = 0,
) -> None:
    files = sorted(glob.glob(dir_glob))
    if max_files:
        files = files[:max_files]
    for fp in files:
        p = Path(fp)
        mtime = p.stat().st_mtime
        if _already_indexed(conn, str(p), mtime):
            continue
        print(f"[indexer] indexing {source_name} shard: {p.name}", flush=True)
        batch = []
        total_docs = 0
        total_fps = 0
        try:
            with gzip.open(p, "rt", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    if obj.get("是否重复文件"):
                        continue
                    if "段落" in obj:
                        paras = obj.get("段落") or []
                        text = "\n".join(str(x.get("内容") or "").strip() for x in paras if isinstance(x, dict) and x.get("内容"))
                        ext_id = str(obj.get("文件名") or f"{source_name}:{total_docs}")
                    else:
                        text = str(obj.get("text") or "").strip()
                        ext_id = str(obj.get("id") or f"{source_name}:{p.stem}:{total_docs}")
                    if len(text) < 120:
                        continue
                    first_line = next((ln.strip() for ln in text.splitlines() if len(ln.strip()) >= 6), ext_id)
                    title = f"{Path(ext_id).name} · {first_line[:100]}" if "/" in ext_id else f"{ext_id} · {first_line[:100]}"
                    fps = extract_fingerprints(text)
                    if not fps:
                        continue
                    batch.append((source_name, ext_id, title, "", text, fps))
                    if len(batch) >= BATCH_SIZE:
                        d, f = _insert_batch(conn, batch)
                        total_docs += d
                        total_fps += f
                        batch.clear()
                    if max_docs_per_file and total_docs >= max_docs_per_file:
                        break
        except EOFError:
            print(f"[indexer] partial gzip: {p.name}", flush=True)
            if batch:
                d, f = _insert_batch(conn, batch)
                total_docs += d
                total_fps += f
            _mark_file(conn, str(p), mtime, total_docs, total_fps, "partial")
            continue
        if batch:
            d, f = _insert_batch(conn, batch)
            total_docs += d
            total_fps += f
        _mark_file(conn, str(p), mtime, total_docs, total_fps, "done")
        print(f"[indexer] {source_name} shard done {p.name}: docs={total_docs} fps={total_fps}", flush=True)


def index_patents(conn, max_files: int = 0, max_docs_per_file: int = 0) -> None:
    _index_mnbvc_dir(
        conn,
        str(STORAGE_ROOT / "zh_papers" / "mnbvc_patent" / "*.jsonl.gz"),
        "patent",
        max_files=max_files,
        max_docs_per_file=max_docs_per_file,
    )


def index_gov(conn, max_files: int = 0, max_docs_per_file: int = 0) -> None:
    _index_mnbvc_dir(
        conn,
        str(STORAGE_ROOT / "zh_papers" / "mnbvc_gov" / "*.jsonl.gz"),
        "gov",
        max_files=max_files,
        max_docs_per_file=max_docs_per_file,
    )


def index_cs_openalex(conn, max_files: int = 0) -> None:
    specs = [
        (str(STORAGE_ROOT / "zh_papers" / "cs_openalex" / "*.jsonl.gz"), "csl"),
        (str(STORAGE_ROOT / "arxiv" / "cs_openalex" / "*.jsonl.gz"), "arxiv"),
    ]
    for pat, source_name in specs:
        files = sorted(glob.glob(pat))
        if max_files:
            files = files[:max_files]
        for fp in files:
            p = Path(fp)
            mtime = p.stat().st_mtime
            if _already_indexed(conn, str(p), mtime):
                continue
            print(f"[indexer] indexing CS OpenAlex ({source_name}): {p.name}", flush=True)
            batch = []
            total_docs = 0
            total_fps = 0
            with gzip.open(p, "rt", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    text = str(obj.get("text") or "").strip()
                    if len(text) < 40:
                        continue
                    ext_id = str(obj.get("id") or f"oa:{p.stem}:{total_docs}")
                    title = str(obj.get("title") or ext_id)[:240]
                    url = str(obj.get("url") or "")
                    fps = extract_fingerprints(text)
                    if not fps:
                        continue
                    batch.append((source_name, ext_id, title, url, text, fps))
                    if len(batch) >= BATCH_SIZE:
                        d, f = _insert_batch(conn, batch)
                        total_docs += d
                        total_fps += f
                        batch.clear()
            if batch:
                d, f = _insert_batch(conn, batch)
                total_docs += d
                total_fps += f
            _mark_file(conn, str(p), mtime, total_docs, total_fps, "done")
            print(f"[indexer] CS OpenAlex done {p.name}: docs={total_docs} fps={total_fps}", flush=True)


def index_ml_arxiv_csv(conn) -> None:
    p = STORAGE_ROOT / "arxiv" / "ML-Arxiv-Papers.csv"
    if not p.is_file():
        return
    mtime = p.stat().st_mtime
    if _already_indexed(conn, str(p), mtime):
        return
    print(f"[indexer] indexing ML-Arxiv-Papers.csv: {p}", flush=True)
    batch = []
    total_docs = 0
    total_fps = 0
    with p.open("r", encoding="utf-8", errors="replace", newline="") as fh:
        reader = csv.DictReader(fh)
        for i, row in enumerate(reader):
            title = str(row.get("title") or "").strip()
            abst = str(row.get("abstract") or "").strip()
            text = (title + "\n" + abst).strip() if title else abst
            if len(text) < 40:
                continue
            fps = extract_fingerprints(text)
            if not fps:
                continue
            ext_id = f"mlarxiv:{i}"
            batch.append(("arxiv", ext_id, title or ext_id, "", text, fps))
            if len(batch) >= BATCH_SIZE:
                d, f = _insert_batch(conn, batch)
                total_docs += d
                total_fps += f
                batch.clear()
    if batch:
        d, f = _insert_batch(conn, batch)
        total_docs += d
        total_fps += f
    _mark_file(conn, str(p), mtime, total_docs, total_fps, "done")
    print(f"[indexer] ML-Arxiv-Papers.csv done: docs={total_docs} fps={total_fps}", flush=True)


def index_acl_anthology(conn) -> None:
    p = STORAGE_ROOT / "arxiv" / "acl_anthology" / "data.jsonl"
    if not p.is_file():
        return
    mtime = p.stat().st_mtime
    if _already_indexed(conn, str(p), mtime):
        return
    print(f"[indexer] indexing ACL Anthology: {p}", flush=True)
    batch = []
    total_docs = 0
    total_fps = 0
    with p.open("r", encoding="utf-8", errors="replace") as fh:
        for i, line in enumerate(fh):
            try:
                obj = json.loads(line)
            except Exception:
                continue
            title = str(obj.get("title") or obj.get("paper_title") or "").strip()
            body = str(obj.get("text") or obj.get("abstract") or obj.get("full_text") or "").strip()
            text = (title + "\n" + body).strip() if title else body
            if len(text) < 80:
                continue
            fps = extract_fingerprints(text)
            if not fps:
                continue
            ext_id = str(obj.get("id") or obj.get("acl_id") or f"acl:{i}")
            url = str(obj.get("url") or "")
            batch.append(("arxiv", ext_id, title or ext_id, url, text, fps))
            if len(batch) >= BATCH_SIZE:
                d, f = _insert_batch(conn, batch)
                total_docs += d
                total_fps += f
                batch.clear()
    if batch:
        d, f = _insert_batch(conn, batch)
        total_docs += d
        total_fps += f
    _mark_file(conn, str(p), mtime, total_docs, total_fps, "done")
    print(f"[indexer] ACL Anthology done: docs={total_docs} fps={total_fps}", flush=True)


def index_medical(conn, max_files: int = 0) -> None:
    _index_mnbvc_dir(conn, str(STORAGE_ROOT / "zh_papers" / "mnbvc_medical" / "*.jsonl.gz"), "csl", max_files=max_files)


def index_zh_abstracts(conn) -> None:
    files = sorted(glob.glob(str(STORAGE_ROOT / "zh_papers" / "zh_abstracts" / "*.json")))
    for fp in files:
        p = Path(fp)
        mtime = p.stat().st_mtime
        if _already_indexed(conn, str(p), mtime):
            continue
        print(f"[indexer] indexing ZH abstracts: {p.name}", flush=True)
        batch = []
        total_docs = 0
        total_fps = 0
        raw_txt = p.read_text(encoding="utf-8", errors="replace").strip()
        items = []
        if raw_txt.startswith("["):
            try:
                items = json.loads(raw_txt)
            except Exception:
                items = []
        else:
            for ln in raw_txt.splitlines():
                try:
                    items.append(json.loads(ln))
                except Exception:
                    pass
        for i, obj in enumerate(items):
            if not isinstance(obj, dict):
                continue
            title = str(obj.get("title") or obj.get("标题") or obj.get("name") or "").strip()
            body = str(
                obj.get("text") or obj.get("abstract") or obj.get("abst") or obj.get("摘要") or obj.get("content") or ""
            ).strip()
            text = (title + "\n" + body).strip() if title else body
            if len(text) < 40:
                continue
            fps = extract_fingerprints(text)
            if not fps:
                continue
            ext_id = str(obj.get("id") or f"zhabst:{p.stem}:{i}")
            batch.append(("csl", ext_id, title or ext_id, "", text, fps))
            if len(batch) >= BATCH_SIZE:
                d, f = _insert_batch(conn, batch)
                total_docs += d
                total_fps += f
                batch.clear()
        if batch:
            d, f = _insert_batch(conn, batch)
            total_docs += d
            total_fps += f
        _mark_file(conn, str(p), mtime, total_docs, total_fps, "done")
        print(f"[indexer] ZH abstracts done {p.name}: docs={total_docs} fps={total_fps}", flush=True)


def _index_common_pile_json_gz(conn, dir_glob: str, source_name: str, max_files: int = 0) -> None:
    files = sorted(glob.glob(dir_glob))
    if max_files:
        files = files[:max_files]
    for fp in files:
        p = Path(fp)
        mtime = p.stat().st_mtime
        if _already_indexed(conn, str(p), mtime):
            continue
        print(f"[indexer] indexing {source_name} shard: {p.name}", flush=True)
        batch = []
        total_docs = 0
        total_fps = 0
        try:
            with gzip.open(p, "rt", encoding="utf-8", errors="replace") as fh:
                for i, line in enumerate(fh):
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    text = str(obj.get("text") or obj.get("abstract") or "").strip()
                    if len(text) < 120:
                        continue
                    ext_id = str(obj.get("id") or f"{source_name}:{p.stem}:{i}")
                    first_line = next((ln.strip() for ln in text.splitlines() if len(ln.strip()) >= 8), ext_id)
                    title = str(obj.get("title") or first_line)[:180]
                    url = str(obj.get("url") or "")
                    fps = extract_fingerprints(text)
                    if not fps:
                        continue
                    batch.append((source_name, ext_id, title, url, text, fps))
                    if len(batch) >= BATCH_SIZE:
                        d, f = _insert_batch(conn, batch)
                        total_docs += d
                        total_fps += f
                        batch.clear()
        except EOFError:
            print(f"[indexer] partial gzip: {p.name}", flush=True)
            if batch:
                d, f = _insert_batch(conn, batch)
                total_docs += d
                total_fps += f
            _mark_file(conn, str(p), mtime, total_docs, total_fps, "partial")
            continue
        if batch:
            d, f = _insert_batch(conn, batch)
            total_docs += d
            total_fps += f
        _mark_file(conn, str(p), mtime, total_docs, total_fps, "done")
        print(f"[indexer] {source_name} shard done {p.name}: docs={total_docs} fps={total_fps}", flush=True)


def index_3m_papers_csv(conn) -> None:
    p = STORAGE_ROOT / "arxiv" / "papers_3m" / "cleaned_papers.csv"
    if not p.is_file():
        return
    mtime = p.stat().st_mtime
    if _already_indexed(conn, str(p), mtime):
        return
    print(f"[indexer] indexing 3M papers CSV: {p}", flush=True)
    batch = []
    total_docs = 0
    total_fps = 0
    with p.open("r", encoding="utf-8", errors="replace", newline="") as fh:
        reader = csv.DictReader(fh)
        for i, row in enumerate(reader):
            title = str(row.get("title") or row.get("Title") or "").strip()
            abst = str(row.get("abstract") or row.get("Abstract") or "").strip()
            text = (title + "\n" + abst).strip() if title else abst
            if len(text) < 40:
                continue
            fps = extract_fingerprints(text)
            if not fps:
                continue
            ext_id = str(row.get("id") or f"3m:{i}")
            batch.append(("arxiv", ext_id, title or ext_id, "", text, fps))
            if len(batch) >= BATCH_SIZE:
                d, f = _insert_batch(conn, batch)
                total_docs += d
                total_fps += f
                batch.clear()
    if batch:
        d, f = _insert_batch(conn, batch)
        total_docs += d
        total_fps += f
    _mark_file(conn, str(p), mtime, total_docs, total_fps, "done")
    print(f"[indexer] 3M papers CSV done: docs={total_docs} fps={total_fps}", flush=True)


def index_co_ann(conn, max_files: int = 0) -> None:
    _index_mnbvc_dir(conn, str(STORAGE_ROOT / "zh_papers" / "mnbvc_co_ann" / "*.jsonl.gz"), "gov", max_files=max_files)


def index_wiki(conn, max_files: int = 0, max_docs_per_file: int = 0) -> None:
    _index_mnbvc_dir(
        conn,
        str(STORAGE_ROOT / "zh_papers" / "mnbvc_wiki" / "*.jsonl.gz"),
        "wiki",
        max_files=max_files,
        max_docs_per_file=max_docs_per_file,
    )
    _index_mnbvc_dir(
        conn,
        str(STORAGE_ROOT / "zh_papers" / "mnbvc_wiki_lg" / "*.jsonl.gz"),
        "wiki",
        max_files=max_files,
        max_docs_per_file=max_docs_per_file,
    )


def main() -> int:
    ap = argparse.ArgumentParser(description="Build/update SlopTotal plagiarism Winnowing index")
    ap.add_argument("--db", default=str(DEFAULT_DB_PATH))
    ap.add_argument("--only", choices=["all", "csl", "gov", "wiki", "arxiv", "patent"], default="all")
    ap.add_argument("--max-files", type=int, default=0)
    ap.add_argument("--max-docs-per-file", type=int, default=0)
    args = ap.parse_args()

    conn = open_db(Path(args.db), read_only=False)
    try:
        if args.only in ("all", "csl"):
            index_csl(conn)
            index_zh_abstracts(conn)
            index_medical(conn, max_files=args.max_files)
            index_cs_openalex(conn, max_files=args.max_files)
        if args.only in ("all", "gov"):
            index_gov(conn, max_files=args.max_files, max_docs_per_file=args.max_docs_per_file)
            index_co_ann(conn, max_files=args.max_files)
        if args.only in ("all", "wiki"):
            index_wiki(conn, max_files=args.max_files, max_docs_per_file=args.max_docs_per_file)
        if args.only in ("all", "patent"):
            index_patents(conn, max_files=args.max_files, max_docs_per_file=args.max_docs_per_file)
        if args.only in ("all", "arxiv"):
            index_ml_arxiv_csv(conn)
            index_acl_anthology(conn)
            _index_common_pile_json_gz(conn, str(STORAGE_ROOT / "arxiv" / "pes2o" / "*.json.gz"), "arxiv", max_files=args.max_files)
            _index_common_pile_json_gz(conn, str(STORAGE_ROOT / "arxiv" / "pubmed" / "*.json.gz"), "arxiv", max_files=args.max_files)
            index_3m_papers_csv(conn)
            index_arxiv_papers(conn, max_files=args.max_files, max_docs_per_file=args.max_docs_per_file)
    finally:
        conn.close()
    print("[indexer] All requested corpora finished.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
