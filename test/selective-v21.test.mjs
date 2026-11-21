import test from 'node:test';
import assert from 'node:assert/strict';
import {stepSelectiveV21,scoreV21Runner,entryFailuresV21,assessV21Continuation,assessV21EarlyScout,
 DEFAULT_SELECTIVE_V21_RULES as ORIGINAL} from '../selective-first-alert-v21.mjs';
import {v21PaperAccount} from '../selective-v21-account.mjs';
// The tests below preserve coverage of historical experimental snapshots.
const R={...ORIGINAL,earlyEnabled:true,continuationEnabled:true};
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const metrics={coverageConfirmed:true,volumeComplete3s:true,lastTradeAgeMs:0,
 buySol3s:1.5,sellSol3s:.10,netSol3s:1.4,buys3s:5,sells3s:1,
 uniqueBuyers3s:3,buyWalletConcentration5s:.55};
const tick=(seq,{now=100000+seq*500,fdvUsd=6500,tradeSide='buy',
 metrics:m=metrics,...other}={})=>({
 mint,now,seq,isNewTrade:true,tradeSide,fdvUsd,tradeSol:.2,
 tracking:true,feedHealthy:true,quoteAt:100000,metrics:m,
 spikePct3s:.12,entryDismissed:false,executionEvidence:null,...other
});
const signal={at:100000,capUsd:6500,setupType:'EARLY_ACCUMULATION'};
const alert=()=>stepSelectiveV21(null,tick(1,{now:100000}),R,
 {newAlert:true,firstSignal:signal}).position;
