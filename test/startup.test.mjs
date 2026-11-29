import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('demo server starts and its three-list UI retains cumulative trade counts',async()=>{
 const cwd=fileURLToPath(new URL('../',import.meta.url));
 const child=spawn(process.execPath,['server.mjs','--demo'],{
  cwd,env:{...process.env,FOCUS_MODE:'0',PORT:'0',PUMPDEV_API_KEY:'',
   LEGACY_NEW_ENTRIES_ENABLED:'0'},
  stdio:['ignore','pipe','pipe']
 });
 try {
  const output=await new Promise((resolve,reject)=>{
   let finished=false,stdout='',stderr='';
   const finish=(err,result)=>{
    if(finished)return;finished=true;clearTimeout(timer);
    if(err)reject(err);else resolve(result);
   };
   const timer=setTimeout(()=>finish(new Error('Startup timed out: '+stderr)),10000);
   child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
   child.stdout.on('data',part=>{
    stdout+=part;
    const match=stdout.match(/MEME Radar research engine http:\/\/127\.0\.0\.1:(\d+)/);
    if(match)finish(null,Number(match[1]));
   });
   child.stderr.on('data',part=>{stderr+=part});
   child.on('error',e=>finish(e));
   child.on('exit',(code,signal)=>finish(new Error('Server quit during startup '+code+'/'+signal+': '+stderr)));
  });
  assert.ok(output>0,'Ephemeral bound port must be valid');
  const root='http://127.0.0.1:'+output;
  const page=await (await fetch(root+'/',{signal:AbortSignal.timeout(3000)})).text();
  // Live pipeline remains available, but now shows DIP research only.
  for(const id of ['pipelineLaunches','pipelineSubscriptions','pipelineEntries',
   'candidateRows','modelRows','feedStatus','journalStatus']){
   assert.ok(page.includes('id="'+id+'"'),'Missing focused UI element '+id);
  }
  assert.ok(!page.includes('/app.js'),
   'Retired dashboard JavaScript must not be loaded');
  const focused=await (await fetch(root+'/api/focus',
   {signal:AbortSignal.timeout(3000)})).json();
  assert.equal(focused.view,'DIP_RECLAIM_ONLY');
  assert.equal(focused.legacyNewEntriesEnabled,false);
  assert.equal(focused.realOrdersEnabled,false);
  assert.ok(Array.isArray(focused.pipeline.launches));
  assert.ok(Array.isArray(focused.pipeline.subscriptions));
  assert.ok(Array.isArray(focused.pipeline.entries));
  assert.ok(focused.pipeline.totalLaunches>=3);
  const before=await (await fetch(root+'/api/state',{signal:AbortSignal.timeout(3000)})).json();
  assert.ok(before.tokens.length>=3,'Demo launches not populated');
  assert.equal(typeof before.capacity.slots,'number');
  assert.equal(typeof before.capacity.discoveryReserveConfigured,'number');
  assert.equal(typeof before.rules.earlyMinUsd,'number');
  assert.equal(typeof before.rules.breakoutMaxUsd,'number');
  assert.equal(before.paper.enabled,true);
  assert.equal(before.paper.stakeUsd,100);
  assert.deepEqual(before.paper.targetRange,[10000,15000]);
  assert.equal(before.paper.maxConcurrentPositions,20);
  assert.equal(before.intelligenceRules.fastEntryMinUsd,6000);
  assert.equal(before.intelligenceRules.fastEntryMaxUsd,10000);
  assert.equal(before.intelligenceRules.targetMinUsd,10000);
  assert.equal(before.intelligenceRules.targetMaxUsd,11000);
  assert.equal(typeof before.tokens[0].coverage.confirmationTimeouts,'number');
  assert.ok(Object.hasOwn(before.tokens[0],'firstSignal'));
  assert.ok(Object.hasOwn(before.tokens[0],'paper'));
  assert.ok(before.paper.caveat.includes('simulated'));
  assert.ok(before.capacity.unmonitoredOpenPaper>=0);
  assert.ok(Object.hasOwn(before.tokens[0],'subscriptionStatus'));
  const mint=before.tokens[0].mint;
  const a=before.tokens[0].market.totals;
  assert.equal(typeof a.buys,'number');assert.equal(typeof a.sells,'number');
  await new Promise(r=>setTimeout(r,1400));
  const after=await (await fetch(root+'/api/state',{signal:AbortSignal.timeout(3000)})).json();
  const item=after.tokens.find(t=>t.mint===mint);
  assert.ok(item,'Initial demo mint must remain present');
  assert.ok(item.market.totals.buys>=a.buys,'Lifetime buys cannot decrease');
  assert.ok(item.market.totals.sells>=a.sells,'Lifetime sells cannot decrease');
  assert.ok(item.market.totals.count>a.count,'New demo trades must increase cumulative count');
  assert.ok(item.intelligence);
  assert.equal(typeof item.intelligence.state,'string');
  assert.equal(typeof item.intelligence.metrics.buySol3s==='number'||
   item.intelligence.metrics.buySol3s===null,true);
  assert.ok(item.market.windows['5s'],'Independent rolling count is available');
 }finally{
  child.kill('SIGTERM');
 }
});
