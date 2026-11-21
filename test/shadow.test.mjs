import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_PAPER_RULES,stepPaper,migrateLegacyPaperPosition,paperSummary} from '../paper.mjs';
import {advanceShadowLedger,summarizeShadowComparison} from '../shadow.mjs';

const T=300000,mint='ShadowTestToken';
const rules={...DEFAULT_PAPER_RULES,fastConfirmMs:0,fastMinQualifiedSamples:1,
 fastMinSampleSpacingMs:0,minSignalConfirmMs:0,minQualifiedSamples:1,
 minSampleSpacingMs:0,minPreviousBuySol3s:0,exitRequiresNextTrade:true};
const strong={coverageConfirmed:true,volumeComplete3s:true,volumeComplete5s:true,
 buySol3s:1.3,buySolPrevious3s:.8,buySol5s:4.1,sellSol5s:.5,sellSol3s:.1,
 netSol3s:1.2,uniqueBuyers3s:4,uniqueBuyers5s:4,buys5s:6,
 buyWalletConcentration5s:.3,drawdownFromObservedPeakPct:0};
const weak={...strong,buySol3s:.1,buySolPrevious3s:.8,netSol3s:.01,
 sellSol3s:.25,uniqueBuyers3s:1,buySol5s:.6,sellSol5s:.7};
const tick=(seq,at,fdv=6500,metrics=strong)=>({
 mint,seq,now:at,isNewTrade:true,tradeSide:'buy',
 fdvUsd:fdv,tracking:true,launchAt:T-1000,quoteAt:at-100,
 lastTradeAt:at,stage:'ENTRY_WATCH',entryDismissed:false,
 intelligence:{state:'PINNED_MONITORING',metrics}
});
function openPair(){
 let a=stepPaper(null,tick(1,T),rules);
 let b=stepPaper(a.position,tick(2,T+200,6500),rules);
 assert.equal(b.position.status,'OPEN');
 assert.equal(b.position.route,'FAST_VOLUME');
 const shadows=new Map();
 const init=advanceShadowLedger(shadows,b.position,tick(2,T+200,6500),rules,
  {openedOnThisTick:true});
 assert.equal(init.events[0].action,'OPEN');
 return {paper:b.position,shadows};
}
test('shadow begins with exact baseline entry and never creates another purchase',()=>{
 const {paper,shadows}=openPair();
 const p=shadows.get(mint);
 assert.equal(p.entryFdvUsd,paper.entryFdvUsd);
 assert.equal(p.openedAt,paper.openedAt);
 assert.equal(p.entrySequence,paper.entrySequence);
 assert.equal(p.units,paper.units);
 assert.equal(p.shadowRuleSnapshot.shadowEarlyExitEnabled,true);
});
test('two spaced weak-flow samples produce shadow-only intent and deferred exit',()=>{
 let {paper,shadows}=openPair();
 const one=tick(3,T+11000,6530,weak);
 paper=stepPaper(paper,one,rules).position;
 let s=advanceShadowLedger(shadows,paper,one,rules);
 assert.equal(s.position.shadowFailureSamples,1);
 assert.equal(s.position.status,'OPEN');
 const two=tick(4,T+13500,6550,weak);
 paper=stepPaper(paper,two,rules).position;
 s=advanceShadowLedger(shadows,paper,two,rules);
 assert.equal(s.position.status,'OPEN');
 assert.equal(s.position.pendingExit.reason,'EARLY_MOMENTUM_FAILURE_SHADOW');
 assert.ok(s.events.some(e=>e.action==='EXIT_INTENT'&&e.shadowOnly));
 assert.equal(paper.pendingExit,undefined);
 const fill=tick(5,T+13900,6550,weak);
 paper=stepPaper(paper,fill,rules).position;
 s=advanceShadowLedger(shadows,paper,fill,rules);
 assert.equal(s.position.status,'CLOSED');
 assert.equal(s.position.exits[0].observedFdvUsd,6550);
 assert.equal(s.position.exits[0].triggerFdvUsd,6550);
 assert.equal(paper.status,'OPEN');
 // Baseline cannot use the shadow decision; only its own later protection.
 paper=stepPaper(paper,tick(6,T+15100,4500,weak),rules).position;
 paper=stepPaper(paper,tick(7,T+15400,3500,weak),rules).position;
 assert.equal(paper.status,'CLOSED');
 const comparison=summarizeShadowComparison(new Map([[mint,paper]]),shadows);
 assert.equal(comparison.paired,1);
 assert.equal(comparison.earlyFailureExits,1);
 assert.ok(comparison.pnlDifferenceUsd>0);
 assert.equal(comparison.incomplete,0);
});
test('near-simultaneous single burst cannot count as two independent shadow confirmations',()=>{
 let {paper,shadows}=openPair();
 for(const [seq,at] of [[3,T+11000],[4,T+11001]]){
  const event=tick(seq,at,6550,weak);
  paper=stepPaper(paper,event,rules).position;
  advanceShadowLedger(shadows,paper,event,rules);
 }
 assert.equal(shadows.get(mint).shadowFailureSamples,1);
 assert.equal(shadows.get(mint).pendingExit,undefined);
});
test('legacy closed-position fields migrate without changing proceeds, pnl, exit or observed peak',()=>{
 const old={mint,status:'CLOSED',openedAt:100,closedAt:200,
  lastExitAt:200,lastExitObservedFdvUsd:9175,entryFdvUsd:6400,
  realizedProxyPnlUsd:38.084879,remainingFraction:0,
  postExitPeakObservedFdvUsd:45909,postExitPeakAt:300,exits:[{
   reason:'CONFIRMED_SELL_PRESSURE',at:200,observedFdvUsd:9175,
   proxyPnlUsd:38.084879}]};
 const upgraded=migrateLegacyPaperPosition(old);
 assert.equal(upgraded.postExitPeakObservedFdvUsd,45909);
 assert.equal(upgraded.postExitTroughObservedFdvUsd,9175);
 assert.equal(upgraded.postExitTrackingCoverage,'LEGACY_PARTIAL');
 assert.equal(upgraded.realizedProxyPnlUsd,old.realizedProxyPnlUsd);
 assert.deepEqual(upgraded.exits,old.exits);
 assert.equal(old.postExitTroughObservedFdvUsd,undefined);
 assert.equal(paperSummary(upgraded).postExitTrackingCoverage,'LEGACY_PARTIAL');
});
