# SlopTotal Backend Auto-Deployment Guide (On-Demand)

> **When to read**: Read this file **only** when the SlopTotal Local GPU backend is not yet installed on the user's machine or needs environment/PATH setup. Do not read this during normal `analyze` / `polish` / `status` runs.

## 1. Detect OS & GPU

### Linux / Ubuntu
```bash
uname -s -m
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>/dev/null || echo "NO_GPU"
```

### Windows (PowerShell)
```powershell
$env:OS; [Environment]::Is64BitOperatingSystem
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>$null
```

## 2. Fetch Latest Backend Package from Server

Query the live download manifest (or use the direct backend archive):
```bash
curl -s https://sloptotal.m3m3.net/static/downloads/manifest.json | python3 -m json.tool | head -n 40
```
Direct lightweight backend archives (code + installer + `st_cli.py` + `update.py`):
- **Ubuntu / Linux**: `https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Ubuntu-20261230.tar.gz`
- **Windows**: `https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Windows-20261230.zip`
- **Rewrite Model (GGUF, shared)**: `https://sloptotal.m3m3.net/static/downloads/sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf` (`Gemma-2-9B Q4_K_M`, ~5.4 GB, SHA256: `eded4c3294a6c0cd341bb1caa10b76f6a9f6e8c7550e129d2d11555ad9886a7d`)

(For offline / all-in-one 19–25 GB portable bundles, check `manifest.json` for Cloud Drive / Google Drive / Baidu links.)

## 3. Install & Start Backend

### Ubuntu / Linux
```bash
INSTALL_DIR="${SLOPTOTAL_HOME:-$HOME/sloptotal-gpu}"
mkdir -p "$INSTALL_DIR" && cd "$INSTALL_DIR"
curl -fL https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Ubuntu-20261230.tar.gz -o backend.tar.gz
tar xzf backend.tar.gz --strip-components=1
# Add --download-model to download sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf (~5.4 GB), or place it in models_gguf/
bash install.sh --download-model --engine-models --service
```

### Windows (PowerShell)
```powershell
$InstallDir = if ($env:SLOPTOTAL_HOME) { $env:SLOPTOTAL_HOME } else { "$env:USERPROFILE\sloptotal-gpu" }
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Set-Location $InstallDir
curl.exe -fL "https://sloptotal.m3m3.net/static/backend-archives/20261230/SlopTotal-Backend-Windows-20261230.zip" -o backend.zip
Expand-Archive -Path backend.zip -DestinationPath . -Force
$sub = Get-ChildItem -Directory -Filter "SlopTotal-Backend-Windows-*" | Select-Object -First 1
if ($sub) { Copy-Item -Recurse -Force "$($sub.FullName)\*" .; Remove-Item -Recurse -Force $sub.FullName }
Remove-Item -Force backend.zip
powershell -ExecutionPolicy Bypass -File .\install.ps1 -DownloadModel
```

## 4. Register Environment Variables & PATH

### Linux (`~/.bashrc` / `~/.zshrc`)
```bash
cat >> ~/.bashrc <<EOF

# SlopTotal Local GPU Backend
export SLOPTOTAL_HOME="$INSTALL_DIR"
export SLOPTOTAL_LOCAL_URL="http://127.0.0.1:8090"
export PATH="\$SLOPTOTAL_HOME:\$PATH"
EOF
source ~/.bashrc
```

### Windows (Persistent User Environment)
```powershell
[Environment]::SetEnvironmentVariable("SLOPTOTAL_HOME", $InstallDir, "User")
[Environment]::SetEnvironmentVariable("SLOPTOTAL_LOCAL_URL", "http://127.0.0.1:8090", "User")
$oldPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($oldPath -notlike "*$InstallDir*") {
    [Environment]::SetEnvironmentVariable("Path", "$oldPath;$InstallDir", "User")
}
```

## 5. Verify Deployment
```bash
python3 "$SLOPTOTAL_HOME/st_cli.py" status
```
Expected: `"launcher": "online"`, `"polish_available": true`, `"polish_model": "sloptotal-deai-v8"`, `"version": "2026.12.30.1"` (or newer).
