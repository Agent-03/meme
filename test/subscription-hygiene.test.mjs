import test from 'node:test';
import assert from 'node:assert/strict';
import {SubscriptionHygiene,subscriptionHygieneDecision} from '../subscription-hygiene.mjs';
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const now=200000;
const token={mint,startedTrackingAt:now-45000,firstConfirmedAt:now-45000,
 totals:{lastObservedAt:now-1000},
 trades:[{at:now-1000,side:'buy',sol:0.3,wallet:'a'},
  {at:now-800,side:'buy',sol:0.2,wallet:'b'},
  {at:now-600,side:'sell',sol:0.1,wallet:'c'}]};
const evidence={riskStatus:'HIGH_RISK',riskFlags:['MINT_AUTHORITY_ACTIVE']};

test('high-risk explicit flags stop optional subscriptions without rug claims from unknowns',()=>{
 const flagged=subscriptionHygieneDecision(token,{now,risk:evidence,feedHealthy:true});
 assert.equal(flagged.eligible,false);
 assert.equal(flagged.reason,'CONFIRMED_HIGH_RISK');
 assert.deepEqual(flagged.evidence,['MINT_AUTHORITY_ACTIVE']);
 const unknown=subscriptionHygieneDecision(token,{now,
  risk:{riskStatus:'INCOMPLETE',riskFlags:[]},feedHealthy:true});
 assert.equal(unknown.eligible,true);
 assert.equal(unknown.reason,'ACTIVITY_PRESENT');
});
test('open legacy position stays subscribed for observed exits despite risk and silence',()=>{
 const result=subscriptionHygieneDecision({
  ...token,firstAlertStatus:'OPEN',trades:[],totals:{lastObservedAt:null}
 },{now,feedHealthy:true,risk:evidence});
 assert.deepEqual({eligible:result.eligible,reason:result.reason},
  {eligible:true,reason:'OPEN_POSITION_EXIT_MONITORING'});
});
test('healthy feed required before quiet-token unsubscribe; grace protects discovery',()=>{
 const quiet={...token,trades:[],totals:{lastObservedAt:null}};
 assert.equal(subscriptionHygieneDecision(quiet,{now,feedHealthy:false}).eligible,true);
 assert.equal(subscriptionHygieneDecision({...quiet,startedTrackingAt:now-1000},
  {now,feedHealthy:true}).eligible,true);
 const expired=subscriptionHygieneDecision(quiet,{now,feedHealthy:true});
 assert.equal(expired.reason,'NO_RECENT_TRADES');
 assert.equal(expired.eligible,false);
});
test('low buy volume and too few trades release slots without claiming rug',()=>{
 const low={...token,trades:[
  {at:now-500,side:'buy',sol:0.03,wallet:'a'},
  {at:now-400,side:'sell',sol:0.1,wallet:'b'},
  {at:now-300,side:'buy',sol:0.04,wallet:'c'}]};
 assert.equal(subscriptionHygieneDecision(low,{now,feedHealthy:true}).reason,'LOW_BUY_VOLUME');
 assert.equal(subscriptionHygieneDecision({...low,trades:low.trades.slice(0,1)},
  {now,feedHealthy:true}).reason,'THIN_TRADE_ACTIVITY');
 // Missing buy SOL must remain UNKNOWN, not be coerced to an empty market.
 assert.equal(subscriptionHygieneDecision({...low,trades:[
  {at:now-500,side:'buy',sol:null,wallet:'a'},
  {at:now-400,side:'buy',sol:null,wallet:'b'},
  {at:now-300,side:'buy',sol:null,wallet:'c'}]},{
  now,feedHealthy:true
 }).eligible,true);
});
test('cooldown stops repeated subscriptions; after cooldown policy checks evidence again',()=>{
 const monitor=new SubscriptionHygiene({cooldownMs:10000});
 const quiet={...token,trades:[],totals:{lastObservedAt:null}};
 const a=monitor.evaluate(quiet,{now,feedHealthy:true});
 assert.equal(a.eligible,false);
 assert.equal(monitor.snapshot(now).counts.noTrades,1);
 const b=monitor.evaluate({...quiet,trades:token.trades},{now:now+1000,feedHealthy:true});
 assert.equal(b.alreadyExcluded,true);
 const c=monitor.evaluate(token,{now:now+10001,feedHealthy:true});
 assert.equal(c.eligible,true,'fresh trade evidence can qualify again after cooldown');
 assert.equal(c.reason,'ACTIVITY_PRESENT');
 assert.equal(monitor.snapshot(now+10001).counts.noTrades,1);
});
