// Selective First Alert 2.1 — INDEPENDENT, observation-driven, paper only.
// Keeps First Alert and Selective 2.0 untouched. No wallet, execution or
// fill quote. A next DISTINCT observed trade is required for each exit proxy.
import {assessEntryExecution,assessExitExecution,summarizeExecution,summarizeExecutionCohort} from './execution.mjs';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const round=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
export const DEFAULT_SELECTIVE_V21_RULES=Object.freeze({
 enabled:true,stakeUsd:50,minBuySol3s:.75,minNetBuySol3s:.20,
 maxSpikePct3s:.80,maxChasePct:.12,minimumQualityScore:60,
 directWindowMs:5000,recoveryWindowMs:25000,
 minimumConfirmSpacingMs:350,minimumConfirmationBuys:2,
 // Fast continuation is independent of the 12% direct chase ceiling.
 // Trade only observed entries in a strict $8K-$11K FDV research window.
 continuationEnabled:false,continuationMinFdvUsd:8000,
 continuationMaxFdvUsd:11000,continuationWindowMs:25000,
 continuationMinBuySol3s:1.5,continuationMinNetBuySol3s:0.8,
 continuationMinBuys3s:4,continuationMinBuyers3s:3,
 continuationMaxSellBuyRatio:.35,continuationMaxWalletShare:.80,
 continuationMinAdjustedQuality:65,continuationConfirmSpacingMs:120,
 earlyEnabled:false,earlyMinFdvUsd:3000,earlyMaxFdvUsd:6000,
 earlySignalWindowMs:20000,earlyMaxWaitMs:12000,
 earlyMinBuySol3s:.75,earlyMinNetSol3s:.35,
 earlyMinBuys3s:3,earlyMinBuyers3s:2,
 earlyMaxSellBuyRatio:.4,earlyMaxWalletShare:.8,
 earlyMaxSpikePct3s:.70,earlyMinQuality:58,
 earlyMaxChasePct:.45,earlyConfirmSpacingMs:180,
 minPullbackPct:.08,maxPullbackPct:.35,minReclaimPct:.04,
 maxReclaimBouncePct:.15,hardStopPct:.05,
 trailArmGainPct:.15,trailingStopPct:.10,
 firstProfitPct:.20,firstProfitFraction:.50,
 significantSellSol:.40,sellFlowDominance:1.5,
 weakReviewMs:8000,weakMinBuySol3s:.25,maxHoldMs:45000,
 quoteMaxAgeMs:90000,entrySlippageBps:100,exitSlippageBps:100,feeBpsPerSide:30
});
const freshTrade=(x,r)=>x.isNewTrade===true&&Number.isSafeInteger(x.seq)&&
 x.tracking===true&&x.feedHealthy===true&&positive(x.fdvUsd)&&finite(x.quoteAt)&&
 x.now>=x.quoteAt&&x.now-x.quoteAt<=r.quoteMaxAgeMs;
