import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_PAPER_RULES,stepPaper,paperSummary} from '../paper.mjs';
const r={...DEFAULT_PAPER_RULES};
const T=200000;
const metrics={buySol3s:1.8,buySol5s:2.2,netSol3s:1.2,
 uniqueBuyers3s:5,buyWalletConcentration5s:.32,coverageConfirmed:true};
const tick=(seq,fdvUsd,at=T+seq*400,over={})=>({
 mint:'MINT',now:at,seq,isNewTrade:true,fdvUsd,tracking:true,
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
 assert.equal(stepPaper(final.position,tick(5,17000),r).events.length,0);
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
  intelligence:{state:'EXIT_WARNING',metrics}}),r);
 assert.equal(a.position.status,'CLOSED');
 assert.equal(a.position.exits[0].reason,'SELL_PRESSURE');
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
