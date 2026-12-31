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
import html as _html
import json
import os
import re
import sqlite3
import struct
import time
import urllib.parse
import urllib.request
import zlib
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

DEFAULT_DB_PATH = Path(
    os.getenv("PLAGIARISM_DB_PATH", "/var/lib/sloptotal/index/plagiarism.db")
)
# Two-database layout: the Winnowing fingerprint table (hot lookup path, random
# I/O) stays on NVMe in DEFAULT_DB_PATH; document bodies (bulk storage, read
# only after candidates are ranked) live on the HDD. open_db ATTACHes this file
# so all existing unqualified `docs` SQL keeps working across both databases.
DOCS_DB_PATH = Path(
    os.getenv("PLAGIARISM_DOCS_PATH", "/home/collazure/storage/plagiarism_index/plagiarism_docs.db")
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
        DOCS_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    uri = f"file:{db_path}?mode=ro" if read_only else str(db_path)
    conn = sqlite3.connect(uri, uri=read_only, timeout=30.0, check_same_thread=False)
    conn.execute("PRAGMA cache_size = -65536")  # Hard cap ~64 MB RAM
    conn.execute("PRAGMA mmap_size = 0")        # Avoid OS mmap RAM bloat
    conn.execute("PRAGMA temp_store = FILE")
    # ATTACH uses the same open flags as the main connection, so a read-only
    # server connection reads the docs DB read-only as well.
    conn.execute("ATTACH DATABASE ? AS docdb", (str(DOCS_DB_PATH),))
    if not read_only:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA synchronous = NORMAL")
        # Fewer autocheckpoints during bulk indexing (WAL grows sequentially).
        conn.execute("PRAGMA wal_autocheckpoint = 10000")
        init_schema(conn)
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS docdb.docs (
            doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
            source TEXT NOT NULL,
            ext_id TEXT NOT NULL,
            title TEXT NOT NULL,
            url TEXT NOT NULL DEFAULT '',
            char_len INTEGER NOT NULL,
            text_z BLOB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS docdb.idx_docs_source ON docs(source);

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


_ONLINE_CACHE: dict[str, tuple[float, list[dict]]] = {}
_ONLINE_CACHE_TTL = 1800.0  # 30 min in-memory cache (capped at 200 entries)
_TRANS_CACHE: dict[str, tuple[float, str]] = {}


def _translate_text(text: str, sl: str, tl: str, timeout: float = 4.5) -> str:
    s = str(text or "").strip()[:450]
    if not s:
        return ""
    ck = f"{sl}>{tl}:{s}"
    now = time.monotonic()
    hit = _TRANS_CACHE.get(ck)
    if hit and (now - hit[0]) < _ONLINE_CACHE_TTL:
        return hit[1]

    out = ""
    # 1. Google Translate public gtx endpoint
    try:
        url = (
            f"https://translate.googleapis.com/translate_a/single?client=gtx&sl={sl}&tl={tl}&dt=t&q="
            + urllib.parse.quote(s)
        )
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        if isinstance(data, list) and data and isinstance(data[0], list):
            out = "".join(str(seg[0]) for seg in data[0] if isinstance(seg, list) and seg and seg[0]).strip()
    except Exception:
        pass

    # 2. Fallback: MyMemory API
    if not out:
        try:
            pair = urllib.parse.quote(f"{sl}|{tl}")
            url = f"https://api.mymory.translated.net/get?q={urllib.parse.quote(s)}&langpair={pair}"
            req = urllib.request.Request(url, headers={"User-Agent": "SlopTotal-Plagiarism/1.0"})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8", "replace"))
            out = str((data.get("responseData") or {}).get("translatedText") or "").strip()
        except Exception:
            pass

    if len(_TRANS_CACHE) > 300:
        _TRANS_CACHE.clear()
    if out:
        _TRANS_CACHE[ck] = (now, out)
    return out


_CJK_SYNONYM_MAP = str.maketrans({
    "採": "采", "利": "用", "運": "运", "藉": "借",
})
_ZH_PARA_RULES = (
    (re.compile(r"(?:采用|利用|运用|借助|使用)"), "用"),
    (re.compile(r"(?:主要|首要|核心)"), "主"),
    (re.compile(r"(?:显著|明显|突出)"), "显"),
    (re.compile(r"(?:难以|不易|很难)"), "难"),
    (re.compile(r"(?:具有|拥有|具备)"), "有"),
    (re.compile(r"(?:进行|开展|实施|展开)"), "做"),
    (re.compile(r"(?:表明|显示|说明|揭示|反映)"), "示"),
    (re.compile(r"(?:途径|方式|渠道|手段|方法)"), "法"),
    (re.compile(r"(?:降低|减少|削弱|减弱)"), "降"),
    (re.compile(r"(?:提高|增强|提升|增加)"), "升"),
    (re.compile(r"[的了是在和与及等而且或并所其该]"), ""),
)


def _fuzzy_norm_zh(norm_clause: str) -> str:
    s = norm_clause.translate(_CJK_SYNONYM_MAP)
    for pat, rep in _ZH_PARA_RULES:
        s = pat.sub(rep, s)
    return s


def _query_so360(query: str, timeout: float = 5.0) -> list[dict]:
    ck = "so360:" + query
    now = time.monotonic()
    hit = _ONLINE_CACHE.get(ck)
    if hit and (now - hit[0]) < _ONLINE_CACHE_TTL:
        return hit[1]
    url = "https://www.so.com/s?q=" + urllib.parse.quote(query)
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36",
            "Accept-Language": "zh-CN,zh;q=0.9",
        },
    )
    out: list[dict] = []
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw_html = resp.read(250000).decode("utf-8", "replace")
        cleaned = re.sub(r"<(style|script)[^>]*>.*?</\1>", " ", raw_html, flags=re.S | re.I)
        blocks = re.findall(r"<li[^>]*class=\"res-list[^\"]*\"[^>]*>(.*?)</li>", cleaned, re.S)
        for idx, blk in enumerate(blocks[:6]):
            tm = re.search(r"<h3[^>]*>.*?<a[^>]*href=\"([^\"]+)\"[^>]*>(.*?)</a>", blk, re.S)
            title = _html.unescape(re.sub(r"<[^>]+>", "", tm.group(2))).strip() if tm else ""
            href = tm.group(1) if tm else ""
            txt = re.sub(r"\s+", " ", _html.unescape(re.sub(r"<[^>]+>", " ", blk))).strip()
            if len(txt) < 30 or "AI正在分析" in txt:
                continue
            out.append({
                "source": "web",
                "ext_id": f"so360:{hashlib.md5((href or txt[:40]).encode()).hexdigest()[:12]}",
                "title": title or f"全网检索结果 #{idx + 1}",
                "url": href if href.startswith("http") else "",
                "text": (title + "\n" + txt).strip(),
            })
    except Exception:
        pass
    if len(_ONLINE_CACHE) > 200:
        _ONLINE_CACHE.clear()
    _ONLINE_CACHE[ck] = (now, out)
    return out


