<#
.SYNOPSIS
  SlopTotal Local GPU Backend installer (Windows).
  安装 SlopTotal 本地 GPU 后端：worker 源码 + Python venv + Ollama 模型。

.DESCRIPTION
  Run from the backend folder after downloading / cloning this repository:
      powershell -ExecutionPolicy Bypass -File .\install.ps1

  What it does:
    1. checks Python 3.10+ and Ollama
    2. clones the detection worker (pablocaeg/sloptotal) into .\sloptotal
    3. creates .\sloptotal\venv and installs requirements
    4. verifies the GGUF and creates the Ollama model
    5. prints the remaining model-cache / start steps

  Nothing is installed system-wide except the Python venv inside this folder.

.PARAMETER Root
  Backend root (default: this script's folder).

.PARAMETER SkipWorker
  Do not clone / pip install the worker.

.PARAMETER SkipModel
  Do not verify / create the Ollama model.

.EXAMPLE
  .\install.ps1 -Root D:\SlopTotal
#>
[CmdletBinding()]
param(
    [string]$Root = "",
    [switch]$SkipWorker,
    [switch]$SkipModel,
    [switch]$DownloadModel
)

$ErrorActionPreference = "Stop"
# Package: gpu_launcher.py sits next to this script.  Git checkout: files live in ..\common.
$common = Join-Path $PSScriptRoot "..\common"
if (Test-Path (Join-Path $PSScriptRoot "gpu_launcher.py")) {
    if (-not $Root) { $Root = $PSScriptRoot }
} elseif (Test-Path (Join-Path $common "gpu_launcher.py")) {
    if (-not $Root) { $Root = Join-Path $env:USERPROFILE "SlopTotal" }
    New-Item -ItemType Directory -Force -Path $Root | Out-Null
    Copy-Item -Recurse -Force (Join-Path $common "*") $Root
    Copy-Item -Force (Join-Path $PSScriptRoot "*.ps1") $Root
} else {
    throw "gpu_launcher.py not found next to install.ps1 or in ..\common"
}
New-Item -ItemType Directory -Force -Path $Root | Out-Null
$Root = (Resolve-Path $Root).Path
Set-Location $Root

function Say($msg) { Write-Host "[sloptotal] $msg" }

Say "install root: $Root"

# ---------- 1. prerequisites ----------
$py = $null
foreach ($cand in @("py", "python")) {
    $cmd = Get-Command $cand -ErrorAction SilentlyContinue
    if (-not $cmd) { continue }
    try {
        $ver = & $cand --version 2>&1
        if ($ver -match "Python (\d+)\.(\d+)") {
            $major = [int]$Matches[1]; $minor = [int]$Matches[2]
            if ($major -eq 3 -and $minor -ge 10) { $py = $cand; break }
        }
    } catch { }
}
if (-not $py) {
    throw "Python 3.10+ not found. Install Python 3.12 from python.org and tick 'Add to PATH'."
}
Say "python: $(& $py --version 2>&1)"

$ollama = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $ollama) {
    throw "Ollama not found in PATH. Install it from https://ollama.com/download and rerun."
}
Say "ollama: $((& ollama --version 2>&1 | Select-Object -First 1))"

# ---------- 2. worker ----------
$worker = Join-Path $Root "sloptotal"
$upstreamRepo = "https://github.com/pablocaeg/sloptotal.git"
$upstreamCommit = "2969b15fa0109248da63cabb9ce86bb986a04a38"
$syncUrl = if ($env:SLOPTOTAL_SYNC_URL) { $env:SLOPTOTAL_SYNC_URL } else { "https://sloptotal.m3m3.net/api/sync/bundle.tar.gz" }
if (-not $SkipWorker) {
    if (-not (Test-Path (Join-Path $worker "requirements.txt"))) {
        Say "fetching pinned worker ($($upstreamCommit.Substring(0, 7))) -> $worker"
        New-Item -ItemType Directory -Force -Path $worker | Out-Null
        git -C $worker init -q
        git -C $worker remote add origin $upstreamRepo
        git -C $worker fetch --depth 1 origin $upstreamCommit
        if ($LASTEXITCODE -ne 0) { throw "git fetch failed (is git installed?)" }
        git -C $worker checkout -q FETCH_HEAD
        if ($LASTEXITCODE -ne 0) { throw "git checkout failed" }
    } else {
        Say "worker already present"
    }
    Say "applying SlopTotal sync bundle -> $worker"
    & $py -c "import io, sys, tarfile, urllib.request; data = urllib.request.urlopen(sys.argv[1], timeout=60).read(); tarfile.open(fileobj=io.BytesIO(data), mode='r:gz').extractall(sys.argv[2])" $syncUrl $worker
    if ($LASTEXITCODE -ne 0) { throw "failed to apply SlopTotal sync bundle from $syncUrl" }

    $venvPy = Join-Path $worker "venv\Scripts\python.exe"
    if (-not (Test-Path $venvPy)) {
        Say "creating venv -> $worker\venv"
        & $py -3.12 -m venv (Join-Path $worker "venv")
        $venvPy = Join-Path $worker "venv\Scripts\python.exe"
    }
    Say "installing worker requirements (this can take a few minutes)"
    & $venvPy -m pip install --upgrade pip | Out-Null
    # Pinned versions (same as the maintainer's working install), CUDA 12.8 torch build.
    & $venvPy -m pip install -r (Join-Path $Root "requirements-lock.txt") --extra-index-url https://download.pytorch.org/whl/cu128
    if ($LASTEXITCODE -ne 0) { throw "pip install failed" }
}

