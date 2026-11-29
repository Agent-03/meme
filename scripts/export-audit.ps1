# One-file local MEME Radar audit export (read only).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/export-audit.ps1 -Port 8788
[CmdletBinding()]
param(
 [ValidateRange(1,65535)][int]$Port=8788,
 [string]$OutputDirectory='',
 [string]$JournalDirectory='',
 [switch]$WithoutJournals
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $OutputDirectory) { $OutputDirectory=Join-Path $repo 'audit-exports' }
if (-not (Test-Path -LiteralPath $OutputDirectory)) {
 New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
}
$output=(Resolve-Path -LiteralPath $OutputDirectory).Path
$stamp=(Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
$name="meme-audit-$stamp-$PID"
$stage=Join-Path $output ("_stage-"+$name)
$destination=Join-Path $output ($name+'.zip')
$api="http://127.0.0.1:$Port"
$warnings=New-Object System.Collections.Generic.List[string]
$inventory=New-Object System.Collections.Generic.List[object]
$endpoints=New-Object System.Collections.Generic.List[object]
$reports=Join-Path $stage 'reports'
$checkpoints=Join-Path $stage 'checkpoints'
$journals=Join-Path $stage 'journals'
New-Item -ItemType Directory -Path $reports,$checkpoints,$journals -Force | Out-Null
# Fail closed on credential-shaped fields, without discarding the public wallet
# addresses, timestamps and per-trade observations that research requires.
$secretPattern='(?i)"(?:api[_-]?key|private[_-]?key|secret[_-]?key|password|mnemonic|seed[_-]?phrase|authorization|access[_-]?token|refresh[_-]?token)"\s*:|Bearer\s+[A-Za-z0-9._-]{12,}'
function Test-SafeTextFile([string]$path) {
 foreach($line in [System.IO.File]::ReadLines($path)) {
  if($line -match $secretPattern) { return $false }
 }
 return $true
}
function Add-AllowedFile([string]$source,[string]$target,[string]$category) {
 if ($source -ne $target) { Copy-Item -LiteralPath $source -Destination $target -Force }
 # Scan the actual copied bytes, not a journal that may have changed while
 # the server was appending to it. Reject the copied file on a possible secret.
 if (-not (Test-SafeTextFile $target)) {
  Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
  $warnings.Add("SKIPPED possible credential field in $category/$([IO.Path]::GetFileName($source))")
  return $false
 }
 $file=Get-Item -LiteralPath $target
 $hash=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
 $relative=$target.Substring($stage.Length+1).Replace('\','/')
 $inventory.Add([ordered]@{path=$relative;bytes=$file.Length;sha256=$hash;category=$category})
 return $true
}
$targets=@(
 @('health','/api/health'),
 @('focus-dashboard','/api/focus'),
 @('execution-evidence','/api/execution-evidence'),
 @('scanner-state','/api/state'),
 @('market-sentiment','/api/market-sentiment'),
 @('sentiment-study','/api/market-sentiment/study'),
 @('market-observations','/api/market-observations?limit=200'),
 @('rug-risk','/api/rug-risk'),
 @('dip-discovery','/api/dip-discovery'),
 @('dip-structure','/api/dip-structure'),
 @('dip-entry-research','/api/dip-entry-research'),
 @('dip-paper','/api/dip-paper'),
 @('dip-research-analysis','/api/dip-research-analysis'),
 @('dip-forward-validation','/api/dip-forward-validation'),
 @('profitability-survival','/api/profitability-survival'),
 @('first-alert-study','/api/first-alert-study'),
 @('all-paper-trades','/api/trades?format=csv'),
 @('sentiment-decisions','/api/market-sentiment/study?format=csv&scope=decisions'),
 @('sentiment-regimes','/api/market-sentiment/study?format=csv&scope=regimes'),
 @('rug-risk-rows','/api/rug-risk?format=csv'),
 @('dip-discovery-rows','/api/dip-discovery?format=csv'),
 @('dip-structure-rows','/api/dip-structure?format=csv'),
 @('dip-entry-rows','/api/dip-entry-research?format=csv'),
 @('dip-paper-rows','/api/dip-paper?format=csv'),
 @('dip-analysis-rows','/api/dip-research-analysis?format=csv'),
 @('dip-validation-rows','/api/dip-forward-validation?format=csv'),
 @('survival-rows','/api/profitability-survival?format=csv'),
 @('first-alert-rows','/api/first-alert-study?format=csv')
)
try {
 $r=Invoke-WebRequest -UseBasicParsing -Uri ($api+'/api/health') -TimeoutSec 12
 if($r.StatusCode -ne 200){throw "Unexpected health status $($r.StatusCode)"}
} catch {
 Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
 throw "Start Meme Radar on $api first. $($_.Exception.Message)"
}
foreach($row in $targets) {
 $reportName=$row[0];$route=$row[1]
 $ext=if($route -match 'format=csv'){'csv'}else{'json'}
 $path=Join-Path $reports ($reportName+'.'+$ext)
 $record=[ordered]@{name=$reportName;route=$route;status='unavailable'}
 try {
  Invoke-WebRequest -UseBasicParsing -Uri ($api+$route) -OutFile $path -TimeoutSec 45
  if (Add-AllowedFile $path $path 'reports') { $record.status='captured' }
  else {
   Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
   $record.status='blocked-possible-secret'
  }
 } catch {
  Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
  $record.status='request-failed'
  $warnings.Add("Report '$reportName' unavailable ($route): $($_.Exception.Message)")
 }
 $endpoints.Add($record)
}
# Explicit allowlist: never recursively package the whole .data directory.
$allowlisted=@(
 'usage.json','observations.json','entries.json','rejections.json',
 'paper-positions.json','shadow-positions.json',
 'first-alert-positions.json','first-alert-filter-study.json',
 'selective-first-alert-positions.json','selective-v21-positions.json',
 'runner-hold-positions.json','first-runner-positions.json',
 'early-cap-positions.json','market-observations.json',
 'market-sentiment.json','dip-discovery.json',
 'rug-risk-intelligence.json','dip-structure.json',
 'dip-entry-research.json','dip-paper-models.json',
 'dip-forward-validation.json','organic-volume-expansion.json'
)
$data=Join-Path $repo '.data'
foreach($filename in $allowlisted) {
 $source=Join-Path $data $filename
 if(-not (Test-Path -LiteralPath $source -PathType Leaf)){
  $warnings.Add("Checkpoint not present: $filename")
  continue
 }
 [void](Add-AllowedFile $source (Join-Path $checkpoints $filename) 'checkpoints')
}
if(-not $WithoutJournals) {
 if(-not $JournalDirectory){$JournalDirectory=Join-Path $data 'journal'}
 if(Test-Path -LiteralPath $JournalDirectory -PathType Container) {
  foreach($source in (Get-ChildItem -LiteralPath $JournalDirectory -File -Filter '*.ndjson' | Sort-Object Name)) {
   [void](Add-AllowedFile $source.FullName (Join-Path $journals $source.Name) 'journals')
  }
 }else{
  $warnings.Add('Journal directory not found: full causal trade timeline unavailable.')
 }
}else{
 $warnings.Add('Journals deliberately excluded; this cannot support a complete trade audit.')
}
$manifest=[ordered]@{
 schema='MEME_RADAR_AUDIT_V1'
 generatedAtUtc=(Get-Date).ToUniversalTime().ToString('o')
 source='local running MEME Radar process + allowlisted research files'
 apiBase=$api
 fullJournalRequested=(-not $WithoutJournals)
 liveSnapshotNotAtomic=$true
 note='Live APIs and active NDJSON can change during capture. No gaps or missing future price observations are reconstructed.'
 included=@($inventory.ToArray())
 apiReports=@($endpoints.ToArray())
 warnings=@($warnings.ToArray())
}
$manifest | ConvertTo-Json -Depth 16 | Set-Content -LiteralPath (Join-Path $stage 'manifest.json') -Encoding UTF8
$notes=@'
MEME RADAR AUDIT EXPORT

manifest.json: inventory, SHA256 checksums, API failures and omitted sources
reports/: current read-only API JSON/CSV; some summary views are bounded
checkpoints/: allowlisted account, DIP, rug, OVE and scanner checkpoints
journals/: full retained receive-date NDJSON causal observation timeline

No .env, API credentials, private keys, node_modules or arbitrary files are copied.
Public token mints, public wallet addresses and timestamps ARE included for research.
If a credential-like field is detected the entire source is omitted, not silently
redacted. Inspect manifest warnings before sharing.
The ZIP is a read-only copy, not a live execution or profitability certificate.
'@
$notes | Set-Content -LiteralPath (Join-Path $stage 'README.txt') -Encoding UTF8
try {
 Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $destination -CompressionLevel Fastest -Force -ErrorAction Stop
} catch {
 throw "ZIP failed. Staged files remain at $stage. $($_.Exception.Message)"
}
Remove-Item -LiteralPath $stage -Recurse -Force
Write-Host "Audit ZIP: $destination"
Write-Host "Files: $($inventory.Count) | Warnings: $($warnings.Count)"
Write-Host 'Check manifest.json warnings inside the ZIP before uploading.'