def _query_zhwiki(query: str, timeout: float = 5.0) -> list[dict]:
    ck = "zhwiki:" + query
    now = time.monotonic()
    hit = _ONLINE_CACHE.get(ck)
    if hit and (now - hit[0]) < _ONLINE_CACHE_TTL:
        return hit[1]
    url = (
        "https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch="
        + urllib.parse.quote(query)
        + "&format=json&srlimit=4"
    )
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "SlopTotal-Research/1.0 (https://sloptotal.mon1tr.com; admin@mon1tr.com)"},
    )
    out: list[dict] = []
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        for it in (data.get("query") or {}).get("search") or []:
            title = str(it.get("title") or "").strip()
            snip = _html.unescape(re.sub(r"<[^>]+>", "", str(it.get("snippet") or ""))).strip()
            if len(snip) < 25:
                continue
            out.append({
                "source": "zhwiki",
                "ext_id": f"zhwiki:{it.get('pageid', title)}",
                "title": f"{title}（中文维基）",
                "url": f"https://zh.wikipedia.org/wiki/{urllib.parse.quote(title)}",
                "text": (title + "\n" + snip).strip(),
            })
    except Exception:
        pass
    if len(_ONLINE_CACHE) > 200:
        _ONLINE_CACHE.clear()
    _ONLINE_CACHE[ck] = (now, out)
    return out


