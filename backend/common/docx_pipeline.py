"""Pure-stdlib OOXML (.docx) paragraph extraction & format-preserving rebuild."""

from __future__ import annotations

import io
import re
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
XML_NS = "http://www.w3.org/XML/1998/namespace"

_COMMON_NS = {
    "w": W_NS,
    "m": M_NS,
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
    "mc": "http://schemas.openxmlformats.org/markup-compatibility/2006",
    "w14": "http://schemas.microsoft.com/office/word/2010/wordml",
    "w15": "http://schemas.microsoft.com/office/word/2012/wordml",
    "v": "urn:schemas-microsoft-com:vml",
    "o": "urn:schemas-microsoft-com:office:office",
}

_HEADING_STYLE_RE = re.compile(r"^(?:heading|title|subtitle|toc|caption|header|footer|标题|目录|题注)", re.I)
_CAPTION_TEXT_RE = re.compile(r"^(?:图|表|Fig\.?|Figure|Table)\s*\d+[\.\-:\s]", re.I)
_REF_HEADING_RE = re.compile(r"^(?:参考文献|references|bibliography|致\s*谢|acknowledg?ments?)$", re.I)


def _register_all_namespaces(xml_bytes: bytes) -> None:
    for prefix, uri in _COMMON_NS.items():
        ET.register_namespace(prefix, uri)
    try:
        for _, (prefix, uri) in ET.iterparse(io.BytesIO(xml_bytes), events=["start-ns"]):
            if prefix:
                ET.register_namespace(prefix, uri)
    except Exception:
        pass


def _wtag(local: str) -> str:
    return f"{{{W_NS}}}{local}"


def _p_style(p_el: ET.Element) -> str:
    ppr = p_el.find(_wtag("pPr"))
    if ppr is None:
        return ""
    ps = ppr.find(_wtag("pStyle"))
    if ps is None:
        return ""
    return str(ps.attrib.get(_wtag("val")) or ps.attrib.get("val") or "")


def _p_text(p_el: ET.Element) -> str:
    parts: list[str] = []
    for el in p_el.iter():
        if el.tag == _wtag("t") and el.text:
            parts.append(el.text)
        elif el.tag == _wtag("tab"):
            parts.append("\t")
        elif el.tag in (_wtag("br"), _wtag("cr")):
            parts.append("\n")
    return "".join(parts)


def _has_equation(p_el: ET.Element) -> bool:
    omath = f"{{{M_NS}}}oMath"
    omath_para = f"{{{M_NS}}}oMathPara"
    for el in p_el.iter():
        if el.tag in (omath, omath_para):
            return True
    return False


def _has_drawing(p_el: ET.Element) -> bool:
    drawing = _wtag("drawing")
    pict = _wtag("pict")
    for el in p_el.iter():
        if el.tag in (drawing, pict):
            return True
    return False


def extract_docx_paragraphs(docx_bytes: bytes) -> dict:
    """Extract top-level body paragraphs from a .docx archive with skip heuristics."""
    with zipfile.ZipFile(io.BytesIO(docx_bytes), "r") as zf:
        if "word/document.xml" not in zf.namelist():
            raise ValueError("Invalid .docx: missing word/document.xml")
        xml_bytes = zf.read("word/document.xml")

    root = ET.fromstring(xml_bytes)
    body = root.find(_wtag("body"))
    if body is None:
        raise ValueError("Invalid .docx: missing w:body")

    paragraphs: list[dict] = []
    in_references = False
    editable_texts: list[str] = []

    p_idx = 0
    for child in list(body):
        if child.tag != _wtag("p"):
            continue
        text = _p_text(child).strip()
        style = _p_style(child)
        skip = False
        skip_reason = ""

        if _REF_HEADING_RE.match(text):
            in_references = True
            skip = True
            skip_reason = "references_heading"
        elif in_references:
            skip = True
            skip_reason = "references"
        elif _HEADING_STYLE_RE.match(style):
            skip = True
            skip_reason = "heading"
        elif not text or len(text) < 25:
            skip = True
            skip_reason = "short"
        elif _CAPTION_TEXT_RE.match(text):
            skip = True
            skip_reason = "caption"
        elif _has_equation(child) and len(re.sub(r"\s+", "", text)) < 40:
            skip = True
            skip_reason = "equation"
        elif _has_drawing(child) and len(text) < 30:
            skip = True
            skip_reason = "figure"

        paragraphs.append(
            {
                "index": p_idx,
                "text": text,
                "style": style,
                "skip": skip,
                "skip_reason": skip_reason,
            }
        )
        if not skip:
            editable_texts.append(text)
        p_idx += 1

    return {
        "paragraphs": paragraphs,
        "body_text": "\n\n".join(editable_texts),
        "total_paragraphs": len(paragraphs),
        "editable_paragraphs": len(editable_texts),
    }


