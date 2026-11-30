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
    Compress-Archive -LiteralPath @($path, $verification) -DestinationPath $zip -CompressionLevel Optimal
    if ($verifyCode -ne 0) { Write-Warning 'Audit verifier found issues. Archive retained for investigation.' }
    if (-not (Test-Path -LiteralPath $zip)) { throw 'Archive creation failed; raw export retained.' }
    Remove-Item -LiteralPath $path, $verification
    Write-Host "Wallet audit ZIP: $zip"
    Get-Item -LiteralPath $zip | Select-Object FullName, Length
} finally { Pop-Location }
