import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_PAPER_RULES,stepPaper,paperSummary} from '../paper.mjs';
// Existing single-tick trade-behavior tests opt out of the new timed-entry gate.
const r={...DEFAULT_PAPER_RULES,minSignalConfirmMs:0,minQualifiedSamples:1,
 minSampleSpacingMs:0,minPreviousBuySol3s:0,exitRequiresNextTrade:false};
const T=200000;
const metrics={buySol3s:1.8,buySol5s:2.2,netSol3s:1.2,
 uniqueBuyers3s:5,buyWalletConcentration5s:.32,coverageConfirmed:true};
const tick=(seq,fdvUsd,at=T+seq*400,over={})=>({
 mint:'MINT',now:at,seq,isNewTrade:true,tradeSide:'buy',fdvUsd,tracking:true,
 launchAt:T-500,quoteAt:at-500,lastTradeAt:at,entryDismissed:false,
 stage:'SAMPLING',intelligence:{state:'POTENTIAL_RUNNER',metrics},...over
});
const feed=(events)=>events.flatMap(x=>x.events);
test('first qualified signal requires NEXT trade for paper entry, never fills at observed signal price',()=>{
 const a=stepPaper(null,tick(1,6500),r);
 assert.equal(a.position.status,'PENDING_ENTRY');assert.equal(a.events[0].action,'SIGNAL');
 const same=stepPaper(a.position,{...tick(1,6600),seq:1},r);
 assert.equal(same.position.status,'PENDING_ENTRY');
 const b=stepPaper(same.position,tick(2,6680),r);
 assert.equal(b.position.status,'OPEN');
 assert.equal(b.position.entryFdvUsd,6680);
 assert.equal(b.events[0].action,'OPEN');
 assert.notEqual(b.position.entryFdvUsd,a.position.signalFdvUsd);
 assert.equal(paperSummary(b.position).realOrders,false);
});
test('paper trade takes 70% at $10k and remaining 30% at $15k with proxy costs',()=>{
 const s=stepPaper(null,tick(1,6200),r).position;
 const open=stepPaper(s,tick(2,6250),r).position;
 const mid=stepPaper(open,tick(3,10100),r);
 assert.equal(mid.position.status,'OPEN');
 assert.ok(Math.abs(mid.position.remainingFraction-.3)<1e-6);
 assert.equal(mid.events[0].exit.reason,'FIRST_TARGET');
 const final=stepPaper(mid.position,tick(4,15040),r);
 assert.equal(final.position.status,'CLOSED');
 assert.equal(final.position.remainingFraction,0);
 assert.equal(final.position.exits.length,2);
 assert.equal(final.events[0].exit.reason,'FINAL_TARGET');
 assert.ok(final.position.realizedProxyPnlUsd>0);
 assert.equal(stepPaper(final.position,tick(5,17000),r).events.filter(e=>e.action==='EXIT').length,0);
 assert.equal(stepPaper(final.position,tick(5,17000),r).position.postExitPeakObservedFdvUsd,17000);
});
test('paper stops below entry even if token never rose first; uses observed adverse quote',()=>{
 const s=stepPaper(null,tick(1,6500),r).position;
 const open=stepPaper(s,tick(2,6500),r).position;
 const a=stepPaper(open,tick(3,6300),r);
 assert.equal(a.position.status,'CLOSED');
 assert.equal(a.position.exits[0].reason,'BELOW_ENTRY');
 assert.equal(a.position.exits[0].observedFdvUsd,6300);
 assert.ok(a.position.realizedProxyPnlUsd<0);
});
test('paper exits remaining position when price returns to entry after advance',()=>{
 const s=stepPaper(null,tick(1,6400),r).position;
 const open=stepPaper(s,tick(2,6480),r).position;
 const up=stepPaper(open,tick(3,6750),r).position;
 assert.equal(up.advanced,true);
 const back=stepPaper(up,tick(4,6480),r);
 assert.equal(back.position.status,'CLOSED');
 assert.equal(back.position.exits[0].reason,'RETURNED_TO_ENTRY');
});
test('paper rejects concentrated or missing-volume entries, high FDV, and stale price',()=>{
 const repeated={...metrics,buyWalletConcentration5s:.96};
 assert.equal(stepPaper(null,tick(1,6500,T+1000,{intelligence:{state:'POTENTIAL_RUNNER',metrics:repeated}}),r).position,null);
 assert.equal(stepPaper(null,tick(1,11000),r).position,null);
 assert.equal(stepPaper(null,tick(1,6500,T+1000,{quoteAt:T-180000}),r).position,null);
 assert.equal(stepPaper(null,tick(1,6500,T+1000,{tracking:false}),r).position,null);
});
test('unconfirmed NEXT trade causes cancellation instead of fabricating a fill',()=>{
 const pending=stepPaper(null,tick(1,6500),r).position;
 const out=stepPaper(pending,tick(2,9000),r);
 assert.equal(out.position.status,'CANCELLED');
 assert.equal(out.events[0].action,'CANCEL');
 assert.equal(out.position.entryFdvUsd,null);
});
test('no paper stop or take profit can execute without a new observed trade',()=>{
 let p=stepPaper(null,tick(1,6500),r).position;
 p=stepPaper(p,tick(2,6600),r).position;
 const silence=stepPaper(p,tick(3,4000,T+10000,{isNewTrade:false,tracking:false}),r);
 assert.equal(silence.position.status,'OPEN');
 assert.equal(silence.events.length,0);
});
test('exit warning closes paper trade at next live observation; no new-order connection',()=>{
 const pending=stepPaper(null,tick(1,6450),r).position;
 const open=stepPaper(pending,tick(2,6600),r).position;
 const a=stepPaper(open,tick(3,7000,T+1200,{
  intelligence:{state:'EXIT_WARNING',metrics:{...metrics,buySol5s:.2,
   sellSol5s:1.5,sells5s:8}}}),r);
 assert.equal(a.position.status,'CLOSED');
 assert.equal(a.position.exits[0].reason,'CONFIRMED_SELL_PRESSURE');
});
test('dismissal cannot manufacture an exit price or pretend an open paper trade closed at profit',()=>{
 const pending=stepPaper(null,tick(1,6500),r).position;
 const open=stepPaper(pending,tick(2,6600),r).position;
 const result=stepPaper(open,tick(3,8000,T+4000,{isNewTrade:false,entryDismissed:true}),r);
 assert.equal(result.position.status,'UNRESOLVED');
 assert.equal(result.position.realizedProxyPnlUsd,0);
 assert.equal(result.events[0].action,'UNRESOLVED');
});
test('paper signal cannot be reused to open a second position for the same token',()=>{
 const pending=stepPaper(null,tick(1,6400),r).position;
 const open=stepPaper(pending,tick(2,6500),r).position;
 const closed=stepPaper(open,tick(3,15000),r).position;
 assert.equal(closed.status,'CLOSED');
 assert.equal(stepPaper(closed,tick(4,6450),r).events.length,0);
});


