import test from 'node:test';
import assert from 'node:assert/strict';
import {DipStructureEngine,DIP_DEPTH_LEVELS,DIP_STAGES,
 DEFAULT_DIP_STRUCTURE_RULES} from '../dip-structure.mjs';

const T=1800000000000;
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const risk=(at,status='INCOMPLETE')=>({
 researchOnly:true,at,riskStatus:status,
 riskFlags:status==='HIGH_RISK'?['MINT_AUTHORITY_ACTIVE']:[],
 cautions:[],unknowns:['EXECUTABLE_SELL_ROUTE_UNVERIFIED']
});
const make=rules=>new DipStructureEngine(rules);
const receipt=(engine,i,price,extra={})=>engine.observe({
 mint:MINT,at:T+i*240,fdvUsd:price,sourceSegment:1,sequence:i+1,
 sourceAccepted:true,coverageStatus:'CONFIRMED',feedHealthy:true,
 side:'buy',sol:1,wallet:['WalletA','WalletB','WalletC','WalletD'][i%4],
 risk:risk(T+i*240),...extra
});
const base=[10000,12000,13500,15000,18000,20000,18500,17000,
 15500,14500,14200,14300,14700,15100,15500,15800,16000,17800,20500];
function play(engine,prices=base,extra=()=>({})){
 const events=[];
 prices.forEach((cap,i)=>{
  const r=receipt(engine,i,cap,extra(i));
  events.push(...r.events);
 });
 return events;
}
test('DR3 first seen above high-cap is not an impulse without past observed low',()=>{
 const e=make();
 receipt(e,0,25000);
 assert.equal(e.totalImpulses,0);
 assert.equal(e.records.get(MINT).stage,'OBSERVING');
 const bad=receipt(e,1,30000,{sourceAccepted:false});
 assert.equal(bad.accepted,false);
 assert.equal(e.records.get(MINT).lastFdvUsd,25000);
 assert.equal(e.totalRejected,1);
 receipt(e,2,26000);
 assert.equal(e.totalImpulses,0);
 receipt(e,3,33000);
 assert.equal(e.totalImpulses,1);
 assert.equal(e.records.get(MINT).impulseLowFdvUsd,25000);
});
test('causal impulse precedes 10/15/20% depth thresholds; 30% never invented',()=>{
 const e=make();
 const events=play(e,base.slice(0,11),i=>({
  side:i>=7?'sell':'buy'
 }));
 assert.equal(events[0].type,'dip_impulse_observed');
 const impulse=events.find(x=>x.type==='dip_impulse_observed');
 assert.equal(impulse.at,T+3*240);
 assert.equal(impulse.highFdvUsd,15000);
 const levels=events.filter(x=>x.type==='dip_depth_observed')
  .map(x=>x.thresholdPct);
 assert.deepEqual(levels,[10,15,20]);
 assert.equal(e.totalEpisodes,1);
 assert.equal(e.totalReclaims,0);
 assert.equal(e.records.get(MINT).stage,'PULLBACK_OBSERVED');
 assert.equal(e.records.get(MINT).activeEpisode.maxDepthPct,29);
 assert.equal(e.depthObservations[30],0);
 assert.deepEqual(DIP_DEPTH_LEVELS,[10,15,20,30]);
});
test('price stabilization requires later distinct observed trades and time, not same low tick',()=>{
 const e=make();
 play(e,base.slice(0,13),i=>({side:i>=7&&i<=10?'sell':'buy'}));
 assert.equal(e.records.get(MINT).stage,'PULLBACK_OBSERVED');
 receipt(e,13,15100);
 assert.equal(e.records.get(MINT).stage,'STABILIZING_PRICE');
 const v=e.events.find(x=>x.type==='dip_price_stabilization_observed');
 assert.equal(v.at,T+13*240);
 assert.equal(v.postLowTrades,3);
 assert.equal(v.paperEntry,false);
 assert.equal(v.action,'OBSERVE_ONLY');
});
test('rebound with covered buy dominance yields as-of observation only, never entry',()=>{
 const e=make();
 play(e,base,i=>({side:i>=7&&i<=10?'sell':'buy'}));
 assert.equal(e.totalReclaims,1);
 const reclaim=e.events.find(x=>x.type==='dip_reclaim_observed');
 assert.equal(reclaim.at,T+14*240);
 assert.ok(reclaim.flowEvidence.postLowBuyerWallets>=2);
 assert.equal(reclaim.flowEvidence.volumeComplete,true);
 assert.equal(reclaim.flowEvidence.buyDominanceObserved,true);
 assert.equal(reclaim.flowEvidence.sellerWeakening,'REDUCED_OBSERVED_SELL_SOL');
 assert.equal(reclaim.researchOnly,true);
 assert.equal(reclaim.paperEntry,false);
 assert.equal(reclaim.controlsTrading,false);
 assert.equal(reclaim.riskAsOf.entryApproved,false);
 const ended=e.records.get(MINT).episodes[0];
 assert.equal(ended.outcome,'RETURNED_TO_PRIOR_HIGH');
 assert.equal(e.records.get(MINT).stage,'IMPULSE_OBSERVED');
 assert.equal(e.totalEpisodes,1);
 assert.equal(e.totalReclaims,1);
});
test('a price-only rebound with unknown size or wallets cannot become a flow reclaim',()=>{
 const e=make();
 play(e,base,i=>({
  side:i>=7&&i<=10?'sell':'buy',
  sol:i>10?null:1,
  wallet:i>10?'':(['A','B','C','D'][i%4])
 }));
 assert.equal(e.totalReclaims,0);
 assert.equal(e.events.filter(x=>x.type==='dip_reclaim_observed').length,0);
 const stable=e.events.find(x=>x.type==='dip_price_stabilization_observed');
 assert.ok(stable);
 assert.equal(stable.sellFlowWeakeningProxy,'UNKNOWN');
});
test('observed risk context is frozen at event time; no retroactive rug clearance',()=>{
 const e=make(),x=risk(T+3*240,'HIGH_RISK');
 for(let i=0;i<4;i++)receipt(e,i,base[i],{
  risk:i===3?x:risk(T+i*240)
 });
 const event=e.events[0];
 assert.equal(event.riskAsOf.status,'HIGH_RISK');
 assert.ok(event.riskAsOf.flags.includes('MINT_AUTHORITY_ACTIVE'));
 x.riskStatus='NO_CRITICAL_FLAGS_OBSERVED';x.riskFlags=[];
 assert.equal(event.riskAsOf.status,'HIGH_RISK');
 assert.ok(event.riskAsOf.flags.includes('MINT_AUTHORITY_ACTIVE'));
 const future=receipt(e,4,18000,{risk:risk(T+999999)});
 assert.equal(future.accepted,true);
 assert.equal(e.totalImpulses,1);
});
test('explicit coverage interruption terminates episode, never fabricates a rebound',()=>{
 const e=make();
 play(e,base.slice(0,11));
 assert.equal(e.records.get(MINT).stage,'PULLBACK_OBSERVED');
 const gap=e.interrupt(MINT,T+2700,'PROVIDER_DISCONNECTED');
 assert.ok(gap.some(x=>x.type==='dip_episode_closed'));
 assert.ok(gap.some(x=>x.type==='dip_price_segment_interrupted'));
 assert.equal(e.records.get(MINT).stage,'INTERRUPTED');
 assert.equal(e.records.get(MINT).episodes[0].outcome,'INTERRUPTED_COVERAGE');
 const later=e.observe({mint:MINT,at:T+3000,fdvUsd:23000,
  sourceSegment:2,sequence:1,sourceAccepted:true,
  coverageStatus:'CONFIRMED',feedHealthy:true,side:'buy',sol:1,
  wallet:'WalletA'});
 assert.equal(later.accepted,true);
 assert.equal(later.stage,'OBSERVING');
 assert.equal(e.totalReclaims,0);
 assert.equal(e.records.get(MINT).activeEpisode,null);
});
test('long receive gap resets price continuity even if upstream segment is unchanged',()=>{
 const e=make({maxCoveredGapMs:500});
 receipt(e,0,10000);
 receipt(e,1,13000);
 const after=receipt(e,6,20000);
 assert.ok(after.events.some(x=>x.type==='dip_price_segment_interrupted'));
 assert.equal(e.totalImpulses,0);
 assert.equal(e.records.get(MINT).stage,'OBSERVING');
 assert.equal(e.records.get(MINT).coveredSampleCount,1);
});
test('50% collapse is a danger state, not a dip-buy or seller-exhaustion signal',()=>{
 const e=make();
 const values=[10000,12000,14000,16000,19000,20000,18000,
  15000,12000,9000];
 play(e,values);
 assert.equal(e.totalCollapses,1);
 assert.equal(e.records.get(MINT).stage,'COLLAPSE_RISK');
 assert.equal(e.totalReclaims,0);
 assert.ok(e.events.some(x=>x.type==='dip_collapse_risk_observed'));
 assert.equal(e.records.get(MINT).episodes.at(-1).outcome,'COLLAPSE_RISK');
 assert.equal(e.summary({now:T+3000}).paperEntriesEnabled,false);
});
test('new low after flow reclaim invalidates earlier observed rebound',()=>{
 const e=make();
 play(e,base.slice(0,15),i=>({side:i>=7&&i<=10?'sell':'buy'}));
 assert.equal(e.records.get(MINT).stage,'RECLAIM_FLOW_OBSERVED');
 receipt(e,15,13000,{side:'sell',wallet:'WalletD'});
 assert.equal(e.records.get(MINT).stage,'PULLBACK_OBSERVED');
 assert.ok(e.events.some(x=>x.type==='dip_reclaim_later_invalidated'));
 assert.equal(e.totalReclaims,1,
  'Initial observed reclaim is historical fact, not a new trade to delete');
});
test('next distinct leg can be observed after an earlier completed rebound',()=>{
 const e=make();
 play(e,base,i=>({side:i>=7&&i<=10?'sell':'buy'}));
 receipt(e,19,21500);
 receipt(e,20,18500);
 assert.equal(e.totalEpisodes,2);
 assert.equal(e.records.get(MINT).episodeCounter,2);
 assert.equal(e.depthObservations[10],2);
 const IDs=e.events.filter(x=>x.type==='dip_pullback_observed')
  .map(x=>x.episodeId);
 assert.equal(new Set(IDs).size,2);
});
test('atomic checkpoint restore keeps earlier receipts but cuts restart continuity',()=>{
 const e=make();
 play(e,base.slice(0,11));
 const saved=JSON.parse(JSON.stringify(e.serialize({savedAt:T+2700})));
 const restored=DipStructureEngine.restore(saved);
 assert.equal(restored.totalEpisodes,1);
 assert.equal(restored.records.get(MINT).stage,'PULLBACK_OBSERVED');
 restored.markRestart(T+2900);
 assert.equal(restored.records.get(MINT).stage,'INTERRUPTED');
 assert.equal(restored.records.get(MINT).activeEpisode,null);
 assert.equal(restored.records.get(MINT).episodes[0].outcome,'INTERRUPTED_COVERAGE');
 const resumed=restored.observe({
  mint:MINT,at:T+3000,fdvUsd:30000,sourceSegment:1,sequence:1,
  sourceAccepted:true,coverageStatus:'CONFIRMED',feedHealthy:true,
  side:'buy',wallet:'WalletA',sol:1
 });
 assert.equal(resumed.accepted,true);
 assert.equal(resumed.stage,'OBSERVING');
 assert.equal(restored.totalReclaims,0);
 assert.throws(()=>DipStructureEngine.restore({version:99,records:[]}));
});
test('bounded samples and event journal preserve counters without rewinding',()=>{
 const e=make({maxSamplesPerToken:10,maxEvents:50});
 for(let i=0;i<60;i++){
  receipt(e,i,10000+100*i);
 }
 assert.ok(e.records.get(MINT).samples.length<=10);
 assert.equal(e.totalCoveredObservations,60);
 assert.equal(e.totalImpulses,1);
 const summary=e.summary({now:T+16000});
 assert.ok(summary.recentEvents.length<=50);
 assert.equal(summary.controlsTrading,false);
 assert.equal(summary.futureDataUsed,false);
 assert.deepEqual(DIP_STAGES,[
  'OBSERVING','IMPULSE_OBSERVED','PULLBACK_OBSERVED',
  'STABILIZING_PRICE','RECLAIM_FLOW_OBSERVED','COLLAPSE_RISK',
  'INTERRUPTED'
 ]);
});
test('quiet source is marked stale, never a live reclaim or safe active pattern',()=>{
 const e=make();
 play(e,base.slice(0,15),i=>({
  side:i>=7&&i<=10?'sell':'buy'
 }));
 const recent=e.summary({now:T+14*240+2000}).tokens[0];
 assert.equal(recent.evidenceFresh,true);
 const stale=e.summary({now:T+14*240+45000}).tokens[0];
 assert.equal(stale.evidenceFresh,false);
 assert.ok(stale.lastObservationAgeMs>30000);
 assert.equal(stale.stage,'RECLAIM_FLOW_OBSERVED');
 assert.equal(e.summary({now:T+14*240+45000}).paperEntriesEnabled,false);
});
test('research record cap evicts an older active episode with explicit outcome, never bypasses memory limit',()=>{
 const engine=make({maxRecords:30});
 const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ';
 for(let i=0;i<21;i++){
  const mint=alphabet[i].repeat(40)+'pump';
  const prices=[10000,12500,15000,20000,17000];
  for(let j=0;j<prices.length;j++)engine.observe({
   mint,at:T+i*10000+j*240,fdvUsd:prices[j],
   sourceSegment:1,sequence:j+1,
   sourceAccepted:true,coverageStatus:'CONFIRMED',feedHealthy:true,
   side:j>=4?'sell':'buy',sol:.5,wallet:'WalletA'
  });
 }
 assert.equal(engine.records.size,21);
 engine.rules.maxRecords=20;
 const evicted=engine.prune(T+250000);
 assert.equal(engine.records.size,20);
 assert.ok(evicted.some(x=>x.type==='dip_episode_closed'&&
  x.outcome==='RESEARCH_CAPACITY_EVICTED'));
 assert.ok(evicted.some(x=>x.type==='dip_price_segment_interrupted'&&
  x.reason==='RESEARCH_CAPACITY_EVICTED'));
 assert.equal(engine.totalEvictedRecords,1);
 assert.equal(engine.summary({now:T+250000}).counts.evictedRecords,1);
});
test('malformed receipts and configuration fail closed',()=>{
 assert.throws(()=>make({collapsePct:20}));
 assert.throws(()=>make({reclaimMinBuyers:0}));
 const e=make();
 assert.equal(receipt(e,0,10000,{feedHealthy:false}).accepted,false);
 assert.equal(receipt(e,0,10000,{sourceAccepted:false}).accepted,false);
 receipt(e,0,10000);
 assert.equal(receipt(e,0,10000).accepted,false);
 assert.equal(e.records.get(MINT).coveredSampleCount,1);
 assert.equal(e.totalRejected,3);
 assert.equal(DEFAULT_DIP_STRUCTURE_RULES.minImpulsePct,20);
});
