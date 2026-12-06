#!/usr/bin/env bash
# SlopTotal Local GPU Backend installer (Linux / macOS)
# 安装 SlopTotal 本地 GPU 后端：worker 源码 + Python venv + Ollama 模型。
#
#   bash install.sh [--root DIR] [--skip-worker] [--skip-model]
#
# Requires: Python 3.10+, git, Ollama (https://ollama.com/download)

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
SKIP_WORKER=0
SKIP_MODEL=0
DOWNLOAD_MODEL=0
MODEL_NAME="sloptotal-deai-bilingual"
GGUF_NAME="sloptotal-deai-bilingual-q4_k_m.gguf"

while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --skip-worker) SKIP_WORKER=1; shift ;;
    --skip-model) SKIP_MODEL=1; shift ;;
    --download-model) DOWNLOAD_MODEL=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

say() { echo "[sloptotal] $*"; }
cd "$ROOT"
say "install root: $ROOT"

# ---------- 1. prerequisites ----------
PY=""
for cand in python3.12 python3 python; do
  if command -v "$cand" >/dev/null 2>&1; then
    if "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' 2>/dev/null; then
      PY="$cand"; break
    fi
  fi
done
[ -n "$PY" ] || { echo "Python 3.10+ not found" >&2; exit 1; }
say "python: $($PY --version 2>&1)"
command -v ollama >/dev/null 2>&1 || { echo "Ollama not found in PATH. Install from https://ollama.com/download" >&2; exit 1; }
say "ollama: $(ollama --version 2>&1 | head -1)"

# ---------- 2. worker ----------
WORKER="$ROOT/sloptotal"
if [ "$SKIP_WORKER" -eq 0 ]; then
  if [ ! -f "$WORKER/requirements.txt" ]; then
    say "cloning worker -> $WORKER"
    git clone --depth 1 https://github.com/pablocaeg/sloptotal.git "$WORKER"
  else
    say "worker already present"
  fi
  if [ ! -x "$WORKER/venv/bin/python" ]; then
    say "creating venv -> $WORKER/venv"
    "$PY" -m venv "$WORKER/venv"
  fi
  say "installing worker requirements (this can take a few minutes)"
  "$WORKER/venv/bin/python" -m pip install --upgrade pip >/dev/null
  "$WORKER/venv/bin/python" -m pip install -r "$WORKER/requirements.txt"
fi

# ---------- 3. rewrite model ----------
if [ "$SKIP_MODEL" -eq 0 ]; then
  GGUF="$ROOT/models_gguf/$GGUF_NAME"
  if [ ! -f "$GGUF" ] && [ "$DOWNLOAD_MODEL" -eq 1 ]; then
    mkdir -p "$ROOT/models_gguf"
    say "downloading GGUF from Google Drive (4.4 GB, resumable) ..."
    "$PY" "$ROOT/scripts/download_drive.py" 1krPj2mhpm-lEHBl1lY9djWIN-ICFhX1l "$GGUF" \
      --sha256 e2949f1b821956faa80422e7c640d90cf645a43375996e831c93df63825dbced
  fi
  if [ ! -f "$GGUF" ]; then
    say "GGUF not found: $GGUF"
    say "download it from the Google Drive folder into models_gguf/, then rerun."
  else
    if [ -f "$GGUF.sha256" ]; then
      EXPECTED="$(awk '{print $1}' "$GGUF.sha256" | tr 'A-Z' 'a-z')"
      say "verifying SHA256 ..."
      if command -v sha256sum >/dev/null 2>&1; then
        ACTUAL="$(sha256sum "$GGUF" | awk '{print $1}')"
      else
        ACTUAL="$(shasum -a 256 "$GGUF" | awk '{print $1}')"
      fi
      [ "$EXPECTED" = "$ACTUAL" ] || { echo "SHA256 mismatch: $ACTUAL" >&2; exit 1; }
      say "SHA256 OK"
    fi
    if ! ollama list 2>/dev/null | grep -q "$MODEL_NAME"; then
      [ -f "$ROOT/Modelfile" ] || cp "$ROOT/Modelfile.example" "$ROOT/Modelfile"
      say "creating Ollama model '$MODEL_NAME'"
      ollama create "$MODEL_NAME" -f "$ROOT/Modelfile"
    else
      say "Ollama model already exists"
    fi
    say "export POLISH_MODEL=$MODEL_NAME   # add to ~/.bashrc or ~/.zshrc"
  fi
fi

# ---------- 4. summary ----------
echo
say "next steps:"
say "  1) 27-engine model cache: put it in $ROOT/models and export HF_HOME=$ROOT/models"
say "  2) start:  ./start_launcher.sh"
say "  3) check:  curl http://127.0.0.1:8090/launcher/status"
say "  4) open https://sloptotal.mon1tr.com -> Compute -> Local GPU"
