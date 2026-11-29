import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyQuoteContext,NATIVE_SOL_QUOTE} from '../quote-context.mjs';
import {captureExecutionEvidence,reserveAssessment,assessEntryExecution,
 assessExitExecution} from '../execution.mjs';
import {tradeRecord,marketContext} from '../journal.mjs';

const mint='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
const pool='BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const trade={sol:.75,capSol:120,side:'buy',signature:'TEST_SIG'};
const sameReceipt={
 source:'pumpswap',mint,baseMint:mint,
 pool,canonicalPool:pool,isCanonicalPool:true,
 quoteMint:NATIVE_SOL_QUOTE,quoteTokenDecimals:9,
 quoteAmount:.75,solAmount:.75,marketCapSol:120,
 poolBaseReservesUi:1000000,poolQuoteReservesUi:48,
 quoteLookupDisabled:false
};
const evidence=raw=>captureExecutionEvidence(raw,trade,100,1900000000000);
const entry=raw=>assessEntryExecution({
 stakeUsd:50,fdvUsd:12000,evidence:evidence(raw)
});
test('missing provider quote flag stays UNKNOWN but corroborated SOL event supports MODEL_ONLY',()=>{
 const raw={...sameReceipt};
 assert.equal(Object.hasOwn(raw,'quoteContextResolved'),false);
 const parsed=classifyQuoteContext(raw,trade);
 assert.equal(parsed.declaration,'NOT_REPORTED');
 assert.equal(parsed.quoteContextResolved,null);
 assert.equal(parsed.modelContextEligible,true);
 assert.equal(parsed.provenance,'CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS');
 const current=entry(raw);
 assert.equal(current.status,'MODEL_ONLY');
 assert.equal(current.source,'SOURCE_CORROBORATED_NATIVE_SOL_RESERVE_SCENARIO');
 assert.equal(current.executableQuoteVerified,false);
 assert.equal(current.realOrder,false);
 assert.equal(current.evidenceAudit.contextProvenance,parsed.provenance);
 assert.equal(current.evidenceAudit.checks.executableSwapRoute,false);
 assert.equal(current.evidenceAudit.failedChecks.length,0);
 assert.equal(marketContext(raw).quoteContextResolved,null);
 const record=tradeRecord(raw,trade,mint,1900000000000,100);
 assert.equal(record.quoteContextResolved,null);
 assert.equal(record.marketContext.quoteContextResolved,null);
 assert.equal(record.quoteContextStatus,'CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS');
});
test('explicit false and quote lookup disabled cannot be upgraded by complete pool fields',()=>{
 const explicit={...sameReceipt,quoteContextResolved:false};
 const result=entry(explicit);
 assert.equal(result.status,'UNVERIFIED');
 assert.equal(result.reason,'QUOTE_CONTEXT_UNRESOLVED');
 assert.equal(result.evidenceAudit.contextFailureDetail,'PROVIDER_EXPLICITLY_UNRESOLVED');
 assert.equal(tradeRecord(explicit,trade,mint,1000,100).quoteContextResolved,false);
 const disabled=entry({...sameReceipt,quoteLookupDisabled:true});
 assert.equal(disabled.status,'UNVERIFIED');
 assert.equal(disabled.reason,'QUOTE_CONTEXT_UNRESOLVED');
 assert.equal(disabled.evidenceAudit.contextFailureDetail,
  'PROVIDER_QUOTE_LOOKUP_DISABLED');
});
test('source corroboration strictly checks source, SOL decimals, mint, reserves and amounts',()=>{
 const failures=[
  {source:'unknown'},
  {quoteMint:'USDC'},
  {quoteTokenDecimals:null},
  {pool:'OTHER_POOL'},
  {baseMint:'OTHER_BASE'},
  {isCanonicalPool:false},
  {poolQuoteReservesUi:0},
  {poolBaseReservesUi:0},
  {quoteAmount:.01},
  {marketCapSol:10},
  {quoteLookupDisabled:true}
 ];
 for(const change of failures){
  const result=entry({...sameReceipt,...change});
  assert.equal(result.status,'UNVERIFIED',JSON.stringify(change));
  assert.equal(result.executableQuoteVerified,false);
  assert.ok(result.evidenceAudit.failedChecks.length>=1,
   'Granular failure required: '+JSON.stringify(change));
 }
});
test('unreported optional pool and base identity do not impersonate a mismatch',()=>{
 const legacy={...sameReceipt,quoteContextResolved:true};
 delete legacy.pool;
 delete legacy.baseMint;
 const assessment=reserveAssessment(evidence(legacy));
 assert.equal(assessment.available,true,
  'Explicit provider true and canonical reserves still permit MODEL_ONLY');
 assert.equal(assessment.checks.reportedPoolMatchesCanonical,null);
 assert.equal(assessment.checks.baseMintMatchesObserved,null);
 assert.ok(assessment.caveats.includes('PROVIDER_POOL_ID_NOT_REPORTED'));
 assert.ok(assessment.caveats.includes('BASE_MINT_PAIR_NOT_INDEPENDENTLY_CHECKED'));
 assert.ok(!assessment.failedChecks.includes('POOL_ID_MISMATCH'));
 assert.ok(!assessment.failedChecks.includes('POOL_BASE_MINT_MISMATCH'));
 const modeled=entry(legacy);
 assert.equal(modeled.status,'MODEL_ONLY');
 assert.equal(modeled.executableQuoteVerified,false);
 assert.equal(modeled.realOrder,false);
 const wrongPool=entry({...legacy,pool:'OTHER'});
 assert.equal(wrongPool.reason,'POOL_ID_MISMATCH');
 const wrongBase=entry({...legacy,baseMint:'OTHER'});
 assert.equal(wrongBase.reason,'POOL_BASE_MINT_MISMATCH');
});
test('all independent quote/pool gate failures remain visible instead of just first',()=>{
 const raw={...sameReceipt,quoteMint:'USDC',baseMint:'NOT_TOKEN',
  pool:'OTHER',poolQuoteReservesUi:0};
 const res=entry(raw);
 assert.equal(res.status,'UNVERIFIED');
 assert.equal(res.reason,'SOL_QUOTE_NOT_CONFIRMED');
 assert.ok(res.evidenceAudit.failedChecks.includes('QUOTE_CONTEXT_UNRESOLVED'));
 assert.ok(res.evidenceAudit.failedChecks.includes('POOL_ID_MISMATCH'));
 assert.ok(res.evidenceAudit.failedChecks.includes('POOL_BASE_MINT_MISMATCH'));
 assert.ok(res.evidenceAudit.failedChecks.includes('POOL_RESERVES_MISSING_OR_INVALID'));
});
test('explicit provider true is preserved; only a reserve MODEL, never a verified fill',()=>{
 const raw={...sameReceipt,quoteContextResolved:true};
 assert.equal(entry(raw).status,'MODEL_ONLY');
 assert.equal(entry(raw).evidenceAudit.contextProvenance,'EXPLICIT_PROVIDER_TRUE');
 const sell=assessExitExecution({
  entryExecution:entry(raw),stakeUsd:50,fdvUsd:13000,fraction:1,
  evidence:captureExecutionEvidence(raw,{...trade,side:'sell'},100,1900000001000)
 });
 assert.equal(sell.status,'MODEL_ONLY');
 assert.equal(sell.realOrder,false);
 assert.equal(sell.executableQuoteVerified,false);
 assert.equal(sell.evidenceAudit.checks.executableSwapRoute,false);
});
test('virtual quote reserves require matching provider-reported effective UI liquidity',()=>{
 const partial={...sameReceipt,virtualQuoteReserves:25000000000};
 const invalid=entry(partial);
 assert.equal(invalid.status,'UNVERIFIED');
 assert.ok(invalid.evidenceAudit.failedChecks.includes(
  'EFFECTIVE_POOL_RESERVES_MISSING_WITH_VIRTUAL'));
 assert.ok(invalid.evidenceAudit.corroborationFailures.includes(
  'virtualReservesResolvable'));
 const valid={...partial,poolEffectiveQuoteReservesUi:73};
 const modeled=entry(valid);
 assert.equal(modeled.status,'MODEL_ONLY');
 assert.equal(modeled.reserveQuoteSol,73);
 const reserve=reserveAssessment(evidence(valid));
 assert.equal(reserve.quoteReserveBasis,'SOURCE_REPORTED_EFFECTIVE_RESERVE_UI');
 assert.equal(reserve.quoteReserveSol,73);
 assert.equal(modeled.executableQuoteVerified,false);
});
test('unattributed bonding curve reserves are not silently upgraded',()=>{
 const raw={...sameReceipt,source:undefined,pool:undefined,canonicalPool:null,
  isCanonicalPool:false,poolQuoteReservesUi:null,poolBaseReservesUi:null,
  vSolInBondingCurve:47,vTokensInBondingCurve:1000000};
 const q=classifyQuoteContext(raw,trade);
 assert.equal(q.modelContextEligible,false);
 const r=reserveAssessment(evidence(raw));
 assert.equal(r.available,false);
 assert.ok(r.failedChecks.includes('CANONICAL_POOL_NOT_VERIFIED'));
 assert.ok(r.failedChecks.includes('POOL_RESERVES_MISSING_OR_INVALID'));
});