const openDirect=()=>{
 let p=alert();
 p=stepSelectiveV21(p,tick(2),R).position;
 p=stepSelectiveV21(p,tick(3),R).position;
 return p;
};
test('two time-separated future BUY ticks required; no same-signal purchase',()=>{
 let p=alert();assert.equal(p.status,'WATCHING');assert.equal(p.entryFdvUsd,null);
 p=stepSelectiveV21(p,tick(1),R).position;assert.equal(p.status,'WATCHING');
 p=stepSelectiveV21(p,tick(2),R).position;assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,tick(3),R).position;assert.equal(p.status,'OPEN');
 assert.equal(p.entrySequence,3);assert.equal(p.stakeUsd,50);
 assert.equal(p.entryTradeSide,'buy');assert.equal(p.mode,'DIRECT_CONFIRMATION');
});
test('SELL resets confirmation; stale coverage never enters',()=>{
 let p=alert();
 p=stepSelectiveV21(p,tick(2),R).position;
 p=stepSelectiveV21(p,tick(3,{tradeSide:'sell',fdvUsd:6450}),R).position;
 assert.equal(p.status,'WATCHING');
 p=stepSelectiveV21(p,tick(4,{feedHealthy:false}),R).position;
 assert.notEqual(p.status,'OPEN');
});
test('late vertical rally only enters after actual observed pullback and reclaim',()=>{
 let p=alert();
 // This spike lacks the EXTRA continuation buy volume, so the original
 // second-chance recovery path remains a separate test.
 p=stepSelectiveV21(p,tick(2,{fdvUsd:9000,metrics:{...metrics,
  buySol3s:1.0,netSol3s:.6,buys3s:3}}),R).position;
 assert.equal(p.status,'WATCHING');assert.equal(p.sawRiskSignal,true);
 p=stepSelectiveV21(p,tick(3,{tradeSide:'sell',fdvUsd:8000}),R).position;
 assert.equal(p.confirmedPullback,true);
 assert.equal(p.pullbackLowFdvUsd,8000);
 p=stepSelectiveV21(p,tick(4,{fdvUsd:8400}),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,tick(5,{fdvUsd:8450}),R).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.mode,'PULLBACK_RECLAIM');
 assert.equal(p.entrySequence,5);
 assert.equal(p.entryFdvUsd,8450);
});
test('catastrophic 35%+ observed drawdown cancels recovery; outcome remains visible',()=>{
 let p=alert();
 p=stepSelectiveV21(p,tick(2,{fdvUsd:10000}),R).position;
 p=stepSelectiveV21(p,tick(3,{fdvUsd:5800,tradeSide:'sell'}),R).position;
 assert.equal(p.status,'CANCELLED');
 assert.equal(p.reason,'EXCESSIVE_OBSERVED_COLLAPSE');
 p=stepSelectiveV21(p,tick(4,{fdvUsd:15500}),R).position;
 assert.equal(p.observedTenK,true);
 assert.equal(p.observedFifteenK,true);
 assert.equal(p.status,'CANCELLED');
});
test('a filtered valid buy cannot exceed dedicated cash; no phantom entry',()=>{
 let p=alert();
 p=stepSelectiveV21(p,tick(2),R).position;
 p=stepSelectiveV21(p,tick(3),R,{canFund:false}).position;
 assert.equal(p.status,'CANCELLED');
 assert.equal(p.reason,'INSUFFICIENT_PAPER_ACCOUNT_CASH');
 assert.equal(p.entryFdvUsd,null);
});
test('partial profit triggers next-trade sale, then later stop; no same-tick fill',()=>{
 let p=openDirect();assert.equal(p.status,'OPEN');
 p=stepSelectiveV21(p,tick(4,{fdvUsd:8100}),R).position;
 assert.equal(p.pendingExit.reason,'FIRST_PROFIT_PARTIAL');
 assert.equal(p.exits.length,0);
 const pending=stepSelectiveV21(p,tick(4,{fdvUsd:8300}),R).position;
 assert.equal(pending.exits.length,0);
 p=stepSelectiveV21(p,tick(5,{fdvUsd:8100}),R).position;
 assert.equal(p.status,'OPEN');assert.equal(p.remainingFraction,.5);
 assert.equal(p.exits[0].fraction,.5);
 p=stepSelectiveV21(p,tick(6,{fdvUsd:5400}),R).position;
 assert.equal(p.pendingExit.reason,'HARD_STOP_TRIGGER');
 assert.equal(p.remainingFraction,.5);
 p=stepSelectiveV21(p,tick(7,{fdvUsd:5000}),R).position;
 assert.equal(p.status,'CLOSED');assert.equal(p.remainingFraction,0);
 assert.ok(p.exits[1].proxyPnlUsd<0);
 assert.ok(p.exits.every(x=>x.observedSequence>x.triggerSequence));
 assert.equal(p.realizedProxyPnlUsd,
  Math.round((p.exits[0].proxyPnlUsd+p.exits[1].proxyPnlUsd)*1e6)/1e6);
});
test('insufficient positive net flow fails even with large buy volumes',()=>{
 const x=tick(2,{metrics:{...metrics,netSol3s:-.10}});
 assert.ok(entryFailuresV21(x,R).failures.includes('SELL_SIDE_FLOW_BREAKDOWN'));
 assert.ok(scoreV21Runner(x).score<scoreV21Runner(tick(2)).score);
});
test('account reserves each $50 OPEN stake and derives cash from future exit legs',()=>{
 const rules={startingCashUsd:1000,stakeUsd:50};
 const p=openDirect(),positions=new Map();
 for(let i=0;i<20;i++)positions.set('m'+i,{...p,mint:'m'+i});
 let acc=v21PaperAccount(positions,rules);
 assert.equal(acc.cashUsd,0);
 assert.equal(acc.openCostBasisUsd,1000);
 assert.equal(acc.canEnter,false);
 assert.equal(acc.slotsAffordable,0);
 const closed={...p,status:'CLOSED',closedAt:101000,remainingFraction:0,
  realizedProxyPnlUsd:8,exits:[{proceedsUsd:58,costBasisUsd:50}]};
 positions.set('m0',closed);
 acc=v21PaperAccount(positions,rules);
 assert.equal(acc.cashUsd,58);
 assert.equal(acc.realizedProxyPnlUsd,8);
 assert.equal(acc.openCostBasisUsd,950);
 assert.equal(acc.slotsAffordable,1);
 const unresolved={...p,status:'UNRESOLVED'};
 positions.set('m1',unresolved);
 acc=v21PaperAccount(positions,rules);
 assert.equal(acc.unresolvedCostBasisUsd,50);
 assert.equal(acc.cashUsd,58);
});
test('2.1 account survives repeat calculations without double-spending',()=>{
 const p=openDirect(),positions=new Map([[mint,p]]);
 const a=v21PaperAccount(positions),b=v21PaperAccount(positions);
 assert.deepEqual(a,b);
 assert.equal(a.cashUsd,950);assert.equal(a.open,1);
});

