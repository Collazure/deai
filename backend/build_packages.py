"""Build the per-OS backend packages (maintainer tool, stdlib only).

    python backend/build_packages.py [--out DIST] [--version YYYYMMDD]

Produces:
    SlopTotal-Backend-Windows-<version>.zip     common/ + windows/ + docs/   (.ps1 as CRLF)
    SlopTotal-Backend-Ubuntu-<version>.tar.gz   common/ + ubuntu/  + docs/   (+x on .sh)
    SHA256SUMS-backend-<version>.txt

Each archive unpacks to one folder whose layout matches a working install
(gpu_launcher.py next to install.ps1 / install.sh).
"""

from __future__ import annotations

import argparse
import hashlib
import io
import tarfile
import time
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKIP_DIRS = {"__pycache__"}


def collect(os_dir: str) -> list[tuple[Path, str]]:
    files: list[tuple[Path, str]] = []
    for base, prefix in ((HERE / "common", ""), (HERE / os_dir, ""), (HERE / "docs", "docs/")):
        for p in sorted(base.rglob("*")):
            if p.is_file() and not SKIP_DIRS.intersection(p.parts):
                files.append((p, prefix + p.relative_to(base).as_posix()))
    return files


def payload(path: Path, crlf: bool) -> bytes:
    data = path.read_bytes()
    if crlf:
        data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    return data


def build_zip(out: Path, top: str) -> Path:
    target = out / f"{top}.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as zf:
        for src, rel in collect("windows"):
            zf.writestr(f"{top}/{rel}", payload(src, src.suffix in (".ps1", ".cmd", ".bat")))
    return target


def build_tar(out: Path, top: str) -> Path:
    target = out / f"{top}.tar.gz"
    now = int(time.time())
    with tarfile.open(target, "w:gz") as tf:
        for src, rel in collect("ubuntu"):
            data = payload(src, False)
            info = tarfile.TarInfo(f"{top}/{rel}")
            info.size = len(data)
            info.mtime = now
            info.mode = 0o755 if src.suffix in (".sh", ".py") else 0o644
            tf.addfile(info, io.BytesIO(data))
    return target


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(HERE.parent / "dist"))
    ap.add_argument("--version", default=time.strftime("%Y%m%d"))
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    built = [
        build_zip(out, f"SlopTotal-Backend-Windows-{args.version}"),
        build_tar(out, f"SlopTotal-Backend-Ubuntu-{args.version}"),
    ]
    sums = out / f"SHA256SUMS-backend-{args.version}.txt"
    with sums.open("w", encoding="utf-8", newline="\n") as fh:
        for p in built:
            fh.write(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n")
    for p in built + [sums]:
        print(f"{p.stat().st_size:>10}  {p}")


if __name__ == "__main__":
    main()
