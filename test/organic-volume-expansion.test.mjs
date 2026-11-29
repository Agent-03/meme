import test from 'node:test';
import assert from 'node:assert/strict';
import {OrganicVolumeExpansion,evaluateOrganicExpansion} from '../organic-volume-expansion.mjs';
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const risk={riskStatus:'NO_CRITICAL_FLAGS_OBSERVED',riskFlags:[],unknowns:[
 'RELATED_WALLET_OWNERSHIP_UNVERIFIED','EXECUTABLE_SELL_ROUTE_UNVERIFIED'
]};
const T=220000;
const priorTimes=[30000,26000,22000,19000,16000,11000].map(x=>T-x);
const recentTimes=[4000,3000,2000,0].map(x=>T-x);
const samples=[
 ...priorTimes.map((at,i)=>({at,fdvUsd:50000,
  side:'buy',sol:0.1,wallet:'old'+i,segment:1,sequence:i+1})),
 ...recentTimes.map((at,i)=>({at,fdvUsd:i===3?52000:50100+i*150,
  side:'buy',sol:0.8,wallet:'new'+i,segment:1,sequence:i+7}))
];
test('OVE strictly uses preceding consolidated base + covered present breakout, not future price',()=>{
 const result=evaluateOrganicExpansion({at:T,fdvUsd:52000,
  samples,risk,segment:1});
 assert.equal(result.candidate,true,result.reason);
 assert.equal(result.evidence.baseHighUsd,50000);
 assert.equal(result.evidence.breakoutFdvUsd,52000);
 assert.equal(result.evidence.uniqueObservedBuyerWallets,4);
 assert.ok(result.evidence.expansionFactor>=2);
 assert.equal(evaluateOrganicExpansion({at:T,fdvUsd:52000,
  samples,risk:{riskStatus:'INCOMPLETE'},segment:1}).reason,'RISK_NOT_VERIFIED');
 assert.equal(evaluateOrganicExpansion({at:T,fdvUsd:52000,
  samples,risk,segment:1,feedHealthy:false}).reason,'SOURCE_NOT_CONFIRMED');
 assert.equal(evaluateOrganicExpansion({at:T,fdvUsd:52000,
  samples,risk,segment:2}).candidate,false);
});
test('OVE records one immutable research hypothesis, labels only future covered observations',()=>{
 const engine=new OrganicVolumeExpansion();
 for(const s of samples){
  const result=engine.observe({mint,at:s.at,fdvUsd:s.fdvUsd,
   sourceSegment:s.segment,sequence:s.sequence,
   side:s.side,sol:s.sol,wallet:s.wallet,risk});
  assert.equal(result.accepted,true);
 }
 let report=engine.summary();
 assert.equal(report.counts.signals,1);
 assert.equal(report.signals[0].fdvUsd,52000);
 assert.equal(report.signals[0].executableQuoteVerified,false);
 assert.equal(report.signals[0].status,'MONITORING');
 assert.equal(report.outcomes['30000'].n,0);
 assert.equal(report.realOrdersEnabled,false);
 engine.observe({mint,at:T+30000,fdvUsd:54000,sourceSegment:1,sequence:11,
  side:'buy',sol:0.2,wallet:'later',risk});
 report=engine.summary();
 assert.equal(report.counts.outcomes30s,1);
 assert.equal(report.signals[0].status,'MONITORING');
 engine.observe({mint,at:T+90000,fdvUsd:53000,sourceSegment:1,sequence:12,
  side:'sell',sol:0.2,wallet:'later',risk});
 report=engine.summary();
 assert.equal(report.signals[0].status,'COMPLETE');
 assert.equal(report.outcomes['30000'].n,1);
 assert.equal(report.outcomes['90000'].n,1);
 assert.ok(report.outcomes['30000'].meanObservedFdvChangePct>0);
 assert.equal(report.verifiedExecutableTrades,0);
});
test('missing follow-up within horizon does not invent 30s price or any P&L',()=>{
 const engine=new OrganicVolumeExpansion();
 for(const s of samples)
  engine.observe({mint,at:s.at,fdvUsd:s.fdvUsd,sourceSegment:1,
   sequence:s.sequence,side:s.side,sol:s.sol,wallet:s.wallet,risk});
 engine.observe({mint,at:T+55000,fdvUsd:55000,sourceSegment:1,sequence:11,
  side:'buy',sol:1,wallet:'tooLate',risk});
 const report=engine.summary();
 assert.equal(report.signals[0].outcomes['30000'].status,'UNKNOWN_NO_TIMELY_PRICE');
 assert.equal(report.outcomes['30000'].n,0);
 engine.interrupt(mint,T+60000,'COLLECTOR_DISCONNECTED');
 assert.equal(engine.summary().signals[0].status,'UNRESOLVED_GAP');
});
test('recovery never treats a pre-restart signal as continuously monitored',()=>{
 const engine=new OrganicVolumeExpansion();
 for(const s of samples)
  engine.observe({mint,at:s.at,fdvUsd:s.fdvUsd,sourceSegment:1,
   sequence:s.sequence,side:s.side,sol:s.sol,wallet:s.wallet,risk});
 const restored=OrganicVolumeExpansion.restore(engine.serialize());
 assert.equal(restored.summary().signals[0].status,'UNRESOLVED_RESTART');
 assert.equal(restored.summary().counts.unresolved,1);
 assert.equal(restored.summary().realOrdersEnabled,false);
});

test('no follow-up receipts after 90s + tolerance must expire as unresolved',()=>{
 const engine=new OrganicVolumeExpansion();
 for(const s of samples)
  engine.observe({mint,at:s.at,fdvUsd:s.fdvUsd,sourceSegment:1,
   sequence:s.sequence,side:s.side,sol:s.sol,wallet:s.wallet,risk});
 assert.equal(engine.expire(T+104999),false);
 assert.equal(engine.expire(T+105000),true);
 assert.equal(engine.summary().signals[0].status,'UNRESOLVED_NO_FUTURE_RECEIPT');
 assert.equal(engine.summary().counts.unresolved,1);
});
test('fresh high-risk evidence ends existing breakout research without claiming outcome',()=>{
 const engine=new OrganicVolumeExpansion();
 for(const s of samples)
  engine.observe({mint,at:s.at,fdvUsd:s.fdvUsd,sourceSegment:1,
   sequence:s.sequence,side:s.side,sol:s.sol,wallet:s.wallet,risk});
 engine.observe({mint,at:T+2000,fdvUsd:52000,sourceSegment:1,
  sequence:11,side:'sell',sol:0.8,wallet:'dev',
  risk:{riskStatus:'HIGH_RISK',riskFlags:['HEAVY_CREATOR_SELLING_DURING_DRAWDOWN']}});
 const report=engine.summary();
 assert.equal(report.signals[0].status,'UNRESOLVED_RISK_ALERT');
 assert.equal(report.outcomes['30000'].n,0);
 assert.equal(report.counts.unresolved,1);
});