const fastMetrics={...metrics,
 buySol3s:1.8,netSol3s:1.55,sellSol3s:.25,
 buys3s:5,sells3s:1,uniqueBuyers3s:4,buyWalletConcentration5s:.48};
const fastTick=(seq,fdv,options={})=>tick(seq,{
 fdvUsd:fdv,now:100000+seq*160,metrics:fastMetrics,
 spikePct3s:1.15,quoteAt:100000,...options
});
test('high-volume continuation can enter at ~$10K despite 12% direct chase cap',()=>{
 let p=alert();
 p=stepSelectiveV21(p,fastTick(2,9500),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 assert.equal(p.confirmMode,'STRONG_CONTINUATION');
 p=stepSelectiveV21(p,fastTick(3,10100),R).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.mode,'STRONG_CONTINUATION');
 assert.equal(p.entryFdvUsd,10100);
 assert.equal(p.entrySequence,3);
 assert.equal(p.stakeUsd,50);
 assert.equal(p.rulesetVersion,'2.1-continuation-v1');
 assert.ok(p.entryContinuationEvidence.adjustedScore>=65);
 assert.ok(p.entryContinuationEvidence.rawScore<p.entryContinuationEvidence.adjustedScore);
 assert.equal(p.entryContinuationEvidence.evidence.fdvUsd,10100);
 const account=v21PaperAccount(new Map([[mint,p]]));
 assert.equal(account.availableCashUsd,950);
});
test('fast continuation is strictly disallowed once price exceeds $11K',()=>{
 let p=alert();
 p=stepSelectiveV21(p,fastTick(2,10500),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,fastTick(3,11500),R).position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.entryFdvUsd,null);
 assert.ok(assessV21Continuation(fastTick(4,20000)).failureReasons
  .includes('CONTINUATION_OUTSIDE_FDV_BAND'));
});
test('weak volume or negative SOL flow cannot bypass the chase cap',()=>{
 for(const m of [
  {...fastMetrics,buySol3s:1.1},
  {...fastMetrics,netSol3s:-.2},
  {...fastMetrics,sellSol3s:1.2,netSol3s:.6},
  {...fastMetrics,uniqueBuyers3s:1},
  {...fastMetrics,buyWalletConcentration5s:.95},
  {...fastMetrics,volumeComplete3s:false}
 ]){
  const x=fastTick(2,9900,{metrics:m});
  assert.equal(assessV21Continuation(x).eligible,false);
  const result=stepSelectiveV21(alert(),x,R).position;
  assert.notEqual(result.status,'OPEN');
  assert.notEqual(result.status,'PENDING_ENTRY');
 }
});
test('continuation never buys the alert tick, a sell or duplicated confirmation',()=>{
 let p=alert();
 assert.equal(p.entryFdvUsd,null);
 p=stepSelectiveV21(p,fastTick(2,9850),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,fastTick(2,10000),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,fastTick(3,10020,{tradeSide:'sell'}),R).position;
 assert.equal(p.status,'WATCHING');
 p=stepSelectiveV21(p,fastTick(4,10040),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,fastTick(5,10080,{feedHealthy:false}),R).position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.entryFdvUsd,null);
});
test('12% chase cap remains for ordinary volume/direct entry, not globally expanded',()=>{
 assert.equal(R.maxChasePct,.12);
 let p=alert();
 p=stepSelectiveV21(p,tick(2,{fdvUsd:7100}),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,tick(3,{fdvUsd:7350}),R).position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.entryFdvUsd,null);
});
test('continuation entry is cancelled when there is insufficient $50 available',()=>{
 let p=alert();
 p=stepSelectiveV21(p,fastTick(2,9500),R).position;
 p=stepSelectiveV21(p,fastTick(3,10000),R,{canFund:false}).position;
 assert.equal(p.status,'CANCELLED');
 assert.equal(p.reason,'INSUFFICIENT_PAPER_ACCOUNT_CASH');
 assert.equal(p.entryFdvUsd,null);
});
test('continuation needs two separate buys at least 120ms apart',()=>{
 let p=alert();
 p=stepSelectiveV21(p,fastTick(2,9800),R).position;
 p=stepSelectiveV21(p,fastTick(3,10000,{now:100330}),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,fastTick(4,10100,{now:100510}),R).position;
 assert.equal(p.status,'OPEN');
});

