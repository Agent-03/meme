import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const html=fileURLToPath(new URL('../public/focus.html',import.meta.url));
const script=fileURLToPath(new URL('../public/focus.js',import.meta.url));

test('focused UI retains launches, subscriptions, and DIP entries',async()=>{
 const markup=await readFile(html,'utf8');
 const js=await readFile(script,'utf8');
 for(const id of ['pipelineLaunches','pipelineSubscriptions','pipelineEntries',
  'pipelineLaunchCount','pipelineSubscriptionCount','pipelineEntryCount',
  'candidateRows','modelRows','feedStatus','journalStatus',
  'flowBuyCount','flowSellCount','flowBuySol','flowSellSol','flowBuyShare','flowBarBuy',
  'hygieneExcluded','hygieneRows','hygieneStatus','organicSignals','organicRows',
  'executionObserved','executionExplicit','executionCorroborated',
  'executionModelEligible','executionRealFills','executionMissingReasons',
  'organic30s','organic90s']){
  assert.ok(markup.includes('id="'+id+'"'),'missing '+id);
 }
 assert.ok(js.includes('function renderPipeline('));
 assert.ok(js.includes('new EventSource(\'/api/events\')'));
 assert.ok(js.includes('coin-avatar'),'Token artwork needs an image-backed avatar');
 assert.ok(js.includes('avatar-fallback'),'Unknown artwork needs a readable initials fallback');
 assert.ok(js.includes('updateTrace('),'Observed valuation paths should have sparklines');
 assert.ok(!js.includes('innerHTML='),'Live token names cannot be interpolated as HTML');
 assert.ok(!markup.includes('/app.js'),'legacy dashboard controller must not be loaded');
 assert.ok(!markup.includes('neoEquity'),'old profit dashboard must not be loaded');
});
test('focused server keeps live pipeline and DIP research without live orders',
 {timeout:22000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-focused-'));
 const proc=spawn(process.execPath,[server,'--demo'],{
  cwd,env:{...process.env,PORT:'0',LEGACY_NEW_ENTRIES_ENABLED:'0'},
  stdio:['ignore','pipe','pipe']
 });
 let stderr='',stdout='';
 proc.stderr.on('data',b=>stderr+=String(b));
 try{
  const base=await new Promise((resolve,reject)=>{
   let finished=false;
   const watchdog=setTimeout(()=>end(Error('Server timeout: '+stderr)),11000);
   function end(err,value){
    if(finished)return;finished=true;clearTimeout(watchdog);
    err?reject(err):resolve(value);
   }
   proc.stdout.on('data',bytes=>{
    stdout+=String(bytes);
    const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)end(null,'http://127.0.0.1:'+match[1]);
   });
   proc.once('exit',code=>end(Error('Server exit '+code+': '+stderr)));
   proc.once('error',error=>end(error));
  });
  const root=await fetch(base+'/');
  assert.equal(root.status,200);
  assert.match(root.headers.get('content-type')||'',/text\/html/);
  assert.match(await root.text(),/Live pipeline/);
  const state=await(await fetch(base+'/api/focus')).json();
  assert.equal(state.view,'DIP_RECLAIM_ONLY');
  assert.equal(state.realOrdersEnabled,false);
  assert.equal(state.legacyNewEntriesEnabled,false);
  assert.equal(state.pipeline.totalLaunches>=2,true);
  for(const k of ['launches','subscriptions','entries'])
   assert.ok(Array.isArray(state.pipeline[k]),'missing '+k);
  assert.ok(state.pipeline.launches.length>0);
  assert.ok(state.pipeline.launches.every(x=>x.mint&&x.name));
  assert.ok(state.pipeline.launches.every(x=>
   Object.hasOwn(x,'imageUrl')&&Array.isArray(x.pricePath)&&
   Object.hasOwn(x.fiveSecond,'buys')&&
   Object.hasOwn(x.fiveSecond,'sells')&&
   Object.hasOwn(x.thirtySecond,'capChangePct')),
   'Live coin stats must be sourced from observed market flow');
  assert.ok(state.pipeline.entries.every(x=>x.modelEvidence));
  assert.ok(state.candidates.every(x=>
   Object.hasOwn(x,'imageUrl')&&Array.isArray(x.pricePath)),
   'Research watch must expose bounded observed FDV history');
  assert.ok(Number.isSafeInteger(state.researchControls.minModeledCloses));
  assert.ok(state.subscriptionHygiene);
  assert.equal(state.subscriptionHygiene.enabled,false,
   'Synthetic demo must not be mistaken for real live unsubscribe evidence');
  assert.ok(Array.isArray(state.subscriptionHygiene.lastExcluded));
  assert.equal(state.organicVolumeExpansion.phase,'OVE_1_ORGANIC_VOLUME_EXPANSION');
  assert.equal(state.organicVolumeExpansion.realOrdersEnabled,false);
  assert.equal(state.organicVolumeExpansion.verifiedExecutableTrades,0);
  assert.ok(Array.isArray(state.organicVolumeExpansion.signals));
  assert.equal(state.executionEvidence.counters.realRouteQuotesVerified,0);
  assert.equal(state.executionEvidence.counters.realFillsVerified,0);
  assert.equal(state.executionEvidence.scope,'CURRENT_PROCESS_RECEIVED_TRADE_EVENTS');
  assert.equal(state.evidence.realProfitVerified,false);
  assert.equal((await fetch(base+'/focus.js')).status,200);
  assert.equal((await fetch(base+'/focus.css')).status,200);
 }finally{
  if(proc.exitCode===null){
   proc.kill('SIGTERM');
   await Promise.race([
    new Promise(resolve=>proc.once('exit',resolve)),
    new Promise(resolve=>setTimeout(resolve,2200))
   ]);
   if(proc.exitCode===null)proc.kill('SIGKILL');
  }
  await rm(cwd,{recursive:true,force:true});
 }
});