def _query_crossref(query: str, timeout: float = 5.0) -> list[dict]:
    ck = "cr:" + query
    now = time.monotonic()
    hit = _ONLINE_CACHE.get(ck)
    if hit and (now - hit[0]) < _ONLINE_CACHE_TTL:
        return hit[1]
    url = (
        "https://api.crossref.org/works?query="
        + urllib.parse.quote(query)
        + "&rows=5&select=DOI,title,abstract"
    )
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "SlopTotal-Plagiarism/1.0 (mailto:admin@mon1tr.com)"},
    )
    out: list[dict] = []
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        for item in (data.get("message") or {}).get("items") or []:
            titles = item.get("title") or []
            title = str(titles[0]).strip() if titles else ""
            abst = re.sub(r"<[^>]+>", " ", str(item.get("abstract") or "")).strip()
            full = (title + "\n" + abst).strip() if abst else title
            if len(full) < 25:
                continue
            doi = str(item.get("DOI") or "")
            out.append(
                {
                    "source": "crossref",
                    "ext_id": doi or title[:40],
                    "title": title or "Crossref Paper",
                    "url": f"https://doi.org/{doi}" if doi else "",
                    "text": full,
                }
            )
    except Exception:
        pass
    if len(_ONLINE_CACHE) > 200:
        _ONLINE_CACHE.clear()
    _ONLINE_CACHE[ck] = (now, out)
    return out


def _reconstruct_openalex_abstract(inv: dict | None) -> str:
    if not isinstance(inv, dict) or not inv:
        return ""
    pos: list[tuple[int, str]] = []
    for word, idxs in inv.items():
        if isinstance(idxs, list):
            for i in idxs:
                pos.append((int(i), str(word)))
    pos.sort()
    return " ".join(w for _, w in pos)


def _query_openalex(query: str, timeout: float = 5.5) -> list[dict]:
    ck = "oa:" + query
    now = time.monotonic()
    hit = _ONLINE_CACHE.get(ck)
    if hit and (now - hit[0]) < _ONLINE_CACHE_TTL:
        return hit[1]
    url = (
        "https://api.openalex.org/works?search="
        + urllib.parse.quote(query)
        + "&per-page=8&select=id,title,doi,abstract_inverted_index"
    )
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "SlopTotal-Plagiarism/1.0 (mailto:admin@mon1tr.com)"},
    )
    out: list[dict] = []
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        for w in data.get("results") or []:
            title = str(w.get("title") or "").strip()
            abst = _reconstruct_openalex_abstract(w.get("abstract_inverted_index"))
            full = (title + "\n" + abst).strip() if abst else title
            if len(full) < 25:
                continue
            doi = str(w.get("doi") or w.get("id") or "")
            out.append(
                {
                    "source": "openalex",
                    "ext_id": str(w.get("id") or doi or title[:40]),
                    "title": title or "OpenAlex Paper",
                    "url": doi,
                    "text": full,
                }
            )
    except Exception:
        pass
    if len(_ONLINE_CACHE) > 200:
        _ONLINE_CACHE.clear()
    _ONLINE_CACHE[ck] = (now, out)
    return out


def _query_baike(term: str, timeout: float = 4.0) -> list[dict]:
    ck = "bk:" + term
    now = time.monotonic()
    hit = _ONLINE_CACHE.get(ck)
    if hit and (now - hit[0]) < _ONLINE_CACHE_TTL:
        return hit[1]
    url = (
        "https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_key="
        + urllib.parse.quote(term)
    )
    req = urllib.request.Request(url, headers={"User-Agent": "SlopTotal-Plagiarism/1.0"})
    out: list[dict] = []
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
        title = str(data.get("title") or "").strip()
        abst = str(data.get("abstract") or "").strip()
        if title and len(abst) >= 25:
            out.append(
                {
                    "source": "baike",
                    "ext_id": f"baike:{title}",
                    "title": f"{title}（百度百科）",
                    "url": str(data.get("url") or f"https://baike.baidu.com/item/{urllib.parse.quote(title)}"),
                    "text": title + "\n" + abst,
                }
            )
    except Exception:
        pass
    if len(_ONLINE_CACHE) > 200:
        _ONLINE_CACHE.clear()
    _ONLINE_CACHE[ck] = (now, out)
    return out


_ZH_FUNC_SPLIT_RE = re.compile(
    r"(?:的|了|在|是|和|与|及|等|将|把|被|对|从|至|到|为|中|上|下|内|外|于|以|而|且|或|并|但|再|则|如|其|该|"
    r"通过|进行|产生|主要|进入|可以|使其|目前|已经|这些|对于|基本|比如|通常|显著|难以|同时|可能|依据|不同|"
    r"以及|采用|利用|使用|角度|方面|过程|作用|影响|问题|情况|方式|时间|左右|包括|属于|称为|是指|一种|两类|一是|二是|"
    r"[^\u4e00-\u9fff]+)"
)


