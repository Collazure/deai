#!/usr/bin/env bash
# SlopTotal Local GPU Backend starter (Linux / macOS)
set -euo pipefail
cd "$(dirname "$0")"

if command -v python3 >/dev/null 2>&1; then
  PY=python3
else
  PY=python
fi

echo "Starting SlopTotal local GPU launcher on http://127.0.0.1:8090"
exec "$PY" gpu_launcher.py
