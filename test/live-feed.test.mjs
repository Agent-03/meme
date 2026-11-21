import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const repo=fileURLToPath(new URL('../',import.meta.url));
const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
test('real server provider->dedup->market->paper ledger->stop->journal pipeline', {timeout:25000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-stream-integration-'));
 const child=spawn(process.execPath,['--import',preload,server],{
  cwd,env:{...process.env,PORT:'0',PUMPDEV_API_KEY:'test-key',
   SOL_USD_PRICE:'100',JOURNAL_DIR:join(cwd,'.data/journal'),
   MAX_TRACKED_TOKENS:'8',PAPER_TRADING_ENABLED:'1',
   PAPER_ENTRY_MIN_USD:'6000',PAPER_ENTRY_MAX_USD:'8500',
   PAPER_FAST_VOLUME_ENABLED:'1'},
  stdio:['ignore','pipe','pipe']
 });
 let stdout='',stderr='',port=null;
 try{
  const url=await new Promise((resolve,reject)=>{
   let done=false;
   const finish=(error,value)=>{
    if(done)return;done=true;clearTimeout(timeout);
    error?reject(error):resolve(value);
   };
   const timeout=setTimeout(()=>finish(Error('Server did not start '+stderr)),12000);
   child.stdout.on('data',b=>{
    stdout+=String(b);
    const match=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(match){port=Number(match[1]);finish(null,'http://127.0.0.1:'+port)}
   });
   child.stderr.on('data',b=>{stderr+=String(b)});
   child.on('error',finish);
   child.on('exit',code=>finish(Error('Server exited '+code+': '+stderr)));
  });
  let state,token,completed=false;
  for(let i=0;i<70;i++){
   await new Promise(r=>setTimeout(r,170));
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(x=>x.mint===MINT);
   if(token?.paper?.status==='CLOSED'){completed=true;break}
  }
  assert.ok(completed,'Paper trade should enter, observe advance, and close on return to entry: '+JSON.stringify({
   last:token?.paper,quality:state?.tradeQuality,stderr:stderr.slice(0,1000)
  }));
  assert.equal(token.paper.route,'FAST_VOLUME');
  assert.equal(state.shadow.enabled,true);
  assert.equal(token.paper.execution.status,'MODEL_ONLY');
  assert.equal(token.paper.exits[0].execution.status,'MODEL_ONLY');
  assert.ok(Number.isFinite(token.paper.execution.modeledRealizedPnlUsd));
  assert.ok(token.paper.execution.stressRealizedPnlUsd<=
    token.paper.execution.modeledRealizedPnlUsd);
  assert.equal(state.paper.executionQuality.modeledClosed,1);
  assert.equal(state.firstAlert.enabled,true);
  assert.equal(state.runnerHold.enabled,true);
  assert.equal(state.strategyLab.rows.length,6);
  const allTradeResponse=await fetch(url+'/api/trades?strategy=all&limit=50');
  assert.equal(allTradeResponse.status,200);
  const history=await allTradeResponse.json();
  assert.equal(history.byStrategy.primary.closed,1);
  assert.equal(history.byStrategy.shadow.closed,1);
  assert.ok(history.byStrategy.firstAlert.total>=1);
  assert.ok(history.byStrategy.runnerHold.total>=1);
  assert.ok(history.rows.some(x=>x.mint===MINT&&x.strategy==='primary'&&
   x.status==='CLOSED'));
  const primaryHistory=await(await fetch(url+'/api/trades?strategy=primary&status=CLOSED')).json();
  assert.equal(primaryHistory.total,1);
  assert.equal(primaryHistory.rows[0].entryFdvUsd,token.paper.entryFdvUsd);
  assert.equal(primaryHistory.rows[0].exitDetails[0].observedFdvUsd,
   token.paper.exits[0].observedFdvUsd);
  assert.equal((await fetch(url+'/api/trades?strategy=invalid')).status,400);
  const csvResponse=await fetch(url+'/api/trades?strategy=primary&format=csv');
  assert.equal(csvResponse.status,200);
  assert.match(csvResponse.headers.get('content-type'),/text\/csv/);
  const csv=await csvResponse.text();
  assert.match(csv,/ENTRY/);
  assert.match(csv,/EXIT_1/);
  assert.equal(state.strategyLab.executionVerified,false);
  assert.equal(state.strategyLab.rows.find(x=>x.key==='primary').closed,1);
  assert.equal(state.strategyLab.rows.find(x=>x.key==='primary').modeledClosed,1);
  assert.ok(state.strategyLab.rows.every(x=>Number.isInteger(x.closed)));
  assert.equal(state.strategyLab.rows.find(x=>x.key==='runnerHold').matchedPair.sameEntryRequired,true);
  assert.ok(token.runnerHold,'Runner Hold should copy the newly observed First Alert entry');
  assert.equal(token.runnerHold.entrySequence,token.firstAlert.entrySequence);
  assert.equal(token.runnerHold.entryFdvUsd,token.firstAlert.entryFdvUsd);
  assert.deepEqual(token.runnerHold.entryExecution,token.firstAlert.execution.entry);
  assert.ok(token.firstAlert,'A first watchlist alert must create an independent first-alert strategy');
  assert.equal(token.firstAlert.execution.entry.status,'MODEL_ONLY');
  assert.equal(token.firstAlert.execution.entry.source,'SAME_TRADE_CANONICAL_POOL_RESERVES');
  assert.ok(['PENDING_ENTRY','OPEN','CLOSED'].includes(token.firstAlert.status));
  assert.ok(token.shadow,'A paper OPEN must create a parallel research shadow');
  assert.equal(token.shadow.openedAt,token.paper.openedAt);
  assert.equal(token.shadow.entryFdvUsd,token.paper.entryFdvUsd);
  assert.deepEqual(token.shadow.execution.entry,token.paper.execution.entry);
  // With a fast stream the next observed price can jump slightly below entry.
  // Either return-to-entry or hard below-entry exit is a correct protective stop.
  assert.ok(['RETURNED_TO_ENTRY','BELOW_ENTRY'].includes(token.paper.lastExitReason));
  assert.ok(token.paper.exits[0].observedFdvUsd<=token.paper.entryFdvUsd);
  assert.ok(state.tradeQuality.duplicatesSkipped>=1);
  // A stop may trigger before the provider finishes sending its subsequent
  // observations. Wait for the full mock feed before asserting lifetime totals.
  for(let i=0;i<25&&token.market.totals.count<15;i++){
   await new Promise(r=>setTimeout(r,90));
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(x=>x.mint===MINT);
  }
  // The retransmission did not inflate unique trade count or volume.
  assert.equal(token.market.totals.count,15);
  assert.equal(token.market.totals.buys,15);
  assert.ok(token.firstSignal);
  assert.equal(state.paper.closed,1);
  const ledger=JSON.parse(await readFile(join(cwd,'.data/paper-positions.json'),'utf8'));
  const saved=ledger.positions.find(p=>p.mint===MINT);
  assert.equal(saved.status,'CLOSED');
  const shadowLedger=JSON.parse(await readFile(join(cwd,'.data/shadow-positions.json'),'utf8'));
  const shadowSaved=shadowLedger.positions.find(p=>p.mint===MINT);
  assert.ok(shadowSaved);
  assert.equal(shadowSaved.entryFdvUsd,saved.entryFdvUsd);
  assert.equal(shadowSaved.status,'CLOSED');
  assert.equal(state.shadow.paired,1);
  const firstAlertLedger=JSON.parse(await readFile(join(cwd,'.data/first-alert-positions.json'),'utf8'));
  const firstAlertSaved=firstAlertLedger.positions.find(p=>p.mint===MINT);
  assert.ok(firstAlertSaved,'First Alert ledger persists independently');
  assert.equal(firstAlertSaved.alertFdvUsd,token.firstAlert.alertFdvUsd);
  assert.ok(firstAlertSaved.status==='OPEN'||firstAlertSaved.status==='CLOSED');
  assert.ok(state.firstAlert.total>=1);
  const runnerSaved=JSON.parse(await readFile(join(cwd,'.data/runner-hold-positions.json'),'utf8'));
  assert.equal(runnerSaved.positions.find(p=>p.mint===MINT).entryFdvUsd,firstAlertSaved.entryFdvUsd);
  assert.ok(state.runnerHold.total>=1);
  assert.ok(saved.bestObservedFdvUsd>=75);
  await new Promise(r=>setTimeout(r,350));
  const response=await fetch(url+'/api/replay?mint='+MINT);
  assert.equal(response.status,200);
  const replay=await response.json();
  assert.equal(replay.observations.trades,15);
  assert.equal(replay.paperSimulation.status,'CLOSED');
  assert.equal(replay.strategyValidation.strategies.primary.violations,0);
  assert.equal(replay.strategyValidation.strategies.firstAlert.violations,0);
  assert.equal(replay.strategyValidation.strategies.runnerHold.violations,0);
  assert.equal(replay.paperSimulation.execution.status,'MODEL_ONLY');
  assert.equal(replay.paperSimulation.execution.modeledExitCount,1);
  assert.equal(replay.paperSimulation.execution.modeledRealizedPnlUsd,
   token.paper.execution.modeledRealizedPnlUsd);
  assert.equal(replay.firstAlertSimulation.execution.entry.status,'MODEL_ONLY');
  assert.equal(replay.runnerHoldSimulation.available,true);
  assert.equal(replay.runnerHoldSimulation.entryObservedFdvUsd,replay.firstAlertSimulation.entryObservedFdvUsd);
  assert.equal(replay.paperSimulation.exits[0].reason,token.paper.lastExitReason);
 }finally{
  if(child.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve))}
  await rm(cwd,{recursive:true,force:true});
 }
});
