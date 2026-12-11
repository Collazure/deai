#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
PY="${SLOPTOTAL_PYTHON:-$(command -v python3 || command -v python)}"
exec "$PY" update.py "$@"
