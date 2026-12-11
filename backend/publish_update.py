#!/usr/bin/env python3
"""Generate incremental/decremental backend-update manifest & files tree from backend/common/.

Usage:
    python backend/publish_update.py --out /tmp/backend-update --version 2026.12.11.1 [--notes "..."]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
COMMON = HERE / "common"
SKIP_NAMES = {"__pycache__", ".sloptotal_manifest.json", ".sloptotal_polish_config.json"}
SKIP_SUFFIXES = {".pyc", ".pyo", ".log"}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="Output directory for manifest.json and files/")
    ap.add_argument("--version", default=time.strftime("%Y.%m.%d.1"))
    ap.add_argument("--notes", default="")
    ap.add_argument(
        "--files-base-url",
        default="https://sloptotal.mon1tr.com/static/backend-update/files/",
    )
    args = ap.parse_args()

    out = Path(args.out).resolve()
    files_out = out / "files"
    if files_out.exists():
        shutil.rmtree(files_out)
    files_out.mkdir(parents=True, exist_ok=True)

    manifest_files: dict[str, dict] = {}
    for p in sorted(COMMON.rglob("*")):
        if not p.is_file():
            continue
        if any(part in SKIP_NAMES for part in p.parts) or p.suffix in SKIP_SUFFIXES:
            continue
        rel = p.relative_to(COMMON).as_posix()
        data = p.read_bytes()
        sha = hashlib.sha256(data).hexdigest()
        dest = files_out / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        manifest_files[rel] = {
            "sha256": sha,
            "size": len(data),
            "executable": p.suffix in (".sh", ".py"),
        }

    manifest = {
        "version": args.version,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "notes": args.notes,
        "files_base_url": args.files_base_url,
        "files": manifest_files,
    }
    (out / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(f"Published {len(manifest_files)} files (version {args.version}) -> {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
