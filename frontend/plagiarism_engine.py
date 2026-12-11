"""Disk-backed Winnowing plagiarism detection engine (stdlib only, low RAM).

Designed for a 15 GB RAM server sharing resources with other services:
- SQLite WAL with strict 64 MB page cache cap (PRAGMA cache_size = -65536, mmap_size = 0)
- Winnowing fingerprints (CJK 13-char k-gram / w=10; Latin 7-word k-gram / w=6)
- 2-stage search: fast B-tree fingerprint candidate retrieval -> exact SequenceMatcher
  span alignment mapped back to original character offsets.
"""

from __future__ import annotations

import difflib
import hashlib
import os
import re
import sqlite3
import struct
import time
import zlib
from collections import Counter
from pathlib import Path

DEFAULT_DB_PATH = Path(
    os.getenv("PLAGIARISM_DB_PATH", "/home/collazure/storage/plagiarism_index/plagiarism.db")
)

CJK_K = 8
CJK_W = 8
WORD_K = 5
WORD_W = 6
MAX_DF_STOP = 400  # Ignore boilerplate fingerprints appearing in >400 docs
MAX_DOC_CHARS_INDEX = 45000  # Cap per-doc stored/indexed text for balanced HDD/RAM

_CJK_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf]")
_NORM_KEEP_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbfa-z0-9]")
_WORD_RE = re.compile(r"[a-z0-9]{2,}")