const journalEvent=(p,action,at,other={})=>({
 type:'selective_v21_trade',strategy:'SELECTIVE_FIRST_ALERT_V21',
 mint:p.mint,at,action,status:p.status,alertAt:p.alertAt,
 alertSequence:p.alertSequence,alertFdvUsd:p.alertFdvUsd,
 entryFdvUsd:p.entryFdvUsd,realizedProxyPnlUsd:p.realizedProxyPnlUsd,
 paperOnly:true,shadowOnly:true,...other
});
export function scoreV21Runner(x){
 const m=x.metrics||{},breakdown={};
 const coverage=x.tracking===true&&x.feedHealthy===true&&
  m.coverageConfirmed===true&&m.volumeComplete3s===true&&
  finite(m.lastTradeAgeMs)&&m.lastTradeAgeMs<=1500;
 breakdown.coverage=coverage?10:0;
 const buy=finite(m.buySol3s)?m.buySol3s:null;
 breakdown.buyPressure=buy===null?0:buy>=3?30:buy>=1.5?25:buy>=.75?19:buy>=.35?10:0;
 const net=finite(m.netSol3s)?m.netSol3s:null;
 breakdown.netBuying=net===null?0:net>=1.5?22:net>=.6?18:net>=.2?14:net>0?7:0;
 const buys=m.buys3s??0,sells=m.sells3s??0;
 breakdown.buyFrequency=buys>=5?12:buys>=3?8:buys>=2?5:0;
 breakdown.walletBreadth=m.uniqueBuyers3s>=5?8:m.uniqueBuyers3s>=2?5:
  m.uniqueBuyers3s===1?2:0;
 const seller=finite(m.sellSol3s)?m.sellSol3s:null;
 breakdown.sellPressure=seller!==null&&buy!==null&&seller>buy*1.5?-20:
  seller!==null&&buy!==null&&seller>=buy*.8?-12:0;
 breakdown.concentration=finite(m.buyWalletConcentration5s)&&
  m.buyWalletConcentration5s>.90?-8:0;
 breakdown.spike=finite(x.spikePct3s)&&x.spikePct3s>=.8?-20:0;
 breakdown.priceHistory=finite(x.spikePct3s)?8:0;
 const score=Math.max(0,Math.min(100,Object.values(breakdown).reduce((a,b)=>a+b,0)));
 return {score,breakdown,
  evidence:{buySol3s:buy,netSol3s:net,sellSol3s:seller,buys3s:buys,
   sells3s:sells,uniqueBuyers3s:m.uniqueBuyers3s??null,
   buyWalletConcentration5s:m.buyWalletConcentration5s??null,
   spikePct3s:finite(x.spikePct3s)?x.spikePct3s:null,
   coverageConfirmed:coverage,observedSequence:x.seq,at:x.now},
  note:'Experimental explainable scoring, not a probability of winning. No threshold was validated out-of-sample.'};
}
export function entryFailuresV21(x,r=DEFAULT_SELECTIVE_V21_RULES){
 const m=x.metrics||{},fail=[];
 if(!freshTrade(x,r)||m.coverageConfirmed!==true||
  m.volumeComplete3s!==true||!finite(m.lastTradeAgeMs)||
  m.lastTradeAgeMs>1500)fail.push('UNVERIFIED_FRESH_TRADE_COVERAGE');
 if(!finite(m.buySol3s)||m.buySol3s<r.minBuySol3s)fail.push('WEAK_THREE_SECOND_BUYING');
 if(!finite(m.netSol3s)||m.netSol3s<r.minNetBuySol3s)fail.push('SELL_SIDE_FLOW_BREAKDOWN');
 if(finite(m.sellSol3s)&&finite(m.buySol3s)&&
  m.sellSol3s>m.buySol3s*r.sellFlowDominance)fail.push('HEAVY_SELL_DOMINANCE');
 if(!finite(x.spikePct3s))fail.push('INSUFFICIENT_SPIKE_HISTORY');
 const quality=scoreV21Runner(x);
 if(quality.score<r.minimumQualityScore)fail.push('RUNNER_QUALITY_BELOW_THRESHOLD');
 return {failures:fail,quality};
}
// Strict continuation exception for rapidly appreciating tokens.
// An extremely fast observed spike is recorded in raw quality but cannot by
// itself veto continued strong, broadly distributed BUY flow. The modified
// quality is only used in this lane alongside stricter explicit flow gates.
export function assessV21Continuation(x,r=DEFAULT_SELECTIVE_V21_RULES){
 const m=x.metrics||{},failureReasons=[],quality=scoreV21Runner(x);
 const rawScore=quality.score;
 const adjustedScore=Math.min(100,Math.max(0,
  rawScore-(quality.breakdown.spike??0)));
 if(!r.continuationEnabled)failureReasons.push('CONTINUATION_DISABLED');
 if(!freshTrade(x,r)||m.coverageConfirmed!==true||
  m.volumeComplete3s!==true||!finite(m.lastTradeAgeMs)||
  m.lastTradeAgeMs>1500)failureReasons.push('CONTINUATION_COVERAGE_UNVERIFIED');
 if(!finite(x.fdvUsd)||x.fdvUsd<r.continuationMinFdvUsd||
  x.fdvUsd>r.continuationMaxFdvUsd)failureReasons.push('CONTINUATION_OUTSIDE_FDV_BAND');
 if(x.tradeSide!=='buy')failureReasons.push('CONTINUATION_REQUIRES_BUY');
 if(!finite(m.buySol3s)||m.buySol3s<r.continuationMinBuySol3s)
  failureReasons.push('CONTINUATION_INSUFFICIENT_BUY_VOLUME');
 if(!finite(m.netSol3s)||m.netSol3s<r.continuationMinNetBuySol3s)
  failureReasons.push('CONTINUATION_INSUFFICIENT_NET_BUYING');
 if(!Number.isSafeInteger(m.buys3s)||m.buys3s<r.continuationMinBuys3s)
  failureReasons.push('CONTINUATION_INSUFFICIENT_BUY_TRADES');
 if(!Number.isSafeInteger(m.uniqueBuyers3s)||m.uniqueBuyers3s<r.continuationMinBuyers3s)
  failureReasons.push('CONTINUATION_INSUFFICIENT_BUYER_BREADTH');
 if(!finite(m.sellSol3s)||m.sellSol3s<0||
  !finite(m.buySol3s)||m.sellSol3s>m.buySol3s*r.continuationMaxSellBuyRatio)
  failureReasons.push('CONTINUATION_TOO_MUCH_SELLING');
 if(!finite(m.buyWalletConcentration5s)||
  m.buyWalletConcentration5s>r.continuationMaxWalletShare)
  failureReasons.push('CONTINUATION_CONCENTRATED_BUYING');
 if(!finite(x.spikePct3s))failureReasons.push('CONTINUATION_INSUFFICIENT_PRICE_HISTORY');
 if(adjustedScore<r.continuationMinAdjustedQuality)
  failureReasons.push('CONTINUATION_QUALITY_TOO_LOW');
 return {eligible:failureReasons.length===0,failureReasons,rawScore,adjustedScore,
  evidence:{at:x.now,observedSequence:x.seq,fdvUsd:x.fdvUsd,
   buySol3s:finite(m.buySol3s)?m.buySol3s:null,
   netSol3s:finite(m.netSol3s)?m.netSol3s:null,
   sellSol3s:finite(m.sellSol3s)?m.sellSol3s:null,
   buyTransactions3s:m.buys3s??null,distinctBuyers3s:m.uniqueBuyers3s??null,
   walletConcentration5s:m.buyWalletConcentration5s??null,
   observedSpikePct3s:finite(x.spikePct3s)?x.spikePct3s:null},
  note:'Paper-only $8K-$11K continuation: raw score spike penalty waived only behind strict buy-flow checks. No guaranteed executable fill.'};
}
// Independent early scout at an actually observed $3K-$6K FDV.
// No same-observation entry. Fail closed if early launch coverage is unknown.
export function assessV21EarlyScout(x,r=DEFAULT_SELECTIVE_V21_RULES){
 const m=x.metrics||{},failures=[],quality=scoreV21Runner(x);
 if(!r.earlyEnabled)failures.push('EARLY_DISABLED');
 if(!freshTrade(x,r)||m.coverageConfirmed!==true||m.volumeComplete3s!==true||
  !finite(m.lastTradeAgeMs)||m.lastTradeAgeMs>1500)
  failures.push('EARLY_COVERAGE_UNVERIFIED');
 if(!finite(x.fdvUsd)||x.fdvUsd<r.earlyMinFdvUsd||
  x.fdvUsd>r.earlyMaxFdvUsd)failures.push('EARLY_OUTSIDE_FDV_BAND');
 if(x.tradeSide!=='buy')failures.push('EARLY_NOT_BUY');
 if(!finite(x.launchAt)||!finite(x.firstConfirmedAt)||
  x.now<x.launchAt||x.now-x.launchAt>r.earlySignalWindowMs||
  x.firstConfirmedAt-x.launchAt>5000||x.firstConfirmedAt<x.launchAt||
  !Number.isSafeInteger(x.coverageGaps)||x.coverageGaps!==0)
  failures.push('EARLY_LAUNCH_COVERAGE_INCOMPLETE');
 if(!Number.isSafeInteger(x.creatorSellCount)||x.creatorSellCount!==0)
  failures.push('EARLY_CREATOR_SOLD');
 if(!finite(m.buySol3s)||m.buySol3s<r.earlyMinBuySol3s)
  failures.push('EARLY_WEAK_3S_BUYING');
 if(!finite(m.netSol3s)||m.netSol3s<r.earlyMinNetSol3s)
  failures.push('EARLY_WEAK_3S_NET_BUYING');
 if(!Number.isSafeInteger(m.buys3s)||m.buys3s<r.earlyMinBuys3s)
  failures.push('EARLY_INSUFFICIENT_BUY_TRADES');
 if(!Number.isSafeInteger(m.uniqueBuyers3s)||m.uniqueBuyers3s<r.earlyMinBuyers3s)
  failures.push('EARLY_INSUFFICIENT_BUYERS');
 if(!finite(m.sellSol3s)||m.sellSol3s<0||
  !finite(m.buySol3s)||m.sellSol3s>m.buySol3s*r.earlyMaxSellBuyRatio)
  failures.push('EARLY_EXCESSIVE_SELLING');
 if(!finite(m.buyWalletConcentration5s)||
  m.buyWalletConcentration5s>r.earlyMaxWalletShare)
  failures.push('EARLY_CONCENTRATED_BUYING');
 if(!finite(x.spikePct3s)||x.spikePct3s>r.earlyMaxSpikePct3s)
  failures.push('EARLY_EXCESSIVE_3S_SPIKE');
 if(quality.score<r.earlyMinQuality)failures.push('EARLY_QUALITY_TOO_LOW');
 if(x.stage==='REJECTED'||x.stage==='EXPIRED'||x.entryDismissed)
  failures.push('EARLY_TERMINAL_MONITORING');
 return {eligible:failures.length===0,failures,score:quality.score,
  evidence:{at:x.now,observedSequence:x.seq,fdvUsd:x.fdvUsd,
   buySol3s:m.buySol3s??null,netSol3s:m.netSol3s??null,
   sellSol3s:m.sellSol3s??null,buys3s:m.buys3s??null,
   uniqueBuyers3s:m.uniqueBuyers3s??null,
   concentration5s:m.buyWalletConcentration5s??null,
   firstConfirmedAt:x.firstConfirmedAt,coverageGaps:x.coverageGaps,
   spikePct3s:x.spikePct3s??null},
  note:'Paper only. An early candidate is not a purchase; separate future buys required.'};
}
const updatedPeak=(p,x)=>{
 p.lastObservedFdvUsd=x.fdvUsd;
 p.peakAfterAlertUsd=Math.max(p.peakAfterAlertUsd??0,x.fdvUsd);
 if(x.seq>p.alertSequence){
  if(x.fdvUsd>=10000&&p.alertFdvUsd<10000)p.observedTenK=true;
  if(x.fdvUsd>=15000&&p.alertFdvUsd<15000)p.observedFifteenK=true;
  p.outcomeObservationCount=(p.outcomeObservationCount??0)+1;
 }
};
// Two buys after a signal, spaced in TIME and SEQUENCE. A sell resets the
// consecutive confirmation; no same-alert or retroactive fill is possible.
const confirmBuy=(p,x,r,mode)=>{
 if(x.tradeSide!=='buy'){p.confirmBuys=0;p.firstConfirmAt=null;p.confirmMode=null;return false}
 if(p.confirmMode!==mode){
  p.confirmMode=mode;p.confirmBuys=1;p.firstConfirmAt=x.now;p.firstConfirmSequence=x.seq;
  return false;
 }
 const minimumSpacing=mode==='EARLY_FLOW_CONFIRMATION'?
  r.earlyConfirmSpacingMs:mode==='STRONG_CONTINUATION'?
  r.continuationConfirmSpacingMs:r.minimumConfirmSpacingMs;
 if(x.seq<=p.firstConfirmSequence||x.now-p.firstConfirmAt<minimumSpacing)
  return false;
 p.confirmBuys++;
 return p.confirmBuys>=r.minimumConfirmationBuys;
};
export function stepSelectiveV21(previous,x,r=DEFAULT_SELECTIVE_V21_RULES,
 {newAlert=false,firstSignal=null,canFund=true,
  baselineAlert=false,baselineSignal=null,
  restoreOriginalBaseline=false}={}){
 const p=previous?structuredClone(previous):null,events=[];
 if(!r.enabled)return {position:p,events};
 // This is an explicit downgrade of unfilled experimental signals only.
 // OPEN positions must retain their original exit rules and reserved cash.
 // Historical CLOSED/UNRESOLVED positions remain untouched.
 if(restoreOriginalBaseline&&p&&(
  ['WATCHING','PENDING_ENTRY'].includes(p.status)||
  (p.status==='CANCELLED'&&baselineAlert&&p.alertSource==='EARLY_SCOUT'))){
  if(p.alertSource==='EARLY_SCOUT'&&!baselineAlert){
   p.status='CANCELLED';p.closedAt=x.now;
   p.reason='ORIGINAL_2_1_RESTORE_CANCELLED_UNFILLED_EARLY_SCOUT';
   p.confirmBuys=0;p.confirmMode=null;p.firstConfirmAt=null;
   events.push(journalEvent(p,'CANCEL',x.now,{
    reason:p.reason,observedSequence:x.seq,
    note:'An unfilled experimental early candidate is retired; no cash allocated or paper exit.'}));
   return {position:p,events};
  }
  if(r.earlyEnabled||r.continuationEnabled){
   r={...r,earlyEnabled:false,continuationEnabled:false};
   p.ruleSnapshot={...r};
   p.rulesetVersion='2.1-original-restore-v1';
   events.push(journalEvent(p,'RESTORE_ORIGINAL_ENTRY_RULES',x.now,{
    note:'Unfilled baseline candidate now uses the original direct/pullback rules only. Any existing OPEN positions are unaffected.'}));
  }
 }
 if(!p){
  if(!newAlert||!firstSignal||x.entryDismissed||!Number.isSafeInteger(x.seq))return {position:null,events};
  const at=finite(firstSignal.at)?firstSignal.at:x.now;
  const q=scoreV21Runner(x);
  const pos={mint:x.mint,strategy:'SELECTIVE_FIRST_ALERT_V21',status:'WATCHING',
   alertAt:at,alertSequence:x.seq,
   alertSource:firstSignal.setupType==='EARLY_FLOW_SCOUT'?'EARLY_SCOUT':'FIRST_ALERT',
   earlyScoutAt:firstSignal.setupType==='EARLY_FLOW_SCOUT'?at:null,
   earlyScoutFdvUsd:firstSignal.setupType==='EARLY_FLOW_SCOUT'?
    (positive(firstSignal.capUsd)?firstSignal.capUsd:x.fdvUsd):null,
   baselineSignalAt:null,earlyPromotedToBaseline:false,
   alertFdvUsd:positive(firstSignal.capUsd)?firstSignal.capUsd:x.fdvUsd,
   setupType:firstSignal.setupType||'UNKNOWN',openedAt:null,closedAt:null,
   entryFdvUsd:null,entrySequence:null,entryTradeSide:null,
   stakeUsd:r.stakeUsd,units:0,remainingFraction:0,exits:[],pendingExit:null,
   realizedProxyPnlUsd:0,peakObservedFdvUsd:null,lastObservedFdvUsd:null,
   peakAfterAlertUsd:positive(x.fdvUsd)?x.fdvUsd:null,
   observedTenK:false,observedFifteenK:false,outcomeObservationCount:0,
   highWaterFdvUsd:positive(x.fdvUsd)?x.fdvUsd:null,
   pullbackLowFdvUsd:null,pullbackSequence:null,
   sawRiskSignal:false,confirmedPullback:false,
   confirmBuys:0,firstConfirmAt:null,confirmMode:null,
   qualityAtAlert:q,latestQuality:q,entryQuality:null,mode:null,
   screeningReasons:[],continuationScreen:null,continuationScreenSignature:null,
   entryContinuationEvidence:null,entryEarlyEvidence:null,
   earlyScreen:null,ruleSnapshot:{...r},
   rulesetVersion:firstSignal.setupType==='EARLY_FLOW_SCOUT'?
    '2.1-early-3k6k-v1':r.continuationEnabled?
    '2.1-continuation-v1':'2.1-original-restored-v1',
   reason:'Watching fresh trades for stable buy confirmation or measured pullback/reclaim'};
  events.push(journalEvent(pos,'ALERT',x.now,{observedSequence:x.seq,
   quality:q,reason:pos.reason}));
  return {position:pos,events};
 }
 // If the independent 3K-6K scout never entered, a future REAL
 // First Alert may re-arm the old defensive 6K-10K setup (no same-tick fill).
 if(baselineAlert&&baselineSignal&&
  p.alertSource==='EARLY_SCOUT'&&p.openedAt===null&&
  ['WATCHING','PENDING_ENTRY','CANCELLED'].includes(p.status)){
  p.earlyPromotedToBaseline=true;p.baselineSignalAt=x.now;
  p.alertSource='FIRST_ALERT';p.setupType=baselineSignal.setupType||'UNKNOWN';
  p.alertAt=x.now;p.alertSequence=x.seq;
  p.alertFdvUsd=positive(baselineSignal.capUsd)?baselineSignal.capUsd:x.fdvUsd;
  p.status='WATCHING';p.closedAt=null;p.lastObservationSequence=x.seq;
  p.confirmBuys=0;p.confirmMode=null;p.firstConfirmAt=null;
  p.sawRiskSignal=false;p.confirmedPullback=false;
  p.pullbackLowFdvUsd=null;p.pullbackSequence=null;
  p.highWaterFdvUsd=positive(x.fdvUsd)?x.fdvUsd:null;
  p.qualityAtAlert=scoreV21Runner(x);
  p.reason='Observed real First Alert; waiting for fresh future buy confirmation';
  events.push(journalEvent(p,'BASELINE_ALERT',x.now,{
   observedSequence:x.seq,earlyScoutAt:p.earlyScoutAt,
   originalEarlyScoutFdvUsd:p.earlyScoutFdvUsd,
   baselineAlertFdvUsd:p.alertFdvUsd,
   note:'No paper buy on baseline signal observation'}));
  return {position:p,events};
 }
 // Continue outcome observations on previously excluded trades if token remains
 // covered by the baseline subscriptions. Lack of later observations is unknown.
 if(p.status==='CANCELLED'||p.status==='CLOSED'||p.status==='UNRESOLVED'){
  if(freshTrade(x,r)&&x.seq>(p.lastOutcomeSequence??p.entrySequence??p.alertSequence)){
   p.lastOutcomeSequence=x.seq;updatedPeak(p,x);
  }
  return {position:p,events};
 }
 if(x.entryDismissed){
  p.closedAt=x.now;p.status=p.status==='OPEN'?'UNRESOLVED':'CANCELLED';
  p.reason='MANUAL_DISMISS_MONITORING_ENDED';
  if(p.pendingExit)p.pendingExit.coverageGapAfterTrigger=true;
  events.push(journalEvent(p,p.status==='UNRESOLVED'?'UNRESOLVED':'CANCEL',
   x.now,{reason:p.reason}));
  return {position:p,events};
 }
 if(p.status==='WATCHING'||p.status==='PENDING_ENTRY'){
  const maxWatch=p.alertSource==='EARLY_SCOUT'?
   Math.min(r.earlyMaxWaitMs,r.recoveryWindowMs):r.recoveryWindowMs;
  if(x.now>p.alertAt+maxWatch){
   p.status='CANCELLED';p.closedAt=x.now;
   p.reason=p.alertSource==='EARLY_SCOUT'?
    'NO_EARLY_ENTRY_WITHIN_SIGNAL_WINDOW':'NO_CONFIRMED_ENTRY_WITHIN_RECOVERY_WINDOW';
   events.push(journalEvent(p,'CANCEL',x.now,{reason:p.reason,
    screeningReasons:p.screeningReasons}));
   return {position:p,events};
  }
  // A dropped/stale trade feed cannot supply a second confirmation buy.
  // Reset any pending sequence before observations resume rather than
  // carrying an old buy across an unknown coverage gap.
  if(x.isNewTrade===true&&!freshTrade(x,r)){
   if(p.status==='PENDING_ENTRY'){
    p.status='WATCHING';p.confirmBuys=0;p.confirmMode=null;p.firstConfirmAt=null;
    p.reason='CONFIRMATION_RESET_UNVERIFIED_TRADE_COVERAGE';
   }
   return {position:p,events};
  }
  if(!freshTrade(x,r)||x.seq<=p.alertSequence||
   x.seq<=(p.lastObservationSequence??p.alertSequence))return {position:p,events};
  p.lastObservationSequence=x.seq;updatedPeak(p,x);
  const previousHigh=p.highWaterFdvUsd??x.fdvUsd;
  p.highWaterFdvUsd=Math.max(previousHigh,x.fdvUsd);
  const decline=(p.highWaterFdvUsd-x.fdvUsd)/p.highWaterFdvUsd;
  const underWater=decline>=r.minPullbackPct&&decline<=r.maxPullbackPct;
  if(x.fdvUsd>p.alertFdvUsd*(1+r.maxChasePct)||
   (finite(x.spikePct3s)&&x.spikePct3s>=r.maxSpikePct3s)||
   x.tradeSide==='sell'){
   p.sawRiskSignal=true;
  }
  // Track trough only after a meaningful decline; no invented low or
  // same-tick reclaim. A >35% collapse aborts the recovery attempt.
  if(decline>r.maxPullbackPct){
   p.status='CANCELLED';p.closedAt=x.now;p.reason='EXCESSIVE_OBSERVED_COLLAPSE';
   events.push(journalEvent(p,'CANCEL',x.now,{reason:p.reason,observedSequence:x.seq}));
   return {position:p,events};
  }
  if(p.sawRiskSignal&&underWater&&
   (!positive(p.pullbackLowFdvUsd)||x.fdvUsd<=p.pullbackLowFdvUsd)){
   p.pullbackLowFdvUsd=x.fdvUsd;p.pullbackSequence=x.seq;
   p.confirmedPullback=true;p.confirmBuys=0;p.confirmMode=null;
   p.firstConfirmAt=null;
   events.push(journalEvent(p,'PULLBACK_OBSERVED',x.now,{
    observedSequence:x.seq,peak:p.highWaterFdvUsd,trough:x.fdvUsd,
    drawdownPct:round(decline),note:'No entry or fill at the observed trough'}));
  }
  const recovery=p.confirmedPullback&&positive(p.pullbackLowFdvUsd)&&
   x.seq>p.pullbackSequence&&x.fdvUsd>=p.pullbackLowFdvUsd*(1+r.minReclaimPct)&&
   x.fdvUsd<=p.pullbackLowFdvUsd*(1+r.maxReclaimBouncePct);
  const direct=x.now<=p.alertAt+r.directWindowMs&&
   !p.sawRiskSignal&&x.fdvUsd<=p.alertFdvUsd*(1+r.maxChasePct)&&
   finite(x.spikePct3s)&&x.spikePct3s<r.maxSpikePct3s;
  const early=r.earlyEnabled?assessV21EarlyScout(x,r):null;
  const earlyInTime=p.alertSource==='EARLY_SCOUT'&&
   x.now<=p.alertAt+r.earlyMaxWaitMs;
  const earlyWithinChase=positive(p.earlyScoutFdvUsd)&&
   x.fdvUsd<=p.earlyScoutFdvUsd*(1+r.earlyMaxChasePct);
  const earlyReady=earlyInTime&&earlyWithinChase&&early?.eligible===true;
  if(p.alertSource==='EARLY_SCOUT'&&early)p.earlyScreen=early;
  const continuationWindow=x.now<=p.alertAt+r.continuationWindowMs;
  const withinContinuationBand=x.fdvUsd>=r.continuationMinFdvUsd&&
   x.fdvUsd<=r.continuationMaxFdvUsd;
  const continuation=r.continuationEnabled?assessV21Continuation(x,r):null;
  // Audit actual 8K-11K observations, including the ones we skip.
  // Preserve a compact latest snapshot; only journal changing explanations.
  if(r.continuationEnabled&&continuationWindow&&withinContinuationBand){
   p.continuationScreen=continuation;
   const signature=(continuation.eligible?'ELIGIBLE':continuation.failureReasons.join('|'));
   if(signature!==p.continuationScreenSignature){
    p.continuationScreenSignature=signature;
    events.push(journalEvent(p,'CONTINUATION_SCREEN',x.now,{
     eligible:continuation.eligible,
     failureReasons:continuation.failureReasons,
     rawScore:continuation.rawScore,adjustedScore:continuation.adjustedScore,
     observedSequence:x.seq,fdvUsd:x.fdvUsd,
     evidence:continuation.evidence}));
   }
  }
  const strongContinuation=r.continuationEnabled&&continuationWindow&&
   continuation?.eligible===true;
  // Recovery remains available, normal direct rules remain unchanged.
  // The continuation lane is allowed only inside the strict FDV ceiling.
  // When an actual pullback/reclaim is available, preserve its distinct
  // research entry mode; continuation is for runners that never retrace.
  const setup=earlyReady?'EARLY_FLOW_CONFIRMATION':
   p.alertSource==='EARLY_SCOUT'?null:
   direct?'DIRECT_CONFIRMATION':
   recovery?'PULLBACK_RECLAIM':
   strongContinuation?'STRONG_CONTINUATION':null;
  const evaluated=entryFailuresV21(x,r);
  p.latestQuality=evaluated.quality;
  p.screeningReasons=p.alertSource==='EARLY_SCOUT'?
   (earlyWithinChase?(early?.failures??['EARLY_DISABLED']):['EARLY_CHASE_LIMIT_EXCEEDED']):
   setup==='STRONG_CONTINUATION'?
   continuation.failureReasons:evaluated.failures;
  const entryFailures=setup==='EARLY_FLOW_CONFIRMATION'?
   (early?.failures??['EARLY_DISABLED']):setup==='STRONG_CONTINUATION'?
   continuation.failureReasons:evaluated.failures;
  if(!setup||entryFailures.length){
   p.status='WATCHING';p.confirmBuys=0;p.confirmMode=null;p.firstConfirmAt=null;
   p.reason=!setup?(p.alertSource==='EARLY_SCOUT'?
    'WAITING_FOR_STRONG_EARLY_FLOW_BELOW_6K':
    'WAITING_FOR_DIRECT_OR_OBSERVED_RECLAIM'):
    'SCREENED: '+entryFailures.join(', ');
   return {position:p,events};
  }
  p.status='PENDING_ENTRY';
  if(!confirmBuy(p,x,r,setup)){
   p.reason=setup+' — waiting for second time-separated observed buy';
   return {position:p,events};
  }
  // Re-check available CASH precisely when the entry would be recorded.
  if(!canFund){
   p.status='CANCELLED';p.closedAt=x.now;p.reason='INSUFFICIENT_PAPER_ACCOUNT_CASH';
   events.push(journalEvent(p,'CANCEL',x.now,{reason:p.reason,observedSequence:x.seq}));
   return {position:p,events};
  }
  p.status='OPEN';p.openedAt=x.now;p.entrySequence=x.seq;
  p.entryFdvUsd=x.fdvUsd;p.entryTradeSide='buy';p.mode=setup;
  p.entryQuality=evaluated.quality;p.entryLagMs=x.now-p.alertAt;
  p.entryContinuationEvidence=setup==='STRONG_CONTINUATION'?
   structuredClone(continuation):null;
  p.entryEarlyEvidence=setup==='EARLY_FLOW_CONFIRMATION'?
   structuredClone(early):null;
  p.entryExecution=assessEntryExecution({
   stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,evidence:x.executionEvidence,
   entrySlippageBps:r.entrySlippageBps,feeBpsPerSide:r.feeBpsPerSide});
  p.units=p.stakeUsd/(x.fdvUsd*(1+(r.entrySlippageBps+r.feeBpsPerSide)/10000));
  p.remainingFraction=1;p.peakObservedFdvUsd=x.fdvUsd;
  p.lastObservedFdvUsd=x.fdvUsd;p.reason='Observed '+setup+' at second confirmed BUY';
  events.push(journalEvent(p,'OPEN',x.now,{observedSequence:x.seq,
   entryMode:setup,entryQuality:p.entryQuality,entryExecution:p.entryExecution,
   stakeUsd:p.stakeUsd,
   continuationEvidence:p.entryContinuationEvidence,
   earlyEvidence:p.entryEarlyEvidence,
   note:'Cash allocation: $50 of separate $1,000 virtual account; no wallet order'}));
  return {position:p,events};
 }
 if(p.status==='OPEN'){
  if(!freshTrade(x,r)||x.seq<=p.entrySequence||
   x.seq<=(p.lastObservationSequence??p.entrySequence))return {position:p,events};
  p.lastObservationSequence=x.seq;updatedPeak(p,x);
  p.peakObservedFdvUsd=Math.max(p.peakObservedFdvUsd??p.entryFdvUsd,x.fdvUsd);
  if(p.pendingExit&&x.seq>p.pendingExit.triggerSequence&&x.now>=p.pendingExit.triggerAt){
   const intent=p.pendingExit;
   const fraction=intent.fraction;
   const proceeds=p.units*fraction*x.fdvUsd*
    (1-(r.exitSlippageBps+r.feeBpsPerSide)/10000);
   const cost=p.stakeUsd*fraction;
   const exit={at:x.now,reason:intent.reason,fraction,observedFdvUsd:x.fdvUsd,
    proxyFdvUsd:x.fdvUsd*(1-r.exitSlippageBps/10000),
    proceedsUsd:round(proceeds),costBasisUsd:round(cost),
    proxyPnlUsd:round(proceeds-cost),observedSequence:x.seq,
    triggerAt:intent.triggerAt,triggerSequence:intent.triggerSequence,
    triggerFdvUsd:intent.triggerFdvUsd,triggerTradeSide:intent.triggerTradeSide,
    coverageGapAfterTrigger:!!intent.coverageGapAfterTrigger,
    execution:assessExitExecution({entryExecution:p.entryExecution,
     stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,fraction,evidence:x.executionEvidence,
     exitSlippageBps:r.exitSlippageBps,feeBpsPerSide:r.feeBpsPerSide}),
    waitMs:x.now-intent.triggerAt};
   p.exits.push(exit);
   p.remainingFraction=round(Math.max(0,p.remainingFraction-fraction));
   p.realizedProxyPnlUsd=round((p.realizedProxyPnlUsd||0)+exit.proxyPnlUsd);
   p.lastExitReason=intent.reason;p.lastExitSequence=x.seq;
   p.lastExitObservedFdvUsd=x.fdvUsd;p.pendingExit=null;
   if(p.remainingFraction<.000001){
    p.status='CLOSED';p.closedAt=x.now;p.remainingFraction=0;
    p.reason='Closed on a later distinct trade after '+intent.reason;
   }else p.reason='Partial observed paper exit; remaining risk still monitored';
   events.push(journalEvent(p,'EXIT',x.now,{exit,reason:intent.reason,
    observedSequence:x.seq,remainingFraction:p.remainingFraction}));
   return {position:p,events};
  }
  if(p.pendingExit)return {position:p,events};
  const held=x.now-p.openedAt,m=x.metrics||{};
  const sell=x.tradeSide==='sell',
   severeSell=sell&&finite(x.tradeSol)&&x.tradeSol>=r.significantSellSol;
  const dominantSell=sell&&finite(m.sellSol3s)&&finite(m.buySol3s)&&
   m.sellSol3s>=.5&&m.sellSol3s>=m.buySol3s*r.sellFlowDominance;
  let reason=null,fraction=p.remainingFraction;
  if(x.fdvUsd<=p.entryFdvUsd*(1-r.hardStopPct))reason='HARD_STOP_TRIGGER';
  else if(p.peakObservedFdvUsd>=p.entryFdvUsd*(1+r.trailArmGainPct)&&
   x.fdvUsd<=p.peakObservedFdvUsd*(1-r.trailingStopPct))reason='PROFIT_TRAIL';
  else if(severeSell||dominantSell)reason='SELL_PRESSURE_BREAKDOWN';
  else if(held>=r.maxHoldMs)reason='MAX_HOLD_REVIEW';
  else if(held>=r.weakReviewMs&&finite(m.buySol3s)&&
   m.buySol3s<r.weakMinBuySol3s)reason='WEAK_BUY_FLOW';
  else if(p.remainingFraction>.5&&x.fdvUsd>=p.entryFdvUsd*(1+r.firstProfitPct)){
   reason='FIRST_PROFIT_PARTIAL';fraction=round(p.remainingFraction*r.firstProfitFraction);
  }
  if(reason){
   p.pendingExit={reason,fraction,triggerAt:x.now,triggerSequence:x.seq,
    triggerFdvUsd:x.fdvUsd,triggerTradeSide:x.tradeSide??null};
   p.reason='Queued '+reason+' on observed trade; later trade required for proxy fill';
   events.push(journalEvent(p,'EXIT_INTENT',x.now,{reason,fraction,
    observedSequence:x.seq,triggerFdvUsd:x.fdvUsd,
    note:'Intent is not a sale; a 5% trigger cannot bound actual or proxy loss'}));
  }
  return {position:p,events};
 }
 return {position:p,events};
}
export function advanceSelectiveV21Ledger(map,x,r=DEFAULT_SELECTIVE_V21_RULES,options={}){
 const old=map.get(x.mint)||null;
 const {position,events}=stepSelectiveV21(old,x,old?.ruleSnapshot||r,options);
 const changed=!!position&&(!old||JSON.stringify(old)!==JSON.stringify(position));
 if(changed)map.set(x.mint,position);
 return {position,events,changed};
}
export function selectiveV21Summary(p){
 if(!p)return null;
 const r=p.ruleSnapshot||DEFAULT_SELECTIVE_V21_RULES;
 const unrealizedProxyPnlUsd=p.status==='OPEN'&&positive(p.units)&&positive(p.lastObservedFdvUsd)?
  round(p.units*p.remainingFraction*p.lastObservedFdvUsd*
   (1-(r.exitSlippageBps+r.feeBpsPerSide)/10000)-
   p.stakeUsd*p.remainingFraction):null;
 return {strategy:'SELECTIVE_FIRST_ALERT_V21',paperOnly:true,shadowOnly:true,
  realOrders:false,status:p.status,alertAt:p.alertAt,alertFdvUsd:p.alertFdvUsd,
  openedAt:p.openedAt,closedAt:p.closedAt,entrySequence:p.entrySequence,
  entryFdvUsd:p.entryFdvUsd,entryLagMs:p.entryLagMs??null,mode:p.mode,
  entryTradeSide:p.entryTradeSide,qualityAtAlert:p.qualityAtAlert,
  entryContinuationEvidence:p.entryContinuationEvidence??null,
  entryEarlyEvidence:p.entryEarlyEvidence??null,
  earlyScreen:p.earlyScreen??null,earlyScoutAt:p.earlyScoutAt??null,
  earlyScoutFdvUsd:p.earlyScoutFdvUsd??null,
  earlyPromotedToBaseline:!!p.earlyPromotedToBaseline,
  alertSource:p.alertSource??'FIRST_ALERT',
  continuationScreen:p.continuationScreen??null,rulesetVersion:p.rulesetVersion??'2.1-original',
  latestQuality:p.latestQuality,entryQuality:p.entryQuality,
  screeningReasons:p.screeningReasons,reason:p.reason,stakeUsd:p.stakeUsd,
  remainingFraction:p.remainingFraction,pendingExit:p.pendingExit,exits:p.exits,
  realizedProxyPnlUsd:p.realizedProxyPnlUsd,unrealizedProxyPnlUsd,
  peakAfterAlertUsd:p.peakAfterAlertUsd,observedTenK:p.observedTenK,
  observedFifteenK:p.observedFifteenK,
  postAlertOutcomeObservations:p.outcomeObservationCount,
  peakObservedFdvUsd:p.peakObservedFdvUsd,lastObservedFdvUsd:p.lastObservedFdvUsd,
  lastExitReason:p.lastExitReason??null,execution:summarizeExecution(p),
  note:'Paper-only independently funded Selective 2.1 experiment, not executable prices'};
}
export function summarizeSelectiveV21(ledger,firstAlerts,enabled=true){
 const all=[...ledger.values()],closed=all.filter(p=>p.status==='CLOSED');
 const rejected=all.filter(p=>p.status==='CANCELLED');
 const reasons={};for(const p of rejected)reasons[p.reason]=(reasons[p.reason]||0)+1;
 const matched=closed.filter(p=>firstAlerts.get(p.mint)?.status==='CLOSED');
 const sum=rows=>round(rows.reduce((a,p)=>a+(p.realizedProxyPnlUsd||0),0));
 return {enabled,paperOnly:true,strategy:'SELECTIVE_FIRST_ALERT_V21',
  total:all.length,watching:all.filter(p=>p.status==='WATCHING').length,
  pending:all.filter(p=>p.status==='PENDING_ENTRY').length,
  open:all.filter(p=>p.status==='OPEN').length,closed:closed.length,
  cancelled:rejected.length,unresolved:all.filter(p=>p.status==='UNRESOLVED').length,
  winners:closed.filter(p=>p.realizedProxyPnlUsd>0).length,
  closedDirect:closed.filter(p=>p.mode==='DIRECT_CONFIRMATION').length,
  closedRecovery:closed.filter(p=>p.mode==='PULLBACK_RECLAIM').length,
  enteredContinuation:all.filter(p=>p.mode==='STRONG_CONTINUATION').length,
  closedContinuation:closed.filter(p=>p.mode==='STRONG_CONTINUATION').length,
  enteredEarly:all.filter(p=>p.mode==='EARLY_FLOW_CONFIRMATION').length,
  closedEarly:closed.filter(p=>p.mode==='EARLY_FLOW_CONFIRMATION').length,
  earlyProxyPnlUsd:sum(closed.filter(p=>p.mode==='EARLY_FLOW_CONFIRMATION')),
  earlyCandidates:all.filter(p=>p.earlyScoutAt!=null).length,
  continuationProxyPnlUsd:sum(closed.filter(p=>p.mode==='STRONG_CONTINUATION')),
  seenContinuationCandidates:all.filter(p=>p.continuationScreen!==null).length,
  rejectedWithTenKObservation:rejected.filter(p=>p.observedTenK).length,
  runnerTenKObserved:all.filter(p=>p.observedTenK).length,
  filterReasons:reasons,totalClosedRealizedProxyPnlUsd:sum(closed),
  pairedWithFirstAlert:matched.length,pairedV21PnlUsd:sum(matched),
  pairedFirstAlertPnlUsd:sum(matched.map(p=>firstAlerts.get(p.mint))),
  executionQuality:summarizeExecutionCohort(all),
  note:'Entries differ from baselines. Comparing only closed matched tokens introduces selection bias; need fresh out-of-sample sessions and unknown-outcome counts.'};
}
