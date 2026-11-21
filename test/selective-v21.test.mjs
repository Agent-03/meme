import test from 'node:test';
import assert from 'node:assert/strict';
import {stepSelectiveV21,scoreV21Runner,entryFailuresV21,assessV21Continuation,
 DEFAULT_SELECTIVE_V21_RULES as R} from '../selective-first-alert-v21.mjs';
import {v21PaperAccount} from '../selective-v21-account.mjs';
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
