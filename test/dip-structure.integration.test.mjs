import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';

const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';

test('DR3 real-server integration: covered impulse, 29% dip, stabilization, flow reclaim, receipts, original accounts untouched',
 {timeout:29000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-dr3-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',FOCUS_MODE:'1',
   TEST_MOCK_DIP_PULLBACK:'1',DIP_DISCOVERY_ENABLED:'1',
   DIP_DISCOVERY_SLOTS:'1',DIP_STRUCTURE_ENABLED:'1',
   RUG_RISK_ENABLED:'1',RUG_RISK_RPC_URL:'',
   MAX_TRACKED_TOKENS:'8',JOURNAL_DIR:join(cwd,'.data/journal')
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
   const timer=setTimeout(()=>finish(Error('Server startup timeout '+stderr)),10000);
   child.stdout.on('data',b=>{
    output+=String(b);
    const match=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,'http://127.0.0.1:'+match[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>finish(Error('Server exited '+code+' '+stderr)));
  });
  let state,structure;
  for(let i=0;i<145;i++){
   await new Promise(resolve=>setTimeout(resolve,110));
   state=await(await fetch(url+'/api/state')).json();
   structure=state.dipStructure;
   if(structure?.counts?.reclaims>=1&&
    structure.recentEvents.some(x=>x.type==='dip_episode_closed'&&
     x.outcome==='RETURNED_TO_PRIOR_HIGH'))break;
  }
  assert.ok(structure,'DR3 not in state: '+stderr);
  assert.equal(structure.phase,'DR3_ADVANCED_PULLBACK_RECOGNITION');
  assert.equal(structure.researchOnly,true);
  assert.equal(structure.controlsTrading,false);
  assert.equal(structure.paperEntriesEnabled,false);
  assert.equal(structure.tradeSignalsEnabled,false);
  assert.equal(structure.futureDataUsed,false);
  assert.equal(structure.counts.impulses,1,
   'Missing causal impulse '+JSON.stringify(structure.counts));
  assert.equal(structure.counts.episodes,1);
  assert.equal(structure.counts.reclaims,1);
  assert.equal(structure.counts.collapses,0);
  for(const depth of ['10','15','20'])
   assert.equal(structure.counts.depthObservations[depth],1);
  assert.equal(structure.counts.depthObservations['30'],0);
  const token=structure.tokens.find(x=>x.mint===MINT);
  assert.ok(token);
  assert.equal(token.stage,'IMPULSE_OBSERVED');
  assert.equal(token.episodesCompleted,1);
  assert.equal(token.activeEpisode,null);
  assert.ok(token.coveredSampleCount>=19);
  assert.equal(state.dipDiscovery.counts.crossings['15000'],1);
  assert.equal(state.focus.firstAlert.strategyMode,'BASELINE');
  assert.equal(state.focus.selectiveV21.profile,'ORIGINAL_2_1_RESTORED');
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountV21.startingBalanceUsd,1000);
  const reclaim=structure.recentEvents.find(x=>x.type==='dip_reclaim_observed');
  assert.ok(reclaim);
  assert.equal(reclaim.flowEvidence.buyDominanceObserved,true);
  assert.equal(reclaim.paperEntry,false);
  assert.equal(reclaim.action,'OBSERVE_ONLY');
  assert.equal(reclaim.riskAsOf.entryApproved,false);
  assert.equal(reclaim.riskAsOf.exitVerified,false);
  assert.ok(reclaim.riskAsOf.asOf<=reclaim.at);

  const detail=await(await fetch(url+'/api/dip-structure')).json();
  assert.ok(detail.tokens.find(x=>x.mint===MINT));
  const individual=await(await fetch(url+'/api/dip-structure?mint='+MINT)).json();
  assert.equal(individual.researchOnly,true);
  assert.equal(individual.record.mint,MINT);
  assert.equal(individual.episodes[0].outcome,'RETURNED_TO_PRIOR_HIGH');
  assert.equal((await fetch(url+'/api/dip-structure?mint=INVALID')).status,400);
  assert.equal((await fetch(url+'/api/dip-structure?format=bad')).status,400);
  const response=await fetch(url+'/api/dip-structure?format=csv');
  assert.equal(response.status,200);
  assert.ok(response.headers.get('content-type').includes('text/csv'));
  const csv=await response.text();
  assert.ok(csv.includes('depth_threshold_pct'));
  assert.ok(csv.includes('dip_reclaim_observed'));
  assert.ok(csv.includes('OBSERVE_ONLY'));
  assert.ok(csv.includes(MINT));

  let saved;
  for(let i=0;i<25;i++){
   try{
    saved=JSON.parse(await readFile(join(cwd,'.data/dip-structure.json'),'utf8'));
    if(saved.counters?.totalReclaims>=1)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(saved.version,1);
  assert.equal(saved.counters.totalReclaims,1);
  assert.equal(saved.counters.totalEpisodes,1);
  assert.ok(saved.events.some(x=>x.type==='dip_reclaim_observed'));
  assert.ok(saved.records.find(x=>x.mint===MINT).episodes.length>=1);

  let journalFound=false;
  for(let i=0;i<25;i++){
   try{
    const day=new Date(reclaim.at).toISOString().slice(0,10);
    const lines=await readFile(join(cwd,'.data/journal',day+'.ndjson'),'utf8');
    journalFound=lines.includes('"type":"dip_impulse_observed"')&&
     lines.includes('"type":"dip_reclaim_observed"')&&
     lines.includes('"type":"dip_episode_closed"');
    if(journalFound)break;
   }catch{}
   await new Promise(resolve=>setTimeout(resolve,110));
  }
  assert.equal(journalFound,true,'Pattern transitions must be in append-only journal');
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