test('stale SOL/USD valuation cannot manufacture a take-profit or a protective stop fill',()=>{
 let p=stepPaper(null,tick(1,6500),r).position;
 p=stepPaper(p,tick(2,6600),r).position;
 const oldQuote=stepPaper(p,tick(3,15000,T+2200,{
  quoteAt:T-180000}),r);
 assert.equal(oldQuote.position.status,'OPEN');
 assert.equal(oldQuote.position.exits.length,0);
 assert.equal(oldQuote.events.length,0);
 const restored=stepPaper(oldQuote.position,tick(4,15100,T+2400),r);
 assert.equal(restored.position.status,'CLOSED');
 assert.equal(restored.position.exits[0].reason,'FINAL_TARGET');
});
test('an incomplete paper entry cancels on stream disconnect without a fabricated buy',()=>{
 const pending=stepPaper(null,tick(1,6500),r).position;
 const after=stepPaper(pending,tick(2,7000,T+850,{
  tracking:false,isNewTrade:false}),r);
 assert.equal(after.position.status,'CANCELLED');
 assert.equal(after.events[0].action,'CANCEL');
 assert.equal(after.position.entryFdvUsd,null);
});


test('timed entry waits three seconds and multiple eligible observations before simulated fill',()=>{
 const rules={...DEFAULT_PAPER_RULES};
 const sustained={...metrics,buySolPrevious3s:.7};
 const x=(seq,at,override={})=>tick(seq,6500,at,{
  intelligence:{state:'POTENTIAL_RUNNER',metrics:sustained},...override});
 const start=stepPaper(null,x(1,T+200),rules);
 assert.equal(start.position.status,'PENDING_ENTRY');
 assert.equal(start.events[0].action,'SIGNAL');
 const early=stepPaper(start.position,x(2,T+1100),rules);
 assert.equal(early.position.status,'PENDING_ENTRY');
 assert.equal(early.position.qualifiedSamples,2);
 const almost=stepPaper(early.position,x(3,T+3100),rules);
 assert.equal(almost.position.status,'PENDING_ENTRY');
 const later=stepPaper(almost.position,x(4,T+3400),rules);
 assert.equal(later.position.status,'OPEN');
 assert.equal(later.events[0].waitedMs,3200);
 assert.equal(later.events[0].qualifiedSamples>=2,true);
});
test('brief burst does not cause a paper purchase if later 3s buy flow vanishes',()=>{
 const rules={...DEFAULT_PAPER_RULES};
 const sustained={...metrics,buySolPrevious3s:.4};
 const initial=stepPaper(null,tick(1,6300,T+100,{
  intelligence:{state:'POTENTIAL_RUNNER',metrics:sustained}}),rules).position;
 const weak={...sustained,buySol3s:.02,buySol5s:.5,netSol3s:-.01,uniqueBuyers3s:1};
 const pending=stepPaper(initial,tick(2,6300,T+3300,{
  intelligence:{state:'PINNED_MONITORING',metrics:weak}}),rules);
 assert.equal(pending.position.status,'PENDING_ENTRY');
 assert.ok(pending.position.pendingFailures.includes('INSUFFICIENT_3S_BUY_SOL'));
 const expired=stepPaper(pending.position,tick(3,6200,T+10000,{
  intelligence:{state:'PINNED_MONITORING',metrics:weak}}),rules);
 assert.equal(expired.position.status,'CANCELLED');
 assert.equal(expired.events[0].reason,'TIMED_CONFIRMATION_EXPIRED');
 assert.ok(expired.events[0].failedChecks.includes('INSUFFICIENT_3S_BUY_SOL'));
});
test('paper entry allows independently pinned monitoring token if flow remains aligned',()=>{
 const rules={...DEFAULT_PAPER_RULES};
 const goodMetrics={...metrics,buySolPrevious3s:.6};
 let p=stepPaper(null,tick(1,6400,T+100,{
  intelligence:{state:'POTENTIAL_RUNNER',metrics:goodMetrics}}),rules).position;
 p=stepPaper(p,tick(2,6500,T+1200,{stage:'ENTRY_WATCH',
  intelligence:{state:'PINNED_MONITORING',metrics:goodMetrics}}),rules).position;
 const opened=stepPaper(p,tick(3,6550,T+3400,{stage:'ENTRY_WATCH',
  intelligence:{state:'PINNED_MONITORING',metrics:goodMetrics}}),rules);
 assert.equal(opened.position.status,'OPEN');
});
test('five-second buying dominance prevents a sticky EXIT_WARNING from closing a healthy trade',()=>{
 let p=stepPaper(null,tick(1,6500),r).position;
 p=stepPaper(p,tick(2,6600),r).position;
 const goodFlow={...metrics,buySol5s:2.4,sellSol5s:.35,
  sells5s:3,buySol3s:.7,buySolPrevious3s:1.4};
 const result=stepPaper(p,tick(3,6900,T+3000,{
  intelligence:{state:'EXIT_WARNING',metrics:goodFlow}}),r);
 assert.equal(result.position.status,'OPEN');
 assert.equal(result.events.length,0);
});
test('brief volume-down label after first profit cannot close remainder against healthy buying',()=>{
 let p=stepPaper(null,tick(1,6500),r).position;
 p=stepPaper(p,tick(2,6600),r).position;
 p=stepPaper(p,tick(3,10300),r).position;
 assert.equal(p.status,'OPEN');assert.ok(p.remainingFraction<1);
 const healthy={...metrics,buySol5s:3.2,sellSol5s:.4,sells5s:3,
  buySol3s:.7,buySolPrevious3s:2.5};
 const result=stepPaper(p,tick(4,10150,T+5000,{
  intelligence:{state:'MOMENTUM_WEAKENING',metrics:healthy}}),r);
 assert.equal(result.position.status,'OPEN');
 assert.equal(result.position.exits.length,1);
 assert.equal(result.position.remainingFraction,.3);
});
test('original entry stop and targets still work after timed entry; result explains why and where it exited',()=>{
 let p=stepPaper(null,tick(1,6500),r).position;
 p=stepPaper(p,tick(2,6600),r).position;
 const loss=stepPaper(p,tick(3,6200),r);
 const data=paperSummary(loss.position);
 assert.equal(data.status,'CLOSED');
 assert.equal(data.lastExitReason,'BELOW_ENTRY');
 assert.equal(data.lastExitObservedFdvUsd,6200);
 assert.match(data.reason,/below entry/i);
});
test('positive five-second volume prevents an arbitrary timed close at 60 seconds',()=>{
 let p=stepPaper(null,tick(1,6500),r).position;
 p=stepPaper(p,tick(2,6600),r).position;
 const healthy={...metrics,buySol5s:2,sellSol5s:.5,buySol3s:.8};
 const held=stepPaper(p,tick(3,8500,T+62000,{
  intelligence:{state:'PINNED_MONITORING',metrics:healthy}}),r);
 assert.equal(held.position.status,'OPEN');
});


