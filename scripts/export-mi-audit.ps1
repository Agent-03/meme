param(
 [int]$Port=8788,
 [string]$OutputFolder='audit-exports'
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$base='http://127.0.0.1:'+ $Port
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
$targetDir=Join-Path $root $OutputFolder
New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
$stage=Join-Path $targetDir ('.mi1-stage-'+$stamp+'-'+$PID)
$zip=Join-Path $targetDir ('meme-mi1-helius-audit-'+$stamp+'-'+$PID+'.zip')
New-Item -ItemType Directory -Path $stage -Force | Out-Null
$inventory=[System.Collections.Generic.List[object]]::new()
$warnings=[System.Collections.Generic.List[string]]::new()
function Add-Inventory([string]$Path,[string]$Folder,[string]$Filename){
 $target=Join-Path (Join-Path $stage $Folder) $Filename
 if(!(Test-Path -LiteralPath (Split-Path $target -Parent))){
  New-Item -ItemType Directory -Path (Split-Path $target -Parent) -Force | Out-Null
 }
 Copy-Item -LiteralPath $Path -Destination $target -Force
 $f=Get-Item -LiteralPath $target
 $hash=Get-FileHash -LiteralPath $target -Algorithm SHA256
 $inventory.Add([ordered]@{
  path=($Folder+'/'+$Filename)
  bytes=[int64]$f.Length
  sha256=$hash.Hash.ToLowerInvariant()
 })
}
try {
 $statusUrl=$base+'/api/mi/status'
 $status=Invoke-RestMethod -Method GET -Uri $statusUrl -TimeoutSec 25
 if($status.source -ne 'HELIUS'){
  throw 'The local process is not the MI.1 Helius collector. Start npm.cmd start.'
 }
 $statusText=$status | ConvertTo-Json -Depth 30
 $statusPath=Join-Path $stage 'status.json'
 [System.IO.File]::WriteAllText($statusPath,$statusText,[System.Text.UTF8Encoding]::new($false))
 $inventory.Add([ordered]@{
  path='status.json'
  bytes=[int64](Get-Item $statusPath).Length
  sha256=(Get-FileHash -LiteralPath $statusPath -Algorithm SHA256).Hash.ToLowerInvariant()
 })
 $journalDirectory=[string]$status.journal.directory
 if(!$journalDirectory){
  $warnings.Add('MI.1 status did not provide a journal directory.')
 }elseif(!(Test-Path -LiteralPath $journalDirectory -PathType Container)){
  $warnings.Add('The MI.1 journal directory does not exist yet.')
 }else{
  # PowerShell collapses a pipeline with one result into a scalar object.
  # Always materialize an array so .Count works with 0, 1 or many UTC files.
  $files=@(Get-ChildItem -LiteralPath $journalDirectory -Filter '*.ndjson' -File |
   Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}\.ndjson
  foreach($source in $files){
   try{
    Add-Inventory $source.FullName 'journals' $source.Name
   }catch{
    $warnings.Add('Unable to copy '+$source.Name+
     ' (file might have changed during snapshot).')
   }
  }
  if($files.Count -eq 0){$warnings.Add('No raw journal days captured yet.')}
 }
 if($status.connectionState -ne 'ACTIVE'){
  $warnings.Add('Provider was not fully subscribed when this export was captured.')
 }
 if($status.journal.lost -gt 0){
  $warnings.Add('Source collector reported locally lost events: '+$status.journal.lost)
 }
 if($status.journal.pending -gt 0){
  $warnings.Add('Source collector had unflushed journal events at export time.')
 }
 $manifest=[ordered]@{
  version=1
  kind='MEME_MI1_HELIUS_MARKET_INTELLIGENCE_AUDIT'
  exportedAt=(Get-Date).ToUniversalTime().ToString('o')
  source='LOCAL_READ_ONLY_COLLECTOR'
  endpoint='127.0.0.1'
  journalScope='ALL_RETAINED_MI1_UTC_JOURNAL_DAYS'
  consistentSnapshot=$false
  providerCoverageComplete=$false
  providerCreditsVerified=$false
  redaction='Only the MI1 status API and UTC NDJSON journals were included; no .env, API keys or arbitrary files.'
  warnings=@($warnings)
  inventory=@($inventory)
 }
 $manifestPath=Join-Path $stage 'manifest.json'
 $manifestText=$manifest | ConvertTo-Json -Depth 30
 [System.IO.File]::WriteAllText($manifestPath,$manifestText,[System.Text.UTF8Encoding]::new($false))
 $readme=@'
MEME RADAR MI.1 · HELIUS AUDIT

status.json: One local process snapshot; counters reset when application restarts.
journals/*.ndjson: All retained MI.1 observed-event records at export time.
manifest.json: SHA256 inventory of copied data files, limitations and warnings.

This is NOT a complete blockchain dataset. It is not executable trade data.
Provider gaps, rejected RPC enrichments, quota pauses, and unknown observations
must remain missing; do not infer successful buys/sells or profitability.

The snapshot was taken while the app could be writing files: not atomic.
No API key, .env or arbitrary folders were deliberately included. Inspect
the resulting ZIP before sharing for independent analysis.
'@
 [System.IO.File]::WriteAllText((Join-Path $stage 'README.txt'),
  $readme,[System.Text.UTF8Encoding]::new($false))
 Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force -CompressionLevel Optimal
 Write-Output ('MI.1 Helius audit ZIP: '+$zip)
 Write-Output ('Inventoried data files: '+$inventory.Count)
 Write-Output ('Warnings: '+$warnings.Count)
}finally{
 if(Test-Path -LiteralPath $stage){
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
 }
}
 } |
   Sort-Object Name)
  foreach($source in $files){
   try{
    Add-Inventory $source.FullName 'journals' $source.Name
   }catch{
    $warnings.Add('Unable to copy '+$source.Name+
     ' (file might have changed during snapshot).')
   }
  }
  if($files.Count -eq 0){$warnings.Add('No raw journal days captured yet.')}
 }
 if($status.connectionState -ne 'ACTIVE'){
  $warnings.Add('Provider was not fully subscribed when this export was captured.')
 }
 if($status.journal.lost -gt 0){
  $warnings.Add('Source collector reported locally lost events: '+$status.journal.lost)
 }
 if($status.journal.pending -gt 0){
  $warnings.Add('Source collector had unflushed journal events at export time.')
 }
 $manifest=[ordered]@{
  version=1
  kind='MEME_MI1_HELIUS_MARKET_INTELLIGENCE_AUDIT'
  exportedAt=(Get-Date).ToUniversalTime().ToString('o')
  source='LOCAL_READ_ONLY_COLLECTOR'
  endpoint='127.0.0.1'
  journalScope='ALL_RETAINED_MI1_UTC_JOURNAL_DAYS'
  consistentSnapshot=$false
  providerCoverageComplete=$false
  providerCreditsVerified=$false
  redaction='Only the MI1 status API and UTC NDJSON journals were included; no .env, API keys or arbitrary files.'
  warnings=@($warnings)
  inventory=@($inventory)
 }
 $manifestPath=Join-Path $stage 'manifest.json'
 $manifestText=$manifest | ConvertTo-Json -Depth 30
 [System.IO.File]::WriteAllText($manifestPath,$manifestText,[System.Text.UTF8Encoding]::new($false))
 $readme=@'
MEME RADAR MI.1 · HELIUS AUDIT

status.json: One local process snapshot; counters reset when application restarts.
journals/*.ndjson: All retained MI.1 observed-event records at export time.
manifest.json: SHA256 inventory of copied data files, limitations and warnings.

This is NOT a complete blockchain dataset. It is not executable trade data.
Provider gaps, rejected RPC enrichments, quota pauses, and unknown observations
must remain missing; do not infer successful buys/sells or profitability.

The snapshot was taken while the app could be writing files: not atomic.
No API key, .env or arbitrary folders were deliberately included. Inspect
the resulting ZIP before sharing for independent analysis.
'@
 [System.IO.File]::WriteAllText((Join-Path $stage 'README.txt'),
  $readme,[System.Text.UTF8Encoding]::new($false))
 Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force -CompressionLevel Optimal
 Write-Output ('MI.1 Helius audit ZIP: '+$zip)
 Write-Output ('Inventoried data files: '+$inventory.Count)
 Write-Output ('Warnings: '+$warnings.Count)
}finally{
 if(Test-Path -LiteralPath $stage){
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
 }
}
