#!/usr/bin/env bash
# One-click SlopTotal Web + Plagiarism + WakeProxy deployment from local repo to localsrv.
# Usage: bash frontend/deploy_web.sh
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LOCAL_SSH_HELPER="/run/media/collazure/Programs/agent/works/misc/script/gemini-skills/ssh-localsrv.sh"
STAMP="$(date +%Y%m%d-%H%M%S)"
GIT_HASH="$(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo dev)"
CACHE_VER="$(date +%Y%m%d)-$GIT_HASH"

say() { echo "[deploy_web] $*"; }

say "1/6 Bumping JS/CSS cache-bust query params to v=$CACHE_VER in templates/*.html"
python3 - "$REPO_DIR/frontend/templates" "$CACHE_VER" <<'PY'
import re, sys
from pathlib import Path

tpl_dir = Path(sys.argv[1])
ver = sys.argv[2]
pat = re.compile(r'(/static/(?:js|css)/[^"\'\s?]+\.(?:js|css))(?:\?v=[^"\'\s]*)?')
for p in sorted(tpl_dir.glob("*.html")):
    txt = p.read_text(encoding="utf-8")
    new_txt = pat.sub(rf'\1?v={ver}', txt)
    if new_txt != txt:
        p.write_text(new_txt, encoding="utf-8")
        print(f"  updated {p.name}")
PY

say "2/6 Backing up live files on localsrv (/home/sloptotal/backups/pre-deploy-$STAMP)"
bash "$LOCAL_SSH_HELPER" "mkdir -p /home/sloptotal/backups/pre-deploy-$STAMP && cp -a /home/sloptotal/wake_proxy.py /home/sloptotal/user_store.py /home/sloptotal/plagiarism_engine.py /home/sloptotal/plagiarism_server.py /home/sloptotal/backups/pre-deploy-$STAMP/"

say "3/6 Syncing templates, static/js, wake_proxy, user_store, plagiarism_* to localsrv"
rsync -az "$REPO_DIR"/frontend/templates/*.html localsrv:/home/sloptotal/web/templates/
rsync -az "$REPO_DIR"/frontend/templates/*.html localsrv:/home/sloptotal/deai/frontend/templates/
rsync -az "$REPO_DIR"/frontend/static/js/*.js localsrv:/home/sloptotal/web/static/js/
rsync -az "$REPO_DIR"/frontend/static/js/*.js localsrv:/home/sloptotal/deai/frontend/static/js/
rsync -az \
  "$REPO_DIR/frontend/wake_proxy.py" \
  "$REPO_DIR/frontend/user_store.py" \
  "$REPO_DIR/frontend/plagiarism_engine.py" \
  "$REPO_DIR/frontend/plagiarism_server.py" \
  localsrv:/home/sloptotal/

say "4/6 Exporting all 8 zero-wake static shells via Docker on localsrv"
bash "$LOCAL_SSH_HELPER" '
  set -e
  OUT_TMP=$(mktemp -d)
  chmod 777 "$OUT_TMP"
  docker run --rm --entrypoint python -w /app -e PYTHONPATH=/app \
    -v /home/sloptotal/web/templates:/app/web/templates:ro \
    -v /home/sloptotal/scripts/export_shells.py:/app/scripts/export_shells.py:ro \
    -v "$OUT_TMP":/out \
    sloptotal-zh:local /app/scripts/export_shells.py --out /out
  cp -f "$OUT_TMP"/*.html /home/sloptotal/web/shells/
  chmod 644 /home/sloptotal/web/shells/*.html
  rm -rf "$OUT_TMP" 2>/dev/null || true
  ls -la /home/sloptotal/web/shells/
'

say "5/6 Restarting sloptotal-wake.service & sloptotal-plagiarism.service (keeping sloptotal container stopped)"
bash "$LOCAL_SSH_HELPER" '
  sudo -n systemctl restart sloptotal-wake.service sloptotal-plagiarism.service
  sleep 2
  systemctl is-active sloptotal-wake.service sloptotal-plagiarism.service
  echo "sloptotal container: $(docker ps -a --filter name=^/sloptotal$ --format "{{.Status}}")"
'

say "6/6 Smoke-checking all public endpoints on https://sloptotal.m3m3.net"
for p in / /polish /plagiarism /plagiarism/report /history /guide /download /report/local /api/plagiarism/stats; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "https://sloptotal.m3m3.net$p")
  say "  GET $p -> HTTP $code"
  [ "$code" = "200" ] || { echo "Smoke check failed for $p ($code)" >&2; exit 1; }
done
code_auth=$(curl -s -o /dev/null -w '%{http_code}' "https://sloptotal.m3m3.net/api/user/history")
say "  GET /api/user/history (unauthed) -> HTTP $code_auth"
[ "$code_auth" = "401" ] || { echo "Expected 401 for /api/user/history ($code_auth)" >&2; exit 1; }
say "All web smoke checks passed!"
