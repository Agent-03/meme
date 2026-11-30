param([int]$Port=8788)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    $path = & node (Join-Path $PSScriptRoot 'export-mi4-wallet.mjs') --port $Port
    if ($LASTEXITCODE -ne 0 -or -not $path -or -not (Test-Path -LiteralPath $path)) { throw 'Wallet audit export failed.' }
    $zip = [System.IO.Path]::ChangeExtension($path, '.zip')
    if (Test-Path -LiteralPath $zip) { throw "Archive already exists: $zip" }
    $verification = [System.IO.Path]::ChangeExtension($path, '.verification.json')
    & node (Join-Path $PSScriptRoot 'verify-mi4-history.mjs') $path $verification
    $verifyCode = $LASTEXITCODE
    if (-not (Test-Path -LiteralPath $verification)) { throw 'Verification report missing; raw export retained.' }
    # Stream into ZIP64-capable .NET archive instead of Compress-Archive's
    # per-entry size limitation. Retain the original evidence on failure.
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $partial = "$zip.partial"
    $stream = [System.IO.File]::Open($partial, [System.IO.FileMode]::CreateNew)
    try {
        $archive = [System.IO.Compression.ZipArchive]::new($stream, [System.IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($entry in @($path, $verification)) {
                [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $entry, [System.IO.Path]::GetFileName($entry), [System.IO.Compression.CompressionLevel]::Optimal)
            }
        } finally { $archive.Dispose() }
    } finally { $stream.Dispose() }
    Move-Item -LiteralPath $partial -Destination $zip
    $report = Get-Content -LiteralPath $verification -Raw | ConvertFrom-Json
    if ($report.acceptance.status -ne 'NONEMPTY_REPLAY_PASSED') { Write-Warning "Historical acceptance: $($report.acceptance.status)" }
    if ($verifyCode -ne 0) { Write-Warning 'Audit verifier found issues. Archive retained for investigation.' }
    if (-not (Test-Path -LiteralPath $zip)) { throw 'Archive creation failed; raw export retained.' }
    Remove-Item -LiteralPath $path, $verification
    Write-Host "Wallet audit ZIP: $zip"
    Get-Item -LiteralPath $zip | Select-Object FullName, Length
} finally { Pop-Location }