def _extract_zh_terms(text: str) -> list[str]:
    terms: list[str] = []
    for m in re.findall(r"《([^《》]{3,24})》", text):
        if m not in terms:
            terms.append(m)
    for chunk in _ZH_FUNC_SPLIT_RE.split(text):
        c = chunk.strip()
        if 2 <= len(c) <= 10 and c not in terms:
            terms.append(c)
    return terms


def _extract_online_queries(raw_text: str, max_oa: int = 8, max_bk: int = 8) -> tuple[list[str], list[str]]:
    """Extract clean domain keyword queries for OpenAlex and technical terms for Baidu Baike."""
    sents = [s.strip() for s in re.split(r"[。！？!?\n]+", raw_text) if len(s.strip()) >= 14]
    if len(sents) > max_oa:
        step = len(sents) / max_oa
        picked = [sents[int(i * step)] for i in range(max_oa)]
    else:
        picked = sents

    oa_queries: list[str] = []
    for s in picked:
        cjk_terms = _extract_zh_terms(s)
        if len(cjk_terms) >= 2:
            # Prefer longer, more specific domain terms + top repeated anchors
            picked_terms = sorted(cjk_terms, key=lambda x: -len(x))[:5]
            q = " ".join(picked_terms)
        else:
            words = re.findall(r"[A-Za-z][A-Za-z0-9\-]{2,}", s)
            q = " ".join(words[:7])
        if q and q not in oa_queries:
            oa_queries.append(q)

    # Pick high-specificity domain terms (3-8 chars) for Baidu Baike
    all_terms = _extract_zh_terms(raw_text)
    bk_terms = [t for t in all_terms if 3 <= len(t) <= 8]
    if len(bk_terms) < max_bk:
        bk_terms.extend(t for t in all_terms if len(t) == 2 and t not in bk_terms)
    return oa_queries[:max_oa], bk_terms[:max_bk]


def _fetch_online_candidates(raw_text: str, timeout: float = 7.5) -> list[dict]:
    oa_qs, bk_ts = _extract_online_queries(raw_text)
    if not oa_qs and not bk_ts:
        return []
    seen_keys: set[str] = set()
    results: list[dict] = []
    next_id = -100
    with ThreadPoolExecutor(max_workers=10) as ex:
        futs = [ex.submit(_query_openalex, q, 5.5) for q in oa_qs[:5]]
        futs.extend(ex.submit(_query_crossref, q, 5.5) for q in oa_qs[:4])
        futs.extend(ex.submit(_query_baike, t, 4.0) for t in bk_ts)
        # Live Chinese web + Wikipedia snippets for textbook/standard/policy coverage
        for q in oa_qs[:2]:
            if _CJK_RE.search(q):
                futs.append(ex.submit(_query_so360, q, 4.5))
                futs.append(ex.submit(_query_zhwiki, q, 4.5))
        # Also include exact book/policy titles in quotes for So360
        for m in re.findall(r"《([^《》]{4,28})》", raw_text)[:2]:
            futs.append(ex.submit(_query_so360, m, 4.5))
        try:
            for fut in as_completed(futs, timeout=timeout):
                try:
                    items = fut.result(timeout=0.5)
                except Exception:
                    continue
                for it in items:
                    key = it["source"] + ":" + it["ext_id"]
                    if key in seen_keys:
                        continue
                    seen_keys.add(key)
                    results.append(
                        {
                            "doc_id": next_id,
                            "source": it["source"],
                            "ext_id": it["ext_id"],
                            "title": it["title"],
                            "url": it["url"],
                            "text": it["text"],
                            "fp_hits": 1,
                        }
                    )
                    next_id -= 1
        except Exception:
            pass
    return results



_NOISE_LINE_RE = re.compile(
    r"(?:提示[:：]\s*评论内容为网友针对条目.{0,80}展开的讨论"
    r"|网友针对条目.{0,60}讨论"
    r"|免责声明[:：]?\s*(?:百度百科|维基百科)"
    r"|编辑本段|词条标签[:：]|开放分类[:：]"
    r"|本词条由[\u4e00-\u9fffA-Za-z0-9_]+(?:认证|编写|审核))",
    re.I,
)


def _clean_candidate_noise(text: str) -> str:
    if not text:
        return ""
    lines = []
    for ln in text.splitlines():
        if _NOISE_LINE_RE.search(ln):
            continue
        lines.append(ln)
    return "\n".join(lines)

