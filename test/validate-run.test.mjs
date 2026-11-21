import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('../scripts/validate-run.mjs',import.meta.url));
const mint='So11111111111111111111111111111111111111112';
const names=['paper','shadow','first-alert','runner-hold','first-runner','early-cap'];
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'meme-update-f-'));
 await mkdir(join(dir,'journal'),{recursive:true});
 for(const name of names)await writeFile(join(dir,name+'-positions.json'),
  JSON.stringify({version:1,positions:[]}));
 return dir;
}
const run=dir=>spawnSync(process.execPath,[script,'--dir',dir,'--json'],
 {encoding:'utf8'});
const ev=(seq,action,extra={})=>({
 schema:1,runId:'validation-fixture',seq,at:100000+seq*100,
 mint,type:'first_alert_trade',strategy:'FIRST_ALERT_ANY_SELL',
 action,...extra
});
test('read-only full validation accepts causal journal evidence and never alters ledgers',{timeout:12000},async()=>{
 const dir=await fixture();
 try{
  const lines=[
   ev(1,'ALERT',{alertSequence:1,status:'PENDING_ENTRY'}),
   ev(2,'OPEN',{observedSequence:2,status:'OPEN',entryFdvUsd:6500}),
   ev(3,'EXIT_INTENT',{status:'OPEN'}),
   ev(4,'EXIT',{status:'CLOSED',exit:{triggerSequence:3,observedSequence:4}})
  ];
  await writeFile(join(dir,'journal','1970-01-01.ndjson'),
   lines.map(e=>JSON.stringify(e)).join('\n')+'\n');
  const result=run(dir);
  assert.equal(result.status,0,result.stderr+' '+result.stdout);
  const report=JSON.parse(result.stdout);
  assert.equal(report.verdict,'NO_OBSERVED_VIOLATION');
  assert.equal(report.journal.causalChecksPassed,2);
  assert.equal(report.journal.observedViolations,0);
  assert.equal(report.problems.length,0);
  assert.match(report.caveat,/No files changed/);
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('read-only validation rejects a same-tick exit and clearly identifies uncertainty',{timeout:12000},async()=>{
 const dir=await fixture();
 try{
  await writeFile(join(dir,'journal','1970-01-01.ndjson'),
   [ev(1,'OPEN',{entryFdvUsd:6500}),ev(2,'EXIT',{status:'CLOSED',
    exit:{triggerSequence:4,observedSequence:4}})]
    .map(e=>JSON.stringify(e)).join('\n')+'\n');
  const result=run(dir);
  assert.equal(result.status,1);
  const report=JSON.parse(result.stdout);
  assert.equal(report.verdict,'REQUIRES_REVIEW');
  assert.equal(report.journal.observedViolations,1);
  assert.equal(report.violations[0].key,'firstAlert');
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('missing files and zero journal observations are reported incomplete, not invented success',{timeout:12000},async()=>{
 const dir=await mkdtemp(join(tmpdir(),'meme-update-f-empty-'));
 try{
  const result=run(dir);
  assert.equal(result.status,0);
  const report=JSON.parse(result.stdout);
  assert.equal(report.verdict,'INCOMPLETE');
  assert.ok(report.warningCount>=6);
  assert.equal(report.journal.observedJournalEvents,0);
 }finally{await rm(dir,{recursive:true,force:true})}
});