test('interrupted buying resets timed confirmation; separate bursts cannot combine into a fill',()=>{
 const rules={...DEFAULT_PAPER_RULES};
 const robust={...metrics,buySolPrevious3s:.9};
 const bad={...robust,buySol3s:.02,netSol3s:-.1,buySol5s:.2};
 let p=stepPaper(null,tick(1,6200,T+100,{
  intelligence:{state:'POTENTIAL_RUNNER',metrics:robust}}),rules).position;
 p=stepPaper(p,tick(2,6350,T+1000,{
  intelligence:{state:'POTENTIAL_RUNNER',metrics:robust}}),rules).position;
 assert.equal(p.qualifiedSamples,2);
 p=stepPaper(p,tick(3,6400,T+1800,{
  intelligence:{state:'PINNED_MONITORING',metrics:bad}}),rules).position;
 assert.equal(p.qualifiedSamples,0);
 p=stepPaper(p,tick(4,6500,T+3400,{
  intelligence:{state:'PINNED_MONITORING',metrics:robust}}),rules).position;
 assert.equal(p.status,'PENDING_ENTRY');
 assert.equal(p.qualifiedSamples,1);
 const confirmed=stepPaper(p,tick(5,6650,T+4100,{
  intelligence:{state:'PINNED_MONITORING',metrics:robust}}),rules);
 assert.equal(confirmed.position.status,'OPEN');
});


