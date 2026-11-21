import test from 'node:test';
import assert from 'node:assert/strict';
import {firstAlertPaperAccount,FIRST_ALERT_FUNDED_MODE,
 DEFAULT_FIRST_ALERT_ACCOUNT_RULES} from '../first-alert-account.mjs';
import {stepFirstAlert,DEFAULT_FIRST_ALERT_RULES} from '../first-alert.mjs';
import {v21PaperAccount} from '../selective-v21-account.mjs';
const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const T=100000;
const r={...DEFAULT_FIRST_ALERT_RULES,stakeUsd:50,maxEntryWaitMs:10000};
const accountRules={...DEFAULT_FIRST_ALERT_ACCOUNT_RULES};
const tick=(seq,fdv=6500,side='buy',rest={})=>({
 mint,seq,now:T+seq*200,fdvUsd:fdv,tradeSide:side,tracking:true,
 isNewTrade:true,quoteAt:T+seq*200,feedHealthy:true,
 entryDismissed:false,executionEvidence:null,...rest
});
function signal(m=mint){
 const x={...tick(1),mint:m};
 return stepFirstAlert(null,x,r,{newAlert:true,
  firstSignal:{at:x.now,capUsd:6500,setupType:'EARLY_ACCUMULATION'},
  fundingMode:FIRST_ALERT_FUNDED_MODE}).position;
}
function open(m=mint){
 const p=signal(m);
 const v=stepFirstAlert(p,{...tick(2,6600),mint:m},r);
 assert.equal(v.position.status,'OPEN');
 return v.position;
}
test('First Alert funded account is empty $1k despite historical unfunded $100 comparison',()=>{
 const historical={...open('legacy'),fundingMode:null,stakeUsd:100};
 const account=firstAlertPaperAccount(new Map([['legacy',historical]]));
 assert.equal(account.startingBalanceUsd,1000);
 assert.equal(account.availableCashUsd,1000);
 assert.equal(account.slotsAffordable,20);
 assert.equal(account.legacyUnfundedPositions,1);
 assert.equal(account.totalSpentOnEntriesUsd,0);
 assert.equal(account.canEnter,true);
});
test('future $50 First Alert entry spends account, not Selective 2.1 cash',()=>{
 const p=open();const m=new Map([[mint,p]]);
 const a=firstAlertPaperAccount(m),b=v21PaperAccount(new Map());
 assert.equal(p.stakeUsd,50);
 assert.equal(p.fundingMode,FIRST_ALERT_FUNDED_MODE);
 assert.equal(a.cashUsd,950);
 assert.equal(a.openCostBasisUsd,50);
 assert.equal(a.estimatedEquityUsd!==null,true);
 assert.equal(a.reconciliationGapUsd,0);
 assert.equal(b.cashUsd,1000);
 assert.equal(a.open,1);
 assert.equal(a.totalSpentOnEntriesUsd,50);
});
test('full $1000 cash exposure blocks 21st trade while existing 20 still monitor',()=>{
 const m=new Map();
 for(let i=0;i<20;i++){const p=open('mint'+i);m.set(p.mint,p)}
 let account=firstAlertPaperAccount(m);
 assert.equal(account.cashUsd,0);
 assert.equal(account.slotsAffordable,0);
 assert.equal(account.canEnter,false);
 const waiting=signal('mint21');
 const next=stepFirstAlert(waiting,{...tick(2),mint:'mint21'},r,
  {canFund:account.canEnter}).position;
 assert.equal(next.status,'CANCELLED');
 assert.equal(next.reason,'INSUFFICIENT_FIRST_ALERT_ACCOUNT_CASH');
 assert.equal(next.openedAt,null);
 m.set(next.mint,next);
 account=firstAlertPaperAccount(m);
 assert.equal(account.cashUsd,0);
 assert.equal(account.cancelledUnfunded,1);
 assert.equal(account.fundedPositions,21);
});
test('a sell intent does not refund funds; only a new later trade credits virtual proceeds',()=>{
 let p=open(),account=firstAlertPaperAccount(new Map([[mint,p]]));
 assert.equal(account.availableCashUsd,950);
 p=stepFirstAlert(p,tick(3,7000,'sell'),r).position;
 assert.equal(p.pendingExit.reason,'FIRST_OBSERVED_SELL');
 assert.equal(firstAlertPaperAccount([p]).availableCashUsd,950);
 assert.equal(firstAlertPaperAccount([p]).pendingExitIntents,1);
 const repeat=stepFirstAlert(p,tick(3,7500),r).position;
 assert.equal(repeat.status,'OPEN');
 assert.equal(firstAlertPaperAccount([repeat]).cashUsd,950);
 p=stepFirstAlert(repeat,tick(4,7150),r).position;
 assert.equal(p.status,'CLOSED');
 account=firstAlertPaperAccount([p]);
 assert.equal(account.open,0);
 assert.equal(account.closed,1);
 assert.ok(account.availableCashUsd>1000);
 assert.equal(account.reconciliationGapUsd,0);
 assert.equal(p.exits[0].execution.status,'UNVERIFIED');
 assert.equal(account.execution.unverifiedClosed,1);
 assert.equal(account.execution.verifiedFills,0);
});
test('interrupted monitoring leaves unresolved $50 investment reserved, equity unknown',()=>{
 let p=open();
 p=stepFirstAlert(p,tick(3,5300,'sell',{
  isNewTrade:false,tracking:false,entryDismissed:true
 }),r).position;
 assert.equal(p.status,'UNRESOLVED');
 const acc=firstAlertPaperAccount([p]);
 assert.equal(acc.cashUsd,950);
 assert.equal(acc.unresolvedCostBasisUsd,50);
 assert.equal(acc.estimatedEquityUsd,null);
 assert.equal(acc.canEnter,true);
});
test('reconstructed ledger remains identical after JSON serialization / application restart',()=>{
 let p=open();
 p=stepFirstAlert(p,tick(3,6400,'sell'),r).position;
 const persisted=JSON.parse(JSON.stringify({version:1,positions:[p]}));
 assert.deepEqual(firstAlertPaperAccount(persisted.positions),
  firstAlertPaperAccount(JSON.parse(JSON.stringify(persisted)).positions));
 assert.equal(firstAlertPaperAccount(persisted.positions).availableCashUsd,950);
 assert.equal(firstAlertPaperAccount(persisted.positions).pendingExitIntents,1);
});
test('canonical pool with >10% MODELED impact cancels a funded entry but not legacy baseline',()=>{
 const evidence={receivedAt:T+400,quoteMint:'So11111111111111111111111111111111111111112',
  quoteContextResolved:true,isCanonicalPool:true,
  canonicalPool:'pool1',baseMint:mint,observedMint:mint,
  solUsd:100,poolQuoteReservesUi:1,poolBaseReservesUi:50000,
  observedTradeSol:.1,observedTradeSide:'buy'};
 const attempt=stepFirstAlert(signal(),tick(2,6600,'buy',{
  executionEvidence:evidence
 }),r,{canFund:true,maxModeledPoolImpactPct:10});
 assert.equal(attempt.position.status,'CANCELLED');
 assert.equal(attempt.position.reason,'MODELED_POOL_IMPACT_EXCEEDS_ACCOUNT_LIMIT');
 assert.equal(attempt.position.entryFdvUsd,null);
 assert.equal(firstAlertPaperAccount([attempt.position]).cashUsd,1000);
 const legacy=stepFirstAlert(null,tick(1),r,{newAlert:true,
  firstSignal:{at:T+200,capUsd:6500}}).position;
 const comparison=stepFirstAlert(legacy,tick(2,6600,'buy',{
  executionEvidence:evidence
 }),r).position;
 assert.equal(comparison.status,'OPEN');
 assert.equal(comparison.fundingMode,null);
});
test('realistic model is separately identified as HYPOTHETICAL, not executable',()=>{
 const evidence={receivedAt:T+400,quoteMint:'So11111111111111111111111111111111111111112',
  quoteContextResolved:true,isCanonicalPool:true,
  canonicalPool:'pool1',baseMint:mint,observedMint:mint,
  solUsd:100,poolQuoteReservesUi:100,poolBaseReservesUi:50000,
  observedTradeSol:.1,observedTradeSide:'buy'};
 let p=stepFirstAlert(signal(),tick(2,6600,'buy',{
  executionEvidence:evidence
 }),r,{maxModeledPoolImpactPct:10}).position;
 assert.equal(p.status,'OPEN');
 assert.equal(p.entryExecution.status,'MODEL_ONLY');
 p=stepFirstAlert(p,tick(3,6600,'sell',{
  executionEvidence:{...evidence,receivedAt:T+600,observedTradeSide:'sell'}
 }),r).position;
 p=stepFirstAlert(p,tick(4,7000,'buy',{
  executionEvidence:{...evidence,receivedAt:T+800}
 }),r).position;
 const account=firstAlertPaperAccount([p]);
 assert.equal(p.status,'CLOSED');
 assert.equal(account.execution.modeledClosed,1);
 assert.equal(account.execution.verifiedFills,0);
 assert.ok(Number.isFinite(account.execution.modelOnlySubsetPnlUsd));
 assert.ok(Number.isFinite(account.execution.stressOnlySubsetPnlUsd));
});
