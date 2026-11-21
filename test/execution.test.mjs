import test from 'node:test';
import assert from 'node:assert/strict';
import {
 captureExecutionEvidence,reserveAssessment,assessEntryExecution,
 assessExitExecution,summarizeExecution
} from '../execution.mjs';
import {stepFirstAlert,firstAlertSummary,DEFAULT_FIRST_ALERT_RULES}
 from '../first-alert.mjs';
import {stepPaper,paperSummary,DEFAULT_PAPER_RULES}
 from '../paper.mjs';

const SOL='So11111111111111111111111111111111111111112';
const raw={
 quoteMint:SOL,quoteContextResolved:true,isCanonicalPool:true,
 canonicalPool:'CanonPool',poolQuoteReservesUi:20,poolBaseReservesUi:1200000
};
const trade=(sol=.0004,side='sell')=>({sol,side,signature:'tx-1'});
const evidence=(sol=.0004,side='sell')=>captureExecutionEvidence(raw,trade(sol,side),100,1000);
test('does not treat a tiny reference trade as evidence that $100 is executable',()=>{
 const entry=assessEntryExecution({
  stakeUsd:100,fdvUsd:6500,evidence:captureExecutionEvidence(
   {quoteMint:SOL,quoteContextResolved:false,isCanonicalPool:false},trade(),100,1000)
 });
 assert.equal(entry.status,'UNVERIFIED');
 assert.equal(entry.reason,'QUOTE_CONTEXT_UNRESOLVED');
 assert.ok(entry.flags.includes('TINY_REFERENCE_TRADE'));
 assert.equal(entry.model,null);
 const out=assessExitExecution({entryExecution:entry,stakeUsd:100,
  fdvUsd:11500,fraction:1,evidence:captureExecutionEvidence({},trade(),100,1200)});
 assert.equal(out.status,'UNVERIFIED');
 assert.equal(out.model,null);
});
test('same-trade canonical pool reserves support only a hypothetical model, never a verified fill',()=>{
 const entry=assessEntryExecution({stakeUsd:100,fdvUsd:6500,evidence:evidence()});
 assert.equal(entry.status,'MODEL_ONLY');
 assert.equal(entry.source,'SAME_TRADE_CANONICAL_POOL_RESERVES');
 assert.equal(entry.model.normalizedUnits>0,true);
 assert.ok(entry.flags.includes('TINY_REFERENCE_TRADE'));
 const exit=assessExitExecution({entryExecution:entry,stakeUsd:100,
  fdvUsd:8500,fraction:1,evidence:evidence()});
 assert.equal(exit.status,'MODEL_ONLY');
 assert.ok(exit.model.proceedsUsd<exit.model.grossMarkUsd);
 assert.ok(exit.stress.proceedsUsd<exit.model.proceedsUsd);
 assert.ok(exit.model.impactPct>0);
 assert.ok(exit.flags.includes('TINY_REFERENCE_TRADE'));
 assert.match(exit.note,/NOT a verified token sale/);
 const summary=summarizeExecution({
  status:'CLOSED',stakeUsd:100,entryExecution:entry,
  exits:[{execution:exit}]
 });
 assert.equal(summary.status,'MODEL_ONLY');
 assert.ok(summary.modeledRealizedPnlUsd!==null);
 assert.ok(summary.stressRealizedPnlUsd<summary.modeledRealizedPnlUsd);
});
test('requires a canonical pool, SOL quote, both reserve sides and resolved quote',()=>{
 for(const invalid of [
  {quoteMint:'USDC'}, {quoteContextResolved:false},
  {isCanonicalPool:false},{canonicalPool:null},
  {poolQuoteReservesUi:0},{poolBaseReservesUi:0}
 ]){
  const e=captureExecutionEvidence({...raw,...invalid},trade(1),100,1000);
  const a=assessEntryExecution({stakeUsd:100,fdvUsd:6500,evidence:e});
  assert.equal(a.status,'UNVERIFIED',JSON.stringify(invalid));
  assert.equal(a.model,null);
 }
});
test('pool reserve evidence with a different base mint is rejected',()=>{
 const e=captureExecutionEvidence({...raw,mint:'TokenA',baseMint:'TokenB'},
  trade(.1),100,1000);
 const a=assessEntryExecution({stakeUsd:100,fdvUsd:6500,evidence:e});
 assert.equal(a.status,'UNVERIFIED');
 assert.equal(a.reason,'POOL_BASE_MINT_MISMATCH');
});
test('no invented reserve estimate from bond curve fields or observed trade amount',()=>{
 const e=captureExecutionEvidence({
  quoteMint:SOL,quoteContextResolved:true,isCanonicalPool:true,
  canonicalPool:'X',vSolInBondingCurve:100,vTokensInBondingCurve:1000000
 },trade(200),100,1000);
 assert.equal(reserveAssessment(e).available,false);
 const entry=assessEntryExecution({stakeUsd:100,fdvUsd:6500,evidence:e});
 assert.equal(entry.status,'UNVERIFIED');
 assert.equal(entry.model,null);
});
test('partial exits require ALL pieces to be model-supported before a total is displayed',()=>{
 const entry=assessEntryExecution({stakeUsd:100,fdvUsd:6500,evidence:evidence(1)});
 const first=assessExitExecution({entryExecution:entry,stakeUsd:100,fdvUsd:10000,
  fraction:.7,evidence:evidence(.4)});
 const second=assessExitExecution({entryExecution:entry,stakeUsd:100,fdvUsd:13500,
  fraction:.3,evidence:null});
 const p={status:'CLOSED',stakeUsd:100,entryExecution:entry,
  exits:[{fraction:.7,execution:first},{fraction:.3,execution:second}]};
 const a=summarizeExecution(p);
 assert.equal(a.unverifiedExitCount,1);
 assert.equal(a.modeledExitCount,1);
 assert.equal(a.modeledRealizedPnlUsd,null);
 assert.equal(a.status,'UNVERIFIED');
 p.exits[1].execution=assessExitExecution({entryExecution:entry,stakeUsd:100,
  fdvUsd:13500,fraction:.3,evidence:evidence(1)});
 const b=summarizeExecution(p);
 assert.equal(b.modeledExitCount,2);
 assert.equal(b.status,'MODEL_ONLY');
 assert.ok(Number.isFinite(b.modeledRealizedPnlUsd));
});
test('legacy positions remain unassessed without fabrication or P&L rewrite',()=>{
 const old={mint:'a',status:'CLOSED',stakeUsd:100,entryFdvUsd:6000,
  realizedProxyPnlUsd:49.16,exits:[{observedFdvUsd:12000,proxyPnlUsd:49.16}]};
 assert.equal(summarizeExecution(old).status,'LEGACY_UNASSESSED');
 assert.equal(summarizeExecution(old).modeledRealizedPnlUsd,null);
 assert.equal(old.realizedProxyPnlUsd,49.16);
 assert.equal(paperSummary(old).execution.status,'LEGACY_UNASSESSED');
 assert.equal(paperSummary(old).realizedProxyPnlUsd,49.16);
});
test('First Alert preserves old proxy P&L while independently assessing execution',()=>{
 const T=1000,r={...DEFAULT_FIRST_ALERT_RULES},x=(seq,fdv,side,include=true)=>({
  mint:'TEST',now:T+seq*100,seq,fdvUsd:fdv,tradeSide:side,
  isNewTrade:true,tracking:true,quoteAt:T+seq*100,
  executionEvidence:include?evidence(.0004,side):null
 });
 let p=stepFirstAlert(null,x(1,6500,'buy'),r,{
  newAlert:true,firstSignal:{at:1100,capUsd:6500}}).position;
 let event=stepFirstAlert(p,x(2,6500,'buy'),r);
 p=event.position;
 assert.equal(p.entryExecution.status,'MODEL_ONLY');
 assert.equal(event.events[0].entryExecution.status,'MODEL_ONLY');
 p=stepFirstAlert(p,x(3,8000,'sell'),r).position;
 event=stepFirstAlert(p,x(4,8500,'buy'),r);
 p=event.position;
 assert.equal(p.status,'CLOSED');
 assert.equal(p.exits[0].execution.status,'MODEL_ONLY');
 assert.equal(firstAlertSummary(p).execution.status,'MODEL_ONLY');
 assert.ok(p.realizedProxyPnlUsd>0);
 assert.ok(p.exits[0].proxyPnlUsd>0);
 const fresh=summarizeExecution(p);
 assert.ok(fresh.stressRealizedPnlUsd<fresh.modeledRealizedPnlUsd);
});
test('Primary paper and its shadow can receive the exact same entry evidence',()=>{
 const T=5000,r={...DEFAULT_PAPER_RULES,fastVolumeEnabled:false,
  minSignalConfirmMs:0,minQualifiedSamples:1,minPreviousBuySol3s:0};
 const x=seq=>({
  mint:'P',now:T+seq*100,seq,fdvUsd:6500,isNewTrade:true,
  tradeSide:'buy',tracking:true,stage:'ENTRY_WATCH',
  launchAt:T,quoteAt:T,lastTradeAt:T+seq*100,
  intelligence:{state:'POTENTIAL_RUNNER',metrics:{
   volumeComplete3s:true,volumeComplete5s:true,coverageConfirmed:true,
   buySol3s:1,buySol5s:3,netSol3s:1,
   uniqueBuyers3s:4,buyWalletConcentration5s:0.4}},
  executionEvidence:evidence(.5,'buy')
 });
 let p=stepPaper(null,x(1),r).position;
 p=stepPaper(p,x(2),r).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.entryExecution.status,'MODEL_ONLY');
 const oldPnl=p.realizedProxyPnlUsd;
 assert.equal(oldPnl,0);
 assert.equal(paperSummary(p).execution.status,'UNVERIFIED'); // not CLOSED yet
});

test('a model-only exit cannot borrow reserves from a different canonical pool',()=>{
 const entry=assessEntryExecution({stakeUsd:100,fdvUsd:6500,evidence:evidence(.5,'buy')});
 const migration=captureExecutionEvidence({...raw,canonicalPool:'DifferentPool'},trade(.2),100,1500);
 const exit=assessExitExecution({entryExecution:entry,stakeUsd:100,
  fdvUsd:15000,fraction:1,evidence:migration});
 assert.equal(exit.status,'UNVERIFIED');
 assert.equal(exit.reason,'POOL_CHANGED_BETWEEN_ENTRY_AND_EXIT');
 assert.equal(exit.model,null);
 const summary=summarizeExecution({status:'CLOSED',stakeUsd:100,entryExecution:entry,
  exits:[{execution:exit}]});
 assert.equal(summary.modeledRealizedPnlUsd,null);
});
