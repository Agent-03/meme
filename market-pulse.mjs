// Descriptive market pulse. Derived from ACTUAL cumulative ledger fields,
// not totals.count (which does not exist in internal persisted ledgers).
// No market-cycle claim, trading permission, or inferred missing observations.
export function observedMarketPulse(tokens,now,feedStatus,{windowMs=180000,thresholdUsd=10000}={}){
 const recent=[...tokens].filter(t=>Number.isFinite(t.launched)&&
  t.launched<=now&&now-t.launched<=windowMs);
 const withTrades=recent.filter(t=>(t.totals?.buys??0)+(t.totals?.sells??0)>0);
 const gapTokens=recent.filter(t=>(t.coverageGaps??0)>0);
 const observedCrossers=recent.filter(t=>Number.isFinite(t.observedTenKCrossedAt)&&
  t.observedTenKCrossedAt>=t.launched&&t.observedTenKCrossedAt<=now);
 const incomplete=feedStatus!=='HEALTHY'||gapTokens.length>0||
  withTrades.length<recent.length;
 return {
  windowMs,thresholdUsd,
  observedLaunches:recent.length,
  observedWithTrades:withTrades.length,
  observationCoveragePct:recent.length?Math.round(withTrades.length/recent.length*1000)/10:null,
  withKnownGaps:gapTokens.length,
  indicativeTenKCrossers:observedCrossers.length,
  status:incomplete?'COVERAGE_UNRELIABLE':
   observedCrossers.length>=3?'OBSERVED_RUNNER_CLUSTER':'NO_CONFIRMED_CLUSTER',
  entryGate:false,
  note:'Crossings count only consecutive observed price ticks below then at/above $10K; no first-trade-above-threshold inference. Recent cached launches, missing subscriptions, gaps and FX changes prevent complete market-wide cycle measurement.'
 };
}
export function updateObservedCrossing(token,now,fdvUsd,thresholdUsd=10000){
 if(!(Number.isFinite(fdvUsd)&&fdvUsd>0))return false;
 const previous=token.lastObservedFdvUsd;
 if(!Number.isFinite(token.firstObservedFdvUsd))token.firstObservedFdvUsd=fdvUsd;
 if(Number.isFinite(previous)&&previous<thresholdUsd&&fdvUsd>=thresholdUsd&&
  !Number.isFinite(token.observedTenKCrossedAt)){
  token.observedTenKCrossedAt=now;
 }
 token.lastObservedFdvUsd=fdvUsd;
 token.peakObservedFdvUsd=Math.max(token.peakObservedFdvUsd??0,fdvUsd);
 return true;
}
