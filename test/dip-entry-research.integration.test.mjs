import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('DR4 end-to-end: DR3 causal reclaim, three delayed models, risk unknowns, journal, API, preserved paper ledgers',
 {timeout:30000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-dr4-'));
 const child=spawn(process.execPath,['--import',preload,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   TEST_MOCK_DIP_ENTRY_RESEARCH:'1',
   DIP_DISCOVERY_ENABLED:'1',DIP_DISCOVERY_SLOTS:'1',
   DIP_STRUCTURE_ENABLED:'1',DIP_ENTRY_RESEARCH_ENABLED:'1',
   RUG_RISK_ENABLED:'1',RUG_RISK_RPC_URL:'',
   MAX_TRACKED_TOKENS:'8',
   JOURNAL_DIR:join(cwd,'.data/journal')
  },stdio:['ignore','pipe','pipe']
 });
 let stderr='',url='';
 try{
  url=await new Promise((resolve,reject)=>{
   let done=false,output='';
   const finish=(error,value)=>{
    if(done)return;done=true;clearTimeout(timer);
    error?reject(error):resolve(value);
   };
   const timer=setTimeout(()=>finish(Error('DR4 server startup timeout '+stderr)),10000);
   child.stdout.on('data',b=>{
    output+=String(b);
    const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>finish(Error('DR4 server exited '+code+' '+stderr)));
  });
  let state,report;
  for(let i=0;i<150;i++){
   await new Promise(resolve=>setTimeout(resolve,110));
   state=await(await fetch(url+'/api/state')).json();
   report=state.dipEntryResearch;
   if(report?.counts?.modelsObserved?.RETEST_BOUNCE>=1&&
    report?.counts?.modelsObserved?.CONTINUATION_BREAK>=1&&
    report.groups.some(x=>x.status==='COMPLETED'))break;
  }
  assert.ok(report,'DR4 report absent '+stderr);
  assert.equal(report.phase,'DR4_ENTRY_CONFIRMATION_RESEARCH');
  assert.equal(report.researchOnly,true);
  assert.equal(report.controlsTrading,false);
  assert.equal(report.realOrdersEnabled,false);
  assert.equal(report.paperEntriesEnabled,false);
  assert.equal(report.tradeSignalsEnabled,false);
  assert.equal(report.entryApproved,false);
  assert.equal(report.executionVerified,false);
  assert.equal(report.counts.proposed,1,
   'Expected one DR3 reclaim candidate: '+
   JSON.stringify({counts:report.counts,structure:state?.dipStructure?.counts,
    stderr}).slice(0,2600));
  assert.equal(report.counts.withinStructureRange,1);
  for(const model of ['FLOW_RECLAIM','RETEST_BOUNCE','CONTINUATION_BREAK'])
   assert.equal(report.counts.modelsObserved[model],1);
  const group=report.groups.find(x=>x.mint===MINT);
  assert.ok(group);
  assert.equal(group.status,'COMPLETED');
  assert.equal(group.structuralScreen,'WITHIN_EXPERIMENT');
  assert.ok(group.depthPct>=20&&group.depthPct<30);
  assert.ok(group.models.RETEST_BOUNCE.observedAt>group.models.RETEST_BOUNCE.touchAt);
  assert.ok(group.models.CONTINUATION_BREAK.observedAt>group.at);
  assert.equal(group.riskAtReclaim.entryApproved,false);
  assert.equal(group.riskAtReclaim.executableExitVerified,false);
  assert.ok(['INCOMPLETE_RISK_CONTEXT','CRITICAL_FLAGS_OBSERVED','OBSERVED_CAUTION',
   'UNVERIFIED'].includes(group.riskAtReclaim.classification));
  assert.equal(state.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountV21.startingBalanceUsd,1000);
  assert.equal(state.dipStructure.counts.reclaims,1);

  const api=await(await fetch(url+'/api/dip-entry-research')).json();
  assert.equal(api.entryApproved,false);
  assert.equal(api.counts.modelsObserved.CONTINUATION_BREAK,1);
  const details=await(await fetch(url+'/api/dip-entry-research?mint='+MINT)).json();
  assert.equal(details.entryApproved,false);
  assert.equal(details.groups[0].models.RETEST_BOUNCE.status,'OBSERVED');
  assert.equal((await fetch(url+'/api/dip-entry-research?mint=BAD')).status,400);
  assert.equal((await fetch(url+'/api/dip-entry-research?format=html')).status,400);
  const csvResponse=await fetch(url+'/api/dip-entry-research?format=csv');
  assert.equal(csvResponse.status,200);
  assert.ok(csvResponse.headers.get('content-type').includes('text/csv'));
  const csv=await csvResponse.text();
  assert.ok(csv.includes('continuation'));
  assert.ok(csv.includes('FLOW_RECLAIM'));
  assert.ok(csv.includes('CONTINUATION_BREAK'));
  assert.ok(csv.includes('RETEST_BOUNCE'));
  assert.ok(csv.includes(MINT));

  let saved;
  for(let i=0;i<25;i++){
   try{
    saved=JSON.parse(await readFile(join(cwd,'.data/dip-entry-research.json'),'utf8'));
    if(saved.observedModels?.CONTINUATION_BREAK===1)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(saved.version,1);
  assert.equal(saved.observedModels.FLOW_RECLAIM,1);
  assert.equal(saved.observedModels.RETEST_BOUNCE,1);
  assert.equal(saved.observedModels.CONTINUATION_BREAK,1);
  assert.equal(saved.groups[0].riskAtReclaim.entryApproved,false);
  let journalFound=false;
  for(let i=0;i<25;i++){
   try{
    const date=new Date(group.at).toISOString().slice(0,10);
    const contents=await readFile(join(cwd,'.data/journal',date+'.ndjson'),'utf8');
    journalFound=contents.includes('"type":"dip_entry_research_proposed"')&&
     contents.includes('"type":"dip_entry_model_observed"')&&
     contents.includes('"model":"CONTINUATION_BREAK"');
    if(journalFound)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(journalFound,true,'Independent DR4 receipts missing from journal');
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');
   await Promise.race([
    new Promise(resolve=>child.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,2000))
   ]);
   if(child.exitCode===null)child.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
