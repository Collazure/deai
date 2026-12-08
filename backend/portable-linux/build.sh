#!/usr/bin/env bash
# Maintainer tool: build the Linux one-click bundle on any x86_64 Linux host with fast internet
# (no GPU needed). Everything is downloaded fresh; nothing is copied from a dev machine except
# the worker source snapshot.
#
#   bash build.sh <workdir> <backend-ubuntu.tar.gz> <worker-src.tar.gz> <hub-inventory.json> <version>
#
# Output: <workdir>/SlopTotal-Portable-Linux-<version>.tar.zst (+ .sha256)
set -euo pipefail
W="$(mkdir -p "$1" && cd "$1" && pwd)"; BACKEND="$2"; WORKER_SRC="$3"; INVENTORY="$4"; VER="$5"
NAME="SlopTotal-Portable-Linux-$VER"
R="$W/$NAME"
HERE="$(cd "$(dirname "$0")" && pwd)"
OLLAMA_VERSION="${OLLAMA_VERSION:-v0.40.21}"
HF="${HF_ENDPOINT:-https://hf-mirror.com}"
GGUF_DRIVE_ID="1krPj2mhpm-lEHBl1lY9djWIN-ICFhX1l"
GGUF_SHA256="e2949f1b821956faa80422e7c640d90cf645a43375996e831c93df63825dbced"
say() { echo "[build $(date +%H:%M:%S)] $*"; }

rm -rf "$R"; mkdir -p "$R" "$W/tools"

say "1/7 backend files"
tar xzf "$BACKEND" -C "$R" --strip-components=1
rm -f "$R/install.sh" "$R/start_launcher.sh"          # the bundle uses start.sh
cp "$HERE/start.sh" "$HERE/README.txt" "$R/"; chmod +x "$R/start.sh"

say "2/7 worker source"
mkdir -p "$R/sloptotal"; tar xzf "$WORKER_SRC" -C "$R/sloptotal"

say "3/7 Python 3.12 (relocatable python-build-standalone) + pinned packages"
if [ ! -x "$W/tools/uv" ]; then
  curl -fsSL https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-unknown-linux-gnu.tar.gz \
    | tar xz -C "$W/tools" --strip-components=1
fi
export UV_PYTHON_INSTALL_DIR="$W/tools/pythons" UV_CACHE_DIR="$W/tools/uv-cache"
"$W/tools/uv" python install 3.12 >/dev/null
PYSRC="$(ls -d "$UV_PYTHON_INSTALL_DIR"/cpython-3.12*-linux-x86_64-gnu | sort -V | tail -1)"
[ -x "$PYSRC/bin/python3" ] || { echo "standalone python not found" >&2; exit 1; }
cp -a "$PYSRC" "$R/python"
rm -f "$R"/python/lib/python3.12/EXTERNALLY-MANAGED
"$W/tools/uv" pip install --python "$R/python/bin/python3" --break-system-packages -r "$R/requirements-lock.txt" \
  --extra-index-url https://download.pytorch.org/whl/cu128 --index-strategy unsafe-best-match -q
find "$R/python" -name __pycache__ -type d -prune -exec rm -rf {} +
"$R/python/bin/python3" -c 'import torch, transformers, fastapi; print("[build] torch", torch.__version__, "transformers", transformers.__version__)'

say "4/7 engine models (exact revisions from the inventory) + semantic model"
HF_ENDPOINT="$HF" "$R/python/bin/python3" - "$INVENTORY" "$R/models" <<'PY'
import json, os, sys, urllib.request, shutil
inv, dest = json.load(open(sys.argv[1])), sys.argv[2]
ep = os.environ["HF_ENDPOINT"].rstrip("/")
def get(url, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    for i in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "sloptotal-build"}), timeout=120) as r, open(path + ".part", "wb") as f:
                shutil.copyfileobj(r, f, 1 << 20)
            os.replace(path + ".part", path); return
        except Exception as e:
            print("  retry", i + 1, url, e, flush=True)
    raise SystemExit("download failed: " + url)
for repo in inv:
    d = os.path.join(dest, "hub", "models--" + repo["repo"].replace("/", "--"))
    for ref, sha in repo["refs"].items():
        os.makedirs(os.path.join(d, "refs"), exist_ok=True)
        open(os.path.join(d, "refs", ref), "w").write(sha)
    for f in repo["files"]:
        blob = os.path.join(d, "blobs", f["blob"])
        if not (os.path.exists(blob) and os.path.getsize(blob) == f["size"]):
            get(f"{ep}/{repo['repo']}/resolve/{f['snap']}/{f['path']}", blob)
        assert os.path.getsize(blob) == f["size"], (repo["repo"], f["path"])
        link = os.path.join(d, "snapshots", f["snap"], f["path"])
        os.makedirs(os.path.dirname(link), exist_ok=True)
        if not os.path.lexists(link):
            os.symlink(os.path.relpath(blob, os.path.dirname(link)), link)
    print("  ok", repo["repo"], len(repo["files"]), "files", flush=True)
open(os.path.join(dest, "hub", "CACHEDIR.TAG"), "w").write("Signature: 8a477f597d28d172789f06886806bc55\n")
st = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
for fn in ["config.json", "config_sentence_transformers.json", "model.safetensors", "modules.json",
           "sentence_bert_config.json", "sentencepiece.bpe.model", "special_tokens_map.json",
           "tokenizer.json", "tokenizer_config.json"]:
    get(f"{ep}/{st}/resolve/main/{fn}", os.path.join(dest, "multilingual-minilm", fn))
print("  ok", st, flush=True)
PY

say "5/7 Ollama $OLLAMA_VERSION"
mkdir -p "$R/ollama"
curl -fsSL --retry 3 "https://github.com/ollama/ollama/releases/download/$OLLAMA_VERSION/ollama-linux-amd64.tar.zst" \
  | zstd -dq | tar -x -C "$R/ollama"

say "6/7 rewrite model -> Ollama store (pre-imported)"
GG="$W/tools/sloptotal-deai-bilingual-q4_k_m.gguf"
if ! echo "$GGUF_SHA256  $GG" | sha256sum -c --status 2>/dev/null; then
  "$R/python/bin/python3" "$R/scripts/download_drive.py" "$GGUF_DRIVE_ID" "$GG" --sha256 "$GGUF_SHA256"
fi
mkdir -p "$R/ollama-models"
OLLAMA_HOST=127.0.0.1:11555 OLLAMA_MODELS="$R/ollama-models" "$R/ollama/bin/ollama" serve >"$W/ollama-build.log" 2>&1 &
OP=$!; trap 'kill $OP 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do curl -s -m 2 http://127.0.0.1:11555/api/tags >/dev/null && break; sleep 1; done
sed "s#^FROM .*#FROM $GG#" "$R/Modelfile" > "$W/tools/Modelfile.build"
OLLAMA_HOST=127.0.0.1:11555 "$R/ollama/bin/ollama" create sloptotal-deai-bilingual -f "$W/tools/Modelfile.build"
OLLAMA_HOST=127.0.0.1:11555 "$R/ollama/bin/ollama" list
kill $OP; wait $OP 2>/dev/null || true; trap - EXIT

say "7/7 archive"
echo "$VER" > "$R/bundle_version.txt"
du -sh "$R"/* | sort -h | tail -6
cd "$W"
tar -cf - "$NAME" | zstd -T0 -6 -q -o "$NAME.tar.zst" -f
sha256sum "$NAME.tar.zst" > "$NAME.tar.zst.sha256"
ls -la "$NAME.tar.zst"; cat "$NAME.tar.zst.sha256"
say "done"