# ---------- 3. rewrite model ----------
$ggufDir = Join-Path $Root "models_gguf"
$gguf = Join-Path $ggufDir "sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf"
if (-not $SkipModel) {
    if (-not (Test-Path $gguf) -and $DownloadModel) {
        $ggufUrl = if ($env:GGUF_URL) { $env:GGUF_URL } else { "https://sloptotal.m3m3.net/static/downloads/sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf" }
        $sha = "eded4c3294a6c0cd341bb1caa10b76f6a9f6e8c7550e129d2d11555ad9886a7d"
        New-Item -ItemType Directory -Force -Path $ggufDir | Out-Null
        Say "downloading GGUF from $ggufUrl (5.4 GB, resumable) ..."
        if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
            & curl.exe -fL -C - --retry 5 -o $gguf $ggufUrl
            if ($LASTEXITCODE -ne 0) { throw "curl.exe download failed (exit $LASTEXITCODE)" }
        } else {
            Invoke-WebRequest -Uri $ggufUrl -OutFile $gguf
        }
        $actual = (Get-FileHash $gguf -Algorithm SHA256).Hash.ToLower()
        if ($actual -ne $sha) { throw "SHA256 mismatch: $actual" }
        Say "SHA256 OK"
    }
    if (-not (Test-Path $gguf)) {
        Say "GGUF not found: $gguf"
        Say "download it from https://sloptotal.m3m3.net/download and put it in models_gguf\, then rerun (or pass -DownloadModel)."
    } else {
        $shaFile = "$gguf.sha256"
        if (Test-Path $shaFile) {
            $expected = (Get-Content $shaFile -Raw).Trim().Split()[0].ToLower()
            Say "verifying SHA256 ..."
            $actual = (Get-FileHash $gguf -Algorithm SHA256).Hash.ToLower()
            if ($expected -and $actual -ne $expected) { throw "SHA256 mismatch: $actual" }
            Say "SHA256 OK"
        }
        $modelName = "sloptotal-deai-v8"
        $have = (& ollama list 2>&1) -match [regex]::Escape($modelName)
        if (-not $have) {
            Copy-Item -Force (Join-Path $Root "Modelfile") (Join-Path $ggufDir "Modelfile")
            Say "creating Ollama model '$modelName'"
            Push-Location $ggufDir
            & ollama create $modelName -f Modelfile
            Pop-Location
            if ($LASTEXITCODE -ne 0) { throw "ollama create failed" }
        } else {
            Say "Ollama model already exists"
        }
        [Environment]::SetEnvironmentVariable("POLISH_MODEL", $modelName, "User")
    }
}

# ---------- 4. summary ----------
Say ""
Say "backend folder: $Root (auto-detected; override with SLOPTOTAL_HOME before start)"
Say "next steps:"
Say "  1) 27-engine model cache: put it in $Root\models  (set HF_HOME to that folder)"
Say "     install: [Environment]::SetEnvironmentVariable('HF_HOME', '$Root\models', 'User')"
Say "  2) start:  powershell -ExecutionPolicy Bypass -File .\start_launcher.ps1"
Say "  3) check:  Invoke-RestMethod http://127.0.0.1:8090/launcher/status"
Say "  4) open https://sloptotal.m3m3.net -> Compute -> Local GPU"
