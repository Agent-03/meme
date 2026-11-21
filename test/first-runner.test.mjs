import test from 'node:test';
import assert from 'node:assert/strict';
import {stepFirstRunner,advanceFirstRunnerLedger,firstRunnerSummary,
 summarizeFirstRunner,DEFAULT_FIRST_RUNNER_RULES} from '../first-runner.mjs';
import {stepFirstAlert,DEFAULT_FIRST_ALERT_RULES} from '../first-alert.mjs';
import {replayRecords} from '../replay.mjs';
import {reconcilePendingRestart,transitionPositionOnDismiss,
 interruptPositionCoverage} from '../position-lifecycle.mjs';
import {chooseSubscriptionPlan,DEFAULT_RULES} from '../decision.mjs';
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const time=100000;
const tick=(seq,fdv=6500,side='buy',ms=seq*100)=>({
 mint,now:time+ms,seq,fdvUsd:fdv,isNewTrade:true,
 tradeSide:side,tracking:true,quoteAt:time+ms,
 executionEvidence:null
});
const signal={at:time+200,fdvUsd:6000};
test('runner transition creates PENDING_ENTRY, never buys at the signal observation',()=>{
 const start=stepFirstRunner(null,tick(2,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:true,runnerSignal:signal});
 assert.equal(start.position.status,'PENDING_ENTRY');
 assert.equal(start.position.alertSequence,2);
 assert.equal(start.events.length,1);
 assert.equal(start.events[0].type,'first_runner_trade');
 assert.equal(start.events[0].strategy,'FIRST_RUNNER_SIGNAL');
 const same=stepFirstRunner(start.position,tick(2,6200));
 assert.equal(same.position.status,'PENDING_ENTRY');
 assert.equal(same.events.length,0);
 const next=stepFirstRunner(same.position,tick(3,6500,'buy'));
 assert.equal(next.position.status,'OPEN');
 assert.equal(next.position.entrySequence,3);
 assert.equal(next.position.entryFdvUsd,6500);
 assert.equal(next.position.runnerSignalFdvUsd,6000);
 assert.equal(next.events[0].type,'first_runner_trade');
 assert.equal(next.events[0].action,'OPEN');
});
test('First Runner can open before the first Entries watchlist alert without backfill',()=>{
 const early=stepFirstRunner(null,tick(2,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:true,runnerSignal:signal}).position;
 const opened=stepFirstRunner(early,tick(3,6500,'buy')).position;
 assert.equal(opened.status,'OPEN');
 assert.equal(stepFirstRunner(null,tick(4,7000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:false,runnerSignal:null}).position,null);
 const later=stepFirstAlert(null,tick(4,7200),DEFAULT_FIRST_ALERT_RULES,{
  newAlert:true,firstSignal:{at:time+400,capUsd:7200,setupType:'ENTRY_WATCH'}
 }).position;
 const alertOpened=stepFirstAlert(later,tick(5,7600)).position;
 assert.equal(alertOpened.entrySequence,5);
 assert.equal(opened.entrySequence,3);
 assert.equal(opened.entryFdvUsd,6500);
 assert.equal(alertOpened.entryFdvUsd,7600);
});
test('isolated sell exits on a later trade, matching controlled first-alert exit rules',()=>{
 let p=stepFirstRunner(null,tick(2,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:true,runnerSignal:signal}).position;
 p=stepFirstRunner(p,tick(3,6500)).position;
 p=stepFirstRunner(p,tick(4,6800,'sell')).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.pendingExit.reason,'FIRST_OBSERVED_SELL');
 assert.equal(p.exits.length,0);
 p=stepFirstRunner(p,tick(5,7000,'buy')).position;
 assert.equal(p.status,'CLOSED');
 assert.equal(p.exits.length,1);
 assert.equal(p.exits[0].observedSequence,5);
 assert.equal(p.exits[0].observedFdvUsd,7000);
 assert.equal(p.exits[0].execution.status,'UNVERIFIED');
 const summary=firstRunnerSummary(p);
 assert.equal(summary.realOrders,false);
 assert.equal(summary.strategy,'FIRST_RUNNER_SIGNAL');
});
test('first post-signal SELL opens then immediately queues exit without same-tick fill',()=>{
 let p=stepFirstRunner(null,tick(2,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:true,runnerSignal:signal}).position;
 p=stepFirstRunner(p,tick(3,6100,'sell')).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.pendingExit.triggerSequence,3);
 assert.equal(p.exits.length,0);
 p=stepFirstRunner(p,tick(4,5600)).position;
 assert.equal(p.status,'CLOSED');
 assert.equal(p.lastExitReason,'FIRST_OBSERVED_SELL');
});
test('no old signal backfill or attempted entry after timeout, no duplicate event',()=>{
 const ledger=new Map();
 const empty=advanceFirstRunnerLedger(ledger,tick(3,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:false,runnerSignal:signal});
 assert.equal(empty.position,null);
 assert.equal(ledger.size,0);
 const pending=advanceFirstRunnerLedger(ledger,tick(2,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:true,runnerSignal:signal});
 assert.equal(pending.events.length,1);
 const replay=advanceFirstRunnerLedger(ledger,tick(2,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:true,runnerSignal:signal});
 assert.equal(replay.events.length,0);
 const late=advanceFirstRunnerLedger(ledger,{
  ...tick(3,6500),now:time+12000,quoteAt:time+12000});
 assert.equal(late.position.status,'CANCELLED');
 assert.equal(late.events[0].action,'CANCEL');
 assert.equal(advanceFirstRunnerLedger(ledger,tick(4,9000)).events.length,0);
});
test('restart cancels a pending early entry, OPEN recovery preserves sell intent',()=>{
 const pending=stepFirstRunner(null,tick(2,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:true,runnerSignal:signal}).position;
 const interrupted=reconcilePendingRestart(pending,{at:time+300,
  reason:'COLLECTOR_RESTART_INTERRUPTED_FIRST_RUNNER_ENTRY',
  strategy:'first_runner_trade'});
 assert.equal(interrupted.position.status,'CANCELLED');
 assert.equal(interrupted.event.type,'first_runner_trade');
 assert.equal(interrupted.event.action,'CANCEL');
 let open=stepFirstRunner(pending,tick(3,6500)).position;
 open=stepFirstRunner(open,tick(4,5500)).position;
 assert.equal(open.pendingExit.reason,'FDV_BELOW_ENTRY');
 const interruptedOpen=interruptPositionCoverage(open,{at:time+600,
  reason:'collector_restart'});
 assert.equal(interruptedOpen.position.status,'OPEN');
 assert.equal(interruptedOpen.position.pendingExit.coverageGapAfterTrigger,true);
 assert.equal(interruptedOpen.position.units,open.units);
 assert.equal(interruptedOpen.position.exits.length,0);
 const dismiss=transitionPositionOnDismiss(open,{
  at:time+700,strategy:'first_runner_trade'});
 assert.equal(dismiss.position.status,'UNRESOLVED');
 assert.equal(dismiss.event.type,'first_runner_trade');
 assert.equal(dismiss.event.strategy,'FIRST_RUNNER_SIGNAL');
});
test('paired statistics only compare closed shared tokens without conflating independent positions',()=>{
 let runner=stepFirstRunner(null,tick(2,6000),DEFAULT_FIRST_RUNNER_RULES,
  {newRunner:true,runnerSignal:signal}).position;
 runner=stepFirstRunner(runner,tick(3,6500)).position;
 runner=stepFirstRunner(runner,tick(4,6800,'sell')).position;
 runner=stepFirstRunner(runner,tick(5,6900)).position;
 let alert=stepFirstAlert(null,tick(4,7000),DEFAULT_FIRST_ALERT_RULES,{
  newAlert:true,firstSignal:{at:time+400,capUsd:7000}
 }).position;
 alert=stepFirstAlert(alert,tick(5,6900)).position;
 alert=stepFirstAlert(alert,tick(6,6800,'sell')).position;
 alert=stepFirstAlert(alert,tick(7,6600)).position;
 const result=summarizeFirstRunner(new Map([[mint,runner]]),new Map([[mint,alert]]));
 assert.equal(result.pairedWithFirstAlert,1);
 assert.equal(result.closed,1);
 assert.equal(result.pairedRunnerPnlUsd,runner.realizedProxyPnlUsd);
 assert.equal(result.pairedDifferenceUsd,Math.round(1e6*
  (runner.realizedProxyPnlUsd-alert.realizedProxyPnlUsd))/1e6);
});
test('early pending and OPEN positions are explicitly prioritized over ordinary discovery',()=>{
 const now=time+10000;
 const ordinary={mint:'ordinary',launched:now-1000,stage:'QUEUED',
  capSol:70,entryPinnedAt:null};
 const signalToken={mint:'early',launched:now-15000,stage:'MONITORING',
  capSol:70,entryPinnedAt:null,firstRunnerStatus:'PENDING_ENTRY'};
 const plan=chooseSubscriptionPlan([ordinary,signalToken],1,100,DEFAULT_RULES,now,0);
 assert.ok(plan.mints.includes('early'));
});
test('First Runner protected subscriptions do not consume discovery slots twice',()=>{
 const now=time+30000;
 const runner={mint:'runner',launched:now-5000,stage:'MONITORING',
  entryPinnedAt:null,firstRunnerStatus:'OPEN',tracking:true,capSol:70};
 const fresh={mint:'fresh',launched:now-50,stage:'QUEUED',
  entryPinnedAt:null,capSol:60,tracking:false};
 const plan=chooseSubscriptionPlan([runner,fresh],2,100,DEFAULT_RULES,now,1);
 assert.equal(new Set(plan.mints).size,plan.mints.length);
 assert.deepEqual(new Set(plan.mints),new Set(['runner','fresh']));
 assert.equal(plan.pinnedActive,0,'First Runner is independent from Entries pins');
 assert.equal(plan.protectedSelected,1);
 assert.equal(plan.discoveryActive,1);
});
test('replay exposes recorded First Runner trade independently of watchlist alert',()=>{
 const events=[
  {type:'research_signal',mint,at:time+100,signal:'POTENTIAL_RUNNER'},
  {type:'first_runner_trade',strategy:'FIRST_RUNNER_SIGNAL',mint,at:time+200,
   action:'ALERT',status:'PENDING_ENTRY',runnerSignalAt:time+200,runnerSignalFdvUsd:6200},
  {type:'first_runner_trade',strategy:'FIRST_RUNNER_SIGNAL',mint,at:time+300,
   action:'OPEN',status:'OPEN',entryFdvUsd:6400,observedSequence:3,stakeUsd:100},
  {type:'first_runner_trade',strategy:'FIRST_RUNNER_SIGNAL',mint,at:time+400,
   action:'EXIT',status:'CLOSED',entryFdvUsd:6400,realizedProxyPnlUsd:8,
   exit:{fraction:1,observedFdvUsd:7000,proxyPnlUsd:8}}
 ];
 const r=replayRecords(events.map((e,i)=>({...e,schema:1,runId:'fixture',seq:i+1})),
  {mint,asOf:time+500});
 assert.equal(r.firstRunnerSimulation.available,true);
 assert.equal(r.firstRunnerSimulation.signalAt,time+200);
 assert.equal(r.firstRunnerSimulation.entryObservedFdvUsd,6400);
 assert.equal(r.firstRunnerSimulation.status,'CLOSED');
 assert.equal(r.firstRunnerSimulation.execution.status,'LEGACY_UNASSESSED');
 assert.equal(r.firstAlertSimulation.available,false);
});
