import test from 'node:test';
import assert from 'node:assert/strict';
import {stepSelectiveFirstAlert,selectiveEntryFailures,DEFAULT_SELECTIVE_FIRST_ALERT_RULES as RULES} from '../selective-first-alert.mjs';
import {stepFirstAlert,DEFAULT_FIRST_ALERT_RULES} from '../first-alert.mjs';
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const signal={at:100000,capUsd:6500,setupType:'EARLY_ACCUMULATION'};
const tick=(seq,extra={})=>({
 mint:MINT,now:100000+(seq-1)*100,seq,isNewTrade:true,
 tradeSide:'buy',fdvUsd:6500,tracking:true,
 entryDismissed:false,quoteAt:100000,spikePct3s:.12,
 metrics:{coverageConfirmed:true,volumeComplete3s:true,
  buySol3s:1.25,netSol3s:1.1,sellSol3s:.15,uniqueBuyers3s:2,
  buyWalletConcentration5s:.8},...extra
});
const start=(x=tick(1))=>stepSelectiveFirstAlert(null,x,RULES,{newAlert:true,firstSignal:signal});
test('filters insufficient SOL buys and retains failed signal for audit',()=>{
 const result=start(tick(1,{metrics:{...tick(1).metrics,buySol3s:.5}}));
 assert.equal(result.position.status,'CANCELLED');
 assert.ok(result.position.filterReasons.includes('INSUFFICIENT_THREE_SECOND_BUYS'));
 assert.equal(result.events[0].action,'FILTERED');
 assert.equal(result.position.units,0);
});
test('rejects extreme spike and unavailable price or stream coverage',()=>{
 for(const input of [
  tick(1,{spikePct3s:.81}),tick(1,{spikePct3s:null}),
  tick(1,{metrics:{...tick(1).metrics,coverageConfirmed:false}}),
  tick(1,{tracking:false})
 ]){
  assert.equal(start(input).position.status,'CANCELLED');
 }
});
test('confirmed buy is after alert, on distinct observed sequence',()=>{
 const initial=start();
 assert.equal(initial.position.status,'PENDING_ENTRY');
 assert.equal(initial.position.entrySequence,null);
 assert.equal(stepSelectiveFirstAlert(initial.position,tick(1),RULES).position.status,'PENDING_ENTRY');
 const entered=stepSelectiveFirstAlert(initial.position,tick(2,{fdvUsd:6675}),RULES);
 assert.equal(entered.position.status,'OPEN');
 assert.equal(entered.position.entrySequence,2);
 assert.equal(entered.position.entryTradeSide,'buy');
 assert.equal(entered.position.entryExecution.status,'UNVERIFIED');
});
test('rejects first observed sell rather than treating it as purchase',()=>{
 const initial=start().position;
 const rejected=stepSelectiveFirstAlert(initial,tick(2,{tradeSide:'sell'}),RULES);
 assert.equal(rejected.position.status,'CANCELLED');
 assert.equal(rejected.position.entryFdvUsd,null);
 assert.ok(rejected.position.filterReasons.includes('FIRST_POST_ALERT_TRADE_NOT_BUY'));
 // Original First Alert remains unchanged, so side-by-side test is meaningful.
 const baseline=stepFirstAlert(null,tick(1),DEFAULT_FIRST_ALERT_RULES,
  {newAlert:true,firstSignal:signal}).position;
 const baselineResult=stepFirstAlert(baseline,tick(2,{tradeSide:'sell'}),DEFAULT_FIRST_ALERT_RULES);
 assert.equal(baselineResult.position.status,'OPEN');
 assert.ok(baselineResult.position.pendingExit);
});
test('does not chase a delayed pump; expiry cannot fabricate an entry',()=>{
 const initial=start().position;
 assert.equal(stepSelectiveFirstAlert(initial,tick(2,{fdvUsd:8000}),RULES).position.status,'CANCELLED');
 const noTick={...tick(2),isNewTrade:false,now:106000};
 const expired=stepSelectiveFirstAlert(initial,noTick,RULES);
 assert.equal(expired.position.status,'CANCELLED');
 assert.equal(expired.position.units,0);
});
test('an exit trigger is not a fill; a later trade determines loss',()=>{
 const initial=start().position;
 const entry=stepSelectiveFirstAlert(initial,tick(2),RULES).position;
 const intent=stepSelectiveFirstAlert(entry,tick(3,{tradeSide:'sell',fdvUsd:5800}),RULES).position;
 assert.equal(intent.status,'OPEN');
 assert.equal(intent.exits.length,0);
 assert.equal(intent.pendingExit.reason,'FIVE_PERCENT_LOSS_TRIGGER');
 const repeated=stepSelectiveFirstAlert(intent,tick(3,{fdvUsd:5500}),RULES);
 assert.equal(repeated.position.status,'OPEN');
 const closed=stepSelectiveFirstAlert(intent,tick(4,{fdvUsd:5200}),RULES).position;
 assert.equal(closed.status,'CLOSED');
 assert.equal(closed.exits[0].triggerSequence,3);
 assert.equal(closed.exits[0].observedSequence,4);
 assert.ok(closed.realizedProxyPnlUsd< -5,'5% trigger is NOT a maximum loss');
});
test('exit waits for a different trade and does not fill on stale coverage',()=>{
 const entry=stepSelectiveFirstAlert(start().position,tick(2),RULES).position;
 const pending=stepSelectiveFirstAlert(entry,tick(3,{tradeSide:'sell'}),RULES).position;
 const skipped=stepSelectiveFirstAlert(pending,tick(4,{tracking:false}),RULES);
 assert.equal(skipped.position.status,'OPEN');
 assert.ok(skipped.position.pendingExit);
});
test('single-wallet data is diagnostic and not an automatic rejection',()=>{
 const input=tick(1,{metrics:{...tick(1).metrics,uniqueBuyers3s:1,
  buyWalletConcentration5s:.99}});
 assert.deepEqual(selectiveEntryFailures(input,RULES),[]);
});

test('between-tick alert may qualify on recent observed flow but cannot fill immediately',()=>{
 const signalTick=tick(1,{isNewTrade:false,now:100150,
  metrics:{...tick(1).metrics,lastTradeAgeMs:150}});
 const candidate=start(signalTick).position;
 assert.equal(candidate.status,'PENDING_ENTRY');
 assert.equal(candidate.entrySequence,null);
 const later=stepSelectiveFirstAlert(candidate,tick(2,{now:100200}),RULES);
 assert.equal(later.position.status,'OPEN');
 assert.equal(later.position.entrySequence,2);
 const stale=start({...signalTick,metrics:{...signalTick.metrics,lastTradeAgeMs:2000}});
 assert.equal(stale.position.status,'CANCELLED');
});
