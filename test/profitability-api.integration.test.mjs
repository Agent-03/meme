import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';

const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));

test('R9 read-only API and dashboard state never claim live profit or enable orders',
 {timeout:22000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-profit-survival-'));
 const child=spawn(process.execPath,
  ['--import',pathToFileURL(preload).href,server],{
   cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
    SOL_USD_PRICE:'100',FOCUS_MODE:'1',DIP_PAPER_ENABLED:'1',
    JOURNAL_DIR:join(cwd,'.data/journal')},
   stdio:['ignore','pipe','pipe']
  });
 let stderr='';
 child.stderr.on('data',b=>stderr+=String(b));
 try{
  const url=await new Promise((resolve,reject)=>{
   let done=false,stdout='';
   const timeout=setTimeout(()=>finish(Error('R9 startup timeout '+stderr)),10000);
   function finish(error,value){
    if(done)return;done=true;clearTimeout(timeout);
    error?reject(error):resolve(value);
   }
   child.stdout.on('data',b=>{
    stdout+=String(b);
    const m=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(m)finish(null,'http://127.0.0.1:'+m[1]);
   });
   child.once('error',e=>finish(e));
   child.once('exit',code=>finish(Error('R9 child exited '+code+' '+stderr)));
  });
  const response=await fetch(url+'/api/profitability-survival');
  assert.equal(response.status,200);
  const audit=await response.json();
  assert.equal(audit.phase,'R9_PROFITABILITY_SURVIVAL_GATE');
  assert.equal(audit.realTradingApproved,false);
  assert.equal(audit.profitableEdgeEstablished,false);
  assert.equal(audit.models.length,3);
  assert.ok(audit.models.every(x=>x.verifiedExecutableRoundTrips===0));
  assert.ok(audit.models.every(x=>!x.approvedForLiveTrading));
  assert.equal(audit.models.every(x=>x.survivalGates.verifiedExecutableRoundTrips===false),true);
  const csv=await fetch(url+'/api/profitability-survival?format=csv');
  assert.equal(csv.status,200);
  assert.ok((await csv.text()).includes('pessimistic_writeoff_scenario_usd'));
  assert.equal((await fetch(url+'/api/profitability-survival?format=html')).status,400);
  const state=await(await fetch(url+'/api/state')).json();
  assert.equal(state.profitabilitySurvival.realTradingApproved,false);
  assert.equal(state.profitabilitySurvival.models.length,3);
  const page=await(await fetch(url+'/')).text();
  assert.ok(page.includes('id="modelRows"'),
   'Focused dashboard must display DIP model research');
  assert.ok(page.includes('id="pipelineLaunches"'),
   'Focused dashboard must preserve the live launch pipeline');
  assert.ok(page.includes('/api/profitability-survival?format=csv'),
   'Survival audit export must still be available');
  const focused=await(await fetch(url+'/api/focus')).json();
  assert.equal(focused.view,'DIP_RECLAIM_ONLY');
  assert.equal(focused.evidence.realProfitVerified,false);
  assert.equal(focused.realOrdersEnabled,false);
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([
    new Promise(resolve=>child.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,2300))
   ]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
