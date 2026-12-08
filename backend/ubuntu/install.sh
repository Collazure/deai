#!/usr/bin/env bash
# SlopTotal Local GPU Backend installer — Ubuntu / Linux (NVIDIA + CUDA 12.8)
# 安装 SlopTotal 本地 GPU 后端（Ubuntu）：worker 源码 + venv + Ollama + 改写模型 + 引擎模型 + 开机自启
#
#   bash install.sh [options]
#
#   --root DIR          install folder (default: this folder in a package, ~/SlopTotal in a git checkout)
#   --download-model    fetch the rewrite GGUF (4.4 GB) if it is not in models_gguf/ yet
#   --engine-models     pre-download the 27-engine model cache (~11 GB) from hf-mirror.com
#   --service           install + start a systemd --user service (autostart at login)
#   --skip-worker       do not clone the worker / build the venv
#   --skip-model        do not create the Ollama model
#   --no-ollama-download  never download Ollama; require `ollama` in PATH
#
# Needs: git, curl, zstd (for the Ollama download), NVIDIA driver >= 570 (CUDA 12.8).
# Python 3.12 is taken from PATH, or installed through `uv` if uv is available.
# Nothing is installed system-wide and sudo is never used.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT=""
SKIP_WORKER=0
SKIP_MODEL=0
DOWNLOAD_MODEL=0
ENGINE_MODELS=0
SERVICE=0
OLLAMA_DOWNLOAD=1
OLLAMA_VERSION="${OLLAMA_VERSION:-v0.40.21}"
MODEL_NAME="sloptotal-deai-bilingual"
GGUF_NAME="sloptotal-deai-bilingual-q4_k_m.gguf"
GGUF_SHA256="e2949f1b821956faa80422e7c640d90cf645a43375996e831c93df63825dbced"
GGUF_DRIVE_ID="1krPj2mhpm-lEHBl1lY9djWIN-ICFhX1l"
TORCH_INDEX="${TORCH_INDEX:-https://download.pytorch.org/whl/cu128}"
UPSTREAM_REPO="https://github.com/pablocaeg/sloptotal.git"
UPSTREAM_COMMIT="2969b15fa0109248da63cabb9ce86bb986a04a38"
SYNC_BUNDLE_URL="${SLOPTOTAL_SYNC_URL:-https://sloptotal.mon1tr.com/api/sync/bundle.tar.gz}"

while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --skip-worker) SKIP_WORKER=1; shift ;;
    --skip-model) SKIP_MODEL=1; shift ;;
    --download-model) DOWNLOAD_MODEL=1; shift ;;
    --engine-models) ENGINE_MODELS=1; shift ;;
    --service) SERVICE=1; shift ;;
    --no-ollama-download) OLLAMA_DOWNLOAD=0; shift ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

say() { echo "[sloptotal] $*"; }
die() { echo "[sloptotal] ERROR: $*" >&2; exit 1; }

# ---------- 0. layout ----------
# Package: gpu_launcher.py sits next to this script.  Git checkout: files live in ../common.
if [ -f "$HERE/gpu_launcher.py" ]; then
  SRC_COMMON="$HERE"
  ROOT="${ROOT:-$HERE}"
elif [ -f "$HERE/../common/gpu_launcher.py" ]; then
  SRC_COMMON="$(cd "$HERE/../common" && pwd)"
  ROOT="${ROOT:-$HOME/SlopTotal}"
else
  die "gpu_launcher.py not found next to install.sh or in ../common"
fi
mkdir -p "$ROOT"
ROOT="$(cd "$ROOT" && pwd)"
say "install root: $ROOT"
if [ "$SRC_COMMON" != "$ROOT" ]; then
  say "copying backend files -> $ROOT"
  cp -r "$SRC_COMMON"/. "$ROOT"/
  cp "$HERE/start_launcher.sh" "$HERE/sloptotal-gpu-launcher.service" "$HERE/install.sh" "$ROOT"/
fi
cd "$ROOT"

# ---------- 1. prerequisites ----------
command -v git >/dev/null 2>&1 || die "git not found (sudo apt install git)"
command -v curl >/dev/null 2>&1 || die "curl not found (sudo apt install curl)"
if command -v nvidia-smi >/dev/null 2>&1; then
  say "GPU: $(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>/dev/null | head -1)"
else
  say "WARNING: nvidia-smi not found — the worker will fall back to CPU"
fi

