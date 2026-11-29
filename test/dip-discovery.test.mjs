import test from 'node:test';
import assert from 'node:assert/strict';
import {DipDiscoveryEngine,DIP_LEVELS,applyDipHistoricalEvent}
 from '../dip-discovery.mjs';
import {chooseSubscriptionPlan,DEFAULT_RULES} from '../decision.mjs';

const T=1800000000000;
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const another='BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBpump';
const e=(rules={})=>new DipDiscoveryEngine(rules);
const tick=(engine,at,fdv,sequence=1,extra={})=>engine.trade({
 mint,at,capSol:fdv/100,solUsd:100,solUsdAt:at-20,
 confirmed:true,feedHealthy:true,sequence,
 side:'buy',sol:.5,...extra
});
const ready=engine=>engine.coverage({mint,at:T,kind:'CONFIRMED'});

test('DR1 milestones require previous covered below-level trade and distinct later trade',()=>{
 const d=e();ready(d);
 let a=tick(d,T+100,14000,1);
 assert.equal(a.events.length,0);
 a=tick(d,T+200,16000,2);
 assert.equal(a.accepted,true);
 assert.equal(a.events.filter(x=>x.type==='dip_milestone_crossed').length,1);
 assert.equal(d.records.get(mint).crossings[15000].fromFdvUsd,14000);
 assert.equal(d.records.get(mint).crossings[30000],null);
 assert.equal(d.totalFirstObservedAbove,1);
 assert.equal(d.totalCrossings[15000],1);
 assert.equal(d.candidate(mint,T+300),true);
 a=tick(d,T+300,32000,3);
 assert.equal(a.events.filter(x=>x.type==='dip_milestone_crossed').length,1);
 assert.equal(d.totalCrossings[30000],1);
 a=tick(d,T+400,65000,4);
 a=tick(d,T+500,110000,5);
 assert.deepEqual(DIP_LEVELS,[15000,30000,60000,100000]);
 for(const level of DIP_LEVELS){
  assert.ok(d.records.get(mint).crossings[level]);
  assert.equal(d.totalCrossings[level],1);
 }
 tick(d,T+600,90000,6);
 assert.ok(d.records.get(mint).segmentDrawdownPct>18);
 assert.ok(d.records.get(mint).segmentRecoveryPct>=0);
 const summary=d.summary({now:T+700});
 assert.equal(summary.counts.observedHighCap,1);
 assert.equal(summary.counts.crossings[100000],1);
 assert.equal(summary.tokens[0].latestBand,'60K_100K');
 assert.equal(summary.tokens[0].latestSegmentSamples.length,6);
 assert.equal(summary.controlsTrading,false);
 assert.equal(summary.rugRiskVerified,false);
 assert.equal(summary.paperOrders,false);
});
test('first observed above 100K is NOT a fake 15K, 30K, 60K or 100K crossing',()=>{
 const d=e();ready(d);
 const result=tick(d,T+100,110000,1);
 assert.equal(result.accepted,true);
 assert.equal(result.events.length,1);
 assert.equal(result.events[0].type,'dip_first_above_threshold');
 assert.equal(result.events[0].crossingVerified,false);
 for(const level of DIP_LEVELS)assert.equal(d.totalCrossings[level],0);
 assert.equal(d.summary({now:T+200}).tokens[0].initialAboveIsCrossing,false);
});
test('known subscription break prevents cross-gap threshold inference',()=>{
 const d=e();ready(d);
 tick(d,T+100,14000,1);
 d.coverage({mint,at:T+200,kind:'GAP',reason:'capacity_rotation'});
 d.coverage({mint,at:T+250,kind:'CONFIRMED'});
 tick(d,T+300,16000,2);
 assert.equal(d.totalCrossings[15000],0);
 tick(d,T+400,13000,3);
 tick(d,T+500,17000,4);
 assert.equal(d.totalCrossings[15000],1);
 assert.ok(d.records.get(mint).coverageGaps>=1);
 assert.equal(d.records.get(mint).segment,2);
});
test('stale SOL/USD reference or unconfirmed feed cannot manufacture a crossing',()=>{
 const d=e();ready(d);
 tick(d,T+100,14000,1);
 const stale=tick(d,T+200,16000,2,{solUsdAt:T-180000});
 assert.equal(stale.accepted,false);
 tick(d,T+300,17000,3);
 assert.equal(d.totalCrossings[15000],0);
 const bad=tick(d,T+400,30000,4,{feedHealthy:false});
 assert.equal(bad.accepted,false);
 assert.equal(d.records.get(mint).coverageStatus,'CONFIRMED',
  'Unhealthy feed must not fake a provider unsubscribe');
 // Health can recover under the SAME subscription; the first later trade
 // creates a fresh baseline and cannot bridge the unknown interval.
 const resumed=tick(d,T+500,31000,5);
 assert.equal(resumed.accepted,true);
 assert.equal(d.totalCrossings[30000],0);
});
test('trade observation gap resets price continuity even when provider ACK remains',()=>{
 const d=e({maxSegmentGapMs:1000});ready(d);
 tick(d,T+100,14000,1);
 tick(d,T+1200,18000,2);
 assert.equal(d.totalCrossings[15000],0);
 assert.ok(d.records.get(mint).coverageGaps>0);
 assert.equal(d.records.get(mint).segment,2);
});
test('candidate research eligibility expires and never promotes trading gates',()=>{
 const d=e({maxCandidateAgeMs:60000,candidateFreshMs:12000});ready(d);
 tick(d,T+100,16000,1);
 assert.equal(d.candidate(mint,T+200),true);
 assert.equal(d.candidate(mint,T+13000),false);
 tick(d,T+16000,16000,2);
 assert.equal(d.candidate(mint,T+16010),true);
 assert.equal(d.candidate(mint,T+61000),false);
 tick(d,T+70000,10000,3);
 assert.equal(d.candidate(mint,T+71000),false);
});
test('checkpoint and restart do not connect pre-restart segment prices to new values',()=>{
 const d=e();ready(d);
 tick(d,T+100,14000,1);
 const checkpoint=JSON.parse(JSON.stringify(d.serialize({
  savedAt:T+150,journalCursor:{runId:'SESSION-1',seq:12}
 })));
 const restored=DipDiscoveryEngine.restore(checkpoint);
 assert.equal(restored.records.get(mint).segmentLastFdvUsd,14000);
 restored.markRestart(T+160);
 assert.equal(restored.records.get(mint).segmentLastFdvUsd,null);
 assert.equal(restored.records.get(mint).coverageStatus,'RESTART');
 assert.equal(restored.records.get(mint).coverageGaps,1);
 restored.coverage({mint,at:T+200,kind:'CONFIRMED'});
 // A new process may restart the per-token sequence counter at one.
 tick(restored,T+300,16000,1);
 assert.equal(restored.totalCrossings[15000],0);
 assert.equal(restored.totalCoveredTrades,2);
 assert.throws(()=>DipDiscoveryEngine.restore({version:2,records:[]}));
});
test('replay from source receipts honors exact coverage and FX timestamps',()=>{
 const d=e();
 applyDipHistoricalEvent(d,{type:'launch',mint,at:T,name:'Runner'});
 applyDipHistoricalEvent(d,{type:'subscription_confirmed',mint,at:T+5});
 applyDipHistoricalEvent(d,{type:'trade',mint,at:T+100,capSol:140,
  solUsd:100,solUsdAt:T+50,seq:10,side:'buy'},'HEALTHY');
 const events=applyDipHistoricalEvent(d,{type:'trade',mint,at:T+200,
  capSol:160,solUsd:100,solUsdAt:T+199,seq:11,side:'buy'},'HEALTHY');
 assert.equal(events.filter(x=>x.type==='dip_milestone_crossed').length,1);
 applyDipHistoricalEvent(d,{type:'coverage_gap',mint,at:T+300,reason:'lost'});
 applyDipHistoricalEvent(d,{type:'subscription_confirmed',mint,at:T+350});
 const late=applyDipHistoricalEvent(d,{type:'trade',mint,at:T+400,
  capSol:310,solUsd:100,solUsdAt:T+399,seq:12,side:'buy'},'HEALTHY');
 assert.equal(late.filter(x=>x.type==='dip_milestone_crossed').length,0);
 assert.equal(d.totalCrossings[30000],0);
});
test('maximum observation buffer bounds memory without changing aggregate milestone count',()=>{
 const d=e({maxSamplesPerToken:10,maxRecords:20});ready(d);
 for(let i=1;i<=35;i++)
  tick(d,T+i*200,14000+i*200,i);
 assert.equal(d.records.get(mint).samples.length,10);
 assert.equal(d.totalCrossings[15000],1);
 assert.equal(d.records.get(mint).acceptedTrades,35);
});
test('optional high-cap slot never steals protected trades or fresh discovery reserve',()=>{
 const rules={...DEFAULT_RULES,focusMode:true,
  highCapResearchEnabled:true,highCapResearchSlots:1};
 const make=(mint,props={})=>({
  mint,stage:'MONITORING',entryDismissed:false,tracking:false,
  launched:T-9000,startedTrackingAt:T-8500,
  capSol:120,entryPinnedAt:null,...props
 });
 const open=make('OPEN',{firstAlertStatus:'OPEN',tracking:true});
 const fresh=make('FRESH',{stage:'QUEUED',launched:T-300,startedTrackingAt:null});
 const research=make('DIP',{stage:'REJECTED',dipResearchEligible:true,
  dipResearchLastCoveredAt:T-100,tracking:true,capSol:170});
 const other=make('OTHER',{stage:'MONITORING'});
 const plan=chooseSubscriptionPlan([open,fresh,research,other],3,
  100,rules,T,1);
 assert.deepEqual(new Set(plan.mints),new Set(['OPEN','FRESH','DIP']));
 assert.equal(plan.highCapResearch.selected,1);
 assert.equal(plan.protectedSelected,1);
 assert.equal(plan.reservedForFreshLaunches,1);
 assert.equal(plan.capacity,3);
 assert.ok(plan.mints.length<=3);
 const scarce=chooseSubscriptionPlan([open,fresh,research,other],2,100,
  rules,T,1);
 assert.ok(!scarce.mints.includes('DIP'));
 assert.equal(scarce.highCapResearch.selected,0);
 const original=chooseSubscriptionPlan([open,fresh,research,other],3,100,
  DEFAULT_RULES,T,1);
 assert.equal(original.highCapResearch.selected,0);
 assert.ok(!original.mints.includes('DIP'));
});
test('DR1 slot count zero forbids otherwise ineligible rejected highcap research tokens',()=>{
 const make=(mint,props={})=>({
  mint,stage:'REJECTED',tracking:false,entryDismissed:false,
  launched:T-30000,startedTrackingAt:T-29000,
  capSol:260,dipResearchEligible:true,dipResearchLastCoveredAt:T,
  ...props
 });
 const normal=make('NORMAL',{stage:'MONITORING',dipResearchEligible:false,
  capSol:60});
 const planned=chooseSubscriptionPlan([make('DIP1'),make('DIP2'),normal],
  3,100,{...DEFAULT_RULES,focusMode:true,
   highCapResearchEnabled:true,highCapResearchSlots:0},T,0);
 assert.equal(planned.highCapResearch.selected,0);
 assert.ok(!planned.mints.includes('DIP1'));
 assert.ok(!planned.mints.includes('DIP2'));
 assert.ok(planned.mints.includes('NORMAL'));
 const one=chooseSubscriptionPlan([make('DIP1'),make('DIP2'),normal],
  3,100,{...DEFAULT_RULES,focusMode:true,
   highCapResearchEnabled:true,highCapResearchSlots:1},T,0);
 assert.equal(one.highCapResearch.selected,1);
 assert.equal(one.mints.filter(x=>x.startsWith('DIP')).length,1);
});
test('optional pin headroom is kept ahead of highcap research, no subscription overbudget',()=>{
 const rules={...DEFAULT_RULES,focusMode:true,
  highCapResearchEnabled:true,highCapResearchSlots:1};
 const pinned={
  mint:'PIN',stage:'ENTRY_WATCH',tracking:false,
  entryPinnedAt:T-1000,entryDismissed:false,
  launched:T-40000,capSol:95
 };
 const research={
  mint:'DIP',stage:'REJECTED',tracking:false,
  dipResearchEligible:true,dipResearchLastCoveredAt:T,
  launched:T-30000,entryDismissed:false,capSol:200
 };
 const plan=chooseSubscriptionPlan([pinned,research],1,100,rules,T,0);
 assert.equal(plan.highCapResearch.selected,0);
 assert.deepEqual(plan.mints,['PIN']);
});
