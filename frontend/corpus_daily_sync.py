#!/usr/bin/env python3
"""Daily 06:00 AM incremental corpus sync for SlopTotal Plagiarism Check.

Syncs only confirmed CNKI/PaperPass-aligned academic & encyclopedia sources from
hf-mirror.com (zero duplicate sources, skips unchanged files by exact byte size),
then incrementally runs plagiarism_indexer.py.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import time
import urllib.parse
import urllib.request
from pathlib import Path

STORAGE_ROOT = Path(os.getenv("PLAGIARISM_STORAGE_ROOT", "/home/collazure/storage"))
INDEXER_SCRIPT = Path(os.getenv("PLAGIARISM_INDEXER", "/home/sloptotal/plagiarism_indexer.py"))
STATUS_FILE = STORAGE_ROOT / "sync_status.json"

# Confirmed non-overlapping sources (repo_id, subdir, local_dir, filename_regex, max_files)
SOURCES = [
    ("CShorten/ML-ArXiv-Papers", "", STORAGE_ROOT / "arxiv", r"^ML-Arxiv-Papers\.csv$", 1),
    ("yilmazzey/aclAnthology-9k-filtered", "", STORAGE_ROOT / "arxiv" / "acl_anthology", r"^data\.jsonl$", 1),
    ("common-pile/peS2o_filtered", "", STORAGE_ROOT / "arxiv" / "pes2o", r"^peS2o-\d+\.json\.gz$", 8),
    ("common-pile/pubmed_filtered", "", STORAGE_ROOT / "arxiv" / "pubmed", r"^licensed_pubmed-\d+\.json\.gz$", 1),
    ("beta3/3M_Academic_Papers_Titles_and_Abstracts", "", STORAGE_ROOT / "arxiv" / "papers_3m", r"^cleaned_papers\.csv$", 1),
    ("common-pile/arxiv_papers", "", STORAGE_ROOT / "arxiv" / "common-pile-arxiv_papers", r"^\d+_arxiv-papers\.jsonl\.gz$", 25),
    ("liwu/MNBVC", "patent/20250103", STORAGE_ROOT / "zh_papers" / "mnbvc_patent", r"\.jsonl\.gz$", 80),
    ("liwu/MNBVC", "gov/20230172", STORAGE_ROOT / "zh_papers" / "mnbvc_gov", r"^GovReport\.jsonl\.gz$", 1),
    ("liwu/MNBVC", "wiki/20230923", STORAGE_ROOT / "zh_papers" / "mnbvc_wiki", r"^\d+\.jsonl\.gz$", 20),
    ("liwu/MNBVC", "wiki/20230197", STORAGE_ROOT / "zh_papers" / "mnbvc_wiki_lg", r"^\d+\.jsonl\.gz$", 50),
    ("liwu/MNBVC", "medical/20250624", STORAGE_ROOT / "zh_papers" / "mnbvc_medical", r"\.jsonl\.gz$", 5),
    ("liwu/MNBVC", "co_ann_report/20230125", STORAGE_ROOT / "zh_papers" / "mnbvc_co_ann", r"\.jsonl\.gz$", 20),
]


def _list_hf_files(repo: str, subdir: str) -> list[dict]:
    base = f"https://hf-mirror.com/api/datasets/{repo}/tree/main"
    url = f"{base}/{subdir}" if subdir else base
    req = urllib.request.Request(url, headers={"User-Agent": "SlopTotal-Sync/1.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _write_status(status: dict) -> None:
    tmp = STATUS_FILE.with_name(STATUS_FILE.name + ".tmp")
    tmp.write_text(json.dumps(status, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, STATUS_FILE)


def main() -> int:
    started = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    new_files: list[str] = []
    skipped = 0
    errors: list[str] = []
    _write_status({"state": "running", "started_at": started, "new_files": [], "skipped": 0, "errors": []})

    env = os.environ.copy()
    for k in ("ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"):
        env.pop(k, None)

    for repo, subdir, local_dir, pat, max_files in SOURCES:
        local_dir.mkdir(parents=True, exist_ok=True)
        rx = re.compile(pat)
        try:
            items = _list_hf_files(repo, subdir)
        except Exception as e:
            errors.append(f"{repo}/{subdir}: list failed: {e}")
            continue
        matched = [x for x in items if x.get("type") == "file" and rx.search(os.path.basename(x.get("path", "")))]
        matched.sort(key=lambda x: x["path"])
        for x in matched[:max_files]:
            rel = x["path"]
            fname = os.path.basename(rel)
            want_sz = int(x.get("size") or 0)
            dst = local_dir / fname
            cur_sz = dst.stat().st_size if dst.is_file() else 0
            if want_sz > 0 and cur_sz == want_sz:
                skipped += 1
                continue
            furl = f"https://hf-mirror.com/datasets/{repo}/resolve/main/{urllib.parse.quote(rel, safe='/')}"
            print(f"[sync] downloading {repo}/{rel} ({cur_sz // 1048576}MB -> {want_sz // 1048576}MB)", flush=True)
            res = subprocess.run(
                ["curl", "-fL", "-C", "-", "--retry", "4", "--retry-delay", "3", "-sS", "-o", str(dst), furl],
                env=env,
                check=False,
            )
            if res.returncode != 0:
                errors.append(f"{repo}/{rel}: curl exited {res.returncode}")
            else:
                new_files.append(str(dst))
            _write_status({
                "state": "running",
                "started_at": started,
                "new_files": new_files,
                "skipped": skipped,
                "errors": errors,
            })

    # Trigger incremental indexer if not already running
    if INDEXER_SCRIPT.is_file():
        pg = subprocess.run(["pgrep", "-f", "plagiarism_indexer.py"], capture_output=True)
        if pg.returncode != 0:
            print("[sync] launching incremental plagiarism_indexer.py...", flush=True)
            subprocess.Popen(
                ["nice", "-n", "19", "ionice", "-c3", "python3", str(INDEXER_SCRIPT), "--only", "all"],
                stdout=open(STORAGE_ROOT / "plagiarism_index" / "indexer.log", "a"),
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )

    _write_status({
        "state": "error" if errors else "ok",
        "ok": len(errors) == 0,
        "started_at": started,
        "finished_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "new_files": new_files,
        "skipped": skipped,
        "errors": errors,
    })
    print(f"[sync] done: new={len(new_files)} skipped={skipped} errors={len(errors)}", flush=True)
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
