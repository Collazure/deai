#!/usr/bin/env bash
# SlopTotal frontend deploy (run on the server, from a checkout of this repo).
#
#   cd /home/sloptotal/deai && bash frontend/deploy.sh
#
# What it does:
#   1. copies the repo's static JS over the served copies (timestamped backups)
#   2. renders templates/*.html into /home/sloptotal/web/shells using the app image
#   3. restarts the zero-wake proxy
#   4. verifies /polish, /guide, /download and the backend zip
#      ("/" is skipped: requesting the detector page would wake the container)
#
# The main Docker container must stay in "Created" state; this script never starts it.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${SLOPTOTAL_BASE:-/home/sloptotal}"
IMAGE="${SLOPTOTAL_IMAGE:-sloptotal-zh:local}"
STAMP="$(date +%Y%m%d-%H%M%S)"
HOST="${SLOPTOTAL_HOST:-https://sloptotal.mon1tr.com}"

say() { echo "[deploy] $*"; }

[ -f "$BASE/web/templates/base.html" ] || { echo "not the SlopTotal server: $BASE" >&2; exit 1; }
docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "image $IMAGE not found" >&2; exit 1; }

# 1. static JS & live templates (so Docker-rendered "/" matches exported shells)
for f in i18n.js compute.js polish.js download.js plagiarism.js plagiarism_report.js; do
  src="$REPO_DIR/frontend/static/js/$f"
  dst="$BASE/web/static/js/$f"
  [ -f "$src" ] || continue
  if [ -f "$dst" ] && ! cmp -s "$src" "$dst"; then
    cp "$dst" "$dst.bak_$STAMP"
    say "backup: $dst.bak_$STAMP"
  fi
  cp "$src" "$dst"
done
for src in "$REPO_DIR"/frontend/templates/*.html; do
  [ -f "$src" ] || continue
  dst="$BASE/web/templates/$(basename "$src")"
  cp "$src" "$dst"
done

# 2. render shells
say "rendering shells with $IMAGE"
TEMPLATE_MOUNTS=()
for f in "$REPO_DIR"/frontend/templates/*.html; do
  TEMPLATE_MOUNTS+=(-v "$f:/app/web/templates/$(basename "$f"):ro")
done
docker run --rm -e PYTHONPATH=/app \
  "${TEMPLATE_MOUNTS[@]}" \
  -v "$REPO_DIR/frontend/export_shells.py:/app/scripts/export_shells.py:ro" \
  -v "$BASE/web/shells:/out" \
  "$IMAGE" python scripts/export_shells.py

# 3. restart proxy
say "restarting sloptotal-wake.service"
sudo -n systemctl restart sloptotal-wake.service
sleep 3
systemctl is-active --quiet sloptotal-wake.service && say "wake proxy: active"

# 4. verify (skip "/" on purpose: requesting the detector page wakes the container)
say "verifying endpoints"
for p in /polish /plagiarism /plagiarism/report /guide /download; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$HOST$p")
  say "  $p -> $code"
done
zip_code=$(curl -s -o /dev/null -w '%{http_code} %{size_download}' "$HOST/static/downloads/SlopTotal-Local-GPU-Backend.zip")
say "  zip -> $zip_code"
state=$(docker ps -a --filter name=sloptotal --format '{{.Status}}')
say "  container: $state"
say "done"
