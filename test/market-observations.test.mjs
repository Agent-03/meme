import test from 'node:test';
import assert from 'node:assert/strict';
import {MarketObservationLedger,applyHistoricalMarketEvent,
 MARKET_OBSERVATION_WINDOWS} from '../market-observations.mjs';
const M='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const B='BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBpump';
const START=1000000;
const base=(at,cap,side='buy',extra={})=>({
 mint:M,at,side,sol:.3,capSol:cap,solUsd:100,
 solUsdAt:at-100,wallet:'wallet'+at,
 confirmed:true,feedHealthy:true,...extra
});
const newLedger=()=>{const m=new MarketObservationLedger();m.launch({mint:M,at:START});
 m.feed({at:START,status:'HEALTHY'});
 m.coverage({mint:M,at:START+50,kind:'CONFIRMED'});return m};
test('Phase A is strictly descriptive and cannot trade or classify market regimes',()=>{
 const m=newLedger();const x=m.summary(START+100);
 assert.equal(x.entryGate,false);assert.equal(x.scoreEnabled,false);
 assert.equal(x.regimeEnabled,false);assert.equal(x.phase,'A_FOUNDATION');
 assert.deepEqual(x.windowMs,MARKET_OBSERVATION_WINDOWS);
 assert.equal(x.feedStatus,'HEALTHY');
});
test('first trade above $10K or $20K is NOT a breakout; only later below-to-above crossing counts',()=>{
 const m=newLedger();
 assert.deepEqual(m.trade(base(START+200,210)),[]);
 assert.equal(m.recentTokens()[0].observedTenKCrossedAt,null);
 assert.equal(m.recentTokens()[0].observedTwentyKCrossedAt,null);
 m.trade(base(START+400,90));
 const crosses=m.trade(base(START+600,205));
 assert.deepEqual(crosses.filter(e=>e.type==='market_observation_crossing')
  .map(e=>e.thresholdUsd),[10000,20000]);
 assert.equal(crosses.filter(e=>e.type==='market_observation_continuation').length,0,
  'One big price jump across two levels is not sustained momentum');
 assert.equal(m.trade(base(START+700,210)).filter(e=>
  e.type==='market_observation_continuation').length,1);
 assert.equal(m.summary(START+800).windows[60000].observedTenKToTwentyKContinuations,1);
 assert.equal(m.summary(START+700).windows[60000].tenKCrossings,1);
 assert.equal(m.summary(START+700).windows[60000].twentyKCrossings,1);
});
test('gap, re-request and first post-gap price cannot invent crossing or continuation',()=>{
 const m=newLedger();
 m.trade(base(START+100,90));
 m.coverage({mint:M,at:START+200,kind:'GAP',reason:'provider_disconnected'});
 m.coverage({mint:M,at:START+300,kind:'REQUESTED'});
 m.coverage({mint:M,at:START+400,kind:'CONFIRMED'});
 assert.equal(m.trade(base(START+500,210)).length,0);
 const t=m.recentTokens()[0];
 assert.equal(t.observedTenKCrossedAt,null);
 assert.equal(t.coverageGaps,1);
 m.trade(base(START+600,90));
 const ev=m.trade(base(START+700,110));
 assert.equal(ev.length,1);assert.equal(ev[0].thresholdUsd,10000);
 assert.equal(m.trade(base(START+900,210)).some(e=>
  e.type==='market_observation_continuation'),true);
});
test('unconfirmed, disconnected and stale SOL/USD quotes are not used for FDV crossings',()=>{
 const m=newLedger();
 m.trade(base(START+100,90));
 assert.equal(m.trade(base(START+200,110,'buy',{feedHealthy:false})).length,0);
 assert.equal(m.trade(base(START+300,110)).length,0);
 m.trade(base(START+400,90));
 const stale=m.trade(base(START+500,110,'buy',{solUsdAt:START-200000}));
 assert.equal(stale.length,0);
 assert.equal(m.trade(base(START+600,110)).length,0);
 assert.equal(m.summary(START+700).windows[60000].observedCoveredSamples,4);
 assert.equal(m.recentTokens()[0].observedTenKCrossedAt,null);
});
test('rolling windows use trade RECEIPT times, separate buy/sell SOL and wallets',()=>{
 const m=newLedger();
 m.launch({mint:B,at:START+100});
 m.coverage({mint:B,at:START+150,kind:'CONFIRMED'});
 m.trade(base(START+200,75,'buy',{sol:.5,wallet:'A'}));
 m.trade(base(START+300,80,'sell',{sol:.2,wallet:'A'}));
 m.trade(base(START+800,88,'buy',{sol:.4,wallet:'B'}));
 m.trade(base(START+61000,90,'buy',{sol:.7,wallet:'A'}));
 const s=m.summary(START+61200).windows;
 assert.equal(s[60000].observedLaunches,0);
 assert.equal(s[60000].observedBuyTrades,1);
 assert.equal(s[60000].observedBuySol,.7);
 assert.equal(s[60000].observedSellSol,0);
 assert.equal(s[180000].observedBuyTrades,3);
 assert.equal(s[180000].observedBuySol,1.6);
 assert.equal(s[180000].observedSellSol,.2);
 assert.equal(s[180000].distinctObservedBuyerWallets,2);
});
test('1m outcome snapshot never absorbs later 3m price pump: no lookahead',()=>{
 const m=newLedger();
 m.trade(base(START+500,70));
 m.trade(base(START+59000,80));
 m.trade(base(START+61000,150));
 let results=m.checkpoints(START+62000);
 assert.equal(results.length,1);
 const one=results[0];
 assert.equal(one.horizonMs,60000);
 assert.equal(one.peakObservedFdvUsd,8000);
 assert.equal(one.lastObservedFdvUsd,8000);
 assert.equal(one.observedPeakGainPct,round(8000/7000-1));
 const repeated=m.checkpoints(START+62500);
 assert.equal(repeated.length,0);
 results=m.checkpoints(START+301000);
 const three=results.find(e=>e.horizonMs===180000);
 assert.equal(three.peakObservedFdvUsd,15000);
 assert.equal(three.observedTenKCrossed,true);
 assert.equal(m.recentTokens()[0].checkpoints[60000].peakObservedFdvUsd,8000);
});
const round=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
test('launch without any subscription produces UNKNOWN outcome, not bearish failure',()=>{
 const m=new MarketObservationLedger();
 m.launch({mint:M,at:START});
 const result=m.checkpoints(START+60000)[0];
 assert.equal(result.coverage,'INSUFFICIENT_COVERAGE');
 assert.equal(result.observedTradeCount,0);
 assert.equal(result.firstObservedFdvUsd,null);
 assert.equal(result.observedPeakGainPct,null);
 assert.equal(result.observedTenKCrossed,false);
});
test('restart keeps causal outcomes, resets crossing pairs and warns about disconnected feed',()=>{
 const m=newLedger();
 m.trade(base(START+200,90));
 const restored=MarketObservationLedger.restore(JSON.parse(JSON.stringify(
  m.serialize({savedAt:START+200,journalCursor:{runId:'abc',seq:3}}))));
 assert.equal(restored.recentTokens()[0].firstObservedFdvUsd,9000);
 assert.equal(restored.recentTokens()[0].coverageStatus,'CONFIRMED');
 restored.markRestart(START+300);
 assert.equal(restored.recentTokens()[0].coverageGaps,1);
 assert.equal(restored.feedStatus,'DISCONNECTED');
 restored.coverage({mint:M,at:START+400,kind:'CONFIRMED'});
 assert.equal(restored.trade(base(START+500,110)).length,0);
 restored.trade(base(START+600,90));
 assert.equal(restored.trade(base(START+700,111)).length,1);
 assert.equal(restored.summary(START+750).journalRecovery.lastRestartAt,START+300);
});
test('journal replay reducer reconstructs only raw receipt evidence and ignores strategy hindsight',()=>{
 const m=new MarketObservationLedger();
 const events=[
  {type:'launch',at:START,mint:M},
  {type:'subscription_confirmed',at:START+50,mint:M},
  {type:'feed_health_transition',at:START+60,to:'HEALTHY'},
  {type:'trade',at:START+100,mint:M,side:'buy',sol:.6,capSol:80,solUsd:100,solUsdAt:START+100,wallet:'A'},
  {type:'selective_v21_trade',at:START+150,mint:M,action:'CLOSED',realizedProxyPnlUsd:100000},
  {type:'trade',at:START+200,mint:M,side:'buy',sol:.6,capSol:120,solUsd:100,solUsdAt:START+200,wallet:'B'},
  {type:'coverage_gap',at:START+300,mint:M,reason:'unsubscribed'},
  {type:'trade',at:START+400,mint:M,side:'buy',sol:.6,capSol:210,solUsd:100,solUsdAt:START+400,wallet:'C'}
 ];
 const results=events.flatMap(e=>applyHistoricalMarketEvent(m,e));
 assert.equal(results.filter(e=>e.type==='market_observation_crossing').length,1);
 assert.equal(m.recentTokens()[0].coverageGaps,1);
 assert.equal(m.totalAcceptedTrades,3);
 assert.equal(m.summary(START+500).windows[60000].observedCoveredSamples,2);
});
test('bounded sample buffer never pretends to provide complete market coverage',()=>{
 const m=new MarketObservationLedger({maxSamples:10,maxTokens:20});
 m.launch({mint:M,at:START});
 m.feed({at:START,status:'HEALTHY'});
 m.coverage({mint:M,at:START+1,kind:'CONFIRMED'});
 for(let i=0;i<12;i++)m.trade(base(START+200+i,90));
 const r=m.summary(START+250).windows[60000];
 assert.equal(r.knownTruncation,true);
 assert.equal(r.evidenceStatus,'INCOMPLETE');
 assert.equal(m.droppedSamples,2);
});

