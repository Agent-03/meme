import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const mock=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));

test('R10A local API reports corroborated source receipts without falsely declaring provider true',
 {timeout:26000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-r10a-audit-'));
 const journal=join(cwd,'journal');
 const env={...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
  SOL_USD_PRICE:'100',MAX_TRACKED_TOKENS:'8',
  LEGACY_NEW_ENTRIES_ENABLED:'0',
  TEST_MOCK_SOL_CORROBORATED:'1',
  JOURNAL_DIR:journal};
 delete env.TEST_MOCK_QUOTE_CONTEXT_FALSE;
 const proc=spawn(process.execPath,['--import',pathToFileURL(mock).href,server],
  {cwd,env,stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';
 proc.stderr.on('data',b=>stderr+=String(b));
 try{
  const base=await new Promise((resolve,reject)=>{
   let done=false;
   const timeout=setTimeout(()=>end(Error('Startup timeout: '+stderr)),10000);
   function end(err,value){
    if(done)return;done=true;clearTimeout(timeout);
    err?reject(err):resolve(value);
   }
   proc.stdout.on('data',b=>{
    stdout+=String(b);
    const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)end(null,'http://127.0.0.1:'+match[1]);
   });
   proc.once('error',e=>end(e));
   proc.once('exit',code=>end(Error('Server exited '+code+': '+stderr)));
  });
  let report;
  for(let tries=0;tries<85;tries++){
   report=await(await fetch(base+'/api/execution-evidence')).json();
   if(report.counters.sourceCorroborated>=4)break;
   await new Promise(resolve=>setTimeout(resolve,125));
  }
  assert.ok(report.counters.sourceCorroborated>=4,
   'Source field corroboration did not appear: '+JSON.stringify(report.counters));
  assert.equal(report.counters.explicitContext,0);
  assert.ok(report.counters.modelReserveEligible>=4);
  assert.equal(report.counters.realRouteQuotesVerified,0);
  assert.equal(report.counters.realFillsVerified,0);
  assert.ok(report.recent.every(x=>x.executableRouteVerified===false));
  const focus=await(await fetch(base+'/api/focus')).json();
  assert.equal(focus.executionEvidence.scope,'CURRENT_PROCESS_RECEIVED_TRADE_EVENTS');
  assert.equal(focus.executionEvidence.counters.sourceCorroborated,
   report.counters.sourceCorroborated);
  assert.equal(focus.realOrdersEnabled,false);
  // Wait for the journal's bounded asynchronous flush.
  await new Promise(resolve=>setTimeout(resolve,400));
  const logs=await readdir(journal);
  const text=await readFile(join(journal,logs.find(x=>x.endsWith('.ndjson'))),'utf8');
  const records=text.trim().split('\n').map(line=>JSON.parse(line))
   .filter(x=>x.type==='trade');
  assert.ok(records.length>=4,'Raw journal trade receipts were not persisted');
  const record=records.find(x=>x.quoteContextStatus==='CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS');
  assert.ok(record,'Missing new provenance journal receipt');
  assert.equal(record.quoteContextResolved,null);
  assert.equal(record.marketContext.quoteContextResolved,null);
  assert.equal(record.reserveModelEligible,true);
  assert.equal(record.executableRouteVerified,false);
 }finally{
  if(proc.exitCode===null){
   proc.kill('SIGTERM');
   await Promise.race([new Promise(resolve=>proc.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,2200))]);
   if(proc.exitCode===null)proc.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
