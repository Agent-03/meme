import test from 'node:test';
import assert from 'node:assert/strict';
import {stepFirstAlert,DEFAULT_FIRST_ALERT_RULES,summarizeFirstAlert} from '../first-alert.mjs';
import {firstAlertPaperAccount,FIRST_ALERT_FUNDED_MODE} from '../first-alert-account.mjs';
const M='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const T=100000;
const rules={...DEFAULT_FIRST_ALERT_RULES,sniperEnabled:true,
 stakeUsd:50,maxEntryWaitMs:1800,sniperMinFdvUsd:4000,
 sniperMaxFdvUsd:6900,sniperProfitTargetPct:.08,sniperMaxHoldMs:6000};
const tick=(seq,fdv,side='buy',time=T+seq*200,extra={})=>({
 mint:M,now:time,seq,fdvUsd:fdv,tradeSide:side,isNewTrade:true,
 quoteAt:time-10,tracking:true,entryDismissed:false,
 coverageConfirmed:true,executionEvidence:null,...extra});
function candidate(signalFdv=4100){
 const x=tick(1,signalFdv);
 return stepFirstAlert(null,x,rules,{newAlert:true,
  firstSignal:{at:x.now,capUsd:signalFdv,setupType:'SNIPER_EARLY_ACCUMULATION',
   signalSource:'INDEPENDENT_FIRST_ALERT_SNIPER'},
  fundingMode:FIRST_ALERT_FUNDED_MODE}).position;
}
test('sniper signal at 4K is pending, not a same-trade or retroactive fill',()=>{
 const p=candidate(4000);
 assert.equal(p.status,'PENDING_ENTRY');
 assert.equal(p.entryFdvUsd,null);
 assert.equal(p.ruleSnapshot.sniperMaxFdvUsd,6900);
 assert.equal(p.sniperMode,'FIRST_ALERT_SNIPER_V1');
 const same=stepFirstAlert(p,tick(1,4000),rules).position;
 assert.equal(same.status,'PENDING_ENTRY');
 const later=stepFirstAlert(same,tick(2,4110),rules).position;
 assert.equal(later.status,'OPEN');
 assert.equal(later.stakeUsd,50);
 assert.equal(later.entryFdvUsd,4110);
 assert.equal(firstAlertPaperAccount([later]).cashUsd,950);
});
test('a 7K or 11K signal cannot start sniper research position',()=>{
 for(const price of [3999,7000,11000]){
  const x=tick(1,price);
  assert.equal(stepFirstAlert(null,x,rules,{newAlert:true,
   firstSignal:{at:x.now,capUsd:price},
   fundingMode:FIRST_ALERT_FUNDED_MODE}).position,null);
 }
});
test('critical: observed $11K NEXT trade cancels an in-band sniper signal, releases zero cash',()=>{
 const p=candidate(6100);
 const outcome=stepFirstAlert(p,tick(2,11000),rules);
 assert.equal(outcome.position.status,'CANCELLED');
 assert.equal(outcome.position.entryFdvUsd,null);
 assert.equal(outcome.position.reason,'SNIPER_NEXT_TRADE_OUTSIDE_4000_6900');
 assert.equal(outcome.events[0].observedFdvUsd,11000);
 assert.equal(firstAlertPaperAccount([outcome.position]).cashUsd,1000);
 assert.equal(outcome.position.openedAt,null);
 assert.equal(stepFirstAlert(outcome.position,tick(3,6500),rules).position.status,'CANCELLED');
});
test('first later trade at exactly 6900 is eligible, at 6901 is forbidden',()=>{
 const p=candidate(6700);
 const allowed=stepFirstAlert(p,tick(2,6900),rules);
 assert.equal(allowed.position.entryFdvUsd,6900);
 assert.equal(allowed.position.status,'OPEN');
 const denied=stepFirstAlert(p,tick(2,6901),rules);
 assert.equal(denied.position.status,'CANCELLED');
 assert.equal(denied.position.entryFdvUsd,null);
});
test('the first post-signal trade below 4000 cancels rather than buying a late rebound',()=>{
 const p=candidate(4250);
 const cancelled=stepFirstAlert(p,tick(2,3800),rules).position;
 assert.equal(cancelled.status,'CANCELLED');
 assert.equal(stepFirstAlert(cancelled,tick(3,5500),rules).position.status,'CANCELLED');
});
test('fast scalp profit takes an exit INTENT at 8%, not a fabricated same-tick exit',()=>{
 let p=stepFirstAlert(candidate(5000),tick(2,5050),rules).position;
 p=stepFirstAlert(p,tick(3,5500),rules).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.pendingExit.reason,'SNIPER_FAST_PROFIT_TARGET');
 assert.equal(p.exits.length,0);
 const repeat=stepFirstAlert(p,tick(3,5510),rules).position;
 assert.equal(repeat.status,'OPEN');
 p=stepFirstAlert(p,tick(4,5450),rules).position;
 assert.equal(p.status,'CLOSED');
 assert.equal(p.exits.length,1);
 assert.equal(p.exits[0].observedFdvUsd,5450);
 assert.equal(p.exits[0].reason,'SNIPER_FAST_PROFIT_TARGET');
 assert.equal(firstAlertPaperAccount([p]).availableCashUsd>1000,true);
});
test('the first observed sell triggers fast FIFO exit regardless of profit target',()=>{
 let p=stepFirstAlert(candidate(6000),tick(2,6100),rules).position;
 p=stepFirstAlert(p,tick(3,6150,'sell'),rules).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.pendingExit.reason,'FIRST_OBSERVED_SELL');
 assert.equal(firstAlertPaperAccount([p]).cashUsd,950);
 p=stepFirstAlert(p,tick(4,5920),rules).position;
 assert.equal(p.status,'CLOSED');
 assert.ok(p.realizedProxyPnlUsd<0);
});
test('maximum hold is observation-triggered; no trades means no guaranteed exit',()=>{
 let p=stepFirstAlert(candidate(6000),tick(2,6100),rules).position;
 p=stepFirstAlert(p,tick(3,6140,'buy',T+9000,{
  isNewTrade:false}),rules).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.pendingExit,null);
 p=stepFirstAlert(p,tick(4,6120,'buy',T+9100),rules).position;
 assert.equal(p.pendingExit.reason,'SNIPER_MAX_HOLD');
 assert.equal(firstAlertPaperAccount([p]).cashUsd,950);
 p=stepFirstAlert(p,tick(5,5000,'sell',T+9200),rules).position;
 assert.equal(p.status,'CLOSED');
 assert.ok(p.realizedProxyPnlUsd<0);
});
test('fast entry times out if no future observable trade within 1.8s',()=>{
 const p=candidate(5000);
 const out=stepFirstAlert(p,tick(2,5200,'buy',T+2500,{
  isNewTrade:false}),rules).position;
 assert.equal(out.status,'CANCELLED');
 assert.equal(out.reason,'NO_NEXT_OBSERVED_TRADE_WITHIN_ENTRY_WINDOW');
 assert.equal(out.entryFdvUsd,null);
});
test('existing historical OPEN trade keeps old non-sniper exit snapshot',()=>{
 const legacy={...rules,sniperEnabled:false,maxEntryWaitMs:10000};
 const x=tick(1,6500);
 let p=stepFirstAlert(null,x,legacy,{newAlert:true,
  firstSignal:{at:x.now,capUsd:6500}}).position;
 p=stepFirstAlert(p,tick(2,9100),legacy).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.entryFdvUsd,9100);
 assert.equal(p.ruleSnapshot.sniperEnabled,false);
 p=stepFirstAlert(p,tick(3,10100),p.ruleSnapshot).position;
 assert.equal(p.pendingExit,null,'Previous strategy positions may not be rewritten');
});
test('missing FDV, stale quote or unobserved trade cannot invent a sniper entry',()=>{
 let p=candidate(4300);
 p=stepFirstAlert(p,tick(2,0),rules).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepFirstAlert(p,tick(3,5800,'buy',T+600,{
  quoteAt:T-100000}),rules).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepFirstAlert(p,tick(4,5800,'buy',T+800,{
  isNewTrade:false}),rules).position;
 assert.equal(p.status,'PENDING_ENTRY');
});

test('sniper metrics report observed cap skips and receipt-time delays, not fake HFT fills',()=>{
 let cancelled=candidate(6300);
 cancelled=stepFirstAlert(cancelled,tick(2,11000),rules).position;
 const filled=stepFirstAlert(candidate(4600),tick(2,4700),rules).position;
 let closed=stepFirstAlert(filled,tick(3,4770,'sell'),rules).position;
 closed=stepFirstAlert(closed,tick(4,4720),rules).position;
 const summary=summarizeFirstAlert(new Map([
  ['cancelled',cancelled],['closed',closed]]),new Map());
 assert.equal(summary.sniper.signalCount,2);
 assert.equal(summary.sniper.filled,1);
 assert.equal(summary.sniper.cancelledCap,1);
 assert.equal(summary.sniper.closed,1);
 assert.ok(summary.sniper.maxObservedEntryFdvUsd<=6900);
 assert.equal(summary.sniper.meanSignalToEntryMs,200);
 assert.equal(summary.sniper.meanExitIntentToNextTradeMs,200);
});
