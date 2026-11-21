import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_EARLY_CAP_RULES,sniperEntryFailures,stepEarlyCap,
 advanceEarlyCapLedger,earlyCapSummary,summarizeEarlyCap} from '../early-cap.mjs';
import {auditReplayStrategies} from '../replay-audit.mjs';
import {positionSequenceFloor,reconcilePendingRestart,
 interruptPositionCoverage,transitionPositionOnDismiss} from '../position-lifecycle.mjs';
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump',t0=100000;
const metrics={
 volumeComplete3s:true,volumeComplete5s:true,coverageConfirmed:true,
 buySol3s:.6,buySol5s:1.1,netSol3s:.6,
 uniqueBuyers3s:3,buys3s:3,sellSol3s:0,buyWalletConcentration5s:.38
};
const x=(seq,fdv=3500,side='buy',extra={})=>({
 mint,seq,now:t0+seq*100,isNewTrade:true,tracking:true,
 tradeSide:side,fdvUsd:fdv,quoteAt:t0+seq*100,
 metrics,intelligenceState:'SCANNING',executionEvidence:null,...extra
});
function open(){
 let p=stepEarlyCap(null,x(3)).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepEarlyCap(p,x(4,3600)).position;
 assert.equal(p.status,'OPEN');
 return p;
}
test('requires fresh buy, multiple observed wallets, complete data and 3-4k FDV',()=>{
 const baseline=x(3);
 assert.deepEqual(sniperEntryFailures(baseline),[]);
 for(const bad of [
  {...baseline,fdvUsd:2999},{...baseline,fdvUsd:4001},
  {...baseline,tradeSide:'sell'},
  {...baseline,metrics:{...metrics,uniqueBuyers3s:1}},
  {...baseline,metrics:{...metrics,buySol3s:.01}},
  {...baseline,metrics:{...metrics,buyWalletConcentration5s:.9}},
  {...baseline,metrics:{...metrics,volumeComplete5s:false}},
  {...baseline,tracking:false},
  {...baseline,quoteAt:t0-100000},
  {...baseline,intelligenceState:'EXIT_WARNING'}
 ]){
  assert.ok(sniperEntryFailures(bad).length,JSON.stringify(bad));
  assert.equal(stepEarlyCap(null,bad).position,null);
 }
});
test('no same-signal entry and no chasing a next-trade rally above band',()=>{
 const signal=stepEarlyCap(null,x(3));
 assert.equal(signal.position.status,'PENDING_ENTRY');
 assert.equal(signal.events[0].action,'ALERT');
 assert.equal(stepEarlyCap(signal.position,x(3)).position.status,'PENDING_ENTRY');
 const chased=stepEarlyCap(signal.position,x(4,4300));
 assert.equal(chased.position.status,'CANCELLED');
 assert.equal(chased.events[0].reason,'NEXT_OBSERVED_TRADE_OUTSIDE_ENTRY_BAND');
 assert.equal(chased.position.units,0);
 const p=open();
 assert.equal(p.entrySequence,4);
 assert.equal(p.entryFdvUsd,3600);
 assert.equal(p.stakeUsd,100);
 assert.equal(p.entryExecution.status,'UNVERIFIED');
});
test('8k target queues exit only; next distinct trade is hypothetical exit',()=>{
 let p=open();
 p=stepEarlyCap(p,x(5,6500)).position;
 assert.equal(p.observedMilestones['6000'],t0+500);
 assert.equal(p.pendingExit,null);
 p=stepEarlyCap(p,x(6,8000)).position;
 assert.equal(p.pendingExit.reason,'TARGET_8000');
 assert.equal(p.exits.length,0);
 assert.equal(stepEarlyCap(p,x(6,9000)).position.exits.length,0);
 p=stepEarlyCap(p,x(7,8700)).position;
 assert.equal(p.status,'CLOSED');
 assert.equal(p.exits[0].triggerSequence,6);
 assert.equal(p.exits[0].observedSequence,7);
 assert.equal(p.exits[0].observedFdvUsd,8700);
 assert.equal(p.observedMilestones['10000'],null);
 assert.equal(p.realizedProxyPnlUsd>0,true);
 assert.equal(earlyCapSummary(p).execution.status,'UNVERIFIED');
 assert.equal(summarizeEarlyCap(new Map([[mint,p]])).closed,1);
});
test('15% hard stop takes priority without minimum hold and is not guaranteed max loss',()=>{
 let p=open();
 p=stepEarlyCap(p,x(5,3060)).position;
 assert.equal(p.pendingExit.reason,'HARD_STOP');
 assert.equal(p.exits.length,0);
 p=stepEarlyCap(p,x(6,2400)).position;
 assert.equal(p.status,'CLOSED');
 assert.equal(p.lastExitReason,'HARD_STOP');
 assert.ok(p.realizedProxyPnlUsd< -15);
});
test('next observed sell creates immediate intent but not a same-tick fill',()=>{
 let p=stepEarlyCap(null,x(3)).position;
 p=stepEarlyCap(p,x(4,3600,'sell')).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.pendingExit.reason,'ENTRY_ON_SELL_PRESSURE');
 assert.equal(p.exits.length,0);
 p=stepEarlyCap(p,x(5,3200)).position;
 assert.equal(p.status,'CLOSED');
 assert.equal(p.exits.length,1);
});
test('pending entry timeout, restart cancellation and duplicate observation protection',()=>{
 const pending=stepEarlyCap(null,x(3)).position;
 const late=stepEarlyCap(pending,x(4,3600,'buy',{
  now:t0+20000,quoteAt:t0+20000}));
 assert.equal(late.position.status,'CANCELLED');
 const restarted=reconcilePendingRestart(pending,{
  at:t0+999,reason:'COLLECTOR_RESTART',strategy:'early_cap_trade'});
 assert.equal(restarted.event.type,'early_cap_trade');
 assert.equal(restarted.position.status,'CANCELLED');
 const ledger=new Map();
 assert.equal(advanceEarlyCapLedger(ledger,x(3)).events.length,1);
 assert.equal(advanceEarlyCapLedger(ledger,x(3)).events.length,0);
 assert.equal(advanceEarlyCapLedger(ledger,x(4,3600)).events.length,1);
 assert.equal(advanceEarlyCapLedger(ledger,x(4,3600)).events.length,0);
});
test('coverage gap preserves pending exit; dismissal marks UNSOLD without fake fill',()=>{
 let p=open();
 p=stepEarlyCap(p,x(5,8100)).position;
 const interrupted=interruptPositionCoverage(p,{at:t0+600,reason:'provider_disconnect'});
 assert.equal(interrupted.position.status,'OPEN');
 assert.equal(interrupted.position.pendingExit.coverageGapAfterTrigger,true);
 assert.ok(positionSequenceFloor(interrupted.position)>=5);
 const recovered=stepEarlyCap(interrupted.position,x(6,7500)).position;
 assert.equal(recovered.exits[0].coverageGapAfterTrigger,true);
 const dismissed=transitionPositionOnDismiss(p,{
  at:t0+700,strategy:'early_cap_trade'});
 assert.equal(dismissed.position.status,'UNRESOLVED');
 assert.equal(dismissed.event.strategy,'EARLY_CAP_SNIPER');
 assert.equal(dismissed.position.exits.length,0);
});
test('absolute hold timeout only triggers at a newly observed trade',()=>{
 const p=open();
 const silent=stepEarlyCap(p,x(5,5000,'buy',{isNewTrade:false,
  now:t0+150000,quoteAt:t0+150000})).position;
 assert.equal(silent.pendingExit,null);
 const tick=stepEarlyCap(p,x(5,5000,'buy',{now:t0+150000,quoteAt:t0+150000})).position;
 assert.equal(tick.pendingExit.reason,'MAX_HOLD_TIME');
 assert.equal(tick.exits.length,0);
});

test('replay audit enforces a distinct trade AFTER early-cap signal, never same-signal purchase',()=>{
 const events=[
  {type:'early_cap_trade',action:'ALERT',at:t0+300,signalSequence:3},
  {type:'early_cap_trade',action:'OPEN',at:t0+400,entrySequence:4,
   observedSequence:4,entryFdvUsd:3600},
  {type:'early_cap_trade',action:'EXIT_INTENT',at:t0+600},
  {type:'early_cap_trade',action:'EXIT',at:t0+700,
   exit:{triggerSequence:6,observedSequence:7}}
 ];
 const audit=auditReplayStrategies(events);
 assert.equal(audit.strategies.earlyCap.passed,2);
 assert.equal(audit.strategies.earlyCap.violations,0);
 events[1].observedSequence=3;
 assert.equal(auditReplayStrategies(events).strategies.earlyCap.violations,1);
});
