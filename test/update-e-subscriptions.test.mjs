import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseSubscriptionPlan,DEFAULT_RULES} from '../decision.mjs';
const now=300000;
const token=(mint,props={})=>({
 mint,launched:now-2000,stage:'QUEUED',tracking:false,
 startedTrackingAt:null,capSol:70,entryPinnedAt:null,...props
});
test('all five strategies retain mandatory open/pending trade-coverage slots',()=>{
 const mandatory=[
  token('primary',{paperStatus:'OPEN',stage:'EXPIRED'}),
  token('alert',{firstAlertStatus:'OPEN',entryPinnedAt:now-200000,stage:'ENTRY_WATCH'}),
  token('shadow',{shadowStatus:'OPEN',stage:'MONITORING'}),
  token('hold',{runnerHoldStatus:'OPEN',entryPinnedAt:now-200000,stage:'ENTRY_WATCH'}),
  token('runner',{firstRunnerStatus:'PENDING_ENTRY',stage:'MONITORING'})
 ];
 const optional=[
  token('pin',{entryPinnedAt:now-180000,stage:'ENTRY_WATCH'}),
  token('fresh',{launched:now-300,stage:'QUEUED'})
 ];
 const plan=chooseSubscriptionPlan([...optional,...mandatory],6,100,DEFAULT_RULES,now,3);
 assert.equal(plan.protectedTotal,5);
 assert.equal(plan.protectedSelected,5);
 assert.equal(plan.protectedWaiting.length,0);
 assert.equal(plan.protectedConflict,false);
 assert.equal(plan.capacityConflict,true,'Optional pinned watchlist capacity still reports an overflow');
 assert.equal(plan.reservedForFreshLaunches,1);
 assert.equal(plan.mints.length,6);
 for(const p of mandatory)assert.ok(plan.mints.includes(p.mint),p.mint);
 assert.ok(plan.mints.includes('fresh'),'one fresh sampling slot remains');
 assert.ok(!plan.mints.includes('pin'),'dormant pin gives way to a new discovery');
 assert.equal(new Set(plan.mints).size,6);
});
test('when mandatory demand exceeds capacity, report conflicts and do not pretend discovery fits',()=>{
 const opens=Array.from({length:7},(_,i)=>token('OPEN_'+i,{
  paperStatus:'OPEN',stage:'ENTRY_WATCH',entryPinnedAt:now-1000-i,
  tracking:i%2===0
 }));
 const fresh=token('NEW',{launched:now-50});
 const plan=chooseSubscriptionPlan([...opens,fresh],4,100,DEFAULT_RULES,now,3);
 assert.equal(plan.protectedTotal,7);
 assert.equal(plan.protectedSelected,4);
 assert.equal(plan.protectedWaiting.length,3);
 assert.equal(plan.capacityConflict,true);
 assert.equal(plan.reservedForFreshLaunches,0);
 assert.equal(plan.discoveryActive,0);
 assert.equal(plan.mints.length,4);
 assert.ok(!plan.mints.includes('NEW'));
 assert.match(plan.note,/exceeds/);
});
test('aged pins stop starving discovery without being dismissed or removed from queue',()=>{
 const pins=Array.from({length:12},(_,i)=>token('PIN_'+i,{
  stage:'ENTRY_WATCH',entryPinnedAt:now-180000-i*100,
  tracking:true,launched:now-200000
 }));
 const fresh=Array.from({length:4},(_,i)=>token('LAUNCH_'+i,{
  stage:'QUEUED',launched:now-200-i*100
 }));
 const plan=chooseSubscriptionPlan([...pins,...fresh],12,100,DEFAULT_RULES,now,3);
 assert.equal(plan.mints.length,12);
 assert.equal(plan.reservedForFreshLaunches,3);
 assert.equal(plan.pinnedWaiting.length,4);
 assert.equal(plan.freshnessWaiting,0);
 assert.equal(plan.agedPinnedWaiting,4);
 assert.equal(plan.protectedTotal,0);
 assert.ok(fresh.slice(0,3).every(x=>plan.mints.includes(x.mint)));
});
test('fresh discovery reserve does not duplicate a just acknowledged initial sample',()=>{
 const fresh=[
  token('FRESH_Q',{stage:'QUEUED',launched:now-100}),
  token('FRESH_S',{stage:'SAMPLING',tracking:true,
   startedTrackingAt:now-120,launched:now-500}),
  token('OLD',{stage:'MONITORING',tracking:true,
   startedTrackingAt:now-60000,launched:now-200000}),
  token('PIN',{stage:'ENTRY_WATCH',entryPinnedAt:now-1000,tracking:true})
 ];
 const plan=chooseSubscriptionPlan(fresh,3,100,DEFAULT_RULES,now,2);
 assert.equal(plan.reservedForFreshLaunches,2);
 assert.ok(plan.mints.includes('FRESH_Q'));
 assert.ok(plan.mints.includes('FRESH_S'));
 assert.ok(plan.mints.includes('PIN'));
 assert.equal(new Set(plan.mints).size,3);
});
test('First Runner positions without Entries pin are protected but cannot count twice',()=>{
 const early=token('EARLY',{firstRunnerStatus:'OPEN',stage:'MONITORING'});
 const pin=token('PIN',{stage:'ENTRY_WATCH',entryPinnedAt:now-100});
 const launch=token('DISCOVERY',{stage:'QUEUED'});
 const plan=chooseSubscriptionPlan([early,pin,launch],2,100,DEFAULT_RULES,now,1);
 assert.deepEqual(new Set(plan.mints),new Set(['EARLY','DISCOVERY']));
 assert.equal(plan.pinnedActive,0);
 assert.equal(plan.protectedTotal,1);
 assert.equal(plan.discoveryActive,1);
});
