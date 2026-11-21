import test from 'node:test';
import assert from 'node:assert/strict';
import {positionSequenceFloor,transitionPositionOnDismiss,interruptPositionCoverage,
 confirmPositionCoverage,reconcilePendingRestart,coverageSummary} from '../position-lifecycle.mjs';
const example=(status='OPEN')=>({
 mint:'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump',
 status,openedAt:1234,entrySequence:5,entryFdvUsd:6500,stakeUsd:100,
 units:.015,remainingFraction:1,realizedProxyPnlUsd:7.5,
 pendingExit:{reason:'FIRST_OBSERVED_SELL',triggerAt:1800,triggerSequence:18,
  triggerFdvUsd:7300},exits:[],ruleSnapshot:{exitSlippageBps:100}
});
test('dismissal produces unresolved unsold OPEN positions in all strategies, without fabricated exits',()=>{
 for(const type of ['paper_trade','shadow_trade','first_alert_trade']){
  const p=example();
  const {position,changed,event}=transitionPositionOnDismiss(p,{at:2000,strategy:type});
  assert.equal(changed,true);assert.equal(position.status,'UNRESOLVED');
  assert.equal(event.action,'UNRESOLVED');assert.equal(event.type,type);
  assert.equal(position.remainingFraction,1);
  assert.equal(position.realizedProxyPnlUsd,7.5);
  assert.equal(position.exits.length,0);
  assert.equal(position.pendingExit.triggerSequence,18);
  assert.equal(position.pendingExit.coverageGapAfterTrigger,true);
  assert.equal(position.coverage.status,'ENDED');
  assert.equal(p.status,'OPEN');assert.equal(p.pendingExit.coverageGapAfterTrigger,undefined);
  const repeated=transitionPositionOnDismiss(position,{at:3000,strategy:type});
  assert.equal(repeated.changed,false);assert.equal(repeated.event,null);
 }
});
test('pending entries cancel once and never manufacture an entry',()=>{
 const p=example('PENDING_ENTRY');
 p.entryFdvUsd=null;p.units=0;p.remainingFraction=0;p.pendingExit=null;
 const out=transitionPositionOnDismiss(p,{at:2000,strategy:'first_alert_trade'});
 assert.equal(out.position.status,'CANCELLED');
 assert.equal(out.event.action,'CANCEL');
 assert.equal(out.position.entryFdvUsd,null);
 const restarted=reconcilePendingRestart(p,{at:2100,reason:'RESTART',strategy:'shadow_trade'});
 assert.equal(restarted.position.status,'CANCELLED');
 assert.equal(restarted.event.action,'CANCEL');
 assert.equal(reconcilePendingRestart(restarted.position,{at:3000,reason:'RESTART'}).changed,false);
});
test('restarts preserve original P&L and pending exit and flag missing coverage',()=>{
 const p=example();
 const a=interruptPositionCoverage(p,{at:2000,reason:'collector_restart'});
 assert.equal(a.changed,true);
 assert.equal(a.position.status,'OPEN');
 assert.equal(a.position.pendingExit.triggerAt,1800);
 assert.equal(a.position.pendingExit.coverageGapAfterTrigger,true);
 assert.equal(a.position.realizedProxyPnlUsd,7.5);
 assert.equal(a.position.exits.length,0);
 assert.equal(a.position.coverage.interruptions,1);
 const repeated=interruptPositionCoverage(a.position,{at:2100,reason:'collector_restart'});
 assert.equal(repeated.changed,false);
 const observing=confirmPositionCoverage(a.position,{at:2300});
 assert.equal(observing.position.coverage.status,'OBSERVING');
 assert.equal(observing.position.pendingExit.coverageGapAfterTrigger,true);
 assert.equal(observing.position.status,'OPEN');
 const again=interruptPositionCoverage(observing.position,{at:2400,reason:'provider_disconnect'});
 assert.equal(again.position.coverage.interruptions,2);
});
test('position sequence recovery includes queued trigger and every completed exit',()=>{
 assert.equal(positionSequenceFloor(example(),{status:'OPEN',entrySequence:7,
  lastExitSequence:23,exits:[{observedSequence:31}]}),31);
 assert.equal(positionSequenceFloor(null,undefined,{status:'CLOSED'}),0);
});
test('coverage API does not claim stops are functioning with ACK but no trades',()=>{
 const p=example();
 const token={tracking:true,coverageGaps:1};
 const waiting=coverageSummary(p,token,'AWAITING_TRADES');
 assert.equal(waiting.status,'INTERRUPTED');
 assert.equal(waiting.continuous,false);
 const healthy=coverageSummary(p,token,'HEALTHY');
 assert.equal(healthy.status,'OBSERVING');
 assert.equal(healthy.continuous,false);
 assert.equal(coverageSummary(p,{tracking:false},'HEALTHY').status,'INTERRUPTED');
 assert.equal(coverageSummary({...p,status:'UNRESOLVED'},token,'HEALTHY').status,'ENDED_UNRESOLVED');
 assert.equal(coverageSummary({...p,status:'CLOSED'},token,'HEALTHY').status,'NOT_REQUIRED');
});
test('complete positions stay exactly unchanged on dismissal or reconnect',()=>{
 for(const status of ['CLOSED','CANCELLED','UNRESOLVED']){
  const p=example(status);
  assert.equal(transitionPositionOnDismiss(p,{at:3000}).position,p);
  assert.equal(interruptPositionCoverage(p,{at:3000,reason:'gap'}).position,p);
  assert.equal(confirmPositionCoverage(p,{at:3000}).position,p);
 }
});
