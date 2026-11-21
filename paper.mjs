// Paper-only event-driven simulator. Never sends wallet actions or real orders.
import {assessEntryExecution,assessExitExecution,summarizeExecution} from './execution.mjs';
// FDV is a proxy for token-price movement, not a verified executable quote.
export const DEFAULT_PAPER_RULES=Object.freeze({
 enabled:true,stakeUsd:100,entryMinUsd:6000,entryMaxUsd:8500,
 firstTargetUsd:10000,finalTargetUsd:15000,
 firstTakeFraction:0.7,entrySlippageBps:100,exitSlippageBps:100,
 feeBpsPerSide:30,maxEntryWaitMs:9000,minSignalConfirmMs:3000,
 minQualifiedSamples:2,minSampleSpacingMs:650,minPreviousBuySol3s:0.15,
 maxLaunchAgeMs:30000,
 maxHoldMs:60000,absoluteMaxHoldMs:180000,quoteMaxAgeMs:90000,
 exitSellDominanceFactor:1.35,exitRiskMinDrawdownPct:0.03,
 postTakeProfitTrailPct:0.12,postTpFadeMinDrawdownPct:0.05,
 postExitPeakStepPct:0.08,
 // Disabled in the actual paper ledger; only the parallel shadow may enable it.
 shadowEarlyExitEnabled:false,shadowEarlyExitFromMs:10000,shadowEarlyExitUntilMs:25000,
 shadowEarlyExitMaxPeakGainPct:.06,shadowEarlyExitMinPriorBuySol3s:.35,
 shadowEarlyExitMaxBuySol3s:.30,shadowEarlyExitFadeRatio:.45,
 shadowEarlyExitMaxNetSol3s:.10,shadowEarlyExitMaxBuyers3s:2,
 shadowEarlyExitSamples:2,shadowEarlyExitSpacingMs:1500,
 exitRequiresNextTrade:true,exitExecutionDelayMs:0,postExitMonitorEnabled:true,
 postExitRecoveryMinMs:3000,postExitRecoverySpacingMs:3000,postExitMinRecoveryPct:.10,
 postExitMinBuySol3s:.6,postExitMinBuyers3s:3,postExitMaxWalletConcentration:.65,postExitMinSamples:2,
 minBuyers3s:3,minBuySol3s:0.6,minBuySol5s:1,
 fastVolumeEnabled:true,fastConfirmMs:650,fastMinQualifiedSamples:2,
 fastMinSampleSpacingMs:180,fastMinBuySol5s:3.0,
 fastMinBuyers3s:2,fastMinBuyers5s:2,fastMinBuys5s:3,
 fastMinBuySol3s:0.6,fastMinNetSol3s:0.2,
 fastBuySellRatio5s:1.5,fastMaxConcentration:0.85,
 fastMaxDrawdownPct:0.10,fastMaxAgeMs:25000,
 minNetSol3s:0.25,maxWalletConcentration:0.8,
 hardStopBufferPct:0.005,armBreakEvenGainPct:0.01
});
const finite=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const good=x=>finite(x)!==null&&x>0;
const rounded=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
// Save named entry checks for diagnosis. A brief lapse does not immediately
// cancel a time-confirmed pending signal; an expired wait or unsafe quote does.
export function paperEntryFailures(x,r=DEFAULT_PAPER_RULES){
 const m=x.intelligence?.metrics||{},reasons=[];
 if(x.isNewTrade&&x.tradeSide!=='buy')reasons.push('STANDARD_REQUIRES_NEW_BUY_TRADE');
 if(m.volumeComplete3s===false||m.volumeComplete5s===false)
  reasons.push('STANDARD_INCOMPLETE_VOLUME');
 if(x.tracking!==true||m.coverageConfirmed!==true)reasons.push('TRADE_STREAM_UNVERIFIED');
 if(!['POTENTIAL_RUNNER','ENTRY_OPPORTUNITY','PINNED_MONITORING'].includes(x.intelligence?.state))
  reasons.push('NO_ACTIVE_BUYING_SETUP');
 if(x.stage==='REJECTED'||x.stage==='EXPIRED'||x.entryDismissed)
  reasons.push('TOKEN_NO_LONGER_ELIGIBLE');
 if(!good(x.fdvUsd))reasons.push('NO_VALID_FDV');
 else if(x.fdvUsd<r.entryMinUsd)reasons.push('FDV_BELOW_ENTRY_BAND');
 else if(x.fdvUsd>r.entryMaxUsd)reasons.push('FDV_ABOVE_ENTRY_BAND');
 if(!Number.isFinite(x.launchAt)||x.now-x.launchAt>r.maxLaunchAgeMs)
  reasons.push('LAUNCH_TOO_OLD');
 if(!Number.isFinite(x.quoteAt)||x.now-x.quoteAt>r.quoteMaxAgeMs)
  reasons.push('STALE_SOL_USD_QUOTE');
 if(!Number.isFinite(x.lastTradeAt)||x.now-x.lastTradeAt>1200)
  reasons.push('STALE_TRADE_FEED');
 if(!Number.isFinite(m.buySol3s)||m.buySol3s<r.minBuySol3s)
  reasons.push('INSUFFICIENT_3S_BUY_SOL');
 if(!Number.isFinite(m.buySol5s)||m.buySol5s<r.minBuySol5s)
  reasons.push('INSUFFICIENT_5S_BUY_SOL');
 if(!Number.isFinite(m.netSol3s)||m.netSol3s<r.minNetSol3s)
  reasons.push('NEGATIVE_OR_WEAK_NET_BUYING');
 if(!Number.isFinite(m.uniqueBuyers3s)||m.uniqueBuyers3s<r.minBuyers3s)
  reasons.push('INSUFFICIENT_DISTINCT_BUYERS');
 if(Number.isFinite(m.buyWalletConcentration5s)&&
  m.buyWalletConcentration5s>r.maxWalletConcentration)
  reasons.push('CONCENTRATED_BUY_WALLET');
 return reasons;
}
// Independent FAST_VOLUME route: it is not gated on the three-wallet Runner
// label, but still requires genuine short-window BUY SOL, separate addresses,
// positive flow, fresh provider data, and no risk/collapse state.
// Qualifying at the current timestamp does NOT simulate a fill.
export function fastVolumeFailures(x,r=DEFAULT_PAPER_RULES){
 const m=x.intelligence?.metrics||{},reasons=[];
 if(!r.fastVolumeEnabled)return ['FAST_VOLUME_DISABLED'];
 if(m.volumeComplete3s===false||m.volumeComplete5s===false)
  reasons.push('FAST_INCOMPLETE_VOLUME');
 if(x.tradeSide!=='buy')reasons.push('FAST_REQUIRES_NEW_BUY_TRADE');
 if(x.tracking!==true||m.coverageConfirmed!==true)reasons.push('FAST_STREAM_UNVERIFIED');
 if(['EXIT_WARNING','MOMENTUM_WEAKENING','DATA_GAP','DATA_STALE','NOT_MONITORED'].includes(x.intelligence?.state))
  reasons.push('FAST_ADVERSE_SIGNAL');
 if(x.entryDismissed||x.stage==='REJECTED'||x.stage==='EXPIRED')
  reasons.push('FAST_TOKEN_INELIGIBLE');
 if(!good(x.fdvUsd)||x.fdvUsd<r.entryMinUsd||x.fdvUsd>r.entryMaxUsd)
  reasons.push('FAST_FDV_OUTSIDE_ENTRY_BAND');
 if(!Number.isFinite(x.launchAt)||x.now-x.launchAt>r.fastMaxAgeMs)
  reasons.push('FAST_LAUNCH_TOO_OLD');
 if(!Number.isFinite(x.quoteAt)||x.now-x.quoteAt>r.quoteMaxAgeMs)
  reasons.push('FAST_STALE_QUOTE');
 if(!Number.isFinite(x.lastTradeAt)||x.now-x.lastTradeAt>1200)
  reasons.push('FAST_STALE_TRADE_FEED');
 if(!Number.isFinite(m.buySol5s)||m.buySol5s<r.fastMinBuySol5s)
  reasons.push('FAST_INSUFFICIENT_5S_BUY_SOL');
 if(!Number.isFinite(m.buySol3s)||m.buySol3s<r.fastMinBuySol3s)
  reasons.push('FAST_INSUFFICIENT_3S_BUY_SOL');
 if(!Number.isFinite(m.netSol3s)||m.netSol3s<r.fastMinNetSol3s)
  reasons.push('FAST_WEAK_3S_NET_BUYING');
 if(!Number.isFinite(m.sellSol5s)||
  !Number.isFinite(m.buySol5s)||m.buySol5s<m.sellSol5s*r.fastBuySellRatio5s)
  reasons.push('FAST_FIVE_SECOND_BUY_DOMINANCE_FAILED');
 if(!Number.isFinite(m.uniqueBuyers3s)||m.uniqueBuyers3s<r.fastMinBuyers3s)
  reasons.push('FAST_TOO_FEW_3S_BUYERS');
 if(!Number.isFinite(m.uniqueBuyers5s)||m.uniqueBuyers5s<r.fastMinBuyers5s)
  reasons.push('FAST_TOO_FEW_5S_BUYERS');
 if(!Number.isFinite(m.buys5s)||m.buys5s<r.fastMinBuys5s)
  reasons.push('FAST_TOO_FEW_5S_BUY_TRADES');
 if(!Number.isFinite(m.buyWalletConcentration5s)||m.buyWalletConcentration5s>r.fastMaxConcentration)
  reasons.push('FAST_CONCENTRATED_OR_UNVERIFIED_WALLET_FLOW');
 if(!Number.isFinite(m.drawdownFromObservedPeakPct)||
  m.drawdownFromObservedPeakPct>r.fastMaxDrawdownPct)
  reasons.push('FAST_OBSERVED_DRAWDOWN_TOO_LARGE');
 if(m.volumeFadeConfirmed===true)reasons.push('FAST_CONFIRMED_VOLUME_FADE');
 return reasons;
}
export function paperEntryAssessment(x,r=DEFAULT_PAPER_RULES){
 const normalFailures=paperEntryFailures(x,r);
 const fastFailures=fastVolumeFailures(x,r);
 const fastEligible=r.fastVolumeEnabled!==false&&fastFailures.length===0;
 const normalEligible=normalFailures.length===0;
 // If both qualify, take fast route only when its stronger flow is proven.
 const mode=fastEligible?'FAST_VOLUME':normalEligible?'STANDARD':null;
 return {mode,eligible:mode!==null,
  normalFailures,fastFailures,
  selectedFailures:mode?[]:normalFailures,
  note:'Observations only; neither route verifies coordinated ownership, tradeability or an executable fill'};
}
function signalAligned(x,r){return paperEntryAssessment(x,r).eligible}
const makeEvent=(action,p,now,extra={})=>({
 type:'paper_trade',at:now,mint:p.mint,action,
 status:p.status,entryFdvUsd:p.entryFdvUsd??null,
 lastObservedFdvUsd:p.lastObservedFdvUsd??null,
 realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,
 remainingFraction:p.remainingFraction??null,
 ...extra,paperOnly:true
});
function exitPosition(p,x,r,fraction,reason){
 const f=Math.min(p.remainingFraction,Math.max(0,fraction));
 if(f<=1e-9)return null;
 const rate=(r.exitSlippageBps+r.feeBpsPerSide)/10000;
 const proxySellPrice=x.fdvUsd*(1-r.exitSlippageBps/10000);
 const received=p.units*f*x.fdvUsd*(1-rate);
 const cost=p.stakeUsd*f;
 const gain=received-cost;
 const exit={at:x.now,observedFdvUsd:x.fdvUsd,proxyFdvUsd:proxySellPrice,
  fraction:rounded(f),proceedsUsd:rounded(received),costBasisUsd:rounded(cost),
  proxyPnlUsd:rounded(gain),reason,observedSequence:x.seq,
  coverageGapAfterTrigger:!!p.pendingExit?.coverageGapAfterTrigger,
  execution:assessExitExecution({
   entryExecution:p.entryExecution,stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,
   fraction:f,evidence:x.executionEvidence,
   exitSlippageBps:r.exitSlippageBps,feeBpsPerSide:r.feeBpsPerSide
  })};
 p.exits.push(exit);
 p.realizedProxyPnlUsd=rounded(p.realizedProxyPnlUsd+gain);
 p.remainingFraction=rounded(Math.max(0,p.remainingFraction-f));
 p.lastObservedFdvUsd=x.fdvUsd;
 p.lastExitReason=reason;p.lastExitObservedFdvUsd=x.fdvUsd;p.lastExitAt=x.now;p.pendingExit=null;
 p.reason='Paper '+(p.remainingFraction<=1e-6?'closed':'partially sold')+
  ': '+reason.replaceAll('_',' ').toLowerCase()+' at observed '+Math.round(x.fdvUsd)+' USD FDV';
 if(p.remainingFraction<=1e-6){
  p.remainingFraction=0;p.status='CLOSED';p.closedAt=x.now;
  p.postExitPeakObservedFdvUsd=x.fdvUsd;p.postExitPeakAt=x.now;
   p.postExitTroughObservedFdvUsd=x.fdvUsd;p.postExitTroughAt=x.now;
   p.postExitLastObservedFdvUsd=x.fdvUsd;p.postExitLastAt=x.now;
   p.postExitObservedTrades=0;p.postExitMonitorStatus='WATCHING';
   p.postExitTrackingCoverage='OBSERVED_ONLY';
   p.postExitRecoverySamples=0;p.postExitLastRecoverySampleAt=null;
 }
 return makeEvent('EXIT',p,x.now,{exit});
}
// Normalize old closed records using only facts that were already stored.
// Exit valuation is a known starting baseline, NOT a reconstructed historic low.
export function migrateLegacyPaperPosition(position){
 if(!position||position.status!=='CLOSED')return position;
 const p={...position};
 const exit=p.lastExitObservedFdvUsd??p.exits?.at(-1)?.observedFdvUsd??null;
 const exitAt=p.lastExitAt??p.exits?.at(-1)?.at??p.closedAt??null;
 const incomplete=p.postExitTroughObservedFdvUsd==null||
  p.postExitMonitorStatus==null||p.postExitObservedTrades==null;
 p.postExitPeakObservedFdvUsd??=exit;
 p.postExitPeakAt??=p.postExitPeakObservedFdvUsd===exit?exitAt:null;
 p.postExitTroughObservedFdvUsd??=exit;
 p.postExitTroughAt??=exitAt;
 p.postExitLastObservedFdvUsd??=exit;
 p.postExitLastAt??=exitAt;
 p.postExitObservedTrades??=0;
 p.postExitMonitorStatus??='WATCHING';
 p.postExitRecoverySamples??=0;
 p.postExitLastRecoverySampleAt??=null;
 p.postExitTrackingCoverage??=incomplete?'LEGACY_PARTIAL':'OBSERVED_ONLY';
 return p;
}
export function paperSummary(p,mark=null,r=DEFAULT_PAPER_RULES){
 if(!p)return null;
 const fdv=good(mark)?mark:p.lastObservedFdvUsd;
 let unrealized=null;
 if(p.status==='OPEN'&&good(fdv)&&good(p.entryFdvUsd)){
  unrealized=rounded(p.units*p.remainingFraction*fdv*
   (1-(r.exitSlippageBps+r.feeBpsPerSide)/10000)-
   p.stakeUsd*p.remainingFraction);
 }
 return {status:p.status,signalAt:p.signalAt??null,openedAt:p.openedAt??null,
  closedAt:p.closedAt??null,entryFdvUsd:p.entryFdvUsd??null,
  entrySignalFdvUsd:p.signalFdvUsd??null,observedFdvUsd:good(fdv)?fdv:null,
  stakeUsd:p.stakeUsd??null,remainingFraction:p.remainingFraction??null,
  realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,unrealizedProxyPnlUsd:unrealized,
  exits:p.exits??[],entryEvidence:p.entryEvidence??null,
  execution:summarizeExecution(p),reason:p.reason||null,
  lastExitReason:p.lastExitReason??p.exits?.at(-1)?.reason??null,
  lastExitObservedFdvUsd:p.lastExitObservedFdvUsd??p.exits?.at(-1)?.observedFdvUsd??null,
  lastExitAt:p.lastExitAt??p.exits?.at(-1)?.at??null,
  confirmationMs:p.route==='FAST_VOLUME'?r.fastConfirmMs??650:r.minSignalConfirmMs??0,
  pendingFailures:p.pendingFailures||[],
  qualifiedSamples:p.qualifiedSamples??null,route:p.route??'STANDARD',
  routeConfirmationMs:p.route==='FAST_VOLUME'?r.fastConfirmMs:r.minSignalConfirmMs,
  postExitPeakObservedFdvUsd:p.postExitPeakObservedFdvUsd??null,
  postExitPeakAt:p.postExitPeakAt??null,
   postExitTroughObservedFdvUsd:p.postExitTroughObservedFdvUsd??null,
   postExitTrackingCoverage:p.postExitTrackingCoverage??null,
   postExitLastObservedFdvUsd:p.postExitLastObservedFdvUsd??null,
   postExitObservedTrades:p.postExitObservedTrades??0,
   postExitMonitorStatus:p.postExitMonitorStatus??null,
   postExitRecoveryAt:p.postExitRecoveryAt??null,
   pendingExit:p.pendingExit??null,
  targets:[r.firstTargetUsd,r.finalTargetUsd],
  methodology:'FDV-ratio proxy after configured fee/slippage assumptions. No token execution, liquidity, spread, route, or guaranteed exit fill.',
  realOrders:false};
}
// Only new observed trade messages can create a proxy fill or exit.
// Periodic 1-second calls may expire unfilled intentions or flag a lost feed.
export function stepPaper(previous,x,r=DEFAULT_PAPER_RULES){
 let p=previous?structuredClone(previous):null;
 const events=[];
 if(!r.enabled)return {position:p,events};
 const isTick=!!x.isNewTrade&&Number.isSafeInteger(x.seq);
 if(!p){
  const assessment=isTick?paperEntryAssessment(x,r):null;
  if(!assessment?.eligible)return {position:null,events};
  p={mint:x.mint,status:'PENDING_ENTRY',route:assessment.mode,signalAt:x.now,
   signalSequence:x.seq,signalFdvUsd:x.fdvUsd,
   expiresAt:x.now+r.maxEntryWaitMs,entryFdvUsd:null,
   qualifiedSamples:1,lastQualifiedAt:x.now,pendingFailures:[],
   openedAt:null,closedAt:null,stakeUsd:r.stakeUsd,
   remainingFraction:0,units:0,realizedProxyPnlUsd:0,
   lastObservedFdvUsd:x.fdvUsd,bestObservedFdvUsd:x.fdvUsd,
   advanced:false,exits:[],reason:'Waiting for next observed transaction to simulate entry',
   ruleSnapshot:{...r}};
  events.push(makeEvent('SIGNAL',p,x.now,{signalFdvUsd:x.fdvUsd,
   observedSequence:x.seq,setup:x.intelligence?.state,
   route:p.route,
   evidence:{...x.intelligence?.metrics}}));
  return {position:p,events};
 }
 if(p.status==='PENDING_ENTRY'){
  const lost=x.tracking!==true||x.entryDismissed;
  const expired=x.now>p.expiresAt;
  // Never treat the signaling tick as a fill. Wait for real time to pass,
  // sample real new trades, and require a healthy adjacent 3-second window.
  const nextTick=isTick&&x.seq>p.signalSequence;
  const failures=nextTick?(p.route==='FAST_VOLUME'?
   fastVolumeFailures(x,r):paperEntryFailures(x,r)):p.pendingFailures||[];
  const confirmMs=p.route==='FAST_VOLUME'?r.fastConfirmMs:r.minSignalConfirmMs;
  const sampleMin=p.route==='FAST_VOLUME'?r.fastMinQualifiedSamples:r.minQualifiedSamples;
  const spacing=p.route==='FAST_VOLUME'?r.fastMinSampleSpacingMs:r.minSampleSpacingMs;
  if(nextTick){
   p.pendingFailures=failures;
   p.lastObservedFdvUsd=x.fdvUsd;
   if(failures.length){
    // Do not let two separated volume bursts combine into an apparently
    // sustained signal; require two fresh eligible samples after a lapse.
    p.qualifiedSamples=0;p.lastQualifiedAt=null;
   }else if(p.lastQualifiedAt===null||
    x.now-(p.lastQualifiedAt??p.signalAt)>=(spacing??650)){
    p.qualifiedSamples=(p.qualifiedSamples??0)+1;
    p.lastQualifiedAt=x.now;
   }
  }
  if(lost||expired){
   p.status='CANCELLED';p.closedAt=x.now;
   p.reason=x.entryDismissed?'MANUALLY_DISMISSED':lost?
    'NO_CONFIRMED_TRADE_STREAM':'TIMED_CONFIRMATION_EXPIRED';
   events.push(makeEvent('CANCEL',p,x.now,{reason:p.reason,
    failedChecks:p.pendingFailures||[],qualifiedSamples:p.qualifiedSamples,
    waitedMs:x.now-p.signalAt}));
  }else if(nextTick&&(failures.includes('FDV_ABOVE_ENTRY_BAND')||
   p.route==='FAST_VOLUME'&&failures.includes('FAST_FDV_OUTSIDE_ENTRY_BAND')&&x.fdvUsd>r.entryMaxUsd)){
   p.status='CANCELLED';p.closedAt=x.now;p.reason='FDV_ABOVE_ENTRY_BAND';
   events.push(makeEvent('CANCEL',p,x.now,{reason:p.reason,failedChecks:failures,
    observedSequence:x.seq,waitedMs:x.now-p.signalAt}));
  }else if(nextTick&&!failures.length&&
   x.now-p.signalAt>=(confirmMs??0)&&
   (p.qualifiedSamples||1)>=(sampleMin??1)&&
   (p.route==='FAST_VOLUME'||(r.minPreviousBuySol3s??0)===0||
    (Number.isFinite(x.intelligence?.metrics?.buySolPrevious3s)&&
     x.intelligence.metrics.buySolPrevious3s>=r.minPreviousBuySol3s))){
    p.status='OPEN';p.openedAt=x.now;p.entrySequence=x.seq;p.entryFdvUsd=x.fdvUsd;
    p.entryProxyFdvUsd=x.fdvUsd*(1+r.entrySlippageBps/10000);
    p.units=p.stakeUsd/(x.fdvUsd*(1+(r.entrySlippageBps+r.feeBpsPerSide)/10000));
    p.remainingFraction=1;p.lastObservedFdvUsd=x.fdvUsd;
    p.entryEvidence={...(x.intelligence?.metrics||{}),observedAt:x.now,side:x.tradeSide};
    p.entryExecution=assessEntryExecution({
     stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,evidence:x.executionEvidence,
     entrySlippageBps:r.entrySlippageBps,feeBpsPerSide:r.feeBpsPerSide
    });
    p.bestObservedFdvUsd=x.fdvUsd;
    p.reason='Paper opened after timed multi-observation confirmation; next live trade proxy';
    events.push(makeEvent('OPEN',p,x.now,{observedSequence:x.seq,
     waitedMs:x.now-p.signalAt,qualifiedSamples:p.qualifiedSamples,route:p.route,
     observedPrevious3sBuySol:x.intelligence.metrics.buySolPrevious3s??null,
     assumedEntrySlippageBps:r.entrySlippageBps,feeBpsPerSide:r.feeBpsPerSide,
     entryExecution:p.entryExecution,stakeUsd:p.stakeUsd}));
  }
  return {position:p,events};
 }
 if(p.status==='CLOSED'){
   // Research-only monitoring: never create a new position from a closed ledger.
   if(!r.postExitMonitorEnabled||!isTick||x.seq<=(p.lastExitSequence??p.entrySequence??0)||
    x.tracking!==true||!good(x.fdvUsd)||!Number.isFinite(x.quoteAt)||
    x.now-x.quoteAt>r.quoteMaxAgeMs||x.now<=(p.closedAt??0))return {position:p,events};
   p.lastObservedFdvUsd=x.fdvUsd;
   p.postExitLastObservedFdvUsd=x.fdvUsd;p.postExitLastAt=x.now;
   p.postExitObservedTrades=(p.postExitObservedTrades??0)+1;
   const peak=p.postExitPeakObservedFdvUsd??p.lastExitObservedFdvUsd??x.fdvUsd;
   const trough=p.postExitTroughObservedFdvUsd??p.lastExitObservedFdvUsd??x.fdvUsd;
   if(x.fdvUsd>peak){
    p.postExitPeakObservedFdvUsd=x.fdvUsd;p.postExitPeakAt=x.now;
    if(x.fdvUsd>=peak*(1+(r.postExitPeakStepPct??.08)))
     events.push(makeEvent('POST_EXIT_PEAK',p,x.now,{
      observedFdvUsd:x.fdvUsd,previousPeakObservedFdvUsd:peak,observedSequence:x.seq}));
   }
   if(x.fdvUsd<trough){
    p.postExitTroughObservedFdvUsd=x.fdvUsd;p.postExitTroughAt=x.now;
   }
   // Guard against a one-timestamp bundle being mistaken for independent demand.
   const m=x.intelligence?.metrics||{};
   const recovery=x.now-(p.closedAt??x.now)>=(r.postExitRecoveryMinMs??3000)&&
    x.tradeSide==='buy'&&x.fdvUsd>=trough*(1+(r.postExitMinRecoveryPct??.1))&&
    x.fdvUsd>=(p.lastExitObservedFdvUsd??0)*1.05&&
    m.volumeComplete3s!==false&&m.volumeComplete5s!==false&&m.coverageConfirmed===true&&
    Number.isFinite(m.buySol3s)&&m.buySol3s>=(r.postExitMinBuySol3s??.6)&&
    Number.isFinite(m.sellSol3s)&&m.buySol3s>m.sellSol3s&&
    Number.isFinite(m.uniqueBuyers3s)&&m.uniqueBuyers3s>=(r.postExitMinBuyers3s??3)&&
    Number.isFinite(m.buyWalletConcentration5s)&&
    m.buyWalletConcentration5s<=(r.postExitMaxWalletConcentration??.65);
   if(recovery){
    if(p.postExitLastRecoverySampleAt==null||
     x.now-p.postExitLastRecoverySampleAt>=(r.postExitRecoverySpacingMs??3000)){
     p.postExitRecoverySamples=(p.postExitRecoverySamples??0)+1;
     p.postExitLastRecoverySampleAt=x.now;
    }
   }else if(x.tradeSide==='sell'||!Number.isFinite(m.buySol3s)||m.buySol3s<.15){
    p.postExitRecoverySamples=0;p.postExitLastRecoverySampleAt=null;
   }
   if(p.postExitMonitorStatus!=='RECOVERY_CANDIDATE'&&
    (p.postExitRecoverySamples??0)>=(r.postExitMinSamples??2)){
    p.postExitMonitorStatus='RECOVERY_CANDIDATE';p.postExitRecoveryAt=x.now;
    events.push(makeEvent('POST_EXIT_RECOVERY',p,x.now,{
     observedFdvUsd:x.fdvUsd,observedSequence:x.seq,
     recoverySamples:p.postExitRecoverySamples,
     note:'Research candidate only. No automatic re-entry or simulated fill.'}));
   }
   return {position:p,events};
  }
  if(p.status!=='OPEN')return {position:p,events};
 if(x.entryDismissed){
  p.status='UNRESOLVED';p.closedAt=x.now;
  p.reason='Monitoring dismissed; open remainder has no simulated executable exit';
  events.push(makeEvent('UNRESOLVED',p,x.now,{reason:p.reason}));
  return {position:p,events};
 }
 if(!isTick||x.seq<=p.entrySequence||x.seq===p.lastExitSequence||
  x.tracking!==true||!good(x.fdvUsd)||!Number.isFinite(x.quoteAt)||
  x.now-x.quoteAt>r.quoteMaxAgeMs)return {position:p,events};
 if(p.pendingExit){
   p.lastObservedFdvUsd=x.fdvUsd;
   p.bestObservedFdvUsd=Math.max(p.bestObservedFdvUsd,x.fdvUsd);
   if(x.seq>p.pendingExit.triggerSequence&&x.now>p.pendingExit.triggerAt&&
    x.now-p.pendingExit.triggerAt>=(r.exitExecutionDelayMs??0)){
    const intent=p.pendingExit;
    const executed=exitPosition(p,x,r,intent.fraction,intent.reason);
    if(executed){
     executed.exit.triggerAt=intent.triggerAt;
     executed.exit.triggerFdvUsd=intent.triggerFdvUsd;
     executed.exit.triggerSequence=intent.triggerSequence;
     executed.exit.waitMs=x.now-intent.triggerAt;
     p.lastExitSequence=x.seq;events.push(executed);
    }
   }
   return {position:p,events};
  }
  p.lastObservedFdvUsd=x.fdvUsd;
  p.bestObservedFdvUsd=Math.max(p.bestObservedFdvUsd,x.fdvUsd);
 if(x.fdvUsd>=p.entryFdvUsd*(1+r.armBreakEvenGainPct))p.advanced=true;
 const risk=x.intelligence?.state,metrics=x.intelligence?.metrics||{};
 const buy5=metrics.buySol5s,sell5=metrics.sellSol5s;
 const volumeKnown=Number.isFinite(buy5)&&Number.isFinite(sell5);
 const sellDominant=volumeKnown&&metrics.sells5s>=3&&sell5>=0.45&&
  sell5>=buy5*(r.exitSellDominanceFactor??1.35);
 const drawdownFromTradePeak=p.bestObservedFdvUsd>0?
  (p.bestObservedFdvUsd-x.fdvUsd)/p.bestObservedFdvUsd:0;
 const warningConfirmed=risk==='EXIT_WARNING'&&
  (sellDominant||volumeKnown&&drawdownFromTradePeak>=0.10&&sell5>buy5);
 const afterEntry=x.fdvUsd<=p.entryFdvUsd&&p.advanced;
 const immediateLoss=x.fdvUsd<p.entryFdvUsd*(1-r.hardStopBufferPct);
 const heldTooLong=x.now-p.openedAt>=r.maxHoldMs;
 const absoluteTimeLimit=x.now-p.openedAt>=(r.absoluteMaxHoldMs??180000);
 const healthyFlow=volumeKnown&&buy5>=sell5*1.2&&
  Number.isFinite(metrics.buySol3s)&&metrics.buySol3s>=0.3;
 const fadingConfirmed=risk==='MOMENTUM_WEAKENING'&&
  drawdownFromTradePeak>=(r.postTpFadeMinDrawdownPct??0.05)&&
  (sellDominant||(volumeKnown&&sell5>=buy5*0.8&&
   Number.isFinite(metrics.buySol3s)&&Number.isFinite(metrics.buySolPrevious3s)&&
   metrics.buySolPrevious3s>=0.3&&
   metrics.buySol3s<=metrics.buySolPrevious3s*0.4));
 // Shadow counterfactual uses the same baseline stops, friction and NEXT-tick fills.
 // A short-lived burst must produce two separate weak-flow observations.
 let earlyFailure=false;
 if(r.shadowEarlyExitEnabled===true&&p.route==='FAST_VOLUME'){
  const heldMs=x.now-p.openedAt;
  const eligibleWindow=heldMs>=(r.shadowEarlyExitFromMs??10000)&&
   heldMs<=(r.shadowEarlyExitUntilMs??25000);
  const prior=metrics.buySolPrevious3s,current=metrics.buySol3s;
  const weak=eligibleWindow&&
   metrics.volumeComplete3s===true&&metrics.coverageConfirmed===true&&
   Number.isFinite(prior)&&prior>=(r.shadowEarlyExitMinPriorBuySol3s??.35)&&
   Number.isFinite(current)&&current<=(r.shadowEarlyExitMaxBuySol3s??.3)&&
   current<=prior*(r.shadowEarlyExitFadeRatio??.45)&&
   Number.isFinite(metrics.netSol3s)&&metrics.netSol3s<=(r.shadowEarlyExitMaxNetSol3s??.1)&&
   Number.isFinite(metrics.uniqueBuyers3s)&&
   metrics.uniqueBuyers3s<=(r.shadowEarlyExitMaxBuyers3s??2)&&
   Number.isFinite(metrics.sellSol3s)&&
   p.bestObservedFdvUsd<p.entryFdvUsd*(1+(r.shadowEarlyExitMaxPeakGainPct??.06));
  if(weak){
   if(p.lastShadowFailureSampleAt==null||
    x.now-p.lastShadowFailureSampleAt>=(r.shadowEarlyExitSpacingMs??1500)){
    p.shadowFailureSamples=(p.shadowFailureSamples??0)+1;
    p.lastShadowFailureSampleAt=x.now;
    events.push(makeEvent('MOMENTUM_FAILURE_SAMPLE',p,x.now,{
     samples:p.shadowFailureSamples,observedFdvUsd:x.fdvUsd,observedSequence:x.seq,
     evidence:{buySol3s:current,buySolPrevious3s:prior,
      netSol3s:metrics.netSol3s,uniqueBuyers3s:metrics.uniqueBuyers3s}}));
   }
  }else{p.shadowFailureSamples=0;p.lastShadowFailureSampleAt=null}
  earlyFailure=(p.shadowFailureSamples??0)>=(r.shadowEarlyExitSamples??2);
 }
 let exit=null;
  const planExit=(fraction,reason)=>{
   if(r.exitRequiresNextTrade===false)return exitPosition(p,x,r,fraction,reason);
   const intent={reason,fraction:Math.min(p.remainingFraction,fraction),
    triggerAt:x.now,triggerSequence:x.seq,triggerFdvUsd:x.fdvUsd};
   p.pendingExit=intent;
   return makeEvent('EXIT_INTENT',p,x.now,{reason,observedSequence:x.seq,
    triggerFdvUsd:x.fdvUsd,execution:'PENDING_NEXT_OBSERVED_TRADE'});
  };
  // Hard protection and the agreed profit objectives take priority over a
 // momentary weakening badge. This allows normal pullbacks without allowing
 // the position to continue once it revisits the paper entry.
 if(immediateLoss||afterEntry)
  exit=planExit(p.remainingFraction,immediateLoss?'BELOW_ENTRY':'RETURNED_TO_ENTRY');
 else if(x.fdvUsd>=r.finalTargetUsd)
  exit=planExit(p.remainingFraction,'FINAL_TARGET');
 else if(x.fdvUsd>=r.firstTargetUsd&&p.remainingFraction>=0.999)
  exit=planExit(r.firstTakeFraction,'FIRST_TARGET');
 else if(earlyFailure)
  exit=planExit(p.remainingFraction,'EARLY_MOMENTUM_FAILURE_SHADOW');
 else if(warningConfirmed)
  exit=planExit(p.remainingFraction,'CONFIRMED_SELL_PRESSURE');
 else if(p.remainingFraction<0.999&&
  drawdownFromTradePeak>=(r.postTakeProfitTrailPct??0.12))
  exit=planExit(p.remainingFraction,'TRAILING_STOP_AFTER_PROFIT');
 else if(p.remainingFraction<0.999&&fadingConfirmed)
  exit=planExit(p.remainingFraction,'CONFIRMED_VOLUME_FADE_AFTER_PROFIT');
 else if(absoluteTimeLimit)
  exit=planExit(p.remainingFraction,'ABSOLUTE_MAX_HOLD_OBSERVED');
 else if(heldTooLong&&!healthyFlow&&
  (sellDominant||drawdownFromTradePeak>=0.06))
  exit=planExit(p.remainingFraction,'TIME_LIMIT_WITH_WEAKENING');

 if(exit){p.lastExitSequence=x.seq;events.push(exit)}
 return {position:p,events};
}


// Shared state-store adapter for the live server and tests.
// Intermediate observations matter: a new high or consecutive qualifying
// sample can change the next stop/fill even when the event list stays empty.
export function advancePaperLedger(positions,x,r=DEFAULT_PAPER_RULES){
 const prior=positions.get(x.mint)||null;
 const {position,events}=stepPaper(prior,x,r);
 const changed=!!position&&(!prior||JSON.stringify(prior)!==JSON.stringify(position));
 if(changed)positions.set(x.mint,position);
 return {position,events,changed};
}
