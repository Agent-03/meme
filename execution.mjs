// Shared, research-only execution-quality model.
// IMPORTANT: An FDV observation is NOT a tradable quote. A tiny trade is NOT
// evidence that a $100 order could have filled at the same valuation.
// Reserve estimates are hypothetical constant-product scenarios, never verified fills.
const SOL='So11111111111111111111111111111111111111112';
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
 const poolQuoteReservesUi=raw.poolQuoteReservesUi;
 const poolBaseReservesUi=raw.poolBaseReservesUi;
 return {
  receivedAt,quoteMint,solUsd:positive(solUsd)?solUsd:null,
  observedTradeSol:finite(trade.sol)&&trade.sol>=0?trade.sol:null,
  observedTradeSide:trade.side||null,
  signature:typeof trade.signature==='string'?trade.signature:null,
  quoteContextResolved:raw.quoteContextResolved===true,
  isCanonicalPool:raw.isCanonicalPool===true,
  canonicalPool:typeof raw.canonicalPool==='string'?raw.canonicalPool:null,
  baseMint:typeof raw.baseMint==='string'?raw.baseMint:null,
  observedMint:typeof raw.mint==='string'?raw.mint:null,
  poolQuoteReservesUi:positive(poolQuoteReservesUi)?poolQuoteReservesUi:null,
  poolBaseReservesUi:positive(poolBaseReservesUi)?poolBaseReservesUi:null,
  // These are intentionally not treated as confirmed AMM liquidity: curve
  // reserve semantics and token decimals are not independently validated.
  bondingCurveSol:positive(raw.vSolInBondingCurve)?raw.vSolInBondingCurve:null,
  bondingCurveToken:positive(raw.vTokensInBondingCurve)?raw.vTokensInBondingCurve:null
 };
}
export function reserveAssessment(evidence){
 if(!evidence)return {available:false,reason:'NO_SAME_TRADE_RESERVE_EVIDENCE'};
 if(evidence.quoteMint!==SOL)return {available:false,reason:'SOL_QUOTE_NOT_CONFIRMED'};
 if(evidence.quoteContextResolved!==true)
  return {available:false,reason:'QUOTE_CONTEXT_UNRESOLVED'};
 if(evidence.isCanonicalPool!==true||!evidence.canonicalPool)
  return {available:false,reason:'CANONICAL_POOL_NOT_VERIFIED'};
 if(evidence.baseMint&&evidence.observedMint&&
  evidence.baseMint!==evidence.observedMint)
  return {available:false,reason:'POOL_BASE_MINT_MISMATCH'};
 if(!positive(evidence.poolQuoteReservesUi)||!positive(evidence.poolBaseReservesUi))
  return {available:false,reason:'POOL_RESERVES_MISSING_OR_INVALID'};
 if(!positive(evidence.solUsd))return {available:false,reason:'USD_CONVERSION_UNAVAILABLE'};
 return {available:true,quoteReserveUsd:evidence.poolQuoteReservesUi*evidence.solUsd,
  quoteReserveSol:evidence.poolQuoteReservesUi,
  pool:evidence.canonicalPool,source:'SAME_TRADE_CANONICAL_POOL_RESERVES',
  caveat:'Pool reserve values are provider-reported snapshots, possibly post-trade; price and route still unverified.'};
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
  reserveQuoteSol:reserve.quoteReserveSol??null,model:null,stress:null,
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
 entry.note='MODELED ONLY: hypothetical constant-product pool execution using provider-reported reserves; actual route, fee, spread, latency and sellability are unverified.';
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
  reserveQuoteSol:reserve.quoteReserveSol??null,model:null,stress:null,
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
