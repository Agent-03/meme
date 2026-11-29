import {classifyQuoteContext,NATIVE_SOL_QUOTE} from './quote-context.mjs';
// Shared, research-only execution-quality model.
// IMPORTANT: An FDV observation is NOT a tradable quote. A tiny trade is NOT
// evidence that a $100 order could have filled at the same valuation.
// Reserve estimates are hypothetical constant-product scenarios, never verified fills.
const SOL=NATIVE_SOL_QUOTE;
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const rounded=x=>finite(x)?Math.round((x+Number.EPSILON)*1e6)/1e6:null;
export const EXECUTION_MODEL_VERSION=1;
export const DEFAULT_EXECUTION_RULES=Object.freeze({
 stressReserveFraction:0.5,stressExtraSlippageBps:300,
 tinyReferenceFraction:0.01,smallReferenceFraction:0.10,
 largeRelativePoolFraction:0.10
});
// Use only exact observed trade fields. Never infer pool reserves from
// the size of the last trade or the token's market capitalization.
export function captureExecutionEvidence(raw,trade,solUsd,receivedAt){
 if(!raw||!trade)return null;
 const quoteMint=typeof raw.quoteMint==='string'?raw.quoteMint:null;
 const quoteAudit=classifyQuoteContext(raw,trade);
 const poolQuoteReservesUi=raw.poolQuoteReservesUi;
 const poolBaseReservesUi=raw.poolBaseReservesUi;
 return {
  receivedAt,quoteMint,solUsd:positive(solUsd)?solUsd:null,
  observedTradeSol:finite(trade.sol)&&trade.sol>=0?trade.sol:null,
  observedTradeSide:trade.side||null,
  signature:typeof trade.signature==='string'?trade.signature:null,
  quoteContextResolved:quoteAudit.quoteContextResolved,
  quoteContextStatus:quoteAudit.status,
  contextProvenance:quoteAudit.provenance,
  modelContextEligible:quoteAudit.modelContextEligible,
  contextCorroborationFailures:quoteAudit.corroborationFailures,
  quoteLookupDisabled:raw.quoteLookupDisabled===true,
  quoteTokenDecimals:Number.isInteger(raw.quoteTokenDecimals)?
   raw.quoteTokenDecimals:null,
  observedSource:typeof raw.source==='string'?raw.source:null,
  reportedPool:typeof raw.pool==='string'?raw.pool:null,
  observedQuoteAmount:finite(raw.quoteAmount)?raw.quoteAmount:null,
  observedMarketCapSol:positive(raw.marketCapSol)?raw.marketCapSol:null,
  isCanonicalPool:raw.isCanonicalPool===true,
  canonicalPool:typeof raw.canonicalPool==='string'?raw.canonicalPool:null,
  baseMint:typeof raw.baseMint==='string'?raw.baseMint:null,
  observedMint:typeof raw.mint==='string'?raw.mint:null,
  poolQuoteReservesUi:positive(poolQuoteReservesUi)?poolQuoteReservesUi:null,
  poolEffectiveQuoteReservesUi:positive(raw.poolEffectiveQuoteReservesUi)?
   raw.poolEffectiveQuoteReservesUi:null,
  virtualQuoteReserves:finite(raw.virtualQuoteReserves)?
   raw.virtualQuoteReserves:null,
  poolBaseReservesUi:positive(poolBaseReservesUi)?poolBaseReservesUi:null,
  // These are intentionally not treated as confirmed AMM liquidity: curve
  // reserve semantics and token decimals are not independently validated.
  bondingCurveSol:positive(raw.vSolInBondingCurve)?raw.vSolInBondingCurve:null,
  bondingCurveToken:positive(raw.vTokensInBondingCurve)?raw.vTokensInBondingCurve:null
 };
}
export function reserveAssessment(evidence){
 // Check every independent requirement, not just the first failure.
 // MODEL_ONLY means a hypothetical pool-reserve scenario, not a buy/sell route.
 const contextStatus=evidence?.quoteContextStatus||
  (evidence?.quoteContextResolved===true?'EXPLICIT_PROVIDER_TRUE':
   evidence?.quoteContextResolved===false?'EXPLICIT_PROVIDER_FALSE':
    'UNATTESTED_PROVIDER_FIELDS');
 const quotedSol=evidence?.quoteMint===SOL;
 const eligibleContext=!!evidence&&evidence.quoteContextResolved!==false&&
  evidence.quoteLookupDisabled!==true&&
  (evidence.quoteContextResolved===true||
   (contextStatus==='CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS'&&
    evidence.modelContextEligible===true));
 const canonical=!!evidence&&evidence.isCanonicalPool===true&&
  typeof evidence.canonicalPool==='string'&&
  evidence.canonicalPool.trim().length>0;
 const poolComparable=typeof evidence?.reportedPool==='string'&&
  evidence.reportedPool.trim().length>0;
 const baseComparable=typeof evidence?.baseMint==='string'&&
  evidence.baseMint.length>0&&typeof evidence?.observedMint==='string'&&
  evidence.observedMint.length>0;
 // Older explicitly attested fixtures can be modeled if a field is absent,
 // but never present the missing comparison as a successful independent check.
 const poolMatch=!!evidence&&(!poolComparable||
  evidence.canonicalPool===evidence.reportedPool);
 const baseMatch=!!evidence&&(!baseComparable||
  evidence.baseMint===evidence.observedMint);
 const virtualPresent=finite(evidence?.virtualQuoteReserves)&&
  evidence.virtualQuoteReserves!==0;
 const effectiveUi=positive(evidence?.poolEffectiveQuoteReservesUi)?
  evidence.poolEffectiveQuoteReservesUi:null;
 // PumpSwap prices against effective reserves when virtual quote reserves
 // exist. Never model the raw quote vault as if it were effective liquidity.
 const effectiveValid=!virtualPresent||effectiveUi!==null;
 const validReserves=!!evidence&&positive(evidence.poolQuoteReservesUi)&&
  positive(evidence.poolBaseReservesUi)&&effectiveValid;
 const quoteReserveUi=effectiveUi??evidence?.poolQuoteReservesUi;
 const validSolUsd=!!evidence&&positive(evidence.solUsd);
 const checks={
  sameTradeEvidence:!!evidence,
  nativeSolQuote:quotedSol,
  sourceQuoteContext:eligibleContext,
  canonicalPool:canonical,
  reportedPoolMatchesCanonical:poolComparable?poolMatch:null,
  baseMintMatchesObserved:baseComparable?baseMatch:null,
  positiveSameTradeReserves:validReserves,
  virtualQuoteReservesReconciled:effectiveValid,
  usdConversion:validSolUsd,
  // Future work: independently obtain a route quote for exact notional,
  // block slot and buy/sell direction. Never mark that here.
  executableSwapRoute:false
 };
 const failures=[];
 if(!checks.sameTradeEvidence)failures.push('NO_SAME_TRADE_RESERVE_EVIDENCE');
 if(!checks.nativeSolQuote)failures.push('SOL_QUOTE_NOT_CONFIRMED');
 if(!checks.sourceQuoteContext)failures.push('QUOTE_CONTEXT_UNRESOLVED');
 if(!checks.canonicalPool)failures.push('CANONICAL_POOL_NOT_VERIFIED');
 // A missing optional provider field is not evidence of a mismatch.
 // null => comparison unavailable, false => observed contradiction.
 // Preserve the missing-field caveat, but only fail on explicit disagreement.
 if(checks.reportedPoolMatchesCanonical===false)
  failures.push('POOL_ID_MISMATCH');
 if(checks.baseMintMatchesObserved===false)
  failures.push('POOL_BASE_MINT_MISMATCH');
 if(!checks.positiveSameTradeReserves)
  failures.push('POOL_RESERVES_MISSING_OR_INVALID');
 if(!checks.virtualQuoteReservesReconciled)
  failures.push('EFFECTIVE_POOL_RESERVES_MISSING_WITH_VIRTUAL');
 if(!checks.usdConversion)failures.push('USD_CONVERSION_UNAVAILABLE');
 const contextFailureDetail=!eligibleContext?
  contextStatus==='EXPLICIT_PROVIDER_FALSE'?'PROVIDER_EXPLICITLY_UNRESOLVED':
  evidence?.quoteLookupDisabled?'PROVIDER_QUOTE_LOOKUP_DISABLED':
  contextStatus==='INVALID_PROVIDER_FLAG'?'INVALID_PROVIDER_QUOTE_FLAG':
  'NO_EXPLICIT_OR_CORROBORATED_SOL_QUOTE_CONTEXT':null;
 const audit={
  contextStatus,contextProvenance:evidence?.contextProvenance||
   (eligibleContext?'EXPLICIT_PROVIDER_TRUE':'UNVERIFIED'),
  contextFailureDetail,
  corroborationFailures:evidence?.contextCorroborationFailures??[],
  checks,failedChecks:failures,
  caveats:[
   ...(!poolComparable?['PROVIDER_POOL_ID_NOT_REPORTED']:[]),
   ...(!baseComparable?['BASE_MINT_PAIR_NOT_INDEPENDENTLY_CHECKED']:[])
  ],
  executableQuoteVerified:false,actualFillVerified:false,
  executionLimitations:['NO_SIZE_SPECIFIC_SWAP_QUOTE',
   'POOL_RESERVES_PROVIDER_REPORTED_NOT_INDEPENDENTLY_VERIFIED',
   'NO_VERIFIED_BUY_AND_SELL_ROUTE']
 };
 const available=failures.length===0;
 if(!available)return {available:false,reason:failures[0],...audit};
 return {
  available:true,reason:null,...audit,
  quoteReserveUsd:quoteReserveUi*evidence.solUsd,
  quoteReserveSol:quoteReserveUi,
  quoteReserveBasis:effectiveUi!==null?
   'SOURCE_REPORTED_EFFECTIVE_RESERVE_UI':'SOURCE_REPORTED_VAULT_RESERVE_UI',
  pool:evidence.canonicalPool,
  source:contextStatus==='CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS'?
   'SOURCE_CORROBORATED_NATIVE_SOL_RESERVE_SCENARIO':
   'SAME_TRADE_CANONICAL_POOL_RESERVES',
  caveat:'Only a source-reported same-trade reserve scenario. Pool state, exact route, fills and sellability are NOT independently verified.'
 };
}
function diagnostic(evidence,notionalUsd,rules){
 const referenceUsd=positive(evidence?.solUsd)&&finite(evidence?.observedTradeSol)?
  evidence.observedTradeSol*evidence.solUsd:null;
 const referenceFraction=positive(notionalUsd)&&referenceUsd!==null?
  referenceUsd/notionalUsd:null;
 const flags=[];
 if(referenceFraction!==null){
  if(referenceFraction<rules.tinyReferenceFraction)
   flags.push('TINY_REFERENCE_TRADE');
  else if(referenceFraction<rules.smallReferenceFraction)
   flags.push('SMALL_REFERENCE_TRADE');
 }
 return {referenceTradeUsd:rounded(referenceUsd),
  referenceTradeFraction:rounded(referenceFraction),
  referenceTradeSide:evidence?.observedTradeSide??null,
  observedAt:evidence?.receivedAt??null,
  flags};
}
function modelEntry({stakeUsd,fdvUsd,reserveUsd,entrySlippageBps,feeBpsPerSide,
 stressExtraSlippageBps=0}){
 const costFactor=(entrySlippageBps+feeBpsPerSide+stressExtraSlippageBps)/10000;
 if(costFactor>=1||!positive(reserveUsd))return null;
 const netInputUsd=stakeUsd*(1-costFactor);
 const impactPct=netInputUsd/(reserveUsd+netInputUsd);
 const normalizedUnits=netInputUsd/(fdvUsd*(1+netInputUsd/reserveUsd));
 return {normalizedUnits,estimatedEntryMarkUsd:netInputUsd/(1+netInputUsd/reserveUsd),
  priceImpactFraction:impactPct,notionalToReserve:netInputUsd/reserveUsd};
}
function modelExit({normalizedUnits,fdvUsd,fraction,reserveUsd,exitSlippageBps,
 feeBpsPerSide,stressExtraSlippageBps=0}){
 if(!positive(normalizedUnits)||!positive(reserveUsd))return null;
 const grossMarkUsd=normalizedUnits*fdvUsd*fraction;
 const impactPct=grossMarkUsd/(reserveUsd+grossMarkUsd);
 const sellGrossUsd=grossMarkUsd/(1+grossMarkUsd/reserveUsd);
 const costFactor=(exitSlippageBps+feeBpsPerSide+stressExtraSlippageBps)/10000;
 if(costFactor>=1)return null;
 return {proceedsUsd:sellGrossUsd*(1-costFactor),grossMarkUsd,
  priceImpactFraction:impactPct,notionalToReserve:grossMarkUsd/reserveUsd};
}
export function assessEntryExecution({
 stakeUsd,fdvUsd,evidence,entrySlippageBps=100,feeBpsPerSide=30,
 rules=DEFAULT_EXECUTION_RULES
}={}){
 const obs=diagnostic(evidence,stakeUsd,rules);
 const reserve=reserveAssessment(evidence);
 const entry={version:EXECUTION_MODEL_VERSION,status:'UNVERIFIED',side:'BUY',
  observedFdvUsd:positive(fdvUsd)?fdvUsd:null,
  notionalUsd:positive(stakeUsd)?stakeUsd:null,
  ...obs,source:reserve.source??null,reason:reserve.reason??null,
  canonicalPool:reserve.pool??null,
  reserveQuoteSol:reserve.quoteReserveSol??null,
  evidenceAudit:{
   contextStatus:reserve.contextStatus,
   contextProvenance:reserve.contextProvenance,
   contextFailureDetail:reserve.contextFailureDetail,
   corroborationFailures:reserve.corroborationFailures,
   checks:reserve.checks,failedChecks:reserve.failedChecks,
   caveats:reserve.caveats,executionLimitations:reserve.executionLimitations
  },
  executableQuoteVerified:false,realOrder:false,
  model:null,stress:null,
  note:'Neither FDV nor the observed reference trade is an executable buy quote.'};
 if(!positive(stakeUsd)||!positive(fdvUsd)){
  entry.reason='INVALID_STAKE_OR_FDV';return entry;
 }
 if(!reserve.available)return entry;
 const base=modelEntry({stakeUsd,fdvUsd,reserveUsd:reserve.quoteReserveUsd,
  entrySlippageBps,feeBpsPerSide});
 const stress=modelEntry({stakeUsd,fdvUsd,
  reserveUsd:reserve.quoteReserveUsd*rules.stressReserveFraction,
  entrySlippageBps,feeBpsPerSide,stressExtraSlippageBps:rules.stressExtraSlippageBps});
 if(!base||!stress){entry.reason='INVALID_IMPACT_SCENARIO';return entry}
 entry.status='MODEL_ONLY';entry.reason='HYPOTHETICAL_CANONICAL_POOL_SCENARIO';
 entry.model={normalizedUnits:base.normalizedUnits,
  markValueUsd:rounded(base.estimatedEntryMarkUsd),
  impactPct:rounded(base.priceImpactFraction*100),
  notionalToReserve:rounded(base.notionalToReserve)};
 entry.stress={normalizedUnits:stress.normalizedUnits,
  markValueUsd:rounded(stress.estimatedEntryMarkUsd),
  impactPct:rounded(stress.priceImpactFraction*100)};
 entry.flags=[...entry.flags,
  ...(base.notionalToReserve>rules.largeRelativePoolFraction?['ORDER_LARGE_RELATIVE_TO_POOL']:[])];
 entry.note='MODEL_ONLY: provider-reported reserve scenario ('+
  reserve.contextProvenance+'), NOT a quote, fill or sale. Fees, spread, latency and sellability remain unverified.';
 return entry;
}
export function assessExitExecution({
 entryExecution,stakeUsd,fdvUsd,fraction=1,evidence,
 exitSlippageBps=100,feeBpsPerSide=30,rules=DEFAULT_EXECUTION_RULES
}={}){
 const notionalUsd=positive(entryExecution?.model?.normalizedUnits)&&positive(fdvUsd)?
  entryExecution.model.normalizedUnits*fdvUsd*fraction:
  positive(stakeUsd)&&positive(entryExecution?.observedFdvUsd)&&positive(fdvUsd)?
   stakeUsd*fraction*fdvUsd/entryExecution.observedFdvUsd:
   positive(stakeUsd)?stakeUsd*fraction:null;
 const obs=diagnostic(evidence,notionalUsd,rules);
 const reserve=reserveAssessment(evidence);
 const exit={version:EXECUTION_MODEL_VERSION,status:'UNVERIFIED',side:'SELL',
  observedFdvUsd:positive(fdvUsd)?fdvUsd:null,
  fraction,estimatedReferenceNotionalUsd:rounded(notionalUsd),
  ...obs,source:reserve.source??null,reason:reserve.reason??null,
  canonicalPool:reserve.pool??null,
  reserveQuoteSol:reserve.quoteReserveSol??null,
  evidenceAudit:{
   contextStatus:reserve.contextStatus,
   contextProvenance:reserve.contextProvenance,
   contextFailureDetail:reserve.contextFailureDetail,
   corroborationFailures:reserve.corroborationFailures,
   checks:reserve.checks,failedChecks:reserve.failedChecks,
   caveats:reserve.caveats,executionLimitations:reserve.executionLimitations
  },
  executableQuoteVerified:false,realOrder:false,
  model:null,stress:null,
  note:'Observed trade price/FDV does not prove this position could be sold.'};
 if(!positive(fdvUsd)||!positive(fraction)){exit.reason='INVALID_EXIT_INPUT';return exit}
 if(!entryExecution||entryExecution.status!=='MODEL_ONLY'||
  !positive(entryExecution.model?.normalizedUnits)||
  !positive(entryExecution.stress?.normalizedUnits)){
  exit.reason='ENTRY_EXECUTION_UNVERIFIED';return exit;
 }
 if(!reserve.available)return exit;
 if(reserve.pool!==entryExecution.canonicalPool){
  exit.reason='POOL_CHANGED_BETWEEN_ENTRY_AND_EXIT';
  return exit;
 }
 const base=modelExit({normalizedUnits:entryExecution.model.normalizedUnits,
  fdvUsd,fraction,reserveUsd:reserve.quoteReserveUsd,
  exitSlippageBps,feeBpsPerSide});
 const stress=modelExit({normalizedUnits:entryExecution.stress.normalizedUnits,
  fdvUsd,fraction,reserveUsd:reserve.quoteReserveUsd*rules.stressReserveFraction,
  exitSlippageBps,feeBpsPerSide,stressExtraSlippageBps:rules.stressExtraSlippageBps});
 if(!base||!stress){exit.reason='INVALID_IMPACT_SCENARIO';return exit}
 exit.status='MODEL_ONLY';exit.reason='HYPOTHETICAL_CANONICAL_POOL_SCENARIO';
 exit.model={proceedsUsd:rounded(base.proceedsUsd),
  grossMarkUsd:rounded(base.grossMarkUsd),
  impactPct:rounded(base.priceImpactFraction*100),
  notionalToReserve:rounded(base.notionalToReserve)};
 exit.stress={proceedsUsd:rounded(stress.proceedsUsd),
  impactPct:rounded(stress.priceImpactFraction*100)};
 exit.flags=[...exit.flags,
  ...(base.notionalToReserve>rules.largeRelativePoolFraction?['ORDER_LARGE_RELATIVE_TO_POOL']:[])];
 exit.note='MODELED ONLY: proceeds assume constant-product reserves and hypothetical costs, NOT a verified token sale.';
 return exit;
}
export function summarizeExecution(position){
 if(!position)return null;
 const entry=position.entryExecution??null;
 const exits=Array.isArray(position.exits)?position.exits:[];
 const complete=position.status==='CLOSED'&&exits.length>0;
 const modeledExits=exits.filter(x=>x.execution?.status==='MODEL_ONLY');
 const unverifiedExits=exits.filter(x=>x.execution?.status!=='MODEL_ONLY');
 const tinyReferenceExits=exits.filter(x=>x.execution?.flags?.includes('TINY_REFERENCE_TRADE')).length;
 const allModeled=complete&&entry?.status==='MODEL_ONLY'&&
  modeledExits.length===exits.length;
 const realizedModelPnlUsd=allModeled?
  rounded(modeledExits.reduce((n,x)=>n+(x.execution.model?.proceedsUsd??0),0)-
   position.stakeUsd):null;
 const stressPnlUsd=allModeled?
  rounded(modeledExits.reduce((n,x)=>n+(x.execution.stress?.proceedsUsd??0),0)-
   position.stakeUsd):null;
 const status=!entry?'LEGACY_UNASSESSED':
  position.status==='PENDING_ENTRY'?'PENDING':
  allModeled?'MODEL_ONLY':'UNVERIFIED';
 return {version:EXECUTION_MODEL_VERSION,status,
  entry,exitCount:exits.length,modeledExitCount:modeledExits.length,
  unverifiedExitCount:unverifiedExits.length,
  tinyReferenceExitCount:tinyReferenceExits,
  modeledRealizedPnlUsd:realizedModelPnlUsd,
  stressRealizedPnlUsd:stressPnlUsd,
  modelLabel:'HYPOTHETICAL_POOL_IMPACT',
  note:status==='LEGACY_UNASSESSED'?
   'Historical position has no recorded execution evidence. Original proxy P&L is unchanged and no historical reserves are invented.':
   'Model-only results are NOT verified fills. Unverified observations cannot support an execution-adjusted profit number. Stress uses half the observed reserve and 300 additional bps cost per side.'
 };
}

export function summarizeExecutionCohort(positions){
 const closed=[...positions].filter(p=>p.status==='CLOSED');
 const assessed=closed.map(summarizeExecution);
 const modeled=assessed.filter(x=>x.status==='MODEL_ONLY');
 const unverified=assessed.filter(x=>x.status==='UNVERIFIED');
 const legacy=assessed.filter(x=>x.status==='LEGACY_UNASSESSED');
 const sum=(a,key)=>rounded(a.reduce((t,x)=>t+(x[key]||0),0));
 return {
  closed:closed.length,modeledClosed:modeled.length,
  unverifiedClosed:unverified.length,legacyUnassessedClosed:legacy.length,
  tinyReferenceExitObservations:assessed.reduce((n,x)=>n+x.tinyReferenceExitCount,0),
  modeledSubsetPnlUsd:sum(modeled,'modeledRealizedPnlUsd'),
  stressSubsetPnlUsd:sum(modeled,'stressRealizedPnlUsd'),
  note:'Modeled subset P&L is NOT full-strategy P&L: excludes unverified and legacy trades. Reserve impact is hypothetical and no fill is verified.'
 };
}