def _clone_first_rpr(p_el: ET.Element) -> ET.Element | None:
    for r in p_el.findall(_wtag("r")):
        t = r.find(_wtag("t"))
        if t is not None and (t.text or "").strip():
            rpr = r.find(_wtag("rPr"))
            if rpr is not None:
                return ET.fromstring(ET.tostring(rpr, encoding="utf-8"))
    for r in p_el.findall(_wtag("r")):
        rpr = r.find(_wtag("rPr"))
        if rpr is not None:
            return ET.fromstring(ET.tostring(rpr, encoding="utf-8"))
    return None


def _make_run(text: str, rpr: ET.Element | None, tag_name: str = "t") -> ET.Element:
    r = ET.Element(_wtag("r"))
    if rpr is not None:
        r.append(ET.fromstring(ET.tostring(rpr, encoding="utf-8")))
    t = ET.SubElement(r, _wtag(tag_name))
    if text.startswith(" ") or text.endswith(" ") or "\n" in text:
        t.set(f"{{{XML_NS}}}space", "preserve")
    t.text = text
    return r


def rebuild_docx(
    original_docx_bytes: bytes,
    replacements: dict[int, str],
    mode: str = "clean",
) -> bytes:
    """Rebuild .docx replacing specified paragraph indices, preserving layout & styles."""
    norm_rep = {int(k): str(v) for k, v in (replacements or {}).items() if v is not None}
    buf_in = io.BytesIO(original_docx_bytes)
    with zipfile.ZipFile(buf_in, "r") as zin:
        xml_bytes = zin.read("word/document.xml")
        _register_all_namespaces(xml_bytes)
        root = ET.fromstring(xml_bytes)
        body = root.find(_wtag("body"))
        if body is None:
            raise ValueError("Invalid .docx: missing w:body")

        rev_id = 1
        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        p_idx = 0
        for child in list(body):
            if child.tag != _wtag("p"):
                continue
            if p_idx in norm_rep:
                new_text = norm_rep[p_idx]
                old_text = _p_text(child)
                if new_text != old_text:
                    rpr = _clone_first_rpr(child)
                    ppr = child.find(_wtag("pPr"))
                    ppr_copy = ET.fromstring(ET.tostring(ppr, encoding="utf-8")) if ppr is not None else None
                    for sub in list(child):
                        child.remove(sub)
                    if ppr_copy is not None:
                        child.append(ppr_copy)
                    if mode == "diff":
                        del_el = ET.Element(_wtag("del"), {
                            _wtag("id"): str(rev_id),
                            _wtag("author"): "SlopTotal",
                            _wtag("date"): now_iso,
                        })
                        rev_id += 1
                        del_el.append(_make_run(old_text, rpr, tag_name="delText"))
                        ins_el = ET.Element(_wtag("ins"), {
                            _wtag("id"): str(rev_id),
                            _wtag("author"): "SlopTotal",
                            _wtag("date"): now_iso,
                        })
                        rev_id += 1
                        ins_el.append(_make_run(new_text, rpr, tag_name="t"))
                        child.append(del_el)
                        child.append(ins_el)
                    else:
                        child.append(_make_run(new_text, rpr, tag_name="t"))
            p_idx += 1

        new_xml = ET.tostring(root, encoding="utf-8", xml_declaration=True)

        buf_out = io.BytesIO()
        with zipfile.ZipFile(buf_out, "w", compression=zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                if item.filename == "word/document.xml":
                    zout.writestr(item, new_xml)
                else:
                    zout.writestr(item, zin.read(item.filename))
        return buf_out.getvalue()
