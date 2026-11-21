import test from 'node:test';
import assert from 'node:assert/strict';
import {subscriptionPriority,chooseSubscriptionPlan,DEFAULT_RULES}
 from '../decision.mjs';
const NOW=1700000000000;
const options={...DEFAULT_RULES,focusMode:true,
 entryMinUsd:6000,entryMaxUsd:10000,earlyMinUsd:6000,
 sniperMinUsd:4000,sniperMaxUsd:6900};
const mk=(mint,capSol)=>({mint,capSol,
 stage:'SAMPLING',launched:NOW-2000,startedTrackingAt:NOW-1000,
 tracking:true,entryDismissed:false,tradeCount:2,
 entryPinnedAt:null,firstAlertStatus:null,selectiveV21Status:null,
 selectiveFirstAlertStatus:null,runnerHoldStatus:null});
test('sniper band prioritized for live sample acquisition without changing Selective focus',()=>{
 const near=mk('sniper',45),unrelated=mk('lower',25);
 const old={...options,sniperMinUsd:null,sniperMaxUsd:null};
 assert.ok(subscriptionPriority(near,100,options,NOW)>
  subscriptionPriority(near,100,old,NOW));
 assert.ok(subscriptionPriority(near,100,options,NOW)>
  subscriptionPriority(unrelated,100,options,NOW));
 assert.equal(options.entryMinUsd,6000);
 assert.equal(options.entryMaxUsd,10000);
 const plan=chooseSubscriptionPlan([near,unrelated],1,100,options,NOW,0);
 assert.deepEqual(plan.mints,['sniper']);
});
test('an existing OPEN trade outranks a new sniper candidate for scarce slots',()=>{
 const near=mk('sniper',45),mustKeep=mk('existing',210);
 mustKeep.firstAlertStatus='OPEN';
 const plan=chooseSubscriptionPlan([near,mustKeep],1,100,options,NOW,0);
 assert.deepEqual(plan.mints,['existing']);
 assert.equal(plan.protectedTotal,1);
});
test('disabled sniper prioritization does not change old 2.1 focused scheduler',()=>{
 const low=mk('under',45),original=mk('original',75);
 const disabled={...options,sniperMinUsd:null,sniperMaxUsd:null};
 assert.ok(subscriptionPriority(original,100,disabled,NOW)>
  subscriptionPriority(low,100,disabled,NOW));
});
