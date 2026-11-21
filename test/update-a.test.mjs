import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeToken,chooseSubscriptions,chooseSubscriptionPlan,DEFAULT_RULES} from '../decision.mjs';

const now=100000,usdPerSol=150;
const trade=(age,side,wallet,sol,cap)=>({at:now-age,side,wallet,sol,capSol:cap});
const token=(extra={})=>({
 mint:'CASE',creator:'CREATOR',stage:'SAMPLING',
 launched:now-10000,startedTrackingAt:now-9000,
 tracking:true,trades:[],capSol:64,initialCapSol:58,peakCapSol:80,
 entryPinnedAt:null,entryDismissed:false,...extra
});
const bullish=(caps=[54,55,56,57])=>[
 trade(3800,'buy','A',.20,caps[0]),trade(2900,'buy','B',.20,caps[1]),
 trade(1800,'buy','C',.20,caps[2]),trade(700,'buy','D',.20,caps[3])
];

test('Update A: early accumulation can pin before preferred $9K–$10K zone',()=>{
 const t=token({capSol:56,initialCapSol:51,peakCapSol:56,trades:bullish([51,53,55,56])});
 const r=analyzeToken(t,now,usdPerSol);
 assert.equal(r.capUsd,8400);
 assert.equal(r.inZone,false);
 assert.equal(r.setupType,'EARLY_ACCUMULATION');
 assert.equal(r.qualified,true);
});

test('Update A: fast $8.7K to $12K move is classified as breakout, not missed for skipping $10K',()=>{
 const t=token({capSol:80,initialCapSol:58,peakCapSol:80,
  trades:bullish([58,70,76,80])});
 const r=analyzeToken(t,now,usdPerSol);
 assert.equal(r.inZone,false);
 assert.equal(r.setupType,'MOMENTUM_BREAKOUT');
 assert.equal(r.capUsd,12000);
 assert.equal(r.baselineUsd,8700);
 assert.equal(r.qualified,true);
});

test('Update A: high valuation alone with no observed lower baseline does not claim a breakout',()=>{
 const t=token({capSol:110,initialCapSol:null,peakCapSol:110,
  trades:bullish([110,110,110,110])});
 const r=analyzeToken(t,now,usdPerSol);
 assert.equal(r.qualified,false);
 assert.equal(r.setupType,null);
});

test('Update A: creator sells then demand absorbs and valuation rebounds',()=>{
 const t=token({capSol:64,initialCapSol:62,peakCapSol:70,
  trades:[trade(5800,'sell','CREATOR',.25,59),
   trade(4000,'buy','A',.20,59.5),trade(3100,'buy','B',.20,60),
   trade(1900,'buy','C',.20,61.5),trade(800,'buy','D',.20,64)]});
 const r=analyzeToken(t,now,usdPerSol);
 assert.equal(r.setupType,'SELL_ABSORPTION');
 assert.equal(r.creator.sells,1);
 assert.equal(r.creator.absorbed,true);
 assert.equal(r.qualified,true);
});

test('Update A: quote unavailable never claims that token is in USD entry range',()=>{
 const t=token({capSol:56,trades:bullish()});
 assert.equal(analyzeToken(t,now,null).qualified,false);
});

test('Update A: missing SOL amounts cannot qualify on trade count alone',()=>{
 const t=token({capSol:56,trades:bullish().map(x=>({...x,sol:null}))});
 assert.equal(analyzeToken(t,now,usdPerSol).qualified,false);
});

test('Update A: reserve one discovery slot and disclose pinned watchlist overflow',()=>{
 const pinned=(mint,at)=>token({mint,entryPinnedAt:at,stage:'ENTRY_WATCH'});
 const queued=mint=>token({mint,stage:'QUEUED',tracking:false,startedTrackingAt:null});
 const plan=chooseSubscriptionPlan([
  pinned('PIN1',now-5000),pinned('PIN2',now-4000),pinned('PIN3',now-3000),
  queued('NEW1'),queued('NEW2')
 ],3,usdPerSol,DEFAULT_RULES,now,1);
 assert.equal(plan.capacity,3);
 assert.equal(plan.reservedForFreshLaunches,1);
 assert.equal(plan.pinnedActive,2);
 assert.equal(plan.discoveryActive,1);
 assert.deepEqual(plan.pinnedWaiting,['PIN3']);
 assert.ok(plan.mints.includes('NEW1')||plan.mints.includes('NEW2'));
 assert.ok(plan.capacityConflict);
});

test('Update A: when there are no fresh launches, pinned subscriptions use all capacity',()=>{
 const pinned=mint=>token({mint,stage:'ENTRY_WATCH',entryPinnedAt:now-4000});
 const plan=chooseSubscriptionPlan([pinned('PIN1'),pinned('PIN2'),pinned('PIN3')],
  3,usdPerSol,DEFAULT_RULES,now,2);
 assert.equal(plan.reservedForFreshLaunches,0);
 assert.equal(plan.pinnedWaiting.length,0);
 assert.equal(plan.pinnedActive,3);
});

