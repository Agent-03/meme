import test from 'node:test';
import assert from 'node:assert/strict';
import {stepRunnerHold,advanceRunnerHoldLedger,runnerHoldSummary,summarizeRunnerHold,
 DEFAULT_RUNNER_HOLD_RULES} from '../runner-hold.mjs';
import {stepFirstAlert,DEFAULT_FIRST_ALERT_RULES} from '../first-alert.mjs';
import {positionSequenceFloor} from '../position-lifecycle.mjs';
const T=100000, mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const tick=(seq,fdv,side='buy',sol=.0004,ms=seq*100,metrics={})=>({
 mint,now:T+ms,seq,isNewTrade:true,tracking:true,fdvUsd:fdv,
 quoteAt:T+ms,tradeSide:side,tradeSol:sol,metrics,
 executionEvidence:null
});
function opened(){
 const r=DEFAULT_FIRST_ALERT_RULES;
 let a=stepFirstAlert(null,tick(1,6500),r,{newAlert:true,
  firstSignal:{at:T+100,capUsd:6500,setupType:'EARLY_ACCUMULATION'}}).position;
 a=stepFirstAlert(a,tick(2,6600),r).position;
 assert.equal(a.status,'OPEN');
 const result=stepRunnerHold(null,a,tick(2,6600),
  DEFAULT_RUNNER_HOLD_RULES,{openedFirstAlertOnThisTick:true});
 assert.equal(result.position.status,'OPEN');
 assert.equal(result.position.entryFdvUsd,a.entryFdvUsd);
 assert.equal(result.position.units,a.units);
 assert.equal(result.position.openedAt,a.openedAt);
 assert.equal(result.position.entrySequence,a.entrySequence);
 return {hold:result.position,alert:a};
}
test('runner copies the exact first-alert observed entry, without a second order or old backfill',()=>{
 const {alert,hold}=opened();
 assert.equal(hold.stakeUsd,alert.stakeUsd);
 assert.equal(hold.realizedProxyPnlUsd,0);
 assert.equal(stepRunnerHold(null,alert,tick(3,6700),
  DEFAULT_RUNNER_HOLD_RULES,{openedFirstAlertOnThisTick:false}).position,null);
 assert.equal(stepRunnerHold(null,alert,tick(2,6600),
  DEFAULT_RUNNER_HOLD_RULES,{openedFirstAlertOnThisTick:false}).position,null);
});
test('isolated microscopic sell closes First Alert baseline, but Runner Hold continues',()=>{
 const {hold,alert}=opened();
 const sell=tick(3,6650,'sell',.0004);
 const baseline=stepFirstAlert(alert,sell).position;
 const holdAfter=stepRunnerHold(hold,alert,sell).position;
 assert.equal(baseline.pendingExit.reason,'FIRST_OBSERVED_SELL');
 assert.equal(holdAfter.status,'OPEN');
 assert.equal(holdAfter.pendingExit,null);
 assert.equal(holdAfter.ignoredSmallSells,1);
 assert.equal(holdAfter.exits.length,0);
});
test('hard stop can trigger before any minimum hold period, but cannot fill on trigger',()=>{
 const {hold,alert}=opened();
 const trigger=stepRunnerHold(hold,alert,tick(3,5720,'buy')).position;
 assert.equal(trigger.pendingExit.reason,'HARD_STOP');
 assert.equal(trigger.status,'OPEN');
 assert.equal(trigger.exits.length,0);
 const same=stepRunnerHold(trigger,alert,tick(3,5500,'sell')).position;
 assert.equal(same.exits.length,0);
 const fill=stepRunnerHold(trigger,alert,tick(4,5300)).position;
 assert.equal(fill.status,'CLOSED');
 assert.equal(fill.exits[0].triggerFdvUsd,5720);
 assert.equal(fill.exits[0].observedFdvUsd,5300);
 assert.ok(fill.realizedProxyPnlUsd<0);
 assert.equal(fill.exits[0].execution.status,'UNVERIFIED');
});
test('trailing stop arms only after gain, and exits on later drawdown',()=>{
 const {hold,alert}=opened();
 const gain=stepRunnerHold(hold,alert,tick(3,9000)).position;
 assert.equal(gain.pendingExit,null);
 const trigger=stepRunnerHold(gain,alert,tick(4,7600)).position;
 assert.equal(trigger.pendingExit.reason,'TRAILING_STOP');
 assert.equal(trigger.status,'OPEN');
 const exit=stepRunnerHold(trigger,alert,tick(5,7300)).position;
 assert.equal(exit.status,'CLOSED');
 assert.equal(exit.lastExitReason,'TRAILING_STOP');
});
test('single meaningful sell triggers even when price has not fallen',()=>{
 const {hold,alert}=opened();
 const t=stepRunnerHold(hold,alert,tick(3,6700,'sell',.65)).position;
 assert.equal(t.pendingExit.reason,'SIGNIFICANT_SELL');
 assert.equal(t.exits.length,0);
 assert.equal(t.significantSellTriggers,1);
});
test('aggregated 3s selling flow can trigger after multiple small sells',()=>{
 const {hold,alert}=opened();
 const x=tick(3,6800,'sell',.09,300,
  {sellSol3s:.9,buySol3s:.3});
 const t=stepRunnerHold(hold,alert,x).position;
 assert.equal(t.pendingExit.reason,'SELL_FLOW_BREAKDOWN');
});
test('time stop is soft until price is weak, absolute time stop is unconditional',()=>{
 const {hold,alert}=opened();
 const fresh=stepRunnerHold(hold,alert,tick(3,8000,'buy',.1,50000,
  {buySol3s:1})).position;
 assert.equal(fresh.pendingExit,null);
 const weak=stepRunnerHold(hold,alert,tick(3,6700,'buy',.1,50000,
  {buySol3s:1})).position;
 assert.equal(weak.pendingExit.reason,'WEAK_TIME_EXIT');
 const absolute=stepRunnerHold(fresh,alert,tick(4,8500,'buy',.1,91000,
  {buySol3s:1})).position;
 assert.equal(absolute.pendingExit.reason,'ABSOLUTE_TIME_LIMIT');
});
test('stale or disconnected quotes and periodic calls never manufacture an exit',()=>{
 const {hold,alert}=opened();
 const stale=stepRunnerHold(hold,alert,{...tick(3,4000,'sell',3),quoteAt:T-500000}).position;
 assert.equal(stale.pendingExit,null);
 const untracked=stepRunnerHold(hold,alert,{...tick(3,4000,'sell',3),tracking:false}).position;
 assert.equal(untracked.pendingExit,null);
 const periodic=stepRunnerHold(hold,alert,{...tick(3,4000,'sell',3),isNewTrade:false}).position;
 assert.equal(periodic.pendingExit,null);
});
test('pending exit survives interrupted coverage without fabricating fills',()=>{
 const {hold,alert}=opened();
 const intent=stepRunnerHold(hold,alert,tick(3,5720)).position;
 intent.pendingExit.coverageGapAfterTrigger=true;
 const quiet=stepRunnerHold(intent,alert,{...tick(4,4000),tracking:false}).position;
 assert.equal(quiet.status,'OPEN');
 assert.equal(quiet.pendingExit.reason,'HARD_STOP');
 const fill=stepRunnerHold(quiet,alert,tick(5,4200)).position;
 assert.equal(fill.exits[0].coverageGapAfterTrigger,true);
 assert.equal(fill.exits[0].waitMs,200);
});
test('dismissal leaves unsold paper position unresolved and prevents re-entry',()=>{
 const {hold,alert}=opened();
 const dismissed=stepRunnerHold(hold,alert,{...tick(3,7000),entryDismissed:true}).position;
 assert.equal(dismissed.status,'UNRESOLVED');
 assert.equal(dismissed.exits.length,0);
 assert.equal(dismissed.remainingFraction,1);
 assert.equal(stepRunnerHold(dismissed,alert,tick(4,9000)).position.status,'UNRESOLVED');
});
test('paired report only compares identical entry observations and two closed exits',()=>{
 const {hold,alert}=opened();
 const sell=tick(3,6800,'sell',.5);
 const baselineIntent=stepFirstAlert(alert,sell).position;
 const baselineClosed=stepFirstAlert(baselineIntent,tick(4,7100)).position;
 const runnerIntent=stepRunnerHold(hold,alert,sell).position;
 const runnerClosed=stepRunnerHold(runnerIntent,alert,tick(4,7200)).position;
 const positions=new Map([[mint,runnerClosed]]),first=new Map([[mint,baselineClosed]]);
 const comparison=summarizeRunnerHold(positions,first);
 assert.equal(comparison.pairedWithFirstAlert,1);
 assert.equal(comparison.closed,1);
 assert.equal(comparison.pairedFirstAlertPnlUsd,baselineClosed.realizedProxyPnlUsd);
 assert.equal(comparison.pairedDifferenceUsd,
  Math.round((runnerClosed.realizedProxyPnlUsd-baselineClosed.realizedProxyPnlUsd)*1e6)/1e6);
 first.get(mint).entrySequence=999;
 assert.equal(summarizeRunnerHold(positions,first).pairedWithFirstAlert,0);
 assert.equal(runnerHoldSummary(runnerClosed).realOrders,false);
});
test('separate journal event ids and duplicate observations do not create duplicate fills',()=>{
 const {alert}=opened(),map=new Map();
 let step=advanceRunnerHoldLedger(map,alert,tick(2,6600),DEFAULT_RUNNER_HOLD_RULES,
  {openedFirstAlertOnThisTick:true});
 assert.equal(step.events.filter(e=>e.action==='OPEN').length,1);
 step=advanceRunnerHoldLedger(map,alert,tick(2,6600),DEFAULT_RUNNER_HOLD_RULES,
  {openedFirstAlertOnThisTick:true});
 assert.equal(step.events.length,0);
 step=advanceRunnerHoldLedger(map,alert,tick(3,5800));
 assert.equal(step.position.pendingExit.reason,'HARD_STOP');
 step=advanceRunnerHoldLedger(map,alert,tick(4,5600));
 assert.equal(step.events.filter(e=>e.action==='EXIT').length,1);
 step=advanceRunnerHoldLedger(map,alert,tick(4,5600));
 assert.equal(step.events.length,0);
});

test('restart sequence floor includes the last Runner Hold observation to avoid duplicate tick reuse',()=>{
 const {hold}=opened();
 hold.lastObservedSequence=37;
 assert.equal(positionSequenceFloor(hold),37);
 hold.pendingExit={reason:'TRAILING_STOP',triggerSequence:41,triggerAt:12345};
 assert.equal(positionSequenceFloor(hold),41);
});
