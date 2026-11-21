import test from 'node:test';
import assert from 'node:assert/strict';
import {buildStrategyLab,STRATEGY_SPECS} from '../strategy-lab.mjs';
import {auditReplayStrategies} from '../replay-audit.mjs';
import {replayRecords} from '../replay.mjs';
const pos=(mint,pnl,entrySequence=3,entryFdvUsd=6500,other={})=>({
 mint,status:'CLOSED',entryFdvUsd,entrySequence,openedAt:1000,
 closedAt:2000,stakeUsd:100,realizedProxyPnlUsd:pnl,exits:[],...other
});
test('five independent strategy cohorts do not sum hypothetical accounts together',()=>{
 const primary=new Map([['a',pos('a',10)],['b',pos('b',-5,3,6500,
  {closedAt:3000})],['c',pos('c',0,3,6500,{status:'OPEN'})]]);
 const shadow=new Map([['a',pos('a',-7)],['b',pos('b',4)]]);
 const alert=new Map([['a',pos('a',40,4,6800)]]);
 const hold=new Map([['a',pos('a',51,4,6800)],
  ['b',pos('b',100,5,8000,{status:'OPEN'})]]);
 const runner=new Map([['a',pos('a',-2,2,6000)]]);
 const result=buildStrategyLab({primary,shadow,firstAlert:alert,runnerHold:hold,
  firstRunner:runner});
 assert.equal(result.rows.length,5);
 assert.deepEqual(result.rows.map(x=>x.key),STRATEGY_SPECS.map(x=>x.key));
 const p=result.rows[0],s=result.rows[1],h=result.rows[3],r=result.rows[4];
 assert.equal(p.closed,2);assert.equal(p.open,1);assert.equal(p.wins,1);
 assert.equal(p.losses,1);assert.equal(p.winRatePct,50);
 assert.equal(p.totalClosedProxyPnlUsd,5);
 assert.equal(p.averageWinUsd,10);assert.equal(p.averageLossUsd,-5);
 assert.equal(p.closedTradeSequenceDrawdownUsd,5);
 assert.equal(p.medianHoldMs,1500);
 assert.equal(s.matchedPair.closedPairs,2);
 assert.equal(s.matchedPair.candidateProxyPnlUsd,-3);
 assert.equal(s.matchedPair.baselineProxyPnlUsd,5);
 assert.equal(s.matchedPair.differenceUsd,-8);
 assert.equal(h.matchedPair.closedPairs,1);
 assert.equal(h.matchedPair.differenceUsd,11);
 assert.equal(h.matchedPair.sameEntryRequired,true);
 assert.equal(r.matchedPair.sameEntryRequired,false);
 assert.equal(r.matchedPair.differenceUsd,-42);
 assert.equal(result.executionVerified,false);
 assert.equal(Object.hasOwn(result,'totalPnl'),false);
});
test('matched pairs exclude unresolved and unmatched entry observations',()=>{
 const a=pos('a',15,3,6500),b=pos('a',25,4,6500);
 const result=buildStrategyLab({
  firstAlert:new Map([['a',a]]),
  runnerHold:new Map([['a',b]])
 });
 assert.equal(result.rows[3].matchedPair.closedPairs,0);
 assert.equal(result.rows[3].matchedPair.differenceUsd,0);
 b.entrySequence=3;b.entryFdvUsd=6900;
 assert.equal(buildStrategyLab({firstAlert:new Map([['a',a]]),
  runnerHold:new Map([['a',b]])}).rows[3].matchedPair.closedPairs,0);
 b.entryFdvUsd=6500;
 assert.equal(buildStrategyLab({firstAlert:new Map([['a',a]]),
  runnerHold:new Map([['a',b]])}).rows[3].matchedPair.closedPairs,1);
 b.status='UNRESOLVED';
 assert.equal(buildStrategyLab({firstAlert:new Map([['a',a]]),
  runnerHold:new Map([['a',b]])}).rows[3].matchedPair.closedPairs,0);
});
test('legacy and unverified exits NEVER count as modeled P&L, zero is not a fabricated fill',()=>{
 const legacy=pos('old',50),unverified=pos('unknown',20,7,6600,{
  entryExecution:{status:'UNVERIFIED'},exits:[{execution:{status:'UNVERIFIED',
   flags:['TINY_REFERENCE_TRADE']}}]});
 const cohort=buildStrategyLab({primary:new Map([['old',legacy],['unknown',unverified]])}).rows[0];
 assert.equal(cohort.closed,2);
 assert.equal(cohort.totalClosedProxyPnlUsd,70);
 assert.equal(cohort.modeledClosed,0);
 assert.equal(cohort.unverifiedClosed,1);
 assert.equal(cohort.legacyClosed,1);
 assert.equal(cohort.tinyReferenceExitObservations,1);
 assert.equal(cohort.modeledSubsetPnlUsd,0);
 assert.ok(cohort.caveat.includes('excludes'));
});
test('causal replay audit catches same-tick exits and missing historical sequences',()=>{
 const events=[
  {type:'first_alert_trade',action:'ALERT',at:1000,alertSequence:2},
  {type:'first_alert_trade',action:'OPEN',at:1100,observedSequence:3},
  {type:'first_alert_trade',action:'EXIT_INTENT',at:1200},
  {type:'first_alert_trade',action:'EXIT',at:1300,
   exit:{triggerSequence:4,observedSequence:4}}
 ];
 let audit=auditReplayStrategies(events);
 assert.equal(audit.verdict,'VIOLATION');
 assert.equal(audit.strategies.firstAlert.violations,1);
 events[3].exit.observedSequence=5;
 audit=auditReplayStrategies(events);
 assert.equal(audit.strategies.firstAlert.violations,0);
 assert.equal(audit.strategies.firstAlert.passed,2);
 events[3].exit={coverageGapAfterTrigger:true};
 audit=auditReplayStrategies(events);
 assert.equal(audit.strategies.firstAlert.verdict,'INCOMPLETE');
 assert.ok(audit.strategies.firstAlert.findings.some(x=>x.code==='EXIT_SEQUENCE_UNAVAILABLE'));
 assert.ok(audit.strategies.firstAlert.findings.some(x=>x.code==='EXIT_OBSERVATION_GAP'));
});
test('replay dedup and causal validation refer to the same unique original records',()=>{
 const mint='So11111111111111111111111111111111111111112',at=Date.UTC(2026,10,21,12);
 const ev=(n,action,x={})=>({schema:1,runId:'audit',seq:n,mint,
  at:at+n*100,type:'runner_hold_trade',strategy:'RUNNER_HOLD',action,...x});
 const items=[
  ev(1,'OPEN',{entrySequence:3,observedSequence:3,entryFdvUsd:6500,stakeUsd:100}),
  ev(2,'EXIT_INTENT',{reason:'HARD_STOP'}),
  ev(3,'EXIT',{status:'CLOSED',realizedProxyPnlUsd:-10,
   exit:{triggerSequence:4,observedSequence:5,proxyPnlUsd:-10}})
 ];
 const out=replayRecords([...items,items[2]],{mint,asOf:at+5000});
 assert.equal(out.integrity.duplicateRecordsIgnored,1);
 assert.equal(out.strategyValidation.strategies.runnerHold.recordedExits,1);
 assert.equal(out.strategyValidation.strategies.runnerHold.violations,0);
 assert.equal(out.strategyValidation.strategies.runnerHold.passed,1);
 assert.equal(out.runnerHoldSimulation.status,'CLOSED');
});
