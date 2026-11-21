# Reset MEME RADAR's local trading observations and paper account.
# Usage (after Ctrl+C): powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\reset-trading-data.ps1 -ConfirmReset
# Backs up the entire .data directory. Preserves .env, API keys, source files
# and the local PumpDev usage estimate (which is NOT a provider quota reset).
[CmdletBinding()]
param(
    [switch]$ConfirmReset,
    [switch]$ResetLocalUsageEstimate
)
$ErrorActionPreference = "Stop"
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$data = Join-Path $repo ".data"
$envFile = Join-Path $repo ".env"
$backups = Join-Path $repo "backups"
if (-not $ConfirmReset) {
    throw "No files changed. Re-run with -ConfirmReset after stopping MEME RADAR (Ctrl+C)."
}
if (-not (Test-Path -LiteralPath (Join-Path $repo "server.mjs"))) {
    throw "Refusing reset: project root does not contain server.mjs."
}
# Refuse to delete anything while the server might recreate it during removal.
$port = 8787
if (Test-Path -LiteralPath $envFile) {
    foreach ($line in [IO.File]::ReadAllLines($envFile)) {
        if ($line -match '^\s*PORT\s*=\s*(\d+)\s*$') { $port = [int]$Matches[1] }
        if ($line -match '^\s*JOURNAL_DIR\s*=\s*(.+?)\s*$') {
            $configured = $Matches[1].Trim().Trim([char[]]@([char]39,[char]34))
            $defaultPaths = @(".data/journal", ".data\journal", "./.data/journal", ".\.data\journal")
            if ($configured -notin $defaultPaths) {
                throw "Custom JOURNAL_DIR '$configured' detected. This script only resets the default .data journal; refusing to leave trading data silently uncleared."
            }
        }
    }
}
if (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
    if ($listeners.Count -gt 0) {
        throw "Port $port is still listening. Stop MEME RADAR with Ctrl+C before resetting data."
    }
}
if (-not (Test-Path -LiteralPath $data)) {
    Write-Host "Already fresh: no .data directory exists. No changes made."
    exit 0
}
New-Item -ItemType Directory -Path $backups -Force | Out-Null
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$zip = Join-Path $backups "meme-trading-backup-$stamp.zip"
if (Test-Path -LiteralPath $zip) {
    throw "Backup name collision: $zip"
}
Write-Host "Backing up trading data to $zip ..."
Compress-Archive -LiteralPath $data -DestinationPath $zip -CompressionLevel Optimal -ErrorAction Stop
if (-not (Test-Path -LiteralPath $zip) -or (Get-Item -LiteralPath $zip).Length -lt 100) {
    throw "Backup missing or unexpectedly small. Refusing to delete trading data."
}
$usageFile = Join-Path $data "usage.json"
$usage = if (-not $ResetLocalUsageEstimate -and (Test-Path -LiteralPath $usageFile)) {
    [IO.File]::ReadAllBytes($usageFile)
} else { $null }
Remove-Item -LiteralPath $data -Recurse -Force -ErrorAction Stop
New-Item -ItemType Directory -Path $data -Force | Out-Null
if ($null -ne $usage) { [IO.File]::WriteAllBytes($usageFile,$usage) }
Write-Host ""
Write-Host "RESET COMPLETE."
Write-Host "Removed local paper positions, trade observations, entries, rejections, replay files and journal data under .data."
Write-Host "Backup: $zip"
Write-Host "Preserved: .env, API key, source code, Git history, and external exports."
if ($null -ne $usage) {
    Write-Host "Preserved PumpDev local usage estimate. Deleting a file cannot reset provider usage."
} else {
    Write-Host "Local usage estimate reset/absent. This does not reset the provider's actual quota."
}
Write-Host "Restart with: npm.cmd start"