const earlyMetrics={...metrics,volumeComplete3s:true,buySol3s:1.1,
 netSol3s:1.0,sellSol3s:.1,buys3s:4,uniqueBuyers3s:3,
 buyWalletConcentration5s:.34};
const earlyTick=(seq,fdv,extra={})=>tick(seq,{
 now:100000+seq*220,fdvUsd:fdv,metrics:earlyMetrics,
 spikePct3s:.12,launchAt:99990,firstConfirmedAt:100010,
 coverageGaps:0,creatorSellCount:0,stage:'SAMPLING',...extra
});
const earlySignal={at:earlyTick(3,3500).now,capUsd:3500,setupType:'EARLY_FLOW_SCOUT'};
const earlyAlert=()=>stepSelectiveV21(null,earlyTick(3,3500),R,{
 newAlert:true,firstSignal:earlySignal}).position;
test('early scout starts at $3.5K without any First Alert and buys on two LATER observations',()=>{
 const x=earlyTick(3,3500);
 assert.equal(assessV21EarlyScout(x,R).eligible,true);
 let p=earlyAlert();
 assert.equal(p.status,'WATCHING');
 assert.equal(p.alertSource,'EARLY_SCOUT');
 assert.equal(p.entryFdvUsd,null);
 p=stepSelectiveV21(p,earlyTick(4,3600),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,earlyTick(5,3800),R).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.mode,'EARLY_FLOW_CONFIRMATION');
 assert.equal(p.entrySequence,5);
 assert.equal(p.entryFdvUsd,3800);
 assert.equal(p.stakeUsd,50);
 assert.equal(p.earlyScoutFdvUsd,3500);
 assert.equal(p.entryEarlyEvidence.score>=58,true);
 const account=v21PaperAccount(new Map([[mint,p]]));
 assert.equal(account.availableCashUsd,950);
});
test('early scout refuses incomplete subscriptions, creator sells, concentration and weak buying',()=>{
 for(const changes of [
  {firstConfirmedAt:106000},
  {coverageGaps:1},
  {creatorSellCount:1},
  {metrics:{...earlyMetrics,buySol3s:.5}},
  {metrics:{...earlyMetrics,netSol3s:-.2}},
  {metrics:{...earlyMetrics,uniqueBuyers3s:1}},
  {metrics:{...earlyMetrics,buyWalletConcentration5s:.95}},
  {metrics:{...earlyMetrics,sellSol3s:1.2}},
  {metrics:{...earlyMetrics,volumeComplete3s:false}},
  {stage:'EXPIRED'},
  {fdvUsd:6800}
 ]){
  const scout=assessV21EarlyScout(earlyTick(4,3600,changes),R);
  assert.equal(scout.eligible,false,JSON.stringify(changes));
 }
});
test('early scout requires real separate buys spaced >=180ms; never backfills at signal price',()=>{
 let p=earlyAlert();
 p=stepSelectiveV21(p,earlyTick(4,3600),R).position;
 p=stepSelectiveV21(p,earlyTick(5,3700,{now:100800}),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,earlyTick(6,3900,{now:101100}),R).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.entryFdvUsd,3900);
});
test('early watch rejects a leap beyond $6K instead of buying at a fictitious $5K',()=>{
 let p=earlyAlert();
 p=stepSelectiveV21(p,earlyTick(4,5900),R).position;
 assert.equal(p.status,'WATCHING');
 p=stepSelectiveV21(p,earlyTick(5,6800),R).position;
 assert.notEqual(p.status,'OPEN');
 assert.equal(p.entryFdvUsd,null);
});
test('early candidate can receive a real future First Alert and retry old defense without extra early buy',()=>{
 let p=earlyAlert();
 p=stepSelectiveV21(p,earlyTick(4,6300),R).position;
 assert.equal(p.status,'WATCHING');
 const later=earlyTick(5,6550);
 p=stepSelectiveV21(p,later,R,{
  baselineAlert:true,baselineSignal:{at:later.now,capUsd:6550,setupType:'EARLY_ACCUMULATION'}
 }).position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.earlyPromotedToBaseline,true);
 assert.equal(p.alertSource,'FIRST_ALERT');
 assert.equal(p.entryFdvUsd,null);
 assert.equal(p.alertSequence,5);
 p=stepSelectiveV21(p,earlyTick(6,6600),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,earlyTick(7,6650),R).position;
 assert.equal(p.status,'PENDING_ENTRY','Old 350ms confirmation remains intact');
 p=stepSelectiveV21(p,earlyTick(8,6670),R).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.mode,'DIRECT_CONFIRMATION');
 assert.equal(p.entryFdvUsd,6670);
 assert.equal(v21PaperAccount(new Map([[mint,p]])).cashUsd,950);
});
test('early candidate that timed out can be rearmed only by a genuine new First Alert signal',()=>{
 let p=earlyAlert();
 p=stepSelectiveV21(p,earlyTick(4,3550,{now:115000}),R).position;
 assert.equal(p.status,'CANCELLED');
 assert.equal(p.entryFdvUsd,null);
 p=stepSelectiveV21(p,earlyTick(5,6600),R).position;
 assert.equal(p.status,'CANCELLED');
 const t=earlyTick(6,6700,{now:115500});
 p=stepSelectiveV21(p,t,R,{baselineAlert:true,
  baselineSignal:{at:t.now,capUsd:6700,setupType:'EARLY_ACCUMULATION'}}).position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.entrySequence,null);
});
test('weak flow resets early buy confirmation and available account cash still gates entry',()=>{
 let p=earlyAlert();
 p=stepSelectiveV21(p,earlyTick(4,3600),R).position;
 p=stepSelectiveV21(p,earlyTick(5,3800,{metrics:{...earlyMetrics,
  netSol3s:0.1}}),R).position;
 assert.equal(p.status,'WATCHING');
 p=stepSelectiveV21(p,earlyTick(6,3900),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,earlyTick(7,4000),R,{canFund:false}).position;
 assert.equal(p.status,'CANCELLED');
 assert.equal(p.reason,'INSUFFICIENT_PAPER_ACCOUNT_CASH');
});