PY=""
for cand in python3.12 python3; do
  if command -v "$cand" >/dev/null 2>&1 && "$cand" -c 'import sys; sys.exit(0 if sys.version_info[:2] == (3, 12) else 1)' 2>/dev/null; then
    PY="$(command -v "$cand")"; break
  fi
done
if [ -z "$PY" ] && command -v uv >/dev/null 2>&1; then
  say "Python 3.12 not in PATH — installing a standalone 3.12 with uv"
  uv python install 3.12 >/dev/null
  PY="$(uv python find 3.12)"
fi
[ -n "$PY" ] || die "Python 3.12 not found. Install it (sudo apt install python3.12 python3.12-venv) or install uv (https://docs.astral.sh/uv/)"
say "python: $("$PY" --version 2>&1) ($PY)"

# ---------- 2. worker ----------
WORKER="$ROOT/sloptotal"
VPY="$WORKER/venv/bin/python"
if [ "$SKIP_WORKER" -eq 0 ]; then
  if [ ! -f "$WORKER/requirements.txt" ]; then
    say "fetching pinned worker (${UPSTREAM_COMMIT:0:7}) -> $WORKER"
    mkdir -p "$WORKER"
    git -C "$WORKER" init -q
    git -C "$WORKER" remote add origin "$UPSTREAM_REPO"
    git -C "$WORKER" fetch --depth 1 origin "$UPSTREAM_COMMIT"
    git -C "$WORKER" checkout -q FETCH_HEAD
  else
    say "worker already present"
  fi
  say "applying SlopTotal sync bundle -> $WORKER"
  curl -fsSL --retry 3 "$SYNC_BUNDLE_URL" | tar -xzf - -C "$WORKER"
  if [ ! -x "$VPY" ]; then
    say "creating venv -> $WORKER/venv"
    "$PY" -m venv "$WORKER/venv" || die "venv failed (Ubuntu: sudo apt install python3.12-venv)"
  fi
  say "installing pinned worker requirements incl. torch+cu128 (~4 GB, a few minutes)"
  "$VPY" -m pip install --upgrade pip >/dev/null
  "$VPY" -m pip install -r "$ROOT/requirements-lock.txt" --extra-index-url "$TORCH_INDEX"
  "$VPY" -c 'import torch; print("[sloptotal] torch", torch.__version__, "cuda:", torch.cuda.is_available())'
fi

# ---------- 3. Ollama ----------
OLLAMA_BIN="$(command -v ollama || true)"
if [ -z "$OLLAMA_BIN" ] && [ -x "$ROOT/ollama/bin/ollama" ]; then
  OLLAMA_BIN="$ROOT/ollama/bin/ollama"
fi
if [ -z "$OLLAMA_BIN" ] && [ "$OLLAMA_DOWNLOAD" -eq 1 ]; then
  command -v zstd >/dev/null 2>&1 || die "zstd not found (sudo apt install zstd), or install Ollama yourself"
  say "downloading Ollama $OLLAMA_VERSION (~1.7 GB) -> $ROOT/ollama (no sudo)"
  mkdir -p "$ROOT/ollama"
  curl -fL --retry 3 "https://github.com/ollama/ollama/releases/download/$OLLAMA_VERSION/ollama-linux-amd64.tar.zst" \
    | zstd -d | tar -x -C "$ROOT/ollama"
  OLLAMA_BIN="$ROOT/ollama/bin/ollama"
fi
[ -n "$OLLAMA_BIN" ] || die "Ollama not found. Install it from https://ollama.com/download or drop --no-ollama-download"
say "ollama: $("$OLLAMA_BIN" --version 2>&1 | tail -1) ($OLLAMA_BIN)"

ollama_up() { curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; }
STARTED_OLLAMA=""
if ! ollama_up; then
  "$OLLAMA_BIN" serve >/dev/null 2>&1 &
  STARTED_OLLAMA=$!
  for _ in $(seq 1 30); do ollama_up && break; sleep 1; done
fi
trap '[ -n "$STARTED_OLLAMA" ] && kill "$STARTED_OLLAMA" 2>/dev/null || true' EXIT

