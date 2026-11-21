import test from 'node:test';
import assert from 'node:assert/strict';
import {observedMarketPulse,updateObservedCrossing} from '../market-pulse.mjs';
test('uses actual cumulative buys/sells rather than unavailable totals.count',()=>{
 const now=1000000,items=[
  {launched:now-5000,totals:{buys:3,sells:1},coverageGaps:0},
  {launched:now-10000,totals:{buys:0,sells:0},coverageGaps:0},
  {launched:now-4000,totals:{buys:1,sells:0},coverageGaps:1}];
 const p=observedMarketPulse(items,now,'HEALTHY');
 assert.equal(p.observedLaunches,3);assert.equal(p.observedWithTrades,2);
 assert.equal(p.observationCoveragePct,66.7);
 assert.equal(p.status,'COVERAGE_UNRELIABLE');
 assert.equal(p.entryGate,false);
});
test('only sequential observed under-to-over $10K trades count',()=>{
 const t={launched:100000,totals:{buys:2,sells:1},coverageGaps:0};
 updateObservedCrossing(t,100100,14500);
 assert.equal(t.observedTenKCrossedAt,undefined);
 updateObservedCrossing(t,100200,9000);
 updateObservedCrossing(t,100300,10200);
 assert.equal(t.observedTenKCrossedAt,100300);
 const p=observedMarketPulse([t],102000,'HEALTHY');
 assert.equal(p.indicativeTenKCrossers,1);
 assert.equal(p.observedWithTrades,1);
 assert.equal(p.status,'NO_CONFIRMED_CLUSTER');
});
test('unknown feed coverage blocks any predictive market-cycle claim',()=>{
 const p=observedMarketPulse([{launched:100,totals:{buys:1,sells:0},
  coverageGaps:0,observedTenKCrossedAt:110}],120,'STALE');
 assert.equal(p.status,'COVERAGE_UNRELIABLE');
 assert.equal(p.entryGate,false);
});