test('a confirmed entry still takes first profit if the next observed FDV jumps beyond $10K',()=>{
 const pending=stepPaper(null,tick(1,6500),r).position;
 const opened=stepPaper(pending,tick(2,6600),r).position;
 const tp=stepPaper(opened,tick(3,11200),r);
 assert.equal(tp.position.status,'OPEN');
 assert.equal(tp.position.exits[0].reason,'FIRST_TARGET');
 assert.equal(tp.position.exits[0].observedFdvUsd,11200);
 assert.equal(tp.position.exits[0].fraction,0.7);
 assert.equal(tp.position.remainingFraction,0.3);
 const later=stepPaper(tp.position,tick(4,15200),r);
 assert.equal(later.position.status,'CLOSED');
 assert.equal(later.position.exits.at(-1).reason,'FINAL_TARGET');
});
test('a single gap above final $15K target closes entire paper position at next observed FDV',()=>{
 const pending=stepPaper(null,tick(1,6500),r).position;
 const opened=stepPaper(pending,tick(2,6600),r).position;
 const jump=stepPaper(opened,tick(3,16700),r);
 assert.equal(jump.position.status,'CLOSED');
 assert.equal(jump.position.exits[0].reason,'FINAL_TARGET');
 assert.equal(jump.position.exits[0].fraction,1);
 assert.equal(jump.position.exits[0].observedFdvUsd,16700);
});
test('paper entry does not chase $10K+ before any entry fill',()=>{
 const outside=stepPaper(null,tick(1,11000),r);
 assert.equal(outside.position,null);
 const candidate=stepPaper(null,tick(1,6500),r).position;
 const leap=stepPaper(candidate,tick(2,10500),r);
 assert.equal(leap.position.status,'CANCELLED');
 assert.equal(leap.events[0].reason,'FDV_ABOVE_ENTRY_BAND');
 assert.equal(leap.position.openedAt,null);
});