test('Update A: permanently dismissed tokens cannot be resubscribed',()=>{
 const denied=token({mint:'DISMISSED',entryPinnedAt:now-4000,entryDismissed:true,stage:'EXPIRED'});
 assert.deepEqual(chooseSubscriptions([denied],3,usdPerSol,DEFAULT_RULES,now),[]);
});


test('Update A: discovery reservation survives provider confirmation and holds initial trade observation',()=>{
 const pin=i=>token({mint:'PIN'+i,entryPinnedAt:now-5000-i,stage:'ENTRY_WATCH'});
 const sample=token({mint:'FRESH',stage:'SAMPLING',tracking:true,
  launched:now-9000,startedTrackingAt:now-4000});
 const plan=chooseSubscriptionPlan([pin(1),pin(2),pin(3),sample],
  3,usdPerSol,DEFAULT_RULES,now,1);
 assert.equal(plan.reservedForFreshLaunches,1);
 assert.ok(plan.mints.includes('FRESH'),'Confirmed sample must retain discovery slot');
 assert.equal(plan.pinnedWaiting.length,1);
 const aged={...sample,startedTrackingAt:now-16000,launched:now-21000};
 const release=chooseSubscriptionPlan([pin(1),pin(2),pin(3),aged],
  3,usdPerSol,DEFAULT_RULES,now,1);
 assert.equal(release.reservedForFreshLaunches,0);
 assert.ok(!release.mints.includes('FRESH'),'Sample slot becomes available to pins after initial observation');
 assert.equal(release.pinnedWaiting.length,0);
});


test('open paper positions keep live subscription priority over idle pinned entries',()=>{
 const p=(mint,at,paperStatus)=>token({mint,stage:'ENTRY_WATCH',entryPinnedAt:at,
  paperStatus,tracking:true});
 const list=[p('OLD',now-30000,null),p('PAPER',now-5000,'OPEN'),p('OLD2',now-20000,null)];
 const plan=chooseSubscriptionPlan(list,1,usdPerSol,DEFAULT_RULES,now,0);
 assert.deepEqual(plan.mints,['PAPER']);
 assert.equal(plan.pinnedWaiting.length,2);
});


test('protected OPEN paper positions cannot be silently evicted by fresh discovery samples',()=>{
 const p=i=>token({mint:'OPEN'+i,entryPinnedAt:now-9000-i,tracking:true,
  stage:'ENTRY_WATCH',paperStatus:'OPEN'});
 const newLaunch=token({mint:'FRESH',launched:now-1000,stage:'QUEUED',
  startedTrackingAt:null,tracking:false});
 const plan=chooseSubscriptionPlan([p(1),p(2),newLaunch],
  2,usdPerSol,DEFAULT_RULES,now,1);
 assert.equal(plan.reservedForFreshLaunches,0);
 assert.ok(plan.mints.includes('OPEN1'));
 assert.ok(plan.mints.includes('OPEN2'));
 assert.equal(plan.freshnessWaiting,1);
});


test('pending fast paper candidate retains discovery subscription slot above regular monitoring',()=>{
 const pending=token({mint:'FAST-PENDING',paperStatus:'PENDING_ENTRY',
  stage:'SAMPLING',startedTrackingAt:now-2000,launched:now-3000,tracking:true});
 const regular=token({mint:'ROUTINE',stage:'SAMPLING',
  launched:now-1000,startedTrackingAt:now-300,tracking:true});
 const plan=chooseSubscriptionPlan([regular,pending],1,usdPerSol,DEFAULT_RULES,now,1);
 assert.deepEqual(plan.mints,['FAST-PENDING']);
 assert.equal(plan.protectedSelected,1);
 assert.equal(plan.reservedForFreshLaunches,0,
  'Pending simulated buy is mandatory coverage, not a discovery reserve');
});
test('open pinned paper position is protected above a still-pending fast candidate',()=>{
 const open=token({mint:'OPEN',stage:'ENTRY_WATCH',
  entryPinnedAt:now-5000,paperStatus:'OPEN'});
 const pending=token({mint:'FAST-PENDING',paperStatus:'PENDING_ENTRY',
  launched:now-2000,startedTrackingAt:now-1000});
 const plan=chooseSubscriptionPlan([open,pending],1,usdPerSol,DEFAULT_RULES,now,1);
 assert.deepEqual(plan.mints,['OPEN']);
 assert.equal(plan.protectedWaiting.length,1);
 assert.equal(plan.freshnessWaiting,0,
  'Pending trade confirmation is a protected capacity conflict, not a new discovery');
});
