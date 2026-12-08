#!/usr/bin/env bash
# SlopTotal Local GPU Backend starter (Ubuntu / Linux), foreground.
# For autostart use the systemd --user unit instead (install.sh --service).
set -euo pipefail
cd "$(dirname "$0")"

if [ -f launcher.env ]; then
  set -a; . ./launcher.env; set +a
fi
export SLOPTOTAL_HOME="${SLOPTOTAL_HOME:-$PWD}"

PY="$(command -v python3 || command -v python)"
echo "Starting SlopTotal local GPU launcher on http://127.0.0.1:8090 (home: $SLOPTOTAL_HOME)"
exec "$PY" gpu_launcher.py
