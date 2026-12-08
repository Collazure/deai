$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# Prefer pythonw.exe (no console window). Fall back to python.exe if unavailable.
$pyw = (Get-Command pythonw.exe -ErrorAction SilentlyContinue).Source
if (-not $pyw) {
    $pyw = (Get-Command python.exe -ErrorAction SilentlyContinue).Source
}
if (-not $pyw) {
    throw "Python not found in PATH. Install Python 3.12 and tick 'Add to PATH'."
}

Start-Process $pyw -ArgumentList "`"$PSScriptRoot\gpu_launcher.py`"" -WorkingDirectory $PSScriptRoot -WindowStyle Hidden
Write-Host "Launcher starting from $PSScriptRoot on http://127.0.0.1:8090"
Write-Host "Check status:  Invoke-RestMethod http://127.0.0.1:8090/launcher/status"
