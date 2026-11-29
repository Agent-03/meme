// Quote-context provenance used by the journal AND the research-only
// execution model. Never infer an explicit provider acknowledgement.
// PumpDev: undefined quoteContextResolved on normalized SOL events is distinct
// from false (the provider's unresolved/non-SOL degraded mode).
export const NATIVE_SOL_QUOTE='So11111111111111111111111111111111111111112';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const text=x=>typeof x==='string'&&x.trim().length>0;
const sameAmount=(a,b)=>finite(a)&&finite(b)&&a>=0&&b>=0&&
 Math.abs(a-b)<=Math.max(0.000001,Math.abs(a)*0.01);
const matchCap=(a,b)=>positive(a)&&positive(b)&&
 Math.abs(a-b)<=Math.max(0.000001,Math.abs(a)*0.01);

export function classifyQuoteContext(raw,trade=null){
 if(!raw||typeof raw!=='object')return {
  declaration:'NOT_REPORTED',status:'UNVERIFIED_NO_RECEIPT',
  quoteContextResolved:null,modelContextEligible:false,
  provenance:'UNVERIFIED',corroborationChecks:{},
  corroborationFailures:['NO_RECEIVED_SOURCE']
 };
 const declared=raw.quoteContextResolved;
 const declaration=declared===true?'EXPLICIT_TRUE':
  declared===false?'EXPLICIT_FALSE':
  declared===undefined||declared===null?'NOT_REPORTED':'INVALID_TYPE';
 const checks={
  nativeSolQuote:raw.quoteMint===NATIVE_SOL_QUOTE,
  solDecimals:raw.quoteTokenDecimals===9,
  quoteLookupEnabled:raw.quoteLookupDisabled!==true,
  pumpswapSource:raw.source==='pumpswap',
  canonicalDeclared:raw.isCanonicalPool===true,
  sameCanonicalPool:text(raw.canonicalPool)&&text(raw.pool)&&
   raw.canonicalPool===raw.pool,
  baseMintMatch:text(raw.mint)&&text(raw.baseMint)&&
   raw.mint===raw.baseMint,
  sameReceiptQuoteAmount:sameAmount(raw.quoteAmount,trade?.sol),
  sameReceiptMarketCap:matchCap(raw.marketCapSol,trade?.capSol),
  positiveReserves:positive(raw.poolQuoteReservesUi)&&
   positive(raw.poolBaseReservesUi),
  virtualReservesResolvable:
   !finite(raw.virtualQuoteReserves)||raw.virtualQuoteReserves===0||
   positive(raw.poolEffectiveQuoteReservesUi)
 };
 const failures=Object.keys(checks).filter(k=>!checks[k]);
 // For a missing flag we allow *only* source-corroborated, native-SOL,
 // canonical PumpSwap reserve SCENARIOS, not an executable quote.
 // Both true and false remain exactly as reported. Malformed declarations
 // never get normalized to a provider approval.
 const corroborated=declaration==='NOT_REPORTED'&&failures.length===0;
 const modelContextEligible=
  (declaration==='EXPLICIT_TRUE'&&checks.quoteLookupEnabled)||
  corroborated;
 const status=declaration==='EXPLICIT_TRUE'?
   (checks.quoteLookupEnabled?'EXPLICIT_PROVIDER_TRUE':'CONTRADICTORY_PROVIDER_CONTEXT'):
  declaration==='EXPLICIT_FALSE'?'EXPLICIT_PROVIDER_FALSE':
  declaration==='INVALID_TYPE'?'INVALID_PROVIDER_FLAG':
  corroborated?'CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS':
   'UNATTESTED_PROVIDER_FIELDS';
 return {
  declaration,status,
  quoteContextResolved:declared===true?true:declared===false?false:null,
  modelContextEligible,
  provenance:status==='EXPLICIT_PROVIDER_TRUE'?'EXPLICIT_PROVIDER_TRUE':
   corroborated?'CORROBORATED_NATIVE_SOL_PUMPSWAP_FIELDS':'UNVERIFIED',
  corroborationChecks:checks,corroborationFailures:failures,
  providerFlagPresent:Object.hasOwn(raw,'quoteContextResolved'),
  caveat:corroborated?
   'Provider-normalized SOL PumpSwap fields cross-checked on the SAME received trade; no explicit true flag, executable quote or verified pool state.':
   'Missing or rejected provider evidence must not be promoted to a real execution.'
 };
}
