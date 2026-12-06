<#
.SYNOPSIS
  Package the model weights for distribution (maintainer tool).

.DESCRIPTION
  Creates two artefacts in -Out:
    sloptotal-engine-cache.tar   HF cache for the 27 detection engines (~11 GB, uncompressed)
    sloptotal-deai-bilingual-q4_k_m.gguf + .sha256

  Uncompressed tar is intentional: the models are already compressed, tar+gzip would
  burn CPU for ~1% saving.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\pack_models.ps1 -Out E:\deai_dist
#>
param(
    [string]$Root = "D:\projects\Ollama",
    [string]$Out = "E:\deai_dist"
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $Out | Out-Null

$engineDir = Join-Path $Root "models"
if (-not (Test-Path $engineDir)) { throw "engine cache not found: $engineDir" }

$tar = Join-Path $Out "sloptotal-engine-cache.tar"
Write-Host "[pack] engine cache: $engineDir -> $tar"
if (Test-Path $tar) { Remove-Item $tar -Force }
tar -cf $tar -C $Root "models"
if ($LASTEXITCODE -ne 0) { throw "tar failed" }

$gguf = Get-ChildItem (Join-Path $Root "models_gguf") -Filter "*bilingual*q4_k_m.gguf" | Select-Object -First 1
if ($gguf) {
    Write-Host "[pack] copy $($gguf.Name)"
    Copy-Item $gguf.FullName $Out -Force
    if (Test-Path "$($gguf.FullName).sha256") { Copy-Item "$($gguf.FullName).sha256" $Out -Force }
}

Write-Host "[pack] done:"
Get-ChildItem $Out | Select-Object Name, @{n = "GB"; e = { [math]::Round($_.Length / 1GB, 2) } } | Format-Table -AutoSize
