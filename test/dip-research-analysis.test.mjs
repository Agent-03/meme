import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeDipStrategyResearch} from '../dip-research-analysis.mjs';
const T=1800000000000;
const M='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const entry=(i,model,net,stress,group='G'+i)=>({
 id:group+'|'+model,groupId:group,model,mint:M,
 stakeUsd:50,entryAt:T+i*100000,terminalAt:T+i*100000+10000,
 modeledNetUsd:net,stressNetUsd:stress,
 confirmedModelOnly:true,verifiedRealFill:false
});
const models=['FLOW_RECLAIM','RETEST_BOUNCE','CONTINUATION_BREAK'];
const fixture=(closed,metrics={})=>({
 modelClosedPositions:closed,
 accounts:Object.fromEntries(models.map(m=>[m,{
  startingCashUsd:1000,blocked:0,unresolved:0,currentOpen:0
 }])),
 metrics:{open:0,unresolved:0,blocked:0,retainedPositions:closed.length,
  ...metrics}
});
test('DR7 empty evidence never becomes zero-profit or a manufactured win rate',()=>{
 const r=analyzeDipStrategyResearch(fixture([]));
 assert.equal(r.models.length,3);
 assert.equal(r.models[0].closed,0);
 assert.equal(r.models[0].meanNetUsd,null);
 assert.equal(r.models[0].winRatePct,null);
 assert.equal(r.models[0].bootstrapStressMean.lower95Usd,null);
 assert.equal(r.validatedProfitableEdge,false);
 assert.equal(r.realTradeEvidence,false);
});
test('DR7 exact model-only closed subset excludes unresolved and unknown fills',()=>{
 const closed=[entry(1,models[0],10,7),entry(2,models[0],-5,-7),
  {...entry(3,models[0],100,85),confirmedModelOnly:false},
  {...entry(4,models[0],100,85),verifiedRealFill:true},
  {...entry(5,models[0],null,null),modeledNetUsd:null,stressNetUsd:null}];
 const r=analyzeDipStrategyResearch(fixture(closed,{unresolved:2,blocked:4}));
 const m=r.models[0];
 assert.equal(m.closed,2);
 assert.equal(m.totalModelNetUsd,5);
 assert.equal(m.totalStressNetUsd,0);
 assert.equal(m.meanNetUsd,2.5);
 assert.equal(m.winRatePct,50);
 assert.equal(m.wins,1);
 assert.equal(m.losses,1);
 assert.equal(m.explorationSampleSufficient,false);
 assert.equal(r.exclusions.unresolved,2);
 assert.equal(r.exclusions.blocked,4);
});
test('deterministic confidence ranges, outlier removal and stress get exposed without promising profits',()=>{
 const xs=[4,5,7,-3,9,10,2,-6].map((x,i)=>
  entry(i,models[0],x,x-2));
 const a=analyzeDipStrategyResearch(fixture(xs));
 const b=analyzeDipStrategyResearch(fixture(xs));
 const m=a.models[0];
 assert.deepEqual(m.bootstrapMean,b.models[0].bootstrapMean);
 assert.deepEqual(m.bootstrapStressMean,b.models[0].bootstrapStressMean);
 assert.equal(m.netWithoutLargestWinUsd,m.totalModelNetUsd-10);
 assert.ok(m.totalStressNetUsd<m.totalModelNetUsd);
 assert.ok(m.maxModeledDrawdownPct>=0);
 assert.equal(m.timeFolds.length,3);
 assert.equal(m.verifiedFills,0);
 assert.ok(m.bootstrapMean.lower95Usd!==null);
});
test('DR7 paired episode comparison only matches both models; never declares a winner',()=>{
 const xs=[
  entry(1,models[0],12,9,'SAME1'),
  entry(1,models[1],7,5,'SAME1'),
  entry(2,models[0],-10,-12,'SAME2'),
  entry(3,models[2],20,14,'DIFFERENT')
 ];
 const r=analyzeDipStrategyResearch(fixture(xs));
 const pair=r.pairComparisons.find(x=>
  x.first===models[0]&&x.second===models[1]);
 assert.equal(pair.pairedEpisodes,1);
 assert.equal(pair.averageDifferenceUsd,5);
 assert.ok(pair.caution.includes('selection-biased'));
 assert.equal(r.validatedProfitableEdge,false);
});
test('DR7 model ordering is strictly by observation close timestamps',()=>{
 const xs=[entry(2,models[0],-40,-45),entry(1,models[0],30,25),
  entry(3,models[0],15,13)];
 const r=analyzeDipStrategyResearch(fixture(xs));
 assert.equal(r.models[0].totalModelNetUsd,5);
 assert.ok(r.models[0].maxModeledDrawdownPct>0);
 assert.equal(r.models[0].timeFolds.length,3);
});
