param([int]$Port=8788)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    $path = & node (Join-Path $PSScriptRoot 'export-mi4-wallet.mjs') --port $Port
    if ($LASTEXITCODE -ne 0 -or -not $path -or -not (Test-Path -LiteralPath $path)) { throw 'Wallet audit export failed.' }
    $zip = [System.IO.Path]::ChangeExtension($path, '.zip')
    if (Test-Path -LiteralPath $zip) { throw "Archive already exists: $zip" }
    Compress-Archive -LiteralPath $path -DestinationPath $zip -CompressionLevel Optimal
    if (-not (Test-Path -LiteralPath $zip)) { throw 'Archive creation failed; raw export retained.' }
    Remove-Item -LiteralPath $path
    Write-Host "Wallet audit ZIP: $zip"
    Get-Item -LiteralPath $zip | Select-Object FullName, Length
} finally { Pop-Location }
