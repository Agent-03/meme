import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';

const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const models=['FLOW_RECLAIM','RETEST_BOUNCE','CONTINUATION_BREAK'];

test('DR5–DR8 real server: three independently modeled paper closes, stress research, locked holdout and unmodified baseline',
 {timeout:35000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-dr5-dr8-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',TEST_MOCK_DIP_FULL:'1',
   DIP_DISCOVERY_ENABLED:'1',DIP_DISCOVERY_SLOTS:'1',
   DIP_STRUCTURE_ENABLED:'1',DIP_ENTRY_RESEARCH_ENABLED:'1',
   DIP_PAPER_ENABLED:'1',DIP_FORWARD_ENABLED:'1',
   RUG_RISK_ENABLED:'1',RUG_RISK_RPC_URL:'',
   MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:join(cwd,'.data/journal')
  },stdio:['ignore','pipe','pipe']
 });
 let stderr='',url='';
 try{
  url=await new Promise((resolve,reject)=>{
   let finished=false,output='';
   const done=(error,value)=>{
    if(finished)return;finished=true;clearTimeout(timeout);
    error?reject(error):resolve(value);
   };
   const timeout=setTimeout(()=>done(
    Error('DR5–8 startup timeout '+stderr)),10000);
   child.stdout.on('data',b=>{
    output+=String(b);
    const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)done(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>done(Error('DR5–8 exited '+code+' '+stderr)));
  });
  let state;
  for(let i=0;i<195;i++){
   await new Promise(resolve=>setTimeout(resolve,110));
   state=await(await fetch(url+'/api/state')).json();
   if(state.dipPaper?.metrics?.modeledClosed>=3)break;
  }
  assert.ok(state.dipPaper,'Missing DR5 state '+stderr);
  const paper=state.dipPaper,research=state.dipResearch,
   forward=state.dipForward;
  assert.equal(paper.phase,'DR5_PAPER_EXECUTION_AND_EXITS');
  assert.equal(paper.realOrdersEnabled,false);
  assert.equal(paper.verifiedFills,0);
  assert.equal(paper.modeledFillsOnly,true);
  assert.equal(paper.metrics.modeledEntries,3,
   'Expected 3 later trade model scenarios: '+
   JSON.stringify({paper:paper.metrics,DR4:state.dipEntryResearch?.counts,
    stderr}).slice(0,4000));
  assert.equal(paper.metrics.modeledClosed,3);
  assert.equal(paper.metrics.unresolved,0);
  assert.equal(paper.metrics.open,0);
  for(const model of models){
   const account=paper.accounts[model];
   assert.equal(account.startingCashUsd,1000);
   assert.equal(account.closed,1);
   assert.equal(account.currentOpen,0);
   assert.ok(Number.isFinite(account.modeledClosedNetUsd));
   assert.ok(Number.isFinite(account.modeledClosedStressNetUsd));
   const position=paper.positions.find(x=>x.model===model);
   assert.ok(position&&position.status==='CLOSED');
   assert.ok(position.entryAt>position.confirmationAt);
   assert.ok(position.exits.length>=1);
   assert.ok(position.exits.every(x=>x.execution.status==='MODEL_ONLY'));
   assert.equal(position.riskAtEntry.entryApproved,false);
   assert.equal(position.entryExecution.status,'MODEL_ONLY');
   assert.ok(position.modeledNetUsd!==null);
  }
  assert.equal(state.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountV21.startingBalanceUsd,1000);

  assert.equal(research.phase,'DR7_STRATEGY_COMPARISON');
  assert.equal(research.realTradeEvidence,false);
  assert.equal(research.validatedProfitableEdge,false);
  for(const m of research.models)assert.equal(m.closed,1);
  assert.equal(forward.phase,'DR8_INDEPENDENT_FORWARD_VALIDATION');
  assert.equal(forward.realOrdersEnabled,false);
  assert.equal(forward.realTradingApproved,false);
  assert.equal(forward.quarantinedReason,null,
   'Forward receipt sequence must remain contiguous: '+
   JSON.stringify(forward).slice(0,2000));
  assert.equal(typeof forward.configHash,'string');
  assert.equal(forward.configHash.length,64);
  assert.ok(forward.lockedAt<=paper.positions[0].entryAt);
  for(const model of models){
   assert.equal(forward.models[model].acceptedClosed,1);
   assert.equal(forward.models[model].status,'COLLECTING_FORWARD_DATA');
   assert.equal(forward.models[model].approvedToTradeRealMoney,false);
  }
  for(const endpoint of ['/api/dip-paper','/api/dip-research-analysis',
   '/api/dip-forward-validation']){
   const json=await(await fetch(url+endpoint)).json();
   assert.ok(json.phase||json.dataLabel);
   const csvRes=await fetch(url+endpoint+'?format=csv');
   assert.equal(csvRes.status,200);
   assert.ok(csvRes.headers.get('content-type').includes('text/csv'));
   const csv=await csvRes.text();
   assert.ok(csv.includes('FLOW_RECLAIM'));
   assert.equal((await fetch(url+endpoint+'?format=bad')).status,400);
  }
  const script=await fetch(url+'/dip-strategy-lab.js');
  const css=await fetch(url+'/dip-strategy-lab.css');
  assert.equal(script.status,200);assert.equal(css.status,200);
  let savedPaper,savedForward;
  for(let i=0;i<35;i++){
   try{
    savedPaper=JSON.parse(await readFile(
     join(cwd,'.data/dip-paper-models.json'),'utf8'));
    savedForward=JSON.parse(await readFile(
     join(cwd,'.data/dip-forward-validation.json'),'utf8'));
    if(savedPaper.counters?.closed>=3&&
     savedForward.records?.FLOW_RECLAIM?.closed?.length===1)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(savedPaper.version,1);
  assert.equal(savedPaper.counters.closed,3);
  assert.equal(savedPaper.positions.length,3);
  assert.equal(savedForward.version,1);
  assert.equal(savedForward.quarantinedReason,null);
  assert.equal(savedForward.records.FLOW_RECLAIM.closed.length,1);
  let journal=false;
  for(let i=0;i<20;i++){
   try{
    const contents=await readFile(join(cwd,'.data/journal',
     new Date().toISOString().slice(0,10)+'.ndjson'),'utf8');
    journal=contents.includes('"type":"dip_paper_entry_modeled"')&&
     contents.includes('"type":"dip_paper_position_closed_modeled"');
    if(journal)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,125));
  }
  assert.equal(journal,true,'DR5 model-only receipts must be durable in journal');
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([
    new Promise(resolve=>child.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,2200))
   ]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
