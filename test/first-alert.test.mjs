import test from 'node:test';
import assert from 'node:assert/strict';
import {stepFirstAlert,advanceFirstAlertLedger,firstAlertSummary,
 summarizeFirstAlert,DEFAULT_FIRST_ALERT_RULES} from '../first-alert.mjs';

const T=1_200_000,mint='FirstAlertToken';
const rules={...DEFAULT_FIRST_ALERT_RULES};
const tick=(seq,fdvUsd,side='buy',now=T+seq*100,extra={})=>({
 mint,seq,fdvUsd,now,tradeSide:side,isNewTrade:true,
 tracking:true,quoteAt:now-50,entryDismissed:false,...extra
});
const alert=(x=tick(1,6500))=>stepFirstAlert(null,x,rules,{
 newAlert:true,firstSignal:{at:x.now,capUsd:6500,setupType:'EARLY_ACCUMULATION'}
});
test('first alert creates only PENDING intention; next separately observed trade opens without volume gates',()=>{
 const initial=alert();
 assert.equal(initial.position.status,'PENDING_ENTRY');
 assert.equal(initial.events[0].action,'ALERT');
 assert.equal(initial.position.entryFdvUsd,null);
 const same=stepFirstAlert(initial.position,tick(1,6800),rules);
 assert.equal(same.position.status,'PENDING_ENTRY');
 const filled=stepFirstAlert(same.position,tick(2,9100,'buy',T+100),rules);
 assert.equal(filled.position.status,'OPEN');
 assert.equal(filled.position.entryFdvUsd,9100);
 assert.equal(filled.position.alertFdvUsd,6500);
 assert.equal(filled.events[0].action,'OPEN');
 assert.ok(filled.position.units>0);
 assert.equal(filled.position.entryLagMs,0);
});
test('ANY observed sell creates first-alert EXIT_INTENT, then next tick supplies proxy sell fill',()=>{
 let p=alert().position;
 p=stepFirstAlert(p,tick(2,6600),rules).position;
 const trigger=stepFirstAlert(p,tick(3,6900,'sell'),rules);
 assert.equal(trigger.position.status,'OPEN');
 assert.equal(trigger.position.pendingExit.reason,'FIRST_OBSERVED_SELL');
 assert.equal(trigger.events[0].action,'EXIT_INTENT');
 assert.equal(trigger.position.realizedProxyPnlUsd,0);
 const noTick=stepFirstAlert(trigger.position,tick(4,7100,'buy',T+400,{
  isNewTrade:false}),rules);
 assert.equal(noTick.position.status,'OPEN');
 const fill=stepFirstAlert(noTick.position,tick(4,6800,'buy',T+400),rules);
 assert.equal(fill.position.status,'CLOSED');
 assert.equal(fill.position.exits[0].reason,'FIRST_OBSERVED_SELL');
 assert.equal(fill.position.exits[0].triggerFdvUsd,6900);
 assert.equal(fill.position.exits[0].observedFdvUsd,6800);
 assert.equal(fill.position.exits[0].waitMs,100);
 assert.equal(fill.events[0].action,'EXIT');
 assert.equal(firstAlertSummary(fill.position).realOrders,false);
});
test('below-entry valuation on a BUY also triggers an exit; quote uses later tick',()=>{
 let p=alert().position;
 p=stepFirstAlert(p,tick(2,6600),rules).position;
 const trigger=stepFirstAlert(p,tick(3,6500,'buy'),rules);
 assert.equal(trigger.position.pendingExit.reason,'FDV_BELOW_ENTRY');
 const fill=stepFirstAlert(trigger.position,tick(4,6200,'buy'),rules);
 assert.equal(fill.position.status,'CLOSED');
 assert.equal(fill.position.exits[0].observedFdvUsd,6200);
 assert.ok(fill.position.realizedProxyPnlUsd<0);
});
test('two trades with the SAME timestamp are distinct by sequence, without same-trade fills',()=>{
 let p=alert(tick(1,6500,'buy',T)).position;
 p=stepFirstAlert(p,tick(2,6520,'buy',T),rules).position;
 assert.equal(p.status,'OPEN');
 p=stepFirstAlert(p,tick(3,6510,'sell',T),rules).position;
 assert.equal(p.status,'OPEN');
 const out=stepFirstAlert(p,tick(4,6500,'buy',T),rules);
 assert.equal(out.position.status,'CLOSED');
 assert.equal(out.position.exits[0].waitMs,0);
});
test('missing or stale observed quotes cannot generate buy, sell intent or fill',()=>{
 let p=alert().position;
 let out=stepFirstAlert(p,tick(2,7000,'buy',T+200,{
  quoteAt:T-180000}),rules);
 assert.equal(out.position.status,'PENDING_ENTRY');
 p=stepFirstAlert(out.position,tick(3,6650),rules).position;
 assert.equal(p.status,'OPEN');
 out=stepFirstAlert(p,tick(4,4200,'sell',T+400,{
  tracking:false}),rules);
 assert.equal(out.position.pendingExit,null);
 out=stepFirstAlert(p,tick(4,4200,'sell',T+400,{quoteAt:T-180000}),rules);
 assert.equal(out.position.pendingExit,null);
});
test('unfilled first alert expires without fabricating a purchase or P&L',()=>{
 let p=alert().position;
 const out=stepFirstAlert(p,tick(2,7500,'buy',T+11000,{
  isNewTrade:false}),rules);
 assert.equal(out.position.status,'CANCELLED');
 assert.equal(out.position.entryFdvUsd,null);
 assert.equal(out.position.realizedProxyPnlUsd,0);
 assert.equal(out.events[0].reason,'NO_NEXT_OBSERVED_TRADE_WITHIN_ENTRY_WINDOW');
});
test('unfilled sell intent never closes on inactivity, but manual dismissal is unresolved',()=>{
 let p=alert().position;
 p=stepFirstAlert(p,tick(2,6600),rules).position;
 p=stepFirstAlert(p,tick(3,6300,'sell'),rules).position;
 const quiet=stepFirstAlert(p,tick(4,4500,'sell',T+10000,{isNewTrade:false,tracking:false}),rules);
 assert.equal(quiet.position.status,'OPEN');
 assert.equal(quiet.position.realizedProxyPnlUsd,0);
 const dismissed=stepFirstAlert(quiet.position,tick(4,4500,'sell',T+10000,{
  isNewTrade:false,entryDismissed:true,tracking:false}),rules);
 assert.equal(dismissed.position.status,'UNRESOLVED');
 assert.equal(dismissed.events[0].action,'UNRESOLVED');
});
test('closed first-alert position records post-exit peak without reopening or modifying profit',()=>{
 let p=alert().position;
 p=stepFirstAlert(p,tick(2,6600),rules).position;
 p=stepFirstAlert(p,tick(3,6700,'sell'),rules).position;
 p=stepFirstAlert(p,tick(4,6600),rules).position;
 const baseline=p.realizedProxyPnlUsd;
 const after=stepFirstAlert(p,tick(5,45000),rules);
 assert.equal(after.position.postExitPeakObservedFdvUsd,45000);
 assert.equal(after.position.realizedProxyPnlUsd,baseline);
 assert.equal(after.position.status,'CLOSED');
 assert.equal(after.events.length,0);
});
test('summary distinguishes unmatched first-alert trades from paired baseline trades',()=>{
 const one=new Map(),paper=new Map();
 let p=alert().position;
 p=stepFirstAlert(p,tick(2,6600),rules).position;
 p=stepFirstAlert(p,tick(3,6700,'sell'),rules).position;
 p=stepFirstAlert(p,tick(4,6500),rules).position;
 one.set(mint,p);
 let summary=summarizeFirstAlert(one,paper);
 assert.equal(summary.closed,1);
 assert.equal(summary.pairedWithPaper,0);
 paper.set(mint,{mint,status:'CLOSED',realizedProxyPnlUsd:25});
 summary=summarizeFirstAlert(one,paper);
 assert.equal(summary.pairedWithPaper,1);
 assert.ok(Math.abs(summary.pairedDifferenceUsd-
  (p.realizedProxyPnlUsd-25))<1e-6);
 assert.equal(summary.firstSellExits,1);
});
test('durable ledger does not re-open a closed position from repeated alerts',()=>{
 const ledger=new Map();
 const first=advanceFirstAlertLedger(ledger,tick(1,6500),rules,{
  newAlert:true,firstSignal:{at:T+100,capUsd:6500,setupType:'EARLY_ACCUMULATION'}});
 assert.equal(first.changed,true);
 let p=advanceFirstAlertLedger(ledger,tick(2,6600),rules).position;
 p=advanceFirstAlertLedger(ledger,tick(3,6500,'sell'),rules).position;
 p=advanceFirstAlertLedger(ledger,tick(4,6200),rules).position;
 const ignored=advanceFirstAlertLedger(ledger,tick(5,8000),rules,{
  newAlert:true,firstSignal:{at:T+500,capUsd:8000}
 });
 assert.equal(ignored.position.status,'CLOSED');
 assert.equal(ignored.position.exits.length,1);
 assert.equal(ignored.events.length,0);
});

test('first entry observation that is itself a sell immediately queues next-trade exit',()=>{
 const first=alert().position;
 const opened=stepFirstAlert(first,tick(2,6800,'sell'),rules);
 assert.equal(opened.position.status,'OPEN');
 assert.equal(opened.position.pendingExit.reason,'FIRST_OBSERVED_SELL');
 assert.deepEqual(opened.events.map(e=>e.action),['OPEN','EXIT_INTENT']);
 const later=stepFirstAlert(opened.position,tick(3,6400,'buy'),rules);
 assert.equal(later.position.status,'CLOSED');
 assert.equal(later.position.exits[0].observedFdvUsd,6400);
 assert.equal(later.position.exits[0].triggerFdvUsd,6800);
});
