import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repo=fileURLToPath(new URL('../',import.meta.url));
const preload=fileURLToPath(new URL('./mock-provider.mjs',import.meta.url));
const server=fileURLToPath(new URL('../server.mjs',import.meta.url));
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
test('focused live server: First Alert / Selective / Runner Hold, no retired Early Cap', {timeout:25000},async()=>{
 const cwd=await mkdtemp(join(tmpdir(),'meme-focused-integration-'));
 const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,server],{
  cwd,env:{...process.env,LEGACY_NEW_ENTRIES_ENABLED:'1',PORT:'0',PUMPDEV_API_KEY:'test-key',
   SOL_USD_PRICE:'100',JOURNAL_DIR:join(cwd,'.data/journal'),
   TEST_MOCK_FOCUSED:'1',FOCUS_MODE:'1',FOCUS_ENTRY_MIN_USD:'4000',
   FOCUS_ENTRY_MAX_USD:'5500',MAX_TRACKED_TOKENS:'8',
   // Legacy values deliberately conflict: focused band must supersede them.
   EARLY_ENTRY_MIN_USD:'6000',ENTRY_WATCH_MIN_USD:'9000',
   ENTRY_WATCH_MAX_USD:'10000',EARLY_CAP_ENTRY_MIN_USD:'3000',
   EARLY_CAP_ENTRY_MAX_USD:'4000'},
  stdio:['ignore','pipe','pipe']
 });
 let stdout='',stderr='';
 try{
  const url=await new Promise((resolve,reject)=>{
   let done=false;
   const finish=(error,value)=>{
    if(done)return;done=true;clearTimeout(timeout);
    error?reject(error):resolve(value);
   };
   const timeout=setTimeout(()=>finish(Error('Focused server did not start '+stderr)),12000);
   child.stdout.on('data',chunk=>{
    stdout+=String(chunk);
    const port=stdout.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if(port)finish(null,'http://127.0.0.1:'+port[1]);
   });
   child.stderr.on('data',b=>{stderr+=String(b)});
   child.on('error',finish);
   child.on('exit',code=>finish(Error('Server exited '+code+': '+stderr)));
  });
  let state,token;
  for(let i=0;i<85;i++){
   await new Promise(r=>setTimeout(r,110));
   state=await(await fetch(url+'/api/state')).json();
   token=state.tokens.find(t=>t.mint===MINT);
   if(token?.firstAlert?.status==='CLOSED')break;
  }
  assert.ok(token?.firstAlert?.status==='CLOSED',
   'First Alert must take an in-band entry and sell on later observed ticks: '+
   JSON.stringify({firstAlert:token?.firstAlert,intelligence:token?.intelligence,stage:token?.stage,stderr}));
  assert.ok(token.firstAlert.entryFdvUsd>=4000&&token.firstAlert.entryFdvUsd<=5500);
  assert.ok(state.firstAlert.total>=1);
  assert.equal(state.focus.entryMinUsd,4000);
  assert.equal(state.focus.entryMaxUsd,5500);
  assert.deepEqual(state.focus.activeStrategies,['firstAlert','selectiveFirstAlert','selectiveV21','runnerHold']);
  assert.equal(state.paper.enabled,false);
  assert.equal(state.shadow.enabled,false);
  assert.equal(state.firstRunner.enabled,false);
  assert.equal(state.runnerHold.enabled,true);
  assert.equal(state.earlyCap.enabled,false);
  assert.equal(state.selectiveFirstAlert.enabled,true);
  assert.equal(state.selectiveV21.enabled,true);
  assert.equal(state.paperAccountV21.startingBalanceUsd,1000);
  assert.equal(state.paperAccountV21.stakeUsd,50);
  assert.equal(state.paperAccountFirstAlert.startingBalanceUsd,1000);
  assert.equal(state.paperAccountFirstAlert.stakeUsd,50);
  assert.equal(state.paperAccountFirstAlert.fundedPositions,1);
  assert.equal(state.paperAccountFirstAlert.legacyUnfundedPositions,0);
  assert.equal(state.paperAccountFirstAlert.closed,1);
  assert.ok(state.paperAccountFirstAlert.availableCashUsd>0);
  assert.equal(state.paperAccountFirstAlert.reconciliationGapUsd,0);
  assert.equal(state.paperAccountFirstAlert.execution.verifiedFills,0);
  // Sentiment Phase A is diagnostic ONLY; funded strategy behavior is unchanged.
  assert.equal(state.marketObservations.phase,'A_FOUNDATION');
  assert.equal(state.marketObservations.entryGate,false);
  assert.equal(state.marketObservations.regimeEnabled,false);
  assert.equal(state.marketObservations.scoreEnabled,false);
  assert.equal(state.marketObservations.source,'RECEIVED_PUMPDEV_TRADE_SAMPLE');
  assert.equal(state.marketSentiment.phase,'B_SENTIMENT_RESEARCH');
  assert.equal(state.marketSentiment.entryGate,false);
  assert.equal(state.marketSentiment.controlsTrading,false);
  assert.equal(state.marketSentiment.source,'OBSERVED_PUMPDEV_SUBSCRIPTION_SAMPLE');
  assert.ok(['UNKNOWN','TRANSITION','BULLISH','BEARISH'].includes(state.marketSentiment.regime));
  assert.equal(state.marketSentiment.coverage?.providerCompletenessVerified,false);
  const sentimentResponse=await fetch(url+'/api/market-sentiment');
  assert.equal(sentimentResponse.status,200);
  const sentiment=await sentimentResponse.json();
  assert.equal(sentiment.entryGate,false);
  assert.equal(sentiment.controlsTrading,false);
  assert.ok(Array.isArray(sentiment.timeline));
  assert.ok(state.marketObservations.capacity.totalObservedLaunchesSinceActivation>=1);
  assert.ok(state.marketObservations.capacity.totalAcceptedTradeMessagesSinceActivation>=1);
  assert.ok(state.marketObservations.capacity.totalAcceptedTradeMessagesSinceActivation<
   state.trades,'Market observation sampling must ignore provider retransmissions');
  const marketResponse=await fetch(url+'/api/market-observations?limit=5');
  assert.equal(marketResponse.status,200);
  const observedMarket=await marketResponse.json();
  assert.equal(observedMarket.recentLaunches[0].mint,MINT);
  assert.ok(observedMarket.recentLaunches[0].observedTrades>=1);
  assert.equal(observedMarket.entryGate,false);
  assert.equal((await fetch(url+'/api/market-observations?limit=0')).status,400);
  assert.equal((await fetch(url+'/api/market-observations?limit=201')).status,400);
  assert.equal(state.focus.firstAlert.entryStakeUsd,50);
  assert.equal(state.focus.firstAlert.fundedAccountEnabled,true);
  assert.equal(state.strategyLab.rows.length,8,'Historical ledgers and new selective experiment remain readable');
  assert.ok(token.runnerHold,'Runner Hold must copy the same First Alert entry');
  assert.equal(token.runnerHold.entryFdvUsd,token.firstAlert.entryFdvUsd);
  assert.equal(token.runnerHold.entrySequence,token.firstAlert.entrySequence);
  assert.ok(token.selectiveFirstAlert,'Selective experiment must record each First Alert candidate');
  assert.ok(['PENDING_ENTRY','OPEN','CLOSED','CANCELLED'].includes(token.selectiveFirstAlert.status));
  assert.equal(token.earlyCap,null,'Retired Early Cap must not open new trades');
  assert.ok(state.tradeQuality.duplicatesSkipped>=1);
  assert.equal(state.paper.closed,0,'Disabled Primary engine must not record completed trades');
  assert.equal(state.paper.open,0,'Disabled Primary engine must not open new trades');
  const alerts=JSON.parse(await readFile(join(cwd,'.data/first-alert-positions.json'),'utf8'));
  assert.equal(alerts.positions.find(p=>p.mint===MINT).status,'CLOSED');
  assert.equal(alerts.positions.find(p=>p.mint===MINT).stakeUsd,50);
  assert.equal(alerts.positions.find(p=>p.mint===MINT).fundingMode,'FIRST_ALERT_FUNDED_V1');
  assert.equal((await(await fetch(url+'/api/trades?strategy=firstAlert')).json())
   .rows.find(p=>p.mint===MINT).isAccountFunded,true);
  const holds=JSON.parse(await readFile(join(cwd,'.data/runner-hold-positions.json'),'utf8'));
  assert.ok(holds.positions.some(p=>p.mint===MINT));
  const selective=JSON.parse(await readFile(join(cwd,'.data/selective-first-alert-positions.json'),'utf8'));
  assert.ok(selective.positions.some(p=>p.mint===MINT));
  const response=await fetch(url+'/api/trades?strategy=firstAlert&limit=50');
  assert.equal(response.status,200);
  const history=await response.json();
  assert.ok(history.rows.some(p=>p.mint===MINT&&p.entryFdvUsd>=4000&&
   p.entryFdvUsd<=5500));
  const csvResponse=await fetch(url+'/api/trades?strategy=firstAlert&format=csv');
  assert.equal(csvResponse.status,200);
  assert.match(await csvResponse.text(),/EXIT_1/);
  assert.equal((await fetch(url+'/api/trades?strategy=invalid')).status,400);
  const replayResponse=await fetch(url+'/api/replay?mint='+MINT);
  assert.equal(replayResponse.status,200);
  const replay=await replayResponse.json();
  assert.equal(replay.strategyValidation.strategies.firstAlert.violations,0);
  assert.equal(replay.strategyValidation.strategies.runnerHold.violations,0);
 }finally{
  if(child.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve))}
  await rm(cwd,{recursive:true,force:true});
 }
});
