import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_PAPER_RULES,fastVolumeFailures,paperEntryAssessment,stepPaper} from '../paper.mjs';

const NOW=100000;
// Legacy same-observation assertions intentionally exercise compatibility mode.
const r={...DEFAULT_PAPER_RULES,exitRequiresNextTrade:false};
const fastMetrics={
  coverageConfirmed:true,buySol3s:1.2,sellSol3s:.35,netSol3s:.85,
  buySol5s:3.44,sellSol5s:1.95,uniqueBuyers3s:2,uniqueBuyers5s:2,
  buys3s:3,buys5s:6,buyWalletConcentration5s:.58,
  drawdownFromObservedPeakPct:.02,buySolPrevious3s:.1,
  volumeFadeConfirmed:false
};
const obs=(seq,at,fdv=6350,metrics=fastMetrics,over={})=>({
 mint:'FAST',seq,now:at,fdvUsd:fdv,isNewTrade:true,tradeSide:'buy',
 launchAt:NOW-13000,quoteAt:at-400,lastTradeAt:at,
 tracking:true,entryDismissed:false,stage:'ENTRY_WATCH',
 intelligence:{state:'PINNED_MONITORING',metrics},...over
});
test('MLP-like 5s buy volume with only two 3s wallets is eligible on fast route but not standard',()=>{
 const x=obs(1,NOW,6350);
 const a=paperEntryAssessment(x,r);
 assert.equal(a.mode,'FAST_VOLUME');
 assert.equal(a.eligible,true);
 assert.ok(a.normalFailures.includes('INSUFFICIENT_DISTINCT_BUYERS'));
 assert.deepEqual(fastVolumeFailures(x,r),[]);
});
test('fast path waits for second observed trade and at least 650 ms, no same-tick fill',()=>{
 let p=stepPaper(null,obs(1,NOW),r);
 assert.equal(p.position.status,'PENDING_ENTRY');
 assert.equal(p.position.route,'FAST_VOLUME');
 assert.equal(p.events[0].route,'FAST_VOLUME');
 p=stepPaper(p.position,obs(2,NOW+250,6400),r);
 assert.equal(p.position.status,'PENDING_ENTRY');
 p=stepPaper(p.position,obs(3,NOW+725,6700),r);
 assert.equal(p.position.status,'OPEN');
 assert.equal(p.position.entryFdvUsd,6700);
 assert.equal(p.events[0].route,'FAST_VOLUME');
});
test('fast path rejects weak five-second buy dominance and concentrated addresses',()=>{
 const weak={...fastMetrics,sellSol5s:3.1};
 assert.ok(fastVolumeFailures(obs(1,NOW,6350,weak),r).includes('FAST_FIVE_SECOND_BUY_DOMINANCE_FAILED'));
 assert.equal(paperEntryAssessment(obs(1,NOW,6350,weak),r).eligible,false);
 const concentrated={...fastMetrics,buyWalletConcentration5s:.98};
 assert.ok(fastVolumeFailures(obs(1,NOW,6350,concentrated),r).includes('FAST_CONCENTRATED_OR_UNVERIFIED_WALLET_FLOW'));
 assert.equal(paperEntryAssessment(obs(1,NOW,6350,concentrated),r).eligible,false);
});
test('fast path cannot paper buy into drawdown or when stale or unconfirmed',()=>{
 const drawdown={...fastMetrics,drawdownFromObservedPeakPct:.2};
 assert.equal(paperEntryAssessment(obs(1,NOW,6350,drawdown),r).eligible,false);
 assert.equal(paperEntryAssessment(obs(1,NOW,6350,fastMetrics,{tracking:false}),r).eligible,false);
 assert.equal(paperEntryAssessment(obs(1,NOW,6350,fastMetrics,{quoteAt:NOW-200000}),r).eligible,false);
});
test('fast route closes pending instead of chasing a jump beyond the entry zone',()=>{
 const p=stepPaper(null,obs(1,NOW),r).position;
 const out=stepPaper(p,obs(2,NOW+240,10900),r);
 assert.equal(out.position.status,'CANCELLED');
 assert.equal(out.events[0].action,'CANCEL');
 assert.ok(out.events[0].failedChecks.includes('FAST_FDV_OUTSIDE_ENTRY_BAND'));
 assert.equal(out.position.entryFdvUsd,null);
});
test('fast candidate is optional and can be disabled without changing normal engine',()=>{
 const disabled={...r,fastVolumeEnabled:false};
 const a=paperEntryAssessment(obs(1,NOW),disabled);
 assert.equal(a.eligible,false);
 assert.equal(a.mode,null);
});
test('fast route resets confirmation when another trade no longer qualifies',()=>{
 let p=stepPaper(null,obs(1,NOW),r).position;
 p=stepPaper(p,obs(2,NOW+220,6400),r).position;
 assert.equal(p.qualifiedSamples,2);
 p=stepPaper(p,obs(3,NOW+450,6450,{...fastMetrics,buySol5s:.1}),r).position;
 assert.equal(p.qualifiedSamples,0);
 p=stepPaper(p,obs(4,NOW+800,6700),r).position;
 assert.equal(p.status,'PENDING_ENTRY');
 p=stepPaper(p,obs(5,NOW+1100,6850),r).position;
 assert.equal(p.status,'OPEN');
});
test('fast route respects no real orders and retains profit-taking and stop',()=>{
 let p=stepPaper(null,obs(1,NOW,6500),r).position;
 p=stepPaper(p,obs(2,NOW+800,6700),r).position;
 assert.equal(p.status,'OPEN');
 const good=stepPaper(p,obs(3,NOW+1500,10200),r);
 assert.equal(good.events[0].exit.reason,'FIRST_TARGET');
 assert.equal(good.position.status,'OPEN');
 const close=stepPaper(good.position,obs(4,NOW+1900,15000),r);
 assert.equal(close.position.status,'CLOSED');
 assert.equal(close.events[0].exit.reason,'FINAL_TARGET');
 assert.equal(close.events[0].paperOnly,true);
});


test('a sell transaction cannot confirm FAST_VOLUME even when old five-second buys remain strong',()=>{
 const start=stepPaper(null,obs(1,NOW,6300),r).position;
 const bad=stepPaper(start,obs(2,NOW+700,6550,fastMetrics,{tradeSide:'sell'}),r);
 assert.equal(bad.position.status,'PENDING_ENTRY');
 assert.ok(bad.position.pendingFailures.includes('FAST_REQUIRES_NEW_BUY_TRADE'));
 assert.equal(bad.position.qualifiedSamples,0);
 const next=stepPaper(bad.position,obs(3,NOW+1000,6700),r);
 assert.equal(next.position.status,'PENDING_ENTRY');
 const later=stepPaper(next.position,obs(4,NOW+1240,6810),r);
 assert.equal(later.position.status,'OPEN');
});
