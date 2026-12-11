#!/usr/bin/env python3
"""Agent-friendly CLI for SlopTotal Local GPU Backend & Server APIs (stdlib only).

Allows AI agents and terminal users to inspect status, update, analyze text,
and polish/de-AI files via HTTP APIs without opening a browser.

Examples:
    python st_cli.py status
    python st_cli.py start
    python st_cli.py update --check
    python st_cli.py analyze paper.txt
    python st_cli.py polish paper.txt -o paper_polished.txt --threshold 35
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_LOCAL = os.getenv("SLOPTOTAL_LOCAL_URL", "http://127.0.0.1:8090").rstrip("/")
DEFAULT_SERVER = os.getenv("SLOPTOTAL_SERVER_URL", "https://sloptotal.mon1tr.com").rstrip("/")


def _req_json(
    url: str,
    method: str = "GET",
    payload: dict | None = None,
    timeout: float = 30.0,
) -> dict:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
    headers = {"Accept": "application/json", "User-Agent": "SlopTotal-CLI/1.0"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {e.code} from {url}: {body[:400]}") from e


def _read_text_arg(value: str) -> str:
    p = Path(value)
    if p.is_file():
        return p.read_text(encoding="utf-8")
    return value


def cmd_status(args: argparse.Namespace) -> int:
    data = _req_json(f"{args.local}/launcher/status", timeout=5.0)
    print(json.dumps(data, indent=2, ensure_ascii=False))
    return 0


def cmd_start(args: argparse.Namespace) -> int:
    data = _req_json(f"{args.local}/launcher/start", method="POST", payload={}, timeout=600.0)
    print(json.dumps(data, indent=2, ensure_ascii=False))
    return 0


def cmd_stop(args: argparse.Namespace) -> int:
    data = _req_json(f"{args.local}/launcher/stop", method="POST", payload={}, timeout=30.0)
    print(json.dumps(data, indent=2, ensure_ascii=False))
    return 0


def cmd_sync(args: argparse.Namespace) -> int:
    data = _req_json(f"{args.local}/api/calibration/sync", method="POST", payload={}, timeout=30.0)
    print(json.dumps(data, indent=2, ensure_ascii=False))
    return 0


def cmd_update(args: argparse.Namespace) -> int:
    if args.check:
        data = _req_json(f"{args.local}/launcher/update/check", timeout=15.0)
        print(json.dumps(data, indent=2, ensure_ascii=False))
        return 0 if data.get("up_to_date") else 2
    if not args.yes:
        plan = _req_json(f"{args.local}/launcher/update/check", timeout=15.0)
        if plan.get("up_to_date"):
            print(json.dumps(plan, indent=2, ensure_ascii=False))
            return 0
        print(
            f"Update available: {plan.get('current_version')} -> {plan.get('remote_version')} "
            f"(+{plan.get('add_count')} ~{plan.get('update_count')} -{plan.get('delete_count')})"
        )
        ans = input("Apply update now? [y/N]: ").strip().lower()
        if ans not in ("y", "yes"):
            print("Cancelled.")
            return 0
    data = _req_json(f"{args.local}/launcher/update/apply", method="POST", payload={}, timeout=60.0)
    print(json.dumps(data, indent=2, ensure_ascii=False))
    return 0


def cmd_analyze(args: argparse.Namespace) -> int:
    text = _read_text_arg(args.input)
    base = args.server if args.server_mode else args.local
    data = _req_json(
        f"{base}/api/analyze",
        method="POST",
        payload={"text": text},
        timeout=args.timeout,
    )
    if args.json:
        print(json.dumps(data, indent=2, ensure_ascii=False))
    else:
        print(f"overall_score: {data.get('overall_score')}  verdict: {data.get('verdict')}")
        engines = data.get("engines") or {}
        zh_keys = [k for k in engines if k.startswith("classifier_zh_")]
        if zh_keys:
            print("zh_engines:", {k: engines[k].get("score") for k in zh_keys})
    return 0


def cmd_polish(args: argparse.Namespace) -> int:
    text = _read_text_arg(args.input)
    payload = {
        "text": text,
        "threshold": args.threshold,
        "strength": args.strength,
        "register": args.register,
        "runs": args.runs,
        "rounds": args.rounds,
        "detect_backend": "server" if args.server_score else "local",
    }
    if args.anchors:
        payload["anchors"] = [a.strip() for a in args.anchors.split(",") if a.strip()]

    done = threading.Event()
    if not args.quiet:
        def _poll() -> None:
            last = ""
            while not done.wait(3.0):
                try:
                    st = _req_json(f"{args.local}/launcher/polish-status", timeout=3.0)
                    msg = f"[progress] {st.get('phase')} {st.get('percent')}% ({st.get('completed', 0)}/{st.get('total', 0)})"
                    if msg != last:
                        print(msg, file=sys.stderr, flush=True)
                        last = msg
                except Exception:
                    pass
        threading.Thread(target=_poll, daemon=True).start()

    try:
        res = _req_json(
            f"{args.local}/api/polish",
            method="POST",
            payload=payload,
            timeout=args.timeout,
        )
    finally:
        done.set()

    out_text = res.get("polished_text") or text
    if args.output:
        Path(args.output).write_text(out_text, encoding="utf-8")

    summary = {
        "before_score": res.get("before_score"),
        "after_score": res.get("after_score"),
        "rewritten_paragraphs": res.get("rewritten_paragraphs"),
        "after_score_note": res.get("after_score_note"),
        "polish_model": res.get("polish_model"),
        "output_file": args.output,
    }
    if args.json:
        print(json.dumps(res, indent=2, ensure_ascii=False))
    else:
        print(json.dumps(summary, indent=2, ensure_ascii=False), file=sys.stderr if not args.output else sys.stdout)
        if not args.output:
            print(out_text)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="SlopTotal Agent-Friendly Backend CLI")
    ap.add_argument("--local", default=DEFAULT_LOCAL, help=f"Local launcher URL (default: {DEFAULT_LOCAL})")
    ap.add_argument("--server", default=DEFAULT_SERVER, help=f"Server URL (default: {DEFAULT_SERVER})")
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("status", help="Get launcher, GPU, Ollama, and version status")
    sub.add_parser("start", help="Wake/start the local 27-engine detection worker")
    sub.add_parser("stop", help="Stop worker and unload Ollama VRAM")
    sub.add_parser("sync", help="Sync live calibration & server polish_config.json")

    p_upd = sub.add_parser("update", help="Check or apply incremental/decremental backend update")
    p_upd.add_argument("--check", action="store_true", help="Check only")
    p_upd.add_argument("--yes", "-y", action="store_true", help="Apply without prompt")

    p_ana = sub.add_parser("analyze", help="Analyze text or file for AI probability")
    p_ana.add_argument("input", help="File path or raw text")
    p_ana.add_argument("--server-mode", action="store_true", help="Score via remote server instead of local GPU")
    p_ana.add_argument("--timeout", type=float, default=300.0)
    p_ana.add_argument("--json", action="store_true")

    p_pol = sub.add_parser("polish", help="Polish / de-AI a text or file via local GPU")
    p_pol.add_argument("input", help="Input file path or raw text")
    p_pol.add_argument("-o", "--output", help="Write polished text to file")
    p_pol.add_argument("--threshold", type=float, default=35.0)
    p_pol.add_argument("--strength", type=float, default=0.55)
    p_pol.add_argument("--register", default="auto")
    p_pol.add_argument("--runs", type=int, default=2)
    p_pol.add_argument("--rounds", type=int, default=2)
    p_pol.add_argument("--anchors", default="", help="Comma-separated preserved terms")
    p_pol.add_argument("--server-score", action="store_true", help="Score candidates via remote server")
    p_pol.add_argument("--timeout", type=float, default=1800.0)
    p_pol.add_argument("--quiet", action="store_true")
    p_pol.add_argument("--json", action="store_true")

    args = ap.parse_args()
    dispatch = {
        "status": cmd_status,
        "start": cmd_start,
        "stop": cmd_stop,
        "sync": cmd_sync,
        "update": cmd_update,
        "analyze": cmd_analyze,
        "polish": cmd_polish,
    }
    try:
        return dispatch[args.cmd](args)
    except Exception as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
