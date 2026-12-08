"""Download a (large) file from Google Drive with the confirm-token flow, resuming via Range.

Usage:
    python download_drive.py <file-id> <output-path> [--sha256 HEX]

Stdlib only; works on Windows and Linux. Google Drive serves files > 100 MB through a
confirmation page (or a 303 redirect to drive.usercontent.google.com); this handles both.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import http.cookiejar
import os
import re
import sys
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SlopTotal-Downloader/1.0"


def opener() -> urllib.request.OpenerDirector:
    jar = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def resolve(op: urllib.request.OpenerDirector, file_id: str) -> str:
    url = f"https://drive.google.com/uc?export=download&id={file_id}"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with op.open(req, timeout=120) as resp:
        final = resp.geturl()
        body = resp.read(200000).decode("utf-8", "replace")
    if "usercontent.google.com" in final and "<form" not in body:
        return final
    # confirmation page: pull uuid + confirm fields
    uuid = re.search(r'name="uuid"\s+value="([^"]+)"', body)
    confirm = re.search(r'name="confirm"\s+value="([^"]+)"', body)
    if uuid or confirm:
        params = {"id": file_id, "export": "download", "confirm": "t"}
        if uuid:
            params["uuid"] = html.unescape(uuid.group(1))
        if confirm:
            params["confirm"] = html.unescape(confirm.group(1))
        return "https://drive.usercontent.google.com/download?" + urllib.parse.urlencode(params)
    return final


def download(op: urllib.request.OpenerDirector, url: str, out: str) -> None:
    have = os.path.getsize(out) if os.path.exists(out) else 0
    headers = {"User-Agent": UA}
    if have:
        headers["Range"] = f"bytes={have}-"
    req = urllib.request.Request(url, headers=headers)
    with op.open(req, timeout=120) as resp:
        if "text/html" in (resp.headers.get("Content-Type") or ""):
            raise SystemExit("Google Drive returned a web page instead of the file "
                             "(quota exceeded or confirmation changed); download it manually.")
        total = resp.headers.get("Content-Length")
        total = int(total) + have if total and resp.status == 206 else (int(total) if total else 0)
        mode = "ab" if resp.status == 206 and have else "wb"
        if mode == "wb":
            have = 0
        with open(out, mode) as fh:
            done = have
            while True:
                chunk = resp.read(4 << 20)
                if not chunk:
                    break
                fh.write(chunk)
                done += len(chunk)
                if total:
                    pct = 100.0 * done / total
                    sys.stdout.write(f"\r{done/(1<<20):.0f}/{total/(1<<20):.0f} MiB ({pct:.1f}%)")
                    sys.stdout.flush()
    sys.stdout.write("\n")


def sha256_of(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(8 << 20), b""):
            h.update(block)
    return h.hexdigest()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("file_id")
    ap.add_argument("output")
    ap.add_argument("--sha256", default=None)
    args = ap.parse_args()

    op = opener()
    url = resolve(op, args.file_id)
    tmp = args.output + ".part"
    download(op, url, tmp)
    if os.path.exists(args.output):
        os.remove(args.output)
    os.replace(tmp, args.output)
    if args.sha256:
        actual = sha256_of(args.output)
        if actual.lower() != args.sha256.lower():
            raise SystemExit(f"SHA256 mismatch: {actual}")
        print("SHA256 OK")
    print(f"downloaded {args.output}")


if __name__ == "__main__":
    main()
