import test from 'node:test';
import assert from 'node:assert/strict';
import {buildProfitabilitySurvival} from '../profitability-survival.mjs';

const M='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const model='FLOW_RECLAIM';
const empty=()=>({
 positions:new Map(),pending:new Map(),attempts:0,modeledEntries:0,
 closed:0,unresolved:0,
 accounts:Object.fromEntries(['FLOW_RECLAIM','RETEST_BOUNCE',
  'CONTINUATION_BREAK'].map(m=>[m,{closed:0,blocked:0,unresolved:0}]))
});
function report(p,other={}){
 return buildProfitabilitySurvival({paper:p,feedStatus:'HEALTHY',
  journalStatus:{healthy:true,hasKnownGaps:false,fullyFlushed:true},
  ...other});
}
const position=(id,status,at=1800000000000,extra={})=>({
 id,mint:M,model,groupId:'GROUP-'+id,status,entryAt:at,
 terminalAt:at+3000,stakeUsd:50,modeledNetUsd:5,stressNetUsd:3,
 exits:[],...extra
});
test('R9 refuses truncated summaries instead of pretending data coverage',()=>{
 assert.throws(()=>buildProfitabilitySurvival({paper:{positions:[]}}),
  /R9_REQUIRES_UNTRUNCATED_DR5_LEDGER/);
});
test('R9 all models fail live trading qualification even when empty',()=>{
 const r=report(empty());
 assert.equal(r.realTradingApproved,false);
 assert.equal(r.profitableEdgeEstablished,false);
 assert.equal(r.models.length,3);
 assert.ok(r.models.every(x=>!x.approvedForLiveTrading));
 assert.ok(r.models.every(x=>x.routeQuoteCoveragePct===0));
 assert.equal(r.models[0].status,'INSUFFICIENT_EVIDENCE');
});
test('R9 includes blocked and pending candidates in fill coverage denominator',()=>{
 const p=empty();
 p.positions.set('A',position('A','CLOSED'));
 p.accounts[model].closed=1;
 p.accounts[model].blocked=2;
 p.pending.set('P',{model});
 p.attempts=4;p.modeledEntries=1;p.closed=1;
 const x=report(p).models[0];
 assert.equal(x.attemptedModelCandidates,4);
 assert.equal(x.modeledEntryCoveragePct,25);
 assert.equal(x.blocked,2);assert.equal(x.pending,1);
 assert.equal(x.survivalGates.modeledEntryCoverage,false);
});
test('R9 counts unsellable unresolved or open stakes as stress writeoffs',()=>{
 const p=empty();
 p.positions.set('A',position('A','CLOSED'));
 p.positions.set('B',position('B','UNRESOLVED',1800000001000,{
  modeledNetUsd:null,stressNetUsd:null,exits:[{stressProceedsUsd:10}]
 }));
 p.positions.set('C',position('C','OPEN',1800000002000,{
  modeledNetUsd:null,stressNetUsd:null,exits:[]
 }));
 p.accounts[model].closed=1;p.accounts[model].unresolved=1;
 const x=report(p).models[0];
 assert.equal(x.modeledClosedStressNetUsd,3);
 // +3 completed, -40 partial unresolved, -50 fully open.
 assert.equal(x.pessimisticWriteoffScenarioUsd,-87);
 assert.equal(x.estimatedOpenOrUnresolvedExposureUsd,100);
 assert.equal(x.unresolvedRatePct,33.333333);
 assert.equal(x.survivalGates.pessimisticWriteoffPositive,false);
 assert.equal(x.approvedForLiveTrading,false);
});
test('R9 cannot qualify despite 100 modeled winners over many days',()=>{
 const p=empty();
 for(let i=0;i<110;i++){
  p.positions.set('C'+i,position('C'+i,'CLOSED',
   1800000000000+i*86400000,{stressNetUsd:6,modeledNetUsd:8}));
 }
 p.accounts[model].closed=110;p.closed=110;
 p.attempts=110;p.modeledEntries=110;
 const forward={models:{[model]:{status:'RESEARCH_QUALIFIED_MODEL_ONLY'}}};
 const x=report(p,{forward}).models[0];
 assert.equal(x.survivalGates.sufficientCompleted,true);
 assert.equal(x.survivalGates.distinctDays,true);
 assert.equal(x.survivalGates.dayBlockLowerPositive,true);
 assert.equal(x.survivalGates.registeredForwardQualified,true);
 assert.equal(x.survivalGates.verifiedExecutableRoundTrips,false);
 assert.equal(x.status,'RESEARCH_ONLY_NOT_EXECUTABLE');
 assert.equal(x.approvedForLiveTrading,false);
});
test('R9 refuses to turn invalid closed P&L into a profit claim',()=>{
 const p=empty();
 p.positions.set('C',position('C','CLOSED',1800000000000,
  {stressNetUsd:null}));
 p.accounts[model].closed=1;
 const x=report(p).models[0];
 assert.equal(x.status,'AUDIT_FAILED');
 assert.equal(x.modeledClosedStressNetUsd,null);
 assert.equal(x.pessimisticWriteoffScenarioUsd,null);
});
test('R9 surfaces stale feed and missing journal durability',()=>{
 const p=empty();
 const x=report(p,{
  feedStatus:'STALE',
  journalStatus:{healthy:false,hasKnownGaps:true,fullyFlushed:false}
 });
 assert.ok(x.problems.includes('JOURNAL_HEALTH_NOT_VERIFIED'));
 assert.ok(x.problems.includes('FEED_NOT_CURRENTLY_HEALTHY'));
 assert.equal(x.sourceStatus.journalComplete,false);
});
