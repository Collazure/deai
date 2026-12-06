#!/usr/bin/env bash
# Package model weights for distribution (maintainer tool).
#   bash pack_models.sh [ROOT] [OUT]
# ROOT defaults to /opt/sloptotal, OUT to ./dist
set -euo pipefail

ROOT="${1:-/opt/sloptotal}"
OUT="${2:-./dist}"
mkdir -p "$OUT"

[ -d "$ROOT/models" ] || { echo "engine cache not found: $ROOT/models" >&2; exit 1; }

echo "[pack] engine cache -> $OUT/sloptotal-engine-cache.tar"
tar -cf "$OUT/sloptotal-engine-cache.tar" -C "$ROOT" models

GGUF="$(find "$ROOT/models_gguf" -maxdepth 1 -name '*bilingual*q4_k_m.gguf' | head -1 || true)"
if [ -n "$GGUF" ]; then
  echo "[pack] copy $(basename "$GGUF")"
  cp "$GGUF" "$OUT/"
  [ -f "$GGUF.sha256" ] && cp "$GGUF.sha256" "$OUT/"
fi

echo "[pack] done:"
du -h "$OUT"/* | sort -h