test('live default queues exit intent and fills only on a later observed trade',()=>{
 const rules={...r,exitRequiresNextTrade:true,exitExecutionDelayMs:500};
 let p=stepPaper(null,tick(1,6500),rules).position;
 p=stepPaper(p,tick(2,6600),rules).position;
 const trigger=stepPaper(p,tick(3,9300,T+2000,{intelligence:{state:'EXIT_WARNING',metrics:{
  ...metrics,buySol5s:.2,sellSol5s:1.6,sells5s:5}}}),rules);
 assert.equal(trigger.position.status,'OPEN');
 assert.equal(trigger.events[0].action,'EXIT_INTENT');
 assert.equal(trigger.position.realizedProxyPnlUsd,0);
 const tooEarly=stepPaper(trigger.position,tick(4,9000,T+2200),rules);
 assert.equal(tooEarly.position.status,'OPEN');
 assert.equal(tooEarly.events.length,0);
 const filled=stepPaper(tooEarly.position,tick(5,8800,T+2600),rules);
 assert.equal(filled.position.status,'CLOSED');
 assert.equal(filled.events[0].action,'EXIT');
 assert.equal(filled.position.exits[0].observedFdvUsd,8800);
 assert.equal(filled.position.exits[0].triggerFdvUsd,9300);
 assert.equal(filled.position.exits[0].waitMs,600);
});
test('closed position tracks later observed high and low without modifying realized P&L',()=>{
 const rules={...r,exitRequiresNextTrade:true};
 let p=stepPaper(null,tick(1,6500),rules).position;
 p=stepPaper(p,tick(2,6600),rules).position;
 p=stepPaper(p,tick(3,15000),rules).position;
 p=stepPaper(p,tick(4,9200),rules).position;
 assert.equal(p.status,'CLOSED');
 const originalProfit=p.realizedProxyPnlUsd;
 const low=stepPaper(p,tick(5,6800),rules);
 const high=stepPaper(low.position,tick(6,42709),rules);
 assert.equal(high.position.postExitTroughObservedFdvUsd,6800);
 assert.equal(high.position.postExitPeakObservedFdvUsd,42709);
 assert.equal(high.position.realizedProxyPnlUsd,originalProfit);
 assert.ok(high.events.some(e=>e.action==='POST_EXIT_PEAK'));
 assert.equal(high.position.exits.length,1);
});
test('one burst cannot qualify as post-exit recovery but spaced sustained samples can',()=>{
 const rules={...r,exitRequiresNextTrade:true};
 let p=stepPaper(null,tick(1,6500),rules).position;
 p=stepPaper(p,tick(2,6600),rules).position;
 p=stepPaper(p,tick(3,16000),rules).position;
 p=stepPaper(p,tick(4,8800),rules).position;
 const demand={...metrics,buySol3s:2,sellSol3s:.1,uniqueBuyers3s:5,
  buyWalletConcentration5s:.25,coverageConfirmed:true};
 const x=(seq,at)=>tick(seq,11000,at,{intelligence:{state:'POTENTIAL_RUNNER',metrics:demand}});
 let a=stepPaper(p,x(5,T+8000),rules);
 assert.equal(a.position.postExitMonitorStatus,'WATCHING');
 let b=stepPaper(a.position,x(6,T+8100),rules);
 assert.equal(b.position.postExitMonitorStatus,'WATCHING');
 let c=stepPaper(b.position,x(7,T+11200),rules);
 assert.equal(c.position.postExitMonitorStatus,'RECOVERY_CANDIDATE');
 assert.ok(c.events.some(e=>e.action==='POST_EXIT_RECOVERY'));
});
