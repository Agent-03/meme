import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const mock=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const wait=t=>new Promise(resolve=>setTimeout(resolve,t));
test('confirmed runner signal triggers earlier independent paper entry without an Entries pin or backfill',
 {timeout:25000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-first-runner-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(mock).href,server],{
  cwd,env:{...process.env,LEGACY_NEW_ENTRIES_ENABLED:'1',FOCUS_MODE:'0',PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',JOURNAL_DIR:join(cwd,'.data/journal'),
   MAX_TRACKED_TOKENS:'8',PAPER_TRADING_ENABLED:'0',
   FIRST_RUNNER_ENABLED:'1',FIRST_ALERT_PAPER_ENABLED:'1',
   ENTRY_WATCH_MIN_USD:'9000',ENTRY_WATCH_MAX_USD:'10000',
   EARLY_ENTRY_MIN_USD:'9000'},
  stdio:['ignore','pipe','pipe']
 });
 let stderr='';
 try{
  const url=await new Promise((resolve,reject)=>{
   let stdout='',done=false;
   const timeout=setTimeout(()=>finish(Error('startup timeout: '+stderr)),10000);
   function finish(error,value){
    if(done)return;done=true;clearTimeout(timeout);
    error?reject(error):resolve(value);
   }
   child.stdout.on('data',b=>{
    stdout+=String(b);const m=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(m)finish(null,'http://127.0.0.1:'+m[1]);
   });
   child.stderr.on('data',b=>stderr+=String(b));
   child.on('exit',code=>finish(Error('unexpected exit '+code+': '+stderr)));
  });
  let state,token;
  for(let i=0;i<100;i++){
   await wait(100);
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(t=>t.mint===MINT);
   if(token?.firstRunner?.status==='OPEN')break;
  }
  assert.equal(token?.firstRunner?.status,'OPEN',
   'Expected actual confirmed early-runner state to create independent entry: '+stderr);
  assert.equal(token.firstRunner.strategy,'FIRST_RUNNER_SIGNAL');
  assert.equal(token.firstRunner.setupType,'POTENTIAL_RUNNER');
  assert.equal(token.firstAlert,null,'No watchlist alert or first-alert paper position should be fabricated');
  assert.equal(token.entryPinnedAt,null,'First Runner must not silently pin Entries');
  assert.ok(token.firstRunner.entrySequence>1);
  assert.ok(token.firstRunner.entryFdvUsd<9000);
  assert.equal(state.firstRunner.enabled,true);
  assert.equal(state.firstRunner.total,1);
  // Await mocked provider's final observation to validate journal and replay.
  for(let i=0;i<35&&token.market.totals.count<15;i++){
   await wait(100);
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(t=>t.mint===MINT);
  }
  assert.equal(token.market.totals.count,15);
  // Ensure asynchronous ledger writes and journal snapshots have caught up
  // with all 15 mocked trades before comparing final positions and replay.
  await wait(450);
  state=await(await fetch(url+'/api/state')).json();
  token=state.tokens.find(t=>t.mint===MINT);
  const ledger=JSON.parse(await readFile(join(cwd,'.data/first-runner-positions.json'),'utf8'));
  assert.equal(ledger.positions.length,1);
  const p=ledger.positions[0];
  assert.equal(p.entrySequence,token.firstRunner.entrySequence);
  assert.equal(p.entryFdvUsd,token.firstRunner.entryFdvUsd);
  assert.ok(p.alertSequence<p.entrySequence);
  assert.ok(['OPEN','CLOSED'].includes(p.status),
   'Price may cross below entry and trigger the independent protective exit');
  const response=await fetch(url+'/api/replay?mint='+MINT);
  assert.equal(response.status,200);
  const replay=await response.json();
  assert.equal(replay.firstRunnerSimulation.available,true);
  assert.equal(replay.firstRunnerSimulation.status,p.status);
  assert.equal(replay.firstRunnerSimulation.entryObservedFdvUsd,p.entryFdvUsd);
  assert.equal(replay.firstRunnerSimulation.execution.entry.status,'MODEL_ONLY');
  assert.equal(replay.firstAlertSimulation.available,false);
  assert.ok(replay.firstRunnerSimulation.signalAt<=p.openedAt);
  // A price drop may cause a legitimate exit, but trigger and fill must be
  // two distinct observed trade sequences with no fabricated same-tick sale.
  for(const exit of p.exits){
   assert.ok(exit.triggerSequence<exit.observedSequence);
   assert.ok(exit.triggerAt<=exit.at);
  }
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));
  }
  await rm(cwd,{recursive:true,force:true});
 }
});