test('future feed loss cannot retroactively corrupt a fully observed 1-minute horizon',()=>{
 const m=newLedger();
 m.trade(base(START+200,70));
 m.trade(base(START+59000,82));
 m.coverage({mint:M,at:START+61000,kind:'GAP',reason:'later_disconnect'});
 const one=m.checkpoints(START+62000).find(e=>e.horizonMs===60000);
 assert.equal(one.coverage,'OBSERVED_SAMPLE_ONLY');
 assert.equal(one.knownGaps,0);
 assert.equal(one.peakObservedFdvUsd,8200);
 assert.equal(m.recentTokens()[0].coverageGaps,1);
 const three=m.checkpoints(START+181000).find(e=>e.horizonMs===180000);
 assert.equal(three.coverage,'INSUFFICIENT_COVERAGE');
 assert.equal(three.knownGaps,1);
});
test('journaled outcome survives subsequent price changes and future recovery replays',()=>{
 const m=newLedger();
 m.trade(base(START+100,65));
 m.trade(base(START+55000,80));
 const observed=m.checkpoints(START+60001)[0];
 assert.equal(observed.peakObservedFdvUsd,8000);
 const restored=newLedger();
 restored.trade(base(START+100,65));
 restored.trade(base(START+55000,80));
 restored.trade(base(START+62000,225));
 applyHistoricalMarketEvent(restored,{...observed,type:'market_observation_outcome'});
 assert.equal(restored.recentTokens()[0].checkpoints[60000].peakObservedFdvUsd,8000);
 assert.equal(restored.checkpoints(START+65000).length,0);
});
