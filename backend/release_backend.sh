#!/usr/bin/env bash
# One-click SlopTotal Backend release: publish incremental update + skill zip to localsrv + update local Linux backend.
# Usage: bash backend/release_backend.sh [VERSION] [NOTES]
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:-$(date +%Y.%m.%d).1}"
NOTES="${2:-DOCX format-preserving pipeline, persistent job store + SSE, two-stage deep rewrite, plagiarism avoidance, MCP server, idle-safe auto-restart}"
LOCAL_BACKEND="${SLOPTOTAL_LOCAL_BACKEND:-/run/media/collazure/Programs/projects/Ollama-ubuntu}"
LOCAL_SSH_HELPER="/run/media/collazure/Programs/agent/works/misc/script/gemini-skills/ssh-localsrv.sh"

say() { echo "[release_backend] $*"; }

OUT_UPD="/tmp/sloptotal-backend-update-$VERSION"
OUT_SKILL="/tmp/sloptotal-backend-skill.zip"
rm -rf "$OUT_UPD" "$OUT_SKILL"

say "1/4 Generating backend-update tree (version $VERSION)"
python3 "$REPO_DIR/backend/publish_update.py" --out "$OUT_UPD" --version "$VERSION" --notes "$NOTES"

say "2/4 Packaging sloptotal-backend-skill.zip"
python3 - "$REPO_DIR/backend/common/skills" "$OUT_SKILL" <<'PY'
import sys, zipfile
from pathlib import Path

skills_root = Path(sys.argv[1])
out_zip = Path(sys.argv[2])
with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for p in sorted(skills_root.rglob("*")):
        if p.is_file():
            zf.write(p, p.relative_to(skills_root).as_posix())
print(f"Packed {out_zip} ({out_zip.stat().st_size} bytes)")
PY

say "3/4 Uploading backend-update & skill zip to localsrv"
bash "$LOCAL_SSH_HELPER" 'mkdir -p /home/sloptotal/web/static/backend-update/files /home/sloptotal/web/static/skills'
rsync -az --delete "$OUT_UPD/files/" localsrv:/home/sloptotal/web/static/backend-update/files/
scp -o BatchMode=yes "$OUT_UPD/manifest.json" localsrv:/home/sloptotal/web/static/backend-update/manifest.json
scp -o BatchMode=yes "$OUT_SKILL" localsrv:/home/sloptotal/web/static/skills/sloptotal-backend-skill.zip
rm -rf "$OUT_UPD" "$OUT_SKILL"

say "4/4 Checking live manifest & updating local Linux backend ($LOCAL_BACKEND)"
curl -fsS https://sloptotal.m3m3.net/static/backend-update/manifest.json | head -n 6
if [ -d "$LOCAL_BACKEND" ] && [ -f "$LOCAL_BACKEND/update.py" ]; then
  python3 "$LOCAL_BACKEND/update.py" --dir "$LOCAL_BACKEND" --yes
else
  say "Local backend dir $LOCAL_BACKEND not found; skipping local update."
fi
say "Done!"