# ---------- 4. rewrite model ----------
if [ "$SKIP_MODEL" -eq 0 ]; then
  GGUF="$ROOT/models_gguf/$GGUF_NAME"
  mkdir -p "$ROOT/models_gguf"
  if [ ! -f "$GGUF" ] && [ "$DOWNLOAD_MODEL" -eq 1 ]; then
    if [ -n "${GGUF_URL:-}" ]; then
      say "downloading GGUF from \$GGUF_URL (4.4 GB, resumable)"
      curl -fL -C - --retry 5 -o "$GGUF" "$GGUF_URL"
    else
      say "downloading GGUF from Google Drive (4.4 GB, resumable)"
      "$PY" "$ROOT/scripts/download_drive.py" "$GGUF_DRIVE_ID" "$GGUF" --sha256 "$GGUF_SHA256"
    fi
  fi
  if [ ! -f "$GGUF" ]; then
    say "GGUF not found: $GGUF"
    say "download $GGUF_NAME (see https://sloptotal.mon1tr.com/download) into models_gguf/ and rerun,"
    say "or rerun with --download-model (Google Drive; set GGUF_URL=<direct link> for another mirror)."
  else
    say "verifying SHA256 ..."
    ACTUAL="$(sha256sum "$GGUF" | awk '{print $1}')"
    [ "$ACTUAL" = "$GGUF_SHA256" ] || die "SHA256 mismatch: $ACTUAL"
    say "SHA256 OK"
    cp "$ROOT/Modelfile" "$ROOT/models_gguf/Modelfile"
    if ! "$OLLAMA_BIN" list 2>/dev/null | grep -q "^$MODEL_NAME"; then
      say "creating Ollama model '$MODEL_NAME'"
      (cd "$ROOT/models_gguf" && "$OLLAMA_BIN" create "$MODEL_NAME" -f Modelfile)
    else
      say "Ollama model already exists"
    fi
  fi
fi

# ---------- 5. engine model cache ----------
if [ "$ENGINE_MODELS" -eq 1 ]; then
  [ -x "$VPY" ] || die "worker venv missing; run without --skip-worker first"
  say "pre-downloading engine models into $ROOT/models via hf-mirror.com (~11 GB)"
  HF_HOME="$ROOT/models" HF_ENDPOINT="${HF_ENDPOINT:-https://hf-mirror.com}" HF_HUB_DISABLE_XET=1 \
    PYTHONPATH="$WORKER" "$VPY" "$ROOT/scripts/preload_models.py"
fi

# ---------- 6. env + service ----------
# Linux has no shared-memory spill-over: the 27 fp32 engines (~12 GB) only fit cards with
# >= 16 GB VRAM. Smaller cards run detection on the CPU and keep the GPU for Ollama.
VRAM_MB="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | head -1 | tr -dc 0-9 || true)"
WORKER_DEVICE="${SLOPTOTAL_WORKER_DEVICE:-}"
if [ -z "$WORKER_DEVICE" ]; then
  if [ -n "$VRAM_MB" ] && [ "$VRAM_MB" -ge 15500 ]; then WORKER_DEVICE=cuda; else WORKER_DEVICE=cpu; fi
fi
say "detection worker device: $WORKER_DEVICE (VRAM ${VRAM_MB:-?} MB); rewriter (Ollama) uses the GPU"
cat > "$ROOT/launcher.env" <<EOF
# Read by start_launcher.sh and the systemd unit.
SLOPTOTAL_HOME=$ROOT
SLOPTOTAL_OLLAMA_EXE=$OLLAMA_BIN
POLISH_MODEL=$MODEL_NAME
SLOPTOTAL_WORKER_DEVICE=$WORKER_DEVICE
EOF
chmod +x "$ROOT/start_launcher.sh"

if [ "$SERVICE" -eq 1 ]; then
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  sed -e "s#@ROOT@#$ROOT#g" "$ROOT/sloptotal-gpu-launcher.service" > "$UNIT_DIR/sloptotal-gpu-launcher.service"
  systemctl --user daemon-reload
  systemctl --user enable --now sloptotal-gpu-launcher.service
  say "service: systemctl --user status sloptotal-gpu-launcher"
fi

# ---------- 7. summary ----------
echo
say "done. next steps:"
[ "$ENGINE_MODELS" -eq 1 ] || say "  - engine models: rerun with --engine-models (or copy an existing cache into $ROOT/models)"
[ "$SERVICE" -eq 1 ] || say "  - start:  $ROOT/start_launcher.sh   (or rerun with --service for autostart)"
say "  - check:  curl http://127.0.0.1:8090/launcher/status"
say "  - open https://sloptotal.mon1tr.com -> Compute -> Local GPU (http://127.0.0.1:8090)"
