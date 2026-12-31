#!/usr/bin/env python3
"""Incremental & decremental updater for SlopTotal Local GPU backend (stdlib only).

Fetches manifest.json from localsrv (default:
https://sloptotal.mon1tr.com/static/backend-update/manifest.json),
downloads only added/modified files (verified by SHA256), and removes files
that were deleted in the newer release without touching models, venv, or logs.

Usage:
    python update.py           # Check and prompt before updating
    python update.py --check   # Check only
    python update.py --yes     # Check and apply automatically
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_MANIFEST_URL = os.getenv(
    "SLOPTOTAL_UPDATE_URL",
    "https://sloptotal.m3m3.net/static/backend-update/manifest.json",
).strip()

LOCAL_MANIFEST_NAME = ".sloptotal_manifest.json"

PROTECTED_FILES = {
    "launcher.env",
    "launcher.log",
    "worker.log",
    "Modelfile.portable",
    "bundle_version.txt",
    LOCAL_MANIFEST_NAME,
    ".sloptotal_polish_config.json",
}
PROTECTED_PREFIXES = (
    "models/",
    "ollama/",
    "ollama-models/",
    "python/",
    "venv/",
    "feedback/",
    "sloptotal/data/",
)


def _is_protected(rel: str) -> bool:
    norm = rel.replace("\\", "/").lstrip("./")
    if not norm or ".." in norm.split("/") or norm.startswith("/"):
        return True
    if norm in PROTECTED_FILES:
        return True
    return any(norm.startswith(p) for p in PROTECTED_PREFIXES)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _load_local_manifest(base_dir: Path) -> dict:
    p = base_dir / LOCAL_MANIFEST_NAME
    if p.is_file():
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {"version": "0.0.0", "files": {}}


def _fetch_json(url: str, timeout: float = 8.0) -> dict:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "SlopTotal-Updater/1.0",
            "Cache-Control": "no-cache",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def check_update(
    base_dir: Path,
    manifest_url: str = DEFAULT_MANIFEST_URL,
    timeout: float = 8.0,
) -> dict:
    base_dir = Path(base_dir).resolve()
    local_meta = _load_local_manifest(base_dir)
    local_version = str(local_meta.get("version") or "unknown")
    prev_files = local_meta.get("files") or {}

    remote = _fetch_json(manifest_url, timeout=timeout)
    remote_version = str(remote.get("version") or "").strip()
    remote_files = remote.get("files") or {}
    files_base = str(remote.get("files_base_url") or "").strip()
    if not files_base:
        files_base = manifest_url.rsplit("/", 1)[0] + "/files/"
    if not files_base.endswith("/"):
        files_base += "/"

    to_add: list[str] = []
    to_update: list[str] = []
    to_delete: list[str] = []

    for rel, info in sorted(remote_files.items()):
        if _is_protected(rel):
            continue
        target = base_dir / rel
        want_sha = str((info or {}).get("sha256") or "").lower()
        if not target.is_file():
            to_add.append(rel)
        elif want_sha and _sha256_file(target).lower() != want_sha:
            to_update.append(rel)

    for rel in sorted(prev_files.keys()):
        if _is_protected(rel):
            continue
        if rel not in remote_files and (base_dir / rel).is_file():
            to_delete.append(rel)

    up_to_date = (not to_add and not to_update and not to_delete)
    return {
        "ok": True,
        "current_version": local_version,
        "remote_version": remote_version,
        "up_to_date": up_to_date,
        "add": to_add,
        "update": to_update,
        "delete": to_delete,
        "add_count": len(to_add),
        "update_count": len(to_update),
        "delete_count": len(to_delete),
        "notes": str(remote.get("notes") or ""),
        "files_base_url": files_base,
        "manifest": remote,
    }


def apply_update(
    base_dir: Path,
    manifest_url: str = DEFAULT_MANIFEST_URL,
    timeout: float = 30.0,
) -> dict:
    base_dir = Path(base_dir).resolve()
    plan = check_update(base_dir, manifest_url=manifest_url, timeout=min(timeout, 12.0))
    if plan["up_to_date"]:
        # Ensure local manifest version is synced if files already match
        remote = plan["manifest"]
        _save_local_manifest(base_dir, remote)
        return {
            "ok": True,
            "applied": False,
            "up_to_date": True,
            "current_version": plan["remote_version"],
            "remote_version": plan["remote_version"],
            "added": [],
            "updated": [],
            "deleted": [],
            "restart_required": False,
        }

    remote = plan["manifest"]
    remote_files = remote.get("files") or {}
    files_base = plan["files_base_url"]

    added: list[str] = []
    updated: list[str] = []
    deleted: list[str] = []

    for rel in plan["add"] + plan["update"]:
        info = remote_files.get(rel) or {}
        want_sha = str(info.get("sha256") or "").lower()
        is_exec = bool(info.get("executable", False))
        url = files_base + urllib.parse.quote(rel, safe="/")
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "SlopTotal-Updater/1.0", "Cache-Control": "no-cache"},
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read()
        got_sha = hashlib.sha256(data).hexdigest().lower()
        if want_sha and got_sha != want_sha:
            raise ValueError(f"SHA256 mismatch for {rel}: expected {want_sha}, got {got_sha}")

        dest = base_dir / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".update_tmp")
        tmp.write_bytes(data)
        if is_exec and os.name != "nt":
            os.chmod(tmp, 0o755)
        os.replace(tmp, dest)
        if rel in plan["add"]:
            added.append(rel)
        else:
            updated.append(rel)

    for rel in plan["delete"]:
        target = base_dir / rel
        if target.is_file():
            target.unlink()
            deleted.append(rel)
            # Prune empty parent directories up to base_dir
            parent = target.parent
            while parent != base_dir:
                try:
                    parent.rmdir()
                except OSError:
                    break
                parent = parent.parent

    _save_local_manifest(base_dir, remote)
    touched = set(added + updated)
    restart_required = bool({"gpu_launcher.py", "update.py", "semantic_server.py"} & touched)
    return {
        "ok": True,
        "applied": True,
        "up_to_date": False,
        "current_version": plan["current_version"],
        "remote_version": plan["remote_version"],
        "added": added,
        "updated": updated,
        "deleted": deleted,
        "restart_required": restart_required,
    }


def _save_local_manifest(base_dir: Path, remote_manifest: dict) -> None:
    files_map = {}
    for rel, info in (remote_manifest.get("files") or {}).items():
        if not _is_protected(rel):
            files_map[rel] = str((info or {}).get("sha256") or "")
    payload = {
        "version": str(remote_manifest.get("version") or ""),
        "files": files_map,
    }
    p = base_dir / LOCAL_MANIFEST_NAME
    tmp = p.with_name(LOCAL_MANIFEST_NAME + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)


def main() -> int:
    ap = argparse.ArgumentParser(description="SlopTotal Local GPU Backend Updater")
    ap.add_argument("--dir", default=str(Path(__file__).resolve().parent), help="Backend directory")
    ap.add_argument("--url", default=DEFAULT_MANIFEST_URL, help="Remote manifest.json URL")
    ap.add_argument("--check", action="store_true", help="Check only, do not apply")
    ap.add_argument("--yes", "-y", action="store_true", help="Apply update without confirmation")
    args = ap.parse_args()

    base_dir = Path(args.dir).resolve()
    try:
        plan = check_update(base_dir, manifest_url=args.url)
    except Exception as e:
        print(f"[update] Failed to check updates from {args.url}: {e}", file=sys.stderr)
        return 1

    if plan["up_to_date"]:
        print(f"[update] Already up to date (version {plan['remote_version']}).")
        return 0

    print(
        f"[update] Update available: {plan['current_version']} -> {plan['remote_version']} "
        f"(+{plan['add_count']} add, ~{plan['update_count']} update, -{plan['delete_count']} delete)"
    )
    if plan["notes"]:
        print(f"[update] Notes: {plan['notes']}")
    for rel in plan["add"]:
        print(f"  + {rel}")
    for rel in plan["update"]:
        print(f"  ~ {rel}")
    for rel in plan["delete"]:
        print(f"  - {rel}")

    if args.check:
        return 2

    if not args.yes:
        if not sys.stdin.isatty():
            print("[update] Non-interactive shell; pass --yes to apply.", file=sys.stderr)
            return 2
        ans = input("[update] Apply incremental update now? [y/N]: ").strip().lower()
        if ans not in ("y", "yes"):
            print("[update] Cancelled.")
            return 0

    try:
        res = apply_update(base_dir, manifest_url=args.url)
    except Exception as e:
        print(f"[update] Update failed: {e}", file=sys.stderr)
        return 1

    print(
        f"[update] Updated to {res['remote_version']} "
        f"(+{len(res['added'])} ~{len(res['updated'])} -{len(res['deleted'])})."
    )
    if res["restart_required"]:
        try:
            req = urllib.request.Request("http://127.0.0.1:8090/launcher/restart-if-idle", data=b"{}", method="POST")
            with urllib.request.urlopen(req, timeout=3.0) as r:
                info = json.loads(r.read().decode("utf-8"))
            if info.get("busy"):
                print("[update] Launcher is busy; auto-restart scheduled once current job finishes.")
            else:
                print("[update] Launcher auto-restart triggered cleanly.")
        except Exception:
            print("[update] Launcher files changed; restart launcher to load the new version.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
