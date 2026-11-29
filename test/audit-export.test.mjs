import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root=new URL('../',import.meta.url);

test('one-command audit exporter is present and excludes secret-bearing source trees',async()=>{
 const script=await readFile(new URL('scripts/export-audit.ps1',root),'utf8');
 const packageJson=JSON.parse(await readFile(new URL('package.json',root),'utf8'));
 const ignore=await readFile(new URL('.gitignore',root),'utf8');

 assert.match(packageJson.scripts['legacy:audit:export'],/scripts\/export-audit\.ps1/);
 assert.match(ignore,/^audit-exports\/$/m);
 assert.match(script,/\$secretPattern=/);
 assert.match(script,/Test-SafeTextFile/);
 assert.match(script,/\$allowlisted=@\(/);
 assert.match(script,/organic-volume-expansion\.json/);
 assert.match(script,/Get-ChildItem -LiteralPath \$JournalDirectory -File -Filter '\*\.ndjson'/);
 assert.match(script,/Get-FileHash -LiteralPath \$target -Algorithm SHA256/);
 assert.match(script,/Compress-Archive/);
 assert.doesNotMatch(script,/Get-ChildItem -LiteralPath \$data -Recurse/);
 assert.doesNotMatch(script,/'\.env(?:\.server)?'/);
});

test('audit collection includes causal journals, DIP and OVE research, all trade reports',async()=>{
 const script=await readFile(new URL('scripts/export-audit.ps1',root),'utf8');
 for(const route of [
  '/api/focus','/api/health','/api/state','/api/execution-evidence',
  '/api/market-observations',
  '/api/rug-risk','/api/dip-discovery','/api/dip-structure',
  '/api/dip-entry-research','/api/dip-paper','/api/dip-research-analysis',
  '/api/dip-forward-validation','/api/profitability-survival',
  '/api/market-sentiment/study','/api/first-alert-study',
  '/api/trades?format=csv'
 ]) assert.ok(script.includes(route),'missing route '+route);
 assert.match(script,/fullJournalRequested/);
 assert.match(script,/liveSnapshotNotAtomic/);
 assert.match(script,/warnings/);
 assert.match(script,/source='local running MEME Radar process/);
});