def _find_matching_spans(
    q_raw: str,
    q_norm: str,
    q_map: list[int],
    cand_raw: str,
    min_match_chars: int = 13,
) -> list[dict]:
    """Align normalized query against candidate text and map spans back to raw offsets."""
    cand_raw = _clean_candidate_noise(cand_raw)
    c_norm, c_map = normalize_with_map(cand_raw)
    if not q_norm or not c_norm:
        return []

    sm = difflib.SequenceMatcher(None, q_norm, c_norm, autojunk=False)
    blocks = [b for b in sm.get_matching_blocks() if b.size >= min_match_chars]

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

    # Secondary PaperPass-style clause-level fuzzy alignment (synonym-normalized 2-gram containment)
    cand_clauses = [s.strip() for s in re.split(r"[。！？；，,!?\n]+", cand_raw) if len(s.strip()) >= 10]
    if cand_clauses:
        cand_grams = []
        for cs in cand_clauses[:500]:
            cn, _ = normalize_with_map(cs)
            fn = _fuzzy_norm_zh(cn) if _CJK_RE.search(cn) else cn
            if len(fn) >= 8:
                g2 = {fn[i : i + 2] for i in range(len(fn) - 1)}
                cand_grams.append((cs, g2))
        if cand_grams:
            for m in re.finditer(r"[^。！？；，,!?\n]{10,}", q_raw):
                qs, qe = m.start(), m.end()
                if sum(exact_covered[qs:qe]) > (qe - qs) * 0.5:
                    continue
                qn, _ = normalize_with_map(m.group(0))
                fn = _fuzzy_norm_zh(qn) if _CJK_RE.search(qn) else qn
                if len(fn) < 8:
                    continue
                qg2 = {fn[i : i + 2] for i in range(len(fn) - 1)}
                if not qg2:
                    continue
                best_score = 0.0
                best_cs = ""
                for cs, cg2 in cand_grams:
                    i2 = len(qg2 & cg2)
                    if i2 < 4:
                        continue
                    score = i2 / len(qg2)
                    if score > best_score:
                        best_score = score
                        best_cs = cs
                if best_score >= 0.36:
                    mtype = "heavy_similar" if best_score >= 0.70 else "paraphrase"
                    spans.append(
                        {
                            "start": qs,
                            "end": qe,
                            "norm_len": len(qn),
                            "match_type": mtype,
                            "similarity": round(min(1.0, best_score), 2),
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
        try:
            docs_size_mb = round(DOCS_DB_PATH.stat().st_size / (1024 * 1024), 1)
        except OSError:
            docs_size_mb = 0.0
        return {
            "ready": docs_count > 0,
            "docs_count": docs_count,
            "fps_count": int(fps_sum),
            "sources": sources,
            "db_size_mb": db_size_mb,
            "docs_db_size_mb": docs_size_mb,
            "indexed_files": indexed_files,
        }
    finally:
        conn.close()


def _cross_lingual_candidates(
    raw: str,
    is_zh_query: bool,
    db_path: Path,
    enable_online: bool = True,
    max_sents: int = 6,
) -> tuple[list[tuple[int, int, str, str]], list[dict]]:
    """Translate key sentences (ZH<->EN) and retrieve cross-lingual candidates from SQLite + OpenAlex/Crossref."""
    raw_sents = []
    for m in re.finditer(r"[^。！？!?\n]{18,}", raw):
        s = m.group(0).strip()
        if len(s) >= 18:
            raw_sents.append((m.start(), m.end(), s))
    if not raw_sents:
        return [], []
    if len(raw_sents) > max_sents:
        step = len(raw_sents) / max_sents
        picked = [raw_sents[int(i * step)] for i in range(max_sents)]
    else:
        picked = raw_sents

    sl, tl = ("zh-CN", "en") if is_zh_query else ("en", "zh-CN")
    translated_pairs: list[tuple[int, int, str, str]] = []
    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = {ex.submit(_translate_text, s, sl, tl, 4.5): (qs, qe, s) for qs, qe, s in picked}
        try:
            for fut in as_completed(futs, timeout=7.0):
                qs, qe, orig_s = futs[fut]
                try:
                    tr = fut.result(timeout=0.5)
                except Exception:
                    tr = ""
                if tr and len(tr) >= 12:
                    translated_pairs.append((qs, qe, orig_s, tr))
        except Exception:
            pass

    if not translated_pairs:
        return [], []

    combined_tr = "\n".join(tr for _, _, _, tr in translated_pairs)
    cands: list[dict] = []

    # 1. Local SQLite fingerprint lookup on translated text
    db_path = Path(db_path)
    if db_path.is_file():
        q_fps = list(extract_fingerprints(combined_tr))
        if q_fps:
            conn = open_db(db_path, read_only=True)
            try:
                cur = conn.cursor()
                doc_hits: Counter[int] = Counter()
                for i in range(0, len(q_fps), 400):
                    chunk = q_fps[i : i + 400]
                    placeholders = ",".join("?" for _ in chunk)
                    rows = cur.execute(
                        f"SELECT fp, doc_id FROM fps WHERE fp IN ({placeholders})",
                        chunk,
                    ).fetchall()
                    by_fp: dict[int, list[int]] = {}
                    for fp_val, did in rows:
                        by_fp.setdefault(fp_val, []).append(did)
                    for dids in by_fp.values():
                        if len(dids) <= MAX_DF_STOP:
                            for did in dids:
                                doc_hits[did] += 1
                top_ids = [did for did, _ in doc_hits.most_common(12)]
                if top_ids:
                    placeholders = ",".join("?" for _ in top_ids)
                    for row in cur.execute(
                        f"SELECT doc_id, source, ext_id, title, url, text_z FROM docs WHERE doc_id IN ({placeholders})",
                        top_ids,
                    ).fetchall():
                        did, src, ext_id, title, url, text_z = row
                        try:
                            txt = zlib.decompress(text_z).decode("utf-8", errors="replace")
                        except Exception:
                            continue
                        cands.append({
                            "doc_id": did,
                            "source": src,
                            "ext_id": ext_id,
                            "title": title,
                            "url": url,
                            "text": txt,
                        })
            finally:
                conn.close()

    # 2. Online OpenAlex / Crossref lookup on translated English sentences
    if enable_online and tl == "en":
        next_id = -500
        seen = set()
        with ThreadPoolExecutor(max_workers=4) as ex:
            futs = [ex.submit(_query_openalex, tr[:80], 4.5) for _, _, _, tr in translated_pairs[:3]]
            futs.extend(ex.submit(_query_crossref, tr[:80], 4.5) for _, _, _, tr in translated_pairs[:2])
            try:
                for fut in as_completed(futs, timeout=6.0):
                    try:
                        items = fut.result(timeout=0.5)
                    except Exception:
                        continue
                    for it in items:
                        k = it["source"] + ":" + it["ext_id"]
                        if k in seen:
                            continue
                        seen.add(k)
                        cands.append({
                            "doc_id": next_id,
                            "source": it["source"],
                            "ext_id": it["ext_id"],
                            "title": it["title"],
                            "url": it["url"],
                            "text": it["text"],
                        })
                        next_id -= 1
            except Exception:
                pass

    return translated_pairs, cands


def _align_cross_lingual(
    translated_pairs: list[tuple[int, int, str, str]],
    cands: list[dict],
    tl: str,
) -> list[dict]:
    """Compare translated sentences against cross-lingual candidate texts and map hits back to original offsets."""
    if not translated_pairs or not cands:
        return []
    hits: list[dict] = []
    for qs, qe, orig_s, tr_s in translated_pairs:
        if tl == "en":
            q_words = [w for w in _WORD_RE.findall(tr_s.lower()) if len(w) >= 3]
            if len(q_words) < 4:
                continue
            q_wset = set(q_words)
            q_bi = {(q_words[i], q_words[i + 1]) for i in range(len(q_words) - 1)}
            best = (0.0, None, "")
            for cand in cands:
                for cs in re.split(r"[.!?\n]+", cand["text"]):
                    cs = cs.strip()
                    if len(cs) < 25:
                        continue
                    cw = [w for w in _WORD_RE.findall(cs.lower()) if len(w) >= 3]
                    if len(cw) < 4:
                        continue
                    c_wset = set(cw)
                    w_cov = len(q_wset & c_wset) / len(q_wset)
                    if w_cov < 0.35:
                        continue
                    c_bi = {(cw[i], cw[i + 1]) for i in range(len(cw) - 1)}
                    bi_cov = (len(q_bi & c_bi) / len(q_bi)) if q_bi else 0.0
                    score = 0.65 * w_cov + 0.35 * bi_cov
                    if score > best[0]:
                        best = (score, cand, cs[:220])
            if best[0] >= 0.40 and best[1] is not None:
                hits.append({
                    "start": qs,
                    "end": qe,
                    "cand": best[1],
                    "similarity": round(min(1.0, best[0]), 2),
                    "query_excerpt": orig_s,
                    "source_excerpt": f"[译: {tr_s[:90]}] {best[2]}",
                })
        else:
            qn, _ = normalize_with_map(tr_s)
            fn = _fuzzy_norm_zh(qn)
            if len(fn) < 8:
                continue
            qg2 = {fn[i : i + 2] for i in range(len(fn) - 1)}
            best = (0.0, None, "")
            for cand in cands:
                for cs in re.split(r"[。！？；!?\n]+", cand["text"]):
                    cs = cs.strip()
                    if len(cs) < 12:
                        continue
                    cn, _ = normalize_with_map(cs)
                    cfn = _fuzzy_norm_zh(cn)
                    if len(cfn) < 8:
                        continue
                    cg2 = {cfn[i : i + 2] for i in range(len(cfn) - 1)}
                    cov = len(qg2 & cg2) / len(qg2)
                    if cov > best[0]:
                        best = (cov, cand, cs[:220])
            if best[0] >= 0.42 and best[1] is not None:
                hits.append({
                    "start": qs,
                    "end": qe,
                    "cand": best[1],
                    "similarity": round(min(1.0, best[0]), 2),
                    "query_excerpt": orig_s,
                    "source_excerpt": f"[译: {tr_s[:90]}] {best[2]}",
                })
    return hits


def check_plagiarism(
    text: str,
    db_path: Path = DEFAULT_DB_PATH,
    reference_text: str = "",
    private_refs: list[dict] | None = None,
    sources: list[str] | None = None,
    min_match_chars: int = 13,
    top_k: int = 40,
    enable_online: bool = True,
    cross_lingual: bool = True,
    progress_cb=None,
) -> dict:
    t0 = time.monotonic()

    def _p(pct: int, stage: str, detail: str = "") -> None:
        if progress_cb:
            try:
                progress_cb(pct, stage, detail)
            except Exception:
                pass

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

    # Optional in-memory private reference files (never persisted to public DB)
    if isinstance(private_refs, list):
        for ridx, pref in enumerate(private_refs[:20]):
            if not isinstance(pref, dict):
                continue
            ptext = str(pref.get("text") or "").strip()
            ptitle = str(pref.get("title") or f"Private Ref #{ridx + 1}").strip()[:160]
            if len(ptext) >= 15:
                candidates.append(
                    {
                        "doc_id": -100 - ridx,
                        "source": "private",
                        "ext_id": f"private_{ridx}",
                        "title": ptitle,
                        "url": "",
                        "text": ptext,
                        "fp_hits": 999998 - ridx,
                    }
                )

    # Stage 1: Disk-backed SQLite Winnowing fingerprint lookup
    # The UI's "arxiv" checkbox covers both full-text arXiv and the separate
    # arxiv_meta source produced by the OAI-PMH metadata harvester.
    allowed_sources = None
    if sources:
        allowed_sources = set()
        for _src in sources:
            if _src == "arxiv":
                allowed_sources.update(("arxiv", "arxiv_meta"))
            else:
                allowed_sources.add(_src)
    db_path = Path(db_path)
    if db_path.is_file() and (allowed_sources is None or len(allowed_sources) > 0):
        _p(4, "fingerprint")
        q_fps = list(extract_fingerprints(raw))
        if q_fps:
            _p(10, "lookup", f"{len(q_fps)}")
            conn = open_db(db_path, read_only=True)
            try:
                cur = conn.cursor()
                doc_hits: Counter[int] = Counter()
                # Query in chunks of 400 to stay well under SQLite variable limit
                _n_chunks = max(1, (len(q_fps) + 399) // 400)
                for _chunk_i in range(0, len(q_fps), 400):
                    _p(10 + int(30 * (_chunk_i // 400 + 1) / _n_chunks), "lookup")
                    chunk = q_fps[_chunk_i : _chunk_i + 400]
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

    # Stage 1b: Optional live online academic + encyclopedia recall (OpenAlex + Baidu Baike)
    if enable_online:
        _p(45, "online")
        try:
            online_cands = _fetch_online_candidates(raw, timeout=7.5)
            candidates.extend(online_cands)
        except Exception:
            pass

    # Stage 2: Exact span + PaperPass-style clause-level weighted alignment
    _p(55, "align")
    all_spans: list[dict] = []
    matched_sources: list[dict] = []
    covered_weight = [0.0] * len(raw)

    _n_cand = max(1, len(candidates))
    for _ci, cand in enumerate(candidates):
        _p(55 + int(30 * (_ci + 1) / _n_cand), "align", str(cand.get("title") or "")[:60])
        spans = _find_matching_spans(raw, q_norm, q_map, cand["text"], min_match_chars=eff_min_chars)
        if not spans:
            continue
        src_weight = [0.0] * len(raw)
        for sp in spans:
            w = 1.0 if sp.get("match_type") in ("exact", "heavy_similar") else float(sp.get("similarity", 0.5))
            for idx in range(sp["start"], sp["end"]):
                if w > src_weight[idx]:
                    src_weight[idx] = w
                if w > covered_weight[idx]:
                    covered_weight[idx] = w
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
        src_chars = round(sum(src_weight[i] for i in q_map))
        if src_chars <= 0:
            continue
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

    # Stage 2b: Optional ZH <-> EN cross-lingual plagiarism alignment
    if cross_lingual and total_norm_chars >= 25:
        _p(88, "crosslingual")
        try:
            is_zh_q = cjk_count >= total_norm_chars * 0.25
            tr_pairs, cl_cands = _cross_lingual_candidates(
                raw, is_zh_q, db_path, enable_online=enable_online
            )
            cl_hits = _align_cross_lingual(tr_pairs, cl_cands, "en" if is_zh_q else "zh-CN")
            cl_by_doc: dict[int, list[dict]] = {}
            for h in cl_hits:
                cand = h["cand"]
                did = cand["doc_id"]
                w = float(h["similarity"])
                for idx in range(h["start"], h["end"]):
                    if w > covered_weight[idx]:
                        covered_weight[idx] = w
                all_spans.append({
                    "start": h["start"],
                    "end": h["end"],
                    "doc_id": did,
                    "source": cand["source"],
                    "title": cand["title"],
                    "url": cand["url"],
                    "match_type": "cross_lingual",
                    "similarity": h["similarity"],
                    "query_excerpt": h["query_excerpt"],
                    "source_excerpt": h["source_excerpt"],
                })
                cl_by_doc.setdefault(did, []).append(h)
            for did, dhits in cl_by_doc.items():
                cand = dhits[0]["cand"]
                src_chars = sum(round((h["end"] - h["start"]) * h["similarity"]) for h in dhits)
                matched_sources.append({
                    "doc_id": did,
                    "source": cand["source"],
                    "ext_id": cand["ext_id"],
                    "title": "[跨语言] " + cand["title"],
                    "url": cand["url"],
                    "matched_chars": src_chars,
                    "coverage_pct": round(min(100.0, (src_chars / total_norm_chars) * 100.0), 2),
                    "span_count": len(dhits),
                    "sample_excerpt": dhits[0]["source_excerpt"][:240],
                })
            matched_sources.sort(key=lambda x: x["matched_chars"], reverse=True)
        except Exception:
            pass

    # Collapse duplicated "A · A" titles and deduplicate matched_sources by title, URL, and excerpt
    _seen_titles: set[tuple[str, str]] = set()
    _seen_urls: set[str] = set()
    _seen_excerpts: set[tuple[str, str]] = set()
    _deduped: list[dict] = []
    for _ms in sorted(matched_sources, key=lambda x: x.get("matched_chars", 0), reverse=True):
        _title = str(_ms.get("title") or "").strip()
        if " · " in _title:
            _parts = [pt.strip() for pt in _title.split(" · ") if pt.strip()]
            if len(_parts) >= 2 and len(set(_parts)) == 1:
                _ms["title"] = _parts[0]
        _src = str(_ms.get("source") or "")
        _norm_title = re.sub(r"[\W_]+", "", str(_ms.get("title") or "").lower())
        _norm_url = str(_ms.get("url") or "").strip().lower()
        _norm_exc = re.sub(r"\s+", "", str(_ms.get("sample_excerpt") or "")[:80].lower())
        _t_key = (_src, _norm_title) if _norm_title else None
        _e_key = (_src, _norm_exc) if len(_norm_exc) >= 16 else None
        if _t_key and _t_key in _seen_titles:
            continue
        if _norm_url and _norm_url in _seen_urls:
            continue
        if _e_key and _e_key in _seen_excerpts:
            continue
        if _t_key:
            _seen_titles.add(_t_key)
        if _norm_url:
            _seen_urls.add(_norm_url)
        if _e_key:
            _seen_excerpts.add(_e_key)
        _deduped.append(_ms)
    matched_sources = _deduped

    _p(95, "finalize")
    matched_chars = round(sum(covered_weight[i] for i in q_map))
    overall_rate = round(min(100.0, (matched_chars / total_norm_chars) * 100.0), 2)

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
