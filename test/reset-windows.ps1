# Windows-only integration test for backup-first local data reset.
# Creates a disposable fake project; NEVER resets the checked-out repo.
$ErrorActionPreference='Stop'
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('meme-reset-check-'+[guid]::NewGuid().ToString('N'))
try {
  New-Item -ItemType Directory -Force -Path (Join-Path $fixture 'scripts') | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $fixture '.data/journal') | Out-Null
  Copy-Item (Join-Path $PSScriptRoot '../scripts/reset-trading-data.ps1') (Join-Path $fixture 'scripts/reset-trading-data.ps1')
  Set-Content -LiteralPath (Join-Path $fixture 'server.mjs') -Value '// Fake server, never executed'
  Set-Content -LiteralPath (Join-Path $fixture '.env') -Value @('PORT=0','PUMPDEV_API_KEY=PRIVATE_TEST_KEY','JOURNAL_DIR=.data/journal')
  Set-Content -LiteralPath (Join-Path $fixture '.data/usage.json') -Value '{"count":123}'
  Set-Content -LiteralPath (Join-Path $fixture '.data/paper-positions.json') -Value '{"version":1,"positions":[]}'
  Set-Content -LiteralPath (Join-Path $fixture '.data/entries.json') -Value '{"version":1,"pins":[]}'
  Set-Content -LiteralPath (Join-Path $fixture '.data/journal/2026-11-20.ndjson') -Value '{"type":"trade"}'
  $reset=Join-Path $fixture 'scripts/reset-trading-data.ps1'
  $rejected=$false
  try{& $reset}catch{$rejected=$true}
  if(-not $rejected){throw 'Reset without -ConfirmReset must refuse to run'}
  if(-not (Test-Path -LiteralPath (Join-Path $fixture '.data/paper-positions.json'))){
    throw 'Unconfirmed reset deleted data'
  }
  & $reset -ConfirmReset
  $backups=@(Get-ChildItem -LiteralPath (Join-Path $fixture 'backups') -Filter '*.zip')
  if($backups.Count -ne 1){throw 'Expected exactly one completed backup'}
  if(-not (Test-Path -LiteralPath (Join-Path $fixture '.data/usage.json'))){
    throw 'Provider usage estimate should survive local paper reset'
  }
  if((Get-Content -LiteralPath (Join-Path $fixture '.data/usage.json') -Raw) -notmatch '123'){
    throw 'Provider usage estimate changed'
  }
  if(Test-Path -LiteralPath (Join-Path $fixture '.data/paper-positions.json')){
    throw 'Paper position ledger was not reset'
  }
  if(Test-Path -LiteralPath (Join-Path $fixture '.data/journal/2026-11-20.ndjson')){
    throw 'Observed trade journal was not reset'
  }
  if((Get-Content -LiteralPath (Join-Path $fixture '.env') -Raw) -notmatch 'PRIVATE_TEST_KEY'){
    throw 'API credentials/config were lost'
  }
  Add-Type -AssemblyName System.IO.Compression
  $zip=[IO.Compression.ZipFile]::OpenRead($backups[0].FullName)
  try{
    if($zip.Entries.Count -lt 3){throw 'Backup is incomplete'}
  }finally{$zip.Dispose()}
  Set-Content -LiteralPath (Join-Path $fixture '.env') -Value @('PORT=0','JOURNAL_DIR=C:\external-journal')
  Set-Content -LiteralPath (Join-Path $fixture '.data/paper-positions.json') -Value 'sentinel'
  $blocked=$false
  try{& $reset -ConfirmReset}catch{$blocked=$true}
  if(-not $blocked){throw 'Custom journal path guard did not trigger'}
  if(-not (Test-Path -LiteralPath (Join-Path $fixture '.data/paper-positions.json'))){
    throw 'Unsafe custom-path reset removed data'
  }
  Write-Host 'Windows reset guard, archive, quota retention and secret preservation: PASS'
}finally{
  if(Test-Path -LiteralPath $fixture){
    Remove-Item -LiteralPath $fixture -Recurse -Force -ErrorAction SilentlyContinue
  }
}