test('first-runner-only open state restores without inventing Entries pin or retroactive First Alert', {timeout:16000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-first-runner-restart-'));
 const paused=fileURLToPath(new URL('./mock-paused-provider.mjs',import.meta.url));
 await mkdir(join(cwd,'.data'),{recursive:true});
 const historical={
  mint:MINT,strategy:'FIRST_RUNNER_SIGNAL',status:'OPEN',alertAt:100000,
  alertSequence:4,runnerSignalAt:100000,alertFdvUsd:6500,
  openedAt:100150,entrySequence:5,entryFdvUsd:6600,stakeUsd:100,
  units:.015,remainingFraction:1,realizedProxyPnlUsd:0,exits:[],
  pendingExit:{reason:'FIRST_OBSERVED_SELL',triggerAt:100300,
   triggerSequence:7,triggerFdvUsd:6800},
  ruleSnapshot:{enabled:true,stakeUsd:100,quoteMaxAgeMs:90000,
   maxEntryWaitMs:10000,exitSlippageBps:100,feeBpsPerSide:30}
 };
 await writeFile(join(cwd,'.data/first-runner-positions.json'),
  JSON.stringify({version:1,positions:[historical]}));
 const child=spawn(process.execPath,['--import',pathToFileURL(paused).href,server],{
  cwd,env:{...process.env,FOCUS_MODE:'0',PORT:'0',PUMPDEV_API_KEY:'fixture-key',
   SOL_USD_PRICE:'100',JOURNAL_DIR:join(cwd,'.data/journal'),
   FIRST_RUNNER_ENABLED:'1'},
  stdio:['ignore','pipe','pipe']
 });
 try{
  let output='',err='';
  const url=await new Promise((resolve,reject)=>{
   let done=false;const timer=setTimeout(()=>finish(Error('timeout '+err)),9000);
   function finish(e,value){if(done)return;done=true;clearTimeout(timer);
    e?reject(e):resolve(value)}
   child.stdout.on('data',b=>{
    output+=String(b);const m=output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(m)finish(null,'http://127.0.0.1:'+m[1])
   });
   child.stderr.on('data',b=>err+=String(b));
   child.once('exit',c=>finish(Error('exit '+c+' '+err)));
  });
  let state,token;
  for(let i=0;i<30;i++){
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(t=>t.mint===MINT);
   if(token?.firstRunner?.status==='OPEN')break;
   await wait(100);
  }
  assert.ok(token);
  assert.equal(token.firstRunner.status,'OPEN');
  assert.equal(token.firstRunner.pendingExit.triggerSequence,7);
  assert.equal(token.firstRunner.monitoring.status,'INTERRUPTED');
  assert.equal(token.entryPinnedAt,null);
  assert.equal(token.firstAlert,null);
  assert.equal(state.pipeline.entries,0);
  assert.ok(state.firstRunner.open===1);
  const persisted=JSON.parse(await readFile(
   join(cwd,'.data/first-runner-positions.json'),'utf8'));
  assert.equal(persisted.positions[0].status,'OPEN');
  assert.equal(persisted.positions[0].pendingExit.coverageGapAfterTrigger,true);
  assert.equal(persisted.positions[0].exits.length,0);
 }finally{
  if(child.exitCode===null){
   child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve))
  }
  await rm(cwd,{force:true,recursive:true});
 }
});
