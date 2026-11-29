import test from 'node:test';
import assert from 'node:assert/strict';
import {DipForwardValidator,registrationDigest}
 from '../dip-forward-validation.mjs';
const T=1800000000000;
const M='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const MODEL='FLOW_RECLAIM';
const config={paperRules:{startingCashUsd:1000,stakeUsd:50},
 entryRules:{reclaimBouncePct:6},forwardRules:{minClosedPerModel:10}};
function make(){
 const v=new DipForwardValidator({minClosedPerModel:10,minDistinctDays:2});
 v.register({now:T-1000,paperEventCursor:0,config});
 return v;
}
function records({n=10,profit=10,stress=8,startId=1,
 model=MODEL,startAt=T}={}){
 const events=[];
 for(let i=0;i<n;i++){
  const at=startAt+i*86400000,id='POS'+i;
  events.push({id:startId+2*i,at,
   type:'dip_paper_entry_modeled',model,positionId:id,mint:M,
   groupId:'GROUP'+i,entryFdvUsd:16000,stakeUsd:50});
  events.push({id:startId+2*i+1,at:at+1000,
   type:'dip_paper_position_closed_modeled',model,positionId:id,mint:M,
   entryAt:at,stakeUsd:50,modeledNetUsd:profit,stressNetUsd:stress});
 }
 return events;
}
test('DR8 locks a prospective config fingerprint before future receipts',()=>{
 const v=make();
 assert.equal(v.registeredAt,T-1000);
 assert.equal(v.configHash,registrationDigest(config));
 assert.equal(v.registrationEventCursor,0);
 assert.equal(v.summary().realTradingApproved,false);
 assert.equal(v.summary().models[MODEL].status,'COLLECTING_FORWARD_DATA');
 assert.equal(v.summary().models[MODEL].acceptedClosed,0);
});
test('DR8 consumes a monotone stream exactly once, without duplicate enrollment',()=>{
 const v=make(),feed=records({n:3});
 assert.equal(v.consume(feed),6);
 assert.equal(v.consume(feed),0);
 const report=v.summary();
 assert.equal(report.models[MODEL].entryCount,3);
 assert.equal(report.models[MODEL].acceptedClosed,3);
 assert.equal(report.eventsConsumed,6);
 assert.equal(report.quarantinedReason,null);
});
test('missing DR5 event ID quarantines the cohort rather than silently backfilling',()=>{
 const v=make(),feed=records({n:3});
 v.consume(feed.slice(0,2));
 v.consume(feed.slice(3));
 assert.equal(v.quarantinedReason,'DR5_EVENT_STREAM_GAP');
 assert.equal(v.summary().models[MODEL].status,'QUARANTINED');
 assert.equal(v.summary().realTradingApproved,false);
});
test('a closed position cannot be counted without its preregistered entry',()=>{
 const v=make(),feed=records({n:1});
 v.consume([feed[1]={...feed[1],id:1}]);
 assert.equal(v.quarantinedReason,'CLOSE_RECEIPT_NOT_PRE_REGISTERED_ENTRY');
});
test('rules drift after restart permanently quarantines the locked cohort',()=>{
 const v=make();
 v.consume(records({n:1}));
 const saved=JSON.parse(JSON.stringify(v.serialize({savedAt:T+100000})));
 const next=DipForwardValidator.restore(saved,{minClosedPerModel:10,minDistinctDays:2});
 next.register({now:T+200000,paperEventCursor:2,config:{
  ...config,paperRules:{startingCashUsd:1000,stakeUsd:60}
 }});
 assert.equal(next.quarantinedReason,'PRE_REGISTERED_CONFIG_CHANGED');
 assert.equal(next.summary().models[MODEL].status,'QUARANTINED');
 assert.equal(next.records[MODEL].closed.length,1);
 assert.throws(()=>DipForwardValidator.restore({version:0}),/checkpoint/);
});
test('even strong positive stress-model results only RESEARCH-qualify, never authorize actual trading',()=>{
 const v=make();
 v.consume(records({n:10,profit:10,stress:8}));
 const result=v.summary();
 const x=result.models[MODEL];
 assert.equal(x.status,'RESEARCH_QUALIFIED_MODEL_ONLY');
 assert.equal(x.acceptedClosed,10);
 assert.equal(x.distinctUtcDays,10);
 assert.equal(x.gates.minimumClosed,true);
 assert.equal(x.gates.positiveStressBootstrap,true);
 assert.equal(x.gates.positiveChronologicalFolds,true);
 assert.equal(x.approvedToTradeRealMoney,false);
 assert.equal(result.realTradingApproved,false);
 assert.equal(result.realOrdersEnabled,false);
 assert.equal(result.quarantinedReason,null);
});
test('negative stress expectancy forbids qualification regardless of gross modeled winners',()=>{
 const v=make();
 v.consume(records({n:10,profit:12,stress:-8}));
 const result=v.summary().models[MODEL];
 assert.equal(result.gates.positiveStressMean,false);
 assert.equal(result.status,'NO_PROFITABLE_MODEL_EDGE_ESTABLISHED');
 assert.equal(result.approvedToTradeRealMoney,false);
});
test('excess unresolved or low modeled-entry coverage prevents research qualification',()=>{
 const v=make();
 const feed=records({n:10,profit:10,stress:8});
 v.consume(feed);
 const id=feed.at(-1).id;
 for(let i=0;i<11;i++)v.consume([{
  id:id+i+1,type:'dip_paper_entry_blocked',
  model:MODEL,at:T+12*86400000+i,reason:'ENTRY_MODEL_UNVERIFIED'
 }]);
 const report=v.summary().models[MODEL];
 assert.equal(report.gates.sufficientModeledEntryCoverage,false);
 assert.equal(report.status,'NO_PROFITABLE_MODEL_EDGE_ESTABLISHED');
});
test('unknown registration or corrupted closed cohort fails closed',()=>{
 const v=make();
 const saved=JSON.parse(JSON.stringify(v.serialize({savedAt:T+1000})));
 saved.records[MODEL].entryReceipts=null;
 assert.throws(()=>DipForwardValidator.restore(saved),/CORRUPTED/);
});
