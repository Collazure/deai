#!/usr/bin/env python3
"""Strip -> Free Rewrite -> Semantic Vector Re-projection for facts, citations, and long quotes.

Designed to work with any sentence embedding callable `embed_fn(texts: list[str]) -> list[list[float]]`
(e.g. paraphrase-multilingual-MiniLM-L12-v2), keeping 7B rewrite models free of rigid literal rules.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Callable

EmbedFn = Callable[[list[str]], list[list[float]]]

CIT_RE = re.compile(
    r"\[\d+(?:[-–,，]\s*\d+)*\]"
    r"|\([A-Z][A-Za-z\-]+(?:\s+et\s+al\.)?,?\s*(?:19|20)\d{2}[a-z]?\)"
)
LONG_QUOTE_RE = re.compile(
    r"(?:“[^”\n]{15,}”|\"[^\"\n]{15,}\")(?:\s*(?:\[\d+(?:[-–,，]\s*\d+)*\]))?"
)
NUM_RE = re.compile(
    r"(?<![A-Za-z0-9.])\d+(?:[.,]\d+)*(?:[%％]|万元|亿元|万亩|平方米|万人|个百分点|倍|年|Gyr|Hz|GB|MB)?"
)
SENT_SPLIT_RE = re.compile(r"(?<=[。！？；.!?;])\s*")


def split_sentences(text: str) -> list[str]:
    parts = [p.strip() for p in SENT_SPLIT_RE.split(text.strip()) if p.strip()]
    return parts if parts else ([text.strip()] if text.strip() else [])


def cosine(u: list[float], v: list[float]) -> float:
    dot = sum(a * b for a, b in zip(u, v))
    nu = math.sqrt(sum(a * a for a in u)) or 1.0
    nv = math.sqrt(sum(b * b for b in v)) or 1.0
    return dot / (nu * nv)


@dataclass
class AnchorItem:
    token: str
    orig_sent_idx: int
    vec: list[float]


@dataclass
class AnchorBundle:
    src_text: str
    clean_src: str
    clean_src_vec: list[float]
    citations: list[AnchorItem] = field(default_factory=list)
    long_quotes: list[AnchorItem] = field(default_factory=list)
    numbers: list[AnchorItem] = field(default_factory=list)


def strip_anchors(text: str, embed_fn: EmbedFn) -> tuple[str, AnchorBundle]:
    """Strip citations and >=15-char quotes while recording sentence embeddings for re-projection.

    Numeric facts stay in clean_src to preserve natural perplexity, while their source sentence
    embeddings are recorded for post-rewrite verification / local repair.
    """
    raw = text.strip()
    sents = split_sentences(raw)
    sent_vecs = embed_fn(sents) if sents else []

    citations: list[AnchorItem] = []
    long_quotes: list[AnchorItem] = []
    numbers: list[AnchorItem] = []
    clean_sents: list[str] = []

    for idx, sent in enumerate(sents):
        vec = sent_vecs[idx] if idx < len(sent_vecs) else []
        s_work = sent

        # 1. Extract long direct quotes (>=15 chars) first (along with any immediately attached [n])
        for m in LONG_QUOTE_RE.finditer(s_work):
            long_quotes.append(AnchorItem(token=m.group(0).strip(), orig_sent_idx=idx, vec=vec))
        s_work = LONG_QUOTE_RE.sub("", s_work)

        # 2. Extract remaining citations
        for m in CIT_RE.finditer(s_work):
            citations.append(AnchorItem(token=m.group(0).strip(), orig_sent_idx=idx, vec=vec))
        s_work = CIT_RE.sub("", s_work)

        # 3. Record numeric facts (keep them in clean_sents)
        for m in NUM_RE.finditer(s_work):
            numbers.append(AnchorItem(token=m.group(0).strip(), orig_sent_idx=idx, vec=vec))

        s_work = re.sub(r"\s{2,}", " ", s_work).strip()
        s_work = re.sub(r"\s+([，。！？；,.!?;])", r"\1", s_work)
        if s_work:
            clean_sents.append(s_work)

    clean_src = " ".join(clean_sents) if not re.search(r"[\u4e00-\u9fff]", raw) else "".join(clean_sents)
    clean_src = re.sub(r"\s{2,}", " ", clean_src).strip() or raw
    clean_src_vec = embed_fn([clean_src])[0]
    bundle = AnchorBundle(
        src_text=raw,
        clean_src=clean_src,
        clean_src_vec=clean_src_vec,
        citations=citations,
        long_quotes=long_quotes,
        numbers=numbers,
    )
    return clean_src, bundle


def _insert_before_terminal_punct(sent: str, token: str) -> str:
    m = re.search(r"([。！？；.!?;]+)$", sent)
    if m:
        body = sent[: m.start()].rstrip()
        punct = m.group(1)
        sep = " " if (token.startswith("(") and body and body[-1].isalnum()) else ""
        return f"{body}{sep}{token}{punct}"
    sep = " " if (token.startswith("(") and sent and sent[-1].isalnum()) else ""
    return f"{sent}{sep}{token}"


def reproject_anchors(
    rewritten: str,
    bundle: AnchorBundle,
    embed_fn: EmbedFn,
) -> tuple[str, dict]:
    """Re-project stripped citations and long quotes back onto the semantically closest sentences."""
    dst = rewritten.strip()
    if not dst:
        return dst, {"doc_cosine": 0.0, "missing_numbers": [n.token for n in bundle.numbers]}

    dst_sents = split_sentences(dst)
    dst_vecs = embed_fn(dst_sents) if dst_sents else []
    doc_vec = embed_fn([dst])[0]
    doc_cos = cosine(bundle.clean_src_vec, doc_vec)

    # 1. Re-project citations with anti-clumping penalty
    if bundle.citations and dst_sents:
        used_counts = [0] * len(dst_sents)
        for cit in bundle.citations:
            if cit.token in dst_sents:
                continue
            best_j = 0
            best_score = -1e9
            for j, u in enumerate(dst_vecs):
                sc = cosine(cit.vec, u) - 0.12 * used_counts[j]
                if sc > best_score:
                    best_score = sc
                    best_j = j
            if cit.token not in dst_sents[best_j]:
                dst_sents[best_j] = _insert_before_terminal_punct(dst_sents[best_j], cit.token)
            used_counts[best_j] += 1

    # 2. Re-project long direct quotes after the highest-similarity sentence
    if bundle.long_quotes and dst_sents:
        for lq in bundle.long_quotes:
            if lq.token in "".join(dst_sents):
                continue
            best_j = max(range(len(dst_vecs)), key=lambda j: cosine(lq.vec, dst_vecs[j]))
            is_zh = bool(re.search(r"[\u4e00-\u9fff]", dst_sents[best_j]))
            if is_zh:
                dst_sents[best_j] = f"{dst_sents[best_j]}原文指出：{lq.token}。"
            else:
                dst_sents[best_j] = f"{dst_sents[best_j]} Specifically, {lq.token}."

    # 3. Check numeric facts (zero extra cost if all present)
    is_zh_doc = bool(re.search(r"[\u4e00-\u9fff]", bundle.src_text))
    final_text = "".join(dst_sents) if is_zh_doc else " ".join(dst_sents)
    final_text = re.sub(r"\s{2,}", " ", final_text).strip()

    missing_nums: list[dict] = []
    for num in bundle.numbers:
        if num.token not in final_text:
            best_j = max(range(len(dst_vecs)), key=lambda j: cosine(num.vec, dst_vecs[j])) if dst_vecs else 0
            missing_nums.append({"token": num.token, "target_sent_idx": best_j})

    meta = {
        "doc_cosine": round(doc_cos, 4),
        "citations_reprojected": len(bundle.citations),
        "long_quotes_reprojected": len(bundle.long_quotes),
        "missing_numbers": missing_nums,
    }
    return final_text, meta