test('original 2.1 defaults disable BOTH later experiments without weakening original gates',()=>{
 assert.equal(ORIGINAL.earlyEnabled,false);
 assert.equal(ORIGINAL.continuationEnabled,false);
 assert.equal(ORIGINAL.minBuySol3s,.75);
 assert.equal(ORIGINAL.minimumQualityScore,60);
 assert.equal(ORIGINAL.maxChasePct,.12);
 assert.equal(ORIGINAL.minimumConfirmSpacingMs,350);
 assert.equal(ORIGINAL.directWindowMs,5000);
 assert.equal(ORIGINAL.recoveryWindowMs,25000);
 assert.equal(ORIGINAL.hardStopPct,.05);
 assert.equal(ORIGINAL.firstProfitPct,.20);
 assert.equal(ORIGINAL.firstProfitFraction,.50);
});
test('restored original gets a $50 trade on two valid future BUY observations',()=>{
 let p=stepSelectiveV21(null,tick(1,{now:100000}),ORIGINAL,
  {newAlert:true,firstSignal:signal}).position;
 assert.equal(p.rulesetVersion,'2.1-original-restored-v1');
 assert.equal(p.status,'WATCHING');
 p=stepSelectiveV21(p,tick(2),ORIGINAL).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepSelectiveV21(p,tick(3),ORIGINAL).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.mode,'DIRECT_CONFIRMATION');
 assert.equal(p.stakeUsd,50);
 assert.equal(v21PaperAccount([p]).availableCashUsd,950);
});
test('restored original cannot chase an $8K–$11K momentum runner without pullback',()=>{
 const first=stepSelectiveV21(null,tick(1,{now:100000}),ORIGINAL,
  {newAlert:true,firstSignal:signal}).position;
 let p=stepSelectiveV21(first,fastTick(2,9500),ORIGINAL).position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.continuationScreen,null);
 p=stepSelectiveV21(p,fastTick(3,10100),ORIGINAL).position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.entryFdvUsd,null);
 assert.equal(p.mode,null);
});
test('restored mode retires an unfilled early scout WITHOUT a virtual cash purchase',()=>{
 let p=earlyAlert();
 assert.equal(p.alertSource,'EARLY_SCOUT');
 p=stepSelectiveV21(p,earlyTick(4,3900),R).position;
 assert.equal(p.status,'PENDING_ENTRY');
 const result=stepSelectiveV21(p,earlyTick(5,4100),R,{
  restoreOriginalBaseline:true});
 assert.equal(result.position.status,'CANCELLED');
 assert.equal(result.position.reason,'ORIGINAL_2_1_RESTORE_CANCELLED_UNFILLED_EARLY_SCOUT');
 assert.equal(result.position.entryFdvUsd,null);
 assert.equal(result.position.openedAt,null);
 assert.equal(result.events[0].action,'CANCEL');
 assert.equal(v21PaperAccount([result.position]).cashUsd,1000);
});
test('previously cancelled early scout may later rearm only on a REAL first alert',()=>{
 let p=earlyAlert();
 p=stepSelectiveV21(p,earlyTick(4,3900),R,
  {restoreOriginalBaseline:true}).position;
 assert.equal(p.status,'CANCELLED');
 const x=earlyTick(5,6500);
 p=stepSelectiveV21(p,x,R,{restoreOriginalBaseline:true,baselineAlert:true,
  baselineSignal:{at:x.now,capUsd:6500,setupType:'EARLY_ACCUMULATION'}}).position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.alertSource,'FIRST_ALERT');
 assert.equal(p.entryFdvUsd,null);
 assert.equal(p.ruleSnapshot.earlyEnabled,false);
 assert.equal(p.ruleSnapshot.continuationEnabled,false);
 assert.equal(p.alertSequence,5);
});
test('saved continuation-era baseline signal cannot make a NEW strong continuation entry after rollback',()=>{
 let p=alert();
 assert.equal(p.ruleSnapshot.continuationEnabled,true);
 const restored=stepSelectiveV21(p,fastTick(2,9500),R,
  {restoreOriginalBaseline:true});
 p=restored.position;
 assert.equal(p.status,'WATCHING');
 assert.equal(p.ruleSnapshot.continuationEnabled,false);
 assert.equal(p.ruleSnapshot.earlyEnabled,false);
 assert.ok(restored.events.some(e=>e.action==='RESTORE_ORIGINAL_ENTRY_RULES'));
 assert.equal(p.entryFdvUsd,null);
});
test('existing OPEN positions preserve old rule snapshot and simulate distinct observed exits',()=>{
 let p=earlyAlert();
 p=stepSelectiveV21(p,earlyTick(4,3600),R).position;
 p=stepSelectiveV21(p,earlyTick(5,3800),R).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.ruleSnapshot.earlyEnabled,true);
 const outcome=stepSelectiveV21(p,earlyTick(6,3500,{tradeSide:'sell'}),R,
  {restoreOriginalBaseline:true});
 assert.equal(outcome.position.status,'OPEN');
 assert.equal(outcome.position.ruleSnapshot.earlyEnabled,true);
 assert.equal(outcome.position.entryFdvUsd,3800);
 assert.ok(outcome.position.pendingExit);
 assert.equal(v21PaperAccount([outcome.position]).availableCashUsd,950);
});
