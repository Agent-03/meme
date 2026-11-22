import test from 'node:test';
import assert from 'node:assert/strict';
import {subscriptionPriority,chooseSubscriptionPlan,DEFAULT_RULES}
 from '../decision.mjs';
const NOW=1700000000000;
const options={...DEFAULT_RULES,focusMode:true,
 entryMinUsd:6000,entryMaxUsd:10000,earlyMinUsd:6000};
const mk=(mint,capSol)=>({mint,capSol,
 stage:'SAMPLING',launched:NOW-2000,startedTrackingAt:NOW-1000,
 tracking:true,entryDismissed:false,tradeCount:2,
 entryPinnedAt:null,firstAlertStatus:null,selectiveV21Status:null,
 selectiveFirstAlertStatus:null,runnerHoldStatus:null});
test('original focused band outranks early $4K candidate without special Sniper discovery priority',()=>{
 const early=mk('early',45),baseline=mk('baseline',75);
 const stale={...options,sniperMinUsd:4000,sniperMaxUsd:6900};
 assert.equal(subscriptionPriority(early,100,options,NOW),
  subscriptionPriority(early,100,stale,NOW),
  'Stale Sniper fields must not affect subscription selection');
 assert.ok(subscriptionPriority(baseline,100,options,NOW)>
  subscriptionPriority(early,100,options,NOW));
 const plan=chooseSubscriptionPlan([early,baseline],1,100,stale,NOW,0);
 assert.deepEqual(plan.mints,['baseline']);
});
test('restored First Alert still protects existing OPEN positions before new discovery',()=>{
 const lower=mk('early',45),open=mk('open',150);
 open.firstAlertStatus='OPEN';
 const plan=chooseSubscriptionPlan([lower,open],1,100,options,NOW,0);
 assert.deepEqual(plan.mints,['open']);
 assert.equal(plan.protectedTotal,1);
});