def open_db(db_path: Path = DEFAULT_DB_PATH, read_only: bool = False) -> sqlite3.Connection:
    db_path = Path(db_path)
    if not read_only:
        db_path.parent.mkdir(parents=True, exist_ok=True)
    uri = f"file:{db_path}?mode=ro" if read_only else str(db_path)
    conn = sqlite3.connect(uri, uri=read_only, timeout=30.0, check_same_thread=False)
    conn.execute("PRAGMA cache_size = -65536")  # Hard cap ~64 MB RAM
    conn.execute("PRAGMA mmap_size = 0")        # Avoid OS mmap RAM bloat
    conn.execute("PRAGMA temp_store = FILE")
    if not read_only:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        init_schema(conn)
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS docs (
            doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
            source TEXT NOT NULL,
            ext_id TEXT NOT NULL,
            title TEXT NOT NULL,
            url TEXT NOT NULL DEFAULT '',
            char_len INTEGER NOT NULL,
            text_z BLOB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_docs_source ON docs(source);

        CREATE TABLE IF NOT EXISTS fps (
            fp INTEGER NOT NULL,
            doc_id INTEGER NOT NULL,
            PRIMARY KEY (fp, doc_id)
        ) WITHOUT ROWID;

        CREATE TABLE IF NOT EXISTS indexed_files (
            path TEXT PRIMARY KEY,
            mtime REAL NOT NULL,
            docs INTEGER NOT NULL DEFAULT 0,
            fps INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'done',
            updated_at REAL NOT NULL
        );
        """
    )
    conn.commit()


def _hash64(s: str) -> int:
    digest = hashlib.blake2b(s.encode("utf-8"), digest_size=8).digest()
    return struct.unpack("<q", digest)[0]


def normalize_with_map(text: str) -> tuple[str, list[int]]:
    """Normalize text to lowercase CJK+alnum and keep index -> raw char offset map."""
    chars: list[str] = []
    pos_map: list[int] = []
    for i, ch in enumerate(text):
        lo = ch.lower()
        if _NORM_KEEP_RE.match(lo):
            chars.append(lo)
            pos_map.append(i)
    return "".join(chars), pos_map


def _winnow(hashes: list[int], w: int) -> set[int]:
    if not hashes:
        return set()
    if len(hashes) <= w:
        return {min(hashes)}
    selected: set[int] = set()
    min_idx = -1
    min_val = 0
    for i in range(len(hashes) - w + 1):
        if min_idx < i:
            min_idx = i
            min_val = hashes[i]
            for j in range(i + 1, i + w):
                if hashes[j] <= min_val:
                    min_val = hashes[j]
                    min_idx = j
            selected.add(min_val)
        else:
            cand = hashes[i + w - 1]
            if cand <= min_val:
                min_val = cand
                min_idx = i + w - 1
                selected.add(min_val)
    return selected


def extract_fingerprints(text: str) -> set[int]:
    """Extract language-aware Winnowing 64-bit fingerprints (CJK char k-grams + Latin word k-grams)."""
    if not text:
        return set()
    if len(text) > MAX_DOC_CHARS_INDEX:
        text = text[:MAX_DOC_CHARS_INDEX]
    norm, _ = normalize_with_map(text)
    fps: set[int] = set()

    # 1. CJK character k-grams (if text contains enough CJK characters)
    cjk_only = "".join(_CJK_RE.findall(norm))
    if len(cjk_only) >= CJK_K:
        c_hashes = [_hash64("c:" + cjk_only[i : i + CJK_K]) for i in range(len(cjk_only) - CJK_K + 1)]
        fps.update(_winnow(c_hashes, CJK_W))

    # 2. Latin/English word k-grams
    words = _WORD_RE.findall(text.lower())
    if len(words) >= WORD_K:
        w_hashes = [_hash64("w:" + " ".join(words[i : i + WORD_K])) for i in range(len(words) - WORD_K + 1)]
        fps.update(_winnow(w_hashes, WORD_W))

    return fps


def _find_matching_spans(
    q_raw: str,
    q_norm: str,
    q_map: list[int],
    cand_raw: str,
    min_match_chars: int = 13,
) -> list[dict]:
    """Align normalized query against candidate text and map spans back to raw offsets."""
    c_norm, c_map = normalize_with_map(cand_raw)
    if not q_norm or not c_norm:
        return []

    sm = difflib.SequenceMatcher(None, q_norm, c_norm, autojunk=False)
    blocks = [b for b in sm.get_matching_blocks() if b.size >= min_match_chars]
    if not blocks:
        return []

    # Merge nearby matching blocks separated by <= 4 normalized chars (handles minor edits)
    merged: list[list[int]] = []
    for b in blocks:
        qa, qb = b.a, b.a + b.size
        ca, cb = b.b, b.b + b.size
        if merged and (qa - merged[-1][1] <= 4) and (0 <= ca - merged[-1][3] <= 6):
            merged[-1][1] = qb
            merged[-1][3] = cb
            merged[-1][4] += b.size
        else:
            merged.append([qa, qb, ca, cb, b.size])

    spans: list[dict] = []
    exact_covered = bytearray(len(q_raw))
    for qa, qb, ca, cb, exact_sz in merged:
        if exact_sz < min_match_chars:
            continue
        raw_start = q_map[qa]
        raw_end = q_map[qb - 1] + 1
        c_start = c_map[ca]
        c_end = c_map[cb - 1] + 1
        for k in range(raw_start, raw_end):
            exact_covered[k] = 1
        spans.append(
            {
                "start": raw_start,
                "end": raw_end,
                "norm_len": exact_sz,
                "match_type": "exact",
                "similarity": 1.0,
                "query_excerpt": q_raw[raw_start:raw_end],
                "source_excerpt": cand_raw[max(0, c_start - 20) : min(len(cand_raw), c_end + 20)],
            }
        )

    # Secondary sentence-level fuzzy paraphrase alignment (4-gram Dice >= 0.42)
    cand_sents = [s.strip() for s in re.split(r"[。！？!?\n]+", cand_raw) if len(s.strip()) >= 16]
    if cand_sents:
        cand_grams = []
        for cs in cand_sents[:400]:
            cn, _ = normalize_with_map(cs)
            if len(cn) >= 16:
                g = {cn[i : i + 4] for i in range(len(cn) - 3)}
                cand_grams.append((cs, g))
        if cand_grams:
            for m in re.finditer(r"[^。！？!?\n]{16,}", q_raw):
                qs, qe = m.start(), m.end()
                if sum(exact_covered[qs:qe]) > (qe - qs) * 0.5:
                    continue
                qn, _ = normalize_with_map(m.group(0))
                if len(qn) < 16:
                    continue
                qg = {qn[i : i + 4] for i in range(len(qn) - 3)}
                if not qg:
                    continue
                best_dice = 0.0
                best_cs = ""
                for cs, cg in cand_grams:
                    inter = len(qg & cg)
                    if inter < 5:
                        continue
                    dice = (2.0 * inter) / (len(qg) + len(cg))
                    if dice > best_dice:
                        best_dice = dice
                        best_cs = cs
                if best_dice >= 0.42:
                    spans.append(
                        {
                            "start": qs,
                            "end": qe,
                            "norm_len": len(qn),
                            "match_type": "paraphrase",
                            "similarity": round(best_dice, 2),
                            "query_excerpt": q_raw[qs:qe],
                            "source_excerpt": best_cs[:220],
                        }
                    )
    return spans


def get_stats(db_path: Path = DEFAULT_DB_PATH) -> dict:
    db_path = Path(db_path)
    if not db_path.is_file():
        return {
            "ready": False,
            "docs_count": 0,
            "fps_count": 0,
            "sources": {},
            "db_size_mb": 0.0,
            "indexed_files": 0,
        }
    conn = open_db(db_path, read_only=True)
    try:
        cur = conn.cursor()
        sources = dict(cur.execute("SELECT source, COUNT(*) FROM docs GROUP BY source").fetchall())
        docs_count = sum(sources.values())
        indexed_files = cur.execute("SELECT COUNT(*) FROM indexed_files WHERE status='done'").fetchone()[0]
        fps_sum = cur.execute("SELECT COALESCE(SUM(fps), 0) FROM indexed_files").fetchone()[0]
        db_size_mb = round(db_path.stat().st_size / (1024 * 1024), 1)
        return {
            "ready": docs_count > 0,
            "docs_count": docs_count,
            "fps_count": int(fps_sum),
            "sources": sources,
            "db_size_mb": db_size_mb,
            "indexed_files": indexed_files,
        }
    finally:
        conn.close()


def check_plagiarism(
    text: str,
    db_path: Path = DEFAULT_DB_PATH,
    reference_text: str = "",
    sources: list[str] | None = None,
    min_match_chars: int = 13,
    top_k: int = 18,
) -> dict:
    t0 = time.monotonic()
    raw = str(text or "")
    q_norm, q_map = normalize_with_map(raw)
    total_norm_chars = len(q_norm)
    if total_norm_chars < 15:
        return {
            "overall_rate": 0.0,
            "total_chars": total_norm_chars,
            "matched_chars": 0,
            "spans": [],
            "matched_sources": [],
            "elapsed_ms": int((time.monotonic() - t0) * 1000),
            "corpus_stats": get_stats(db_path),
        }

    # For predominantly Latin text, use a slightly higher char floor (~24 chars ≈ 4-5 words)
    cjk_count = len(_CJK_RE.findall(q_norm))
    eff_min_chars = max(8, int(min_match_chars))
    if cjk_count < total_norm_chars * 0.25:
        eff_min_chars = max(eff_min_chars, 24)

    candidates: list[dict] = []

    # Optional direct comparison against user-provided reference text
    if reference_text and len(reference_text.strip()) >= 15:
        candidates.append(
            {
                "doc_id": -1,
                "source": "reference",
                "ext_id": "custom",
                "title": "Custom Reference Text",
                "url": "",
                "text": reference_text,
                "fp_hits": 999999,
            }
        )

    # Stage 1: Disk-backed SQLite Winnowing fingerprint lookup
    allowed_sources = set(sources) if sources else None
    db_path = Path(db_path)
    if db_path.is_file() and (allowed_sources is None or len(allowed_sources) > 0):
        q_fps = list(extract_fingerprints(raw))
        if q_fps:
            conn = open_db(db_path, read_only=True)
            try:
                cur = conn.cursor()
                doc_hits: Counter[int] = Counter()
                # Query in chunks of 400 to stay well under SQLite variable limit
                for i in range(0, len(q_fps), 400):
                    chunk = q_fps[i : i + 400]
                    placeholders = ",".join("?" for _ in chunk)
                    rows = cur.execute(
                        f"SELECT fp, doc_id FROM fps WHERE fp IN ({placeholders})",
                        chunk,
                    ).fetchall()
                    by_fp: dict[int, list[int]] = {}
                    for fp_val, doc_id in rows:
                        by_fp.setdefault(fp_val, []).append(doc_id)
                    for fp_val, doc_ids in by_fp.items():
                        if len(doc_ids) <= MAX_DF_STOP:
                            for did in doc_ids:
                                doc_hits[did] += 1

                top_ids = [did for did, _ in doc_hits.most_common(top_k * 2)]
                if top_ids:
                    placeholders = ",".join("?" for _ in top_ids)
                    doc_rows = cur.execute(
                        f"SELECT doc_id, source, ext_id, title, url, text_z FROM docs WHERE doc_id IN ({placeholders})",
                        top_ids,
                    ).fetchall()
                    doc_map = {r[0]: r for r in doc_rows}
                    for did in top_ids:
                        row = doc_map.get(did)
                        if not row:
                            continue
                        _, src, ext_id, title, url, text_z = row
                        if allowed_sources is not None and src not in allowed_sources:
                            continue
                        try:
                            cand_text = zlib.decompress(text_z).decode("utf-8", errors="replace")
                        except Exception:
                            continue
                        candidates.append(
                            {
                                "doc_id": did,
                                "source": src,
                                "ext_id": ext_id,
                                "title": title,
                                "url": url,
                                "text": cand_text,
                                "fp_hits": doc_hits[did],
                            }
                        )
                        if len(candidates) >= top_k + (1 if reference_text else 0):
                            break
            finally:
                conn.close()

    # Stage 2: Exact span alignment & non-overlapping union coverage
    all_spans: list[dict] = []
    matched_sources: list[dict] = []
    covered_mask = bytearray(len(raw))

    for cand in candidates:
        spans = _find_matching_spans(raw, q_norm, q_map, cand["text"], min_match_chars=eff_min_chars)
        if not spans:
            continue
        src_mask = bytearray(len(raw))
        for sp in spans:
            for idx in range(sp["start"], sp["end"]):
                src_mask[idx] = 1
                covered_mask[idx] = 1
            all_spans.append(
                {
                    "start": sp["start"],
                    "end": sp["end"],
                    "doc_id": cand["doc_id"],
                    "source": cand["source"],
                    "title": cand["title"],
                    "url": cand["url"],
                    "match_type": sp.get("match_type", "exact"),
                    "similarity": sp.get("similarity", 1.0),
                    "query_excerpt": sp["query_excerpt"],
                    "source_excerpt": sp["source_excerpt"],
                }
            )
        src_chars = sum(1 for i in q_map if src_mask[i])
        matched_sources.append(
            {
                "doc_id": cand["doc_id"],
                "source": cand["source"],
                "ext_id": cand["ext_id"],
                "title": cand["title"],
                "url": cand["url"],
                "matched_chars": src_chars,
                "coverage_pct": round((src_chars / total_norm_chars) * 100.0, 2),
                "span_count": len(spans),
                "sample_excerpt": spans[0]["source_excerpt"][:240],
            }
        )

    matched_sources.sort(key=lambda x: x["matched_chars"], reverse=True)
    matched_chars = sum(1 for i in q_map if covered_mask[i])
    overall_rate = round((matched_chars / total_norm_chars) * 100.0, 2)

    # Deduplicate/merge overlapping display spans (keep highest-priority source for each region)
    all_spans.sort(key=lambda s: (s["start"], -(s["end"] - s["start"])))
    clean_spans: list[dict] = []
    for sp in all_spans:
        if not clean_spans or sp["start"] >= clean_spans[-1]["end"]:
            clean_spans.append(sp)
        elif sp["end"] > clean_spans[-1]["end"]:
            # Trim partial overlap so frontend rendering has strictly disjoint spans
            trimmed = dict(sp)
            trimmed["start"] = clean_spans[-1]["end"]
            if trimmed["end"] - trimmed["start"] >= 6:
                clean_spans.append(trimmed)

    return {
        "overall_rate": overall_rate,
        "total_chars": total_norm_chars,
        "matched_chars": matched_chars,
        "spans": clean_spans,
        "matched_sources": matched_sources[:15],
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
        "corpus_stats": get_stats(db_path),
    }
