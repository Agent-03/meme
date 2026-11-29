import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const script=await readFile(new URL('../scripts/export-mi-audit.ps1',import.meta.url),'utf8');
const pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const server=await readFile(new URL('../mi/server.mjs',import.meta.url),'utf8');

test('new npm start imports no strategy server and ZIP exporter points at MI1',()=>{
 assert.equal(pkg.scripts.start,'node mi/server.mjs');
 assert.match(pkg.scripts['audit:export'],/export-mi-audit\.ps1/);
 assert.match(pkg.scripts['legacy:audit:export'],/export-audit\.ps1/);
 assert.doesNotMatch(server,/import .*first-alert|import .*dip-paper/);
 assert.match(server,/collector\.start\(\)/);
 assert.match(server,/127\.0\.0\.1/);
});
test('Helius audit ZIP captures status and all retained NDJSON, no arbitrary secrets',()=>{
 assert.match(script,/api\/mi\/status/);
 assert.match(script,/Filter '\*\.ndjson'/);
 assert.match(script,/\$files=@\(Get-ChildItem[\s\S]*?Sort-Object Name\)/,
  'Journal enumerations must remain arrays for PowerShell StrictMode with one file');
 assert.match(script,/Copy-Item -LiteralPath \$Path/);
 assert.match(script,/Get-FileHash -LiteralPath/);
 assert.match(script,/Compress-Archive -Path/);
 assert.match(script,/providerCoverageComplete=\$false/);
 assert.match(script,/consistentSnapshot=\$false/);
 assert.doesNotMatch(script,/Copy-Item.*\.env/);
 assert.doesNotMatch(script,/PUMPDEV_API_KEY|HELIUS_API_KEY=/);
});
