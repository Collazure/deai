#!/usr/bin/env python3
"""Pure-stdlib stdio MCP Server for SlopTotal Local GPU Backend + Cloud Plagiarism."""

from __future__ import annotations

import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

LAUNCHER_URL = os.getenv("SLOPTOTAL_LAUNCHER_URL", "http://127.0.0.1:8090").rstrip("/")
CLOUD_URL = os.getenv("SLOPTOTAL_CLOUD_URL", "https://sloptotal.m3m3.net").rstrip("/")

TOOLS = [
    {
        "name": "sloptotal_status",
        "description": "Check local SlopTotal GPU launcher status, active model, VRAM tier, and version.",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "sloptotal_detect",
        "description": "Run 27-engine AI text detection on text using the local GPU backend.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "Text to analyze (at least 50 characters)."},
            },
            "required": ["text"],
        },
    },
    {
        "name": "sloptotal_polish_text",
        "description": "Rewrite/de-AI academic or general text using the local GPU backend.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "Input text to polish/de-AI."},
                "strength": {"type": "number", "description": "0.35 (safe), 0.65 (balanced), or 0.90 (strong).", "default": 0.90},
                "auto_two_stage": {"type": "boolean", "description": "Automatically run two-stage deep rewrite on stubborn paragraphs.", "default": True},
                "avoid_snippets": {"type": "array", "items": {"type": "string"}, "description": "Optional plagiarism snippets to rephrase away from."},
            },
            "required": ["text"],
        },
    },
    {
        "name": "sloptotal_polish_docx",
        "description": "Extract body paragraphs from a local .docx file, polish them, and save _polished.docx and _diff.docx alongside it.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "docx_path": {"type": "string", "description": "Absolute path to input .docx file."},
                "strength": {"type": "number", "default": 0.90},
                "auto_two_stage": {"type": "boolean", "default": True},
            },
            "required": ["docx_path"],
        },
    },
    {
        "name": "sloptotal_check_plagiarism",
        "description": "Run academic plagiarism check via SlopTotal cloud service and return overall rate & matched sources.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "Text to check (at least 20 characters)."},
                "min_match_chars": {"type": "integer", "default": 13},
            },
            "required": ["text"],
        },
    },
    {
        "name": "sloptotal_list_jobs",
        "description": "List recent persistent local GPU polish jobs and their completion status.",
        "inputSchema": {
            "type": "object",
            "properties": {"limit": {"type": "integer", "default": 20}},
        },
    },
]


def _http_json(url: str, method: str = "GET", payload: dict | None = None, timeout: float = 120.0) -> dict:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _http_bytes(url: str, payload: dict, timeout: float = 120.0) -> bytes:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _call_tool(name: str, args: dict) -> dict:
    if name == "sloptotal_status":
        return _http_json(f"{LAUNCHER_URL}/launcher/status", timeout=10.0)
    if name == "sloptotal_detect":
        return _http_json(f"{LAUNCHER_URL}/api/analyze", method="POST", payload={"text": args["text"]}, timeout=300.0)
    if name == "sloptotal_polish_text":
        return _http_json(
            f"{LAUNCHER_URL}/api/polish",
            method="POST",
            payload={
                "text": args["text"],
                "strength": args.get("strength", 0.90),
                "auto_two_stage": bool(args.get("auto_two_stage", True)),
                "avoid_snippets": args.get("avoid_snippets") or [],
            },
            timeout=3600.0,
        )
    if name == "sloptotal_polish_docx":
        p = Path(args["docx_path"]).expanduser().resolve()
        if not p.is_file():
            raise FileNotFoundError(f"File not found: {p}")
        b64 = base64.b64encode(p.read_bytes()).decode("ascii")
        ext = _http_json(
            f"{LAUNCHER_URL}/api/polish/docx/extract",
            method="POST",
            payload={"docx_b64": b64},
            timeout=60.0,
        )
        editable = [x for x in ext.get("paragraphs", []) if not x.get("skip")]
        if not editable:
            return {"ok": False, "error": "No editable body paragraphs found in .docx"}
        joined = "\n\n".join(x["text"] for x in editable)
        pol = _http_json(
            f"{LAUNCHER_URL}/api/polish",
            method="POST",
            payload={
                "text": joined,
                "strength": args.get("strength", 0.90),
                "auto_two_stage": bool(args.get("auto_two_stage", True)),
            },
            timeout=3600.0,
        )
        out_paras = [s for s in str(pol.get("polished") or "").split("\n\n") if s.strip()]
        replacements = {}
        for i, item in enumerate(editable):
            if i < len(out_paras):
                replacements[str(item["index"])] = out_paras[i]
        clean_bytes = _http_bytes(
            f"{LAUNCHER_URL}/api/polish/docx/export",
            {"docx_b64": b64, "replacements": replacements, "mode": "clean"},
        )
        diff_bytes = _http_bytes(
            f"{LAUNCHER_URL}/api/polish/docx/export",
            {"docx_b64": b64, "replacements": replacements, "mode": "diff"},
        )
        out_clean = p.with_name(f"{p.stem}_polished.docx")
        out_diff = p.with_name(f"{p.stem}_diff.docx")
        out_clean.write_bytes(clean_bytes)
        out_diff.write_bytes(diff_bytes)
        return {
            "ok": True,
            "clean_path": str(out_clean),
            "diff_path": str(out_diff),
            "editable_paragraphs": len(editable),
            "score_before": pol.get("before_score"),
            "score_after": pol.get("after_score"),
        }
    if name == "sloptotal_check_plagiarism":
        start = _http_json(
            f"{CLOUD_URL}/api/plagiarism/check/start",
            method="POST",
            payload={"text": args["text"], "min_match_chars": int(args.get("min_match_chars", 13))},
            timeout=30.0,
        )
        jid = start["job_id"]
        deadline = time.time() + 180.0
        while time.time() < deadline:
            prog = _http_json(f"{CLOUD_URL}/api/plagiarism/check/progress?id={jid}", timeout=15.0)
            if prog.get("status") == "done":
                return _http_json(f"{CLOUD_URL}/api/plagiarism/report?id={jid}", timeout=30.0)
            if prog.get("status") == "error":
                raise RuntimeError(prog.get("error") or "Plagiarism check failed")
            time.sleep(1.5)
        raise TimeoutError("Plagiarism check timed out")
    if name == "sloptotal_list_jobs":
        lim = int(args.get("limit", 20))
        return _http_json(f"{LAUNCHER_URL}/launcher/jobs?limit={lim}", timeout=15.0)
    raise ValueError(f"Unknown tool: {name}")


def _write_msg(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> int:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        rid = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}
        if method == "initialize":
            _write_msg({
                "jsonrpc": "2.0",
                "id": rid,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "sloptotal-local", "version": "2026.12.31.1"},
                },
            })
        elif method == "notifications/initialized":
            continue
        elif method == "tools/list":
            _write_msg({"jsonrpc": "2.0", "id": rid, "result": {"tools": TOOLS}})
        elif method == "tools/call":
            tname = params.get("name", "")
            targs = params.get("arguments") or {}
            try:
                res = _call_tool(tname, targs)
                _write_msg({
                    "jsonrpc": "2.0",
                    "id": rid,
                    "result": {"content": [{"type": "text", "text": json.dumps(res, ensure_ascii=False, indent=2)}]},
                })
            except Exception as e:
                _write_msg({
                    "jsonrpc": "2.0",
                    "id": rid,
                    "result": {"isError": True, "content": [{"type": "text", "text": f"Error: {e}"}]},
                })
        elif rid is not None:
            _write_msg({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": f"Method not found: {method}"}})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
