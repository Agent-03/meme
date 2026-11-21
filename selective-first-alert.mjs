// Selective First Alert v2: independent, strictly causal paper experiment.
// All entry/exit decisions require observed trade evidence. No on-chain orders.
import {assessEntryExecution,assessExitExecution,summarizeExecution,summarizeExecutionCohort} from './execution.mjs';
const good=n=>typeof n==='number'&&Number.isFinite(n)&&n>0;
const finite=n=>typeof n==='number'&&Number.isFinite(n);
const round=n=>Math.round((n+Number.EPSILON)*1e6)/1e6;
export const DEFAULT_SELECTIVE_FIRST_ALERT_RULES=Object.freeze({
 enabled:true,stakeUsd:100,minBuySol3s:.75,maxSpikePct3s:.80,
 maxEntryChasePct:.12,maxEntryWaitMs:5000,hardStopPct:.05,
 profitArmPct:.12,trailingStopPct:.08,maxHoldMs:45000,
 softReviewMs:8000,softMinBuySol3s:.25,quoteMaxAgeMs:90000,
 entrySlippageBps:100,exitSlippageBps:100,feeBpsPerSide:30
});
const fresh=(x,r)=>x.isNewTrade===true&&Number.isSafeInteger(x.seq)&&
 x.tracking===true&&good(x.fdvUsd)&&finite(x.quoteAt)&&
 x.now>=x.quoteAt&&x.now-x.quoteAt<=r.quoteMaxAgeMs;
// A watchlist signal can be promoted on a non-trade assessment tick.
// Accept that SIGNAL only if an actual recently observed trade and confirmed
// coverage support it. ENTRY and EXIT still require distinct new trades.
const freshSignal=(x,r)=>Number.isSafeInteger(x.seq)&&x.tracking===true&&
 good(x.fdvUsd)&&finite(x.quoteAt)&&x.now>=x.quoteAt&&
 x.now-x.quoteAt<=r.quoteMaxAgeMs&&
 (x.isNewTrade===true||finite(x.metrics?.lastTradeAgeMs)&&
  x.metrics.lastTradeAgeMs>=0&&x.metrics.lastTradeAgeMs<=1500);
const event=(p,action,at,extra={})=>({
 type:'selective_first_alert_trade',strategy:'SELECTIVE_FIRST_ALERT_V2',
 mint:p.mint,at,action,status:p.status,
 alertAt:p.alertAt,alertSequence:p.alertSequence,alertFdvUsd:p.alertFdvUsd,
 entryFdvUsd:p.entryFdvUsd??null,realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,
 paperOnly:true,shadowOnly:true,...extra
});
const evidence=x=>({
 at:x.now,fdvUsd:finite(x.fdvUsd)?x.fdvUsd:null,
 spikePct3s:finite(x.spikePct3s)?round(x.spikePct3s):null,
 buySol3s:finite(x.metrics?.buySol3s)?x.metrics.buySol3s:null,
 netSol3s:finite(x.metrics?.netSol3s)?x.metrics.netSol3s:null,
 sellSol3s:finite(x.metrics?.sellSol3s)?x.metrics.sellSol3s:null,
 uniqueBuyers3s:finite(x.metrics?.uniqueBuyers3s)?x.metrics.uniqueBuyers3s:null,
 walletConcentration5s:finite(x.metrics?.buyWalletConcentration5s)?
  x.metrics.buyWalletConcentration5s:null,
 coverageConfirmed:x.metrics?.coverageConfirmed===true,
 volumeComplete3s:x.metrics?.volumeComplete3s===true,
 observedSequence:x.seq
});
// We deliberately do NOT require a wallet-count minimum: winners in the
// research sample sometimes had concentrated buying. The fact is reported.
export function selectiveEntryFailures(x,r=DEFAULT_SELECTIVE_FIRST_ALERT_RULES){
 const m=x.metrics||{},fail=[];
 if(!freshSignal(x,r))fail.push('NO_FRESH_CONFIRMED_TRADE');
 if(m.coverageConfirmed!==true||m.volumeComplete3s!==true)
  fail.push('INCOMPLETE_THREE_SECOND_COVERAGE');
 if(!finite(m.buySol3s)||m.buySol3s<r.minBuySol3s)
  fail.push('INSUFFICIENT_THREE_SECOND_BUYS');
 if(!finite(m.netSol3s)||m.netSol3s<=0)fail.push('NONPOSITIVE_NET_BUYING');
 // Without two price observations the 80% pump detector cannot be verified.
 if(!finite(x.spikePct3s))fail.push('PRICE_SPIKE_HISTORY_UNAVAILABLE');
 else if(x.spikePct3s>=r.maxSpikePct3s)fail.push('EXTREME_THREE_SECOND_FDV_SPIKE');
 return fail;
}
export function stepSelectiveFirstAlert(previous,x,r=DEFAULT_SELECTIVE_FIRST_ALERT_RULES,
 {newAlert=false,firstSignal=null}={}){
 const p=previous?structuredClone(previous):null,events=[];
 if(!r.enabled)return {position:p,events};
 if(!p){
  if(!newAlert||!firstSignal||x.entryDismissed||!Number.isSafeInteger(x.seq))
   return {position:null,events};
  const alertAt=finite(firstSignal.at)?firstSignal.at:x.now;
  const f=selectiveEntryFailures(x,r);
  const position={
   mint:x.mint,strategy:'SELECTIVE_FIRST_ALERT_V2',
   status:f.length?'CANCELLED':'PENDING_ENTRY',
   alertAt,alertSequence:x.seq,
   alertFdvUsd:good(firstSignal.capUsd)?firstSignal.capUsd:x.fdvUsd,
   setupType:firstSignal.setupType||'UNKNOWN',
   entryFdvUsd:null,entrySequence:null,openedAt:null,
   closedAt:f.length?x.now:null,entryTradeSide:null,
   stakeUsd:r.stakeUsd,units:0,remainingFraction:0,
   realizedProxyPnlUsd:0,pendingExit:null,exits:[],
   lastObservedFdvUsd:null,peakObservedFdvUsd:null,
   reason:f.length?'ENTRY_FILTERED: '+f.join(', '):
    'Qualified research alert; awaiting fresh distinct buy confirmation',
   filterReasons:f,signalEvidence:evidence(x),ruleSnapshot:{...r}
  };
  events.push(event(position,f.length?'FILTERED':'ALERT',x.now,{
   observedSequence:x.seq,setupType:position.setupType,
   filterReasons:f,signalEvidence:position.signalEvidence,
   note:'Alert-only evaluation; no same-observation or retroactive fill.'}));
  return {position,events};
 }
 if(p.status==='PENDING_ENTRY'){
  let reason=null;
  if(x.entryDismissed)reason='ENTRY_DISMISSED_BEFORE_BUY';
  else if(x.now>p.alertAt+r.maxEntryWaitMs)reason='BUY_CONFIRMATION_TIMEOUT';
  else if(fresh(x,r)&&x.seq>p.alertSequence&&x.now>=p.alertAt){
   if(x.tradeSide!=='buy')reason='FIRST_POST_ALERT_TRADE_NOT_BUY';
   else if(x.fdvUsd>p.alertFdvUsd*(1+r.maxEntryChasePct))
    reason='ENTRY_TOO_FAR_ABOVE_ALERT';
   else if(x.metrics?.coverageConfirmed!==true||
    x.metrics?.volumeComplete3s!==true||
    !finite(x.metrics?.buySol3s)||x.metrics.buySol3s<r.minBuySol3s||
    !finite(x.metrics?.netSol3s)||x.metrics.netSol3s<=0)
    reason='BUY_PRESSURE_NOT_SUSTAINED';
   else if(!finite(x.spikePct3s)||x.spikePct3s>=r.maxSpikePct3s)
    reason='LATE_EXTREME_SPIKE_OR_MISSING_HISTORY';
   else{
    p.status='OPEN';p.openedAt=x.now;p.entrySequence=x.seq;
    p.entryFdvUsd=x.fdvUsd;p.entryTradeSide='buy';
    p.entryLagMs=x.now-p.alertAt;p.entryEvidence=evidence(x);
    p.entryExecution=assessEntryExecution({
     stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,evidence:x.executionEvidence,
     entrySlippageBps:r.entrySlippageBps,feeBpsPerSide:r.feeBpsPerSide
    });
    p.entryProxyFdvUsd=x.fdvUsd*(1+r.entrySlippageBps/10000);
    p.units=p.stakeUsd/(x.fdvUsd*
     (1+(r.entrySlippageBps+r.feeBpsPerSide)/10000));
    p.remainingFraction=1;p.lastObservedFdvUsd=x.fdvUsd;
    p.peakObservedFdvUsd=x.fdvUsd;
    p.reason='Observed fresh buy confirmed after filtered alert';
    events.push(event(p,'OPEN',x.now,{observedSequence:x.seq,
     tradeSide:'buy',entryEvidence:p.entryEvidence,
     entryExecution:p.entryExecution,stakeUsd:p.stakeUsd,
     note:'Entry occurs on a different observed buy, not the alert.'}));
   }
  }
  if(reason){
   p.status='CANCELLED';p.closedAt=x.now;p.reason=reason;
   p.filterReasons=[...p.filterReasons,reason];
   events.push(event(p,'CANCEL',x.now,{reason,
    observedSequence:x.seq,filterReasons:p.filterReasons,
    note:'No purchase; rejected/expired candidate retained for comparison.'}));
  }
  return {position:p,events};
 }
 if(p.status==='OPEN'){
  if(x.entryDismissed){
   p.status='UNRESOLVED';p.closedAt=x.now;
   p.reason='Monitoring dismissed before observed exit; not a fill';
   events.push(event(p,'UNRESOLVED',x.now,{reason:p.reason}));
   return {position:p,events};
  }
  if(!fresh(x,r)||x.seq<=p.entrySequence||
   x.seq<=(p.lastObservedSequence??p.entrySequence))
   return {position:p,events};
  p.lastObservedSequence=x.seq;
  p.lastObservedFdvUsd=x.fdvUsd;
  p.peakObservedFdvUsd=Math.max(p.peakObservedFdvUsd??p.entryFdvUsd,x.fdvUsd);
  if(p.pendingExit){
   const intent=p.pendingExit;
   if(x.seq>intent.triggerSequence&&x.now>=intent.triggerAt){
    const proceeds=p.units*x.fdvUsd*(1-(r.exitSlippageBps+r.feeBpsPerSide)/10000);
    const pnl=round(proceeds-p.stakeUsd);
    const exit={at:x.now,reason:intent.reason,fraction:1,
     observedFdvUsd:x.fdvUsd,proxyFdvUsd:x.fdvUsd*(1-r.exitSlippageBps/10000),
     proceedsUsd:round(proceeds),costBasisUsd:p.stakeUsd,proxyPnlUsd:pnl,
     observedSequence:x.seq,triggerAt:intent.triggerAt,
     triggerSequence:intent.triggerSequence,
     triggerFdvUsd:intent.triggerFdvUsd,triggerTradeSide:intent.triggerTradeSide,
     coverageGapAfterTrigger:!!intent.coverageGapAfterTrigger,
     waitMs:x.now-intent.triggerAt,
     execution:assessExitExecution({
      entryExecution:p.entryExecution,stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,
      fraction:1,evidence:x.executionEvidence,
      exitSlippageBps:r.exitSlippageBps,feeBpsPerSide:r.feeBpsPerSide
     })};
    p.exits.push(exit);p.status='CLOSED';p.closedAt=x.now;
    p.remainingFraction=0;p.realizedProxyPnlUsd=pnl;p.pendingExit=null;
    p.lastExitReason=intent.reason;p.lastExitSequence=x.seq;
    p.lastExitObservedFdvUsd=x.fdvUsd;
    p.postExitPeakObservedFdvUsd=x.fdvUsd;
    p.postExitTroughObservedFdvUsd=x.fdvUsd;p.postExitObservedTrades=0;
    p.reason='Exited at later observed trade after '+intent.reason;
    events.push(event(p,'EXIT',x.now,{exit,reason:intent.reason,
     observedSequence:x.seq,triggerFdvUsd:intent.triggerFdvUsd}));
   }
   return {position:p,events};
  }
  const held=x.now-p.openedAt;
  let reason=null;
  if(x.fdvUsd<=p.entryFdvUsd*(1-r.hardStopPct))reason='FIVE_PERCENT_LOSS_TRIGGER';
  else if(p.peakObservedFdvUsd>=p.entryFdvUsd*(1+r.profitArmPct)&&
   x.fdvUsd<=p.peakObservedFdvUsd*(1-r.trailingStopPct))
   reason='PROFIT_TRAIL_TRIGGER';
  else if(x.tradeSide==='sell')reason='FIRST_OBSERVED_SELL';
  else if(held>=r.maxHoldMs)reason='MAX_HOLD_TIMEOUT';
  else if(held>=r.softReviewMs&&
   finite(x.metrics?.buySol3s)&&x.metrics.buySol3s<r.softMinBuySol3s)
   reason='WEAK_BUYING_AFTER_TIME_REVIEW';
  if(reason){
   p.pendingExit={reason,triggerAt:x.now,triggerSequence:x.seq,
    triggerFdvUsd:x.fdvUsd,triggerTradeSide:x.tradeSide||null};
   p.reason='Exit intent '+reason+'; next observed trade required for proxy fill';
   events.push(event(p,'EXIT_INTENT',x.now,{reason,
    observedSequence:x.seq,triggerFdvUsd:x.fdvUsd,
    note:'5% trigger is not a maximum loss; next real observation determines proxy exit.'}));
  }
  return {position:p,events};
 }
 if(p.status==='CLOSED'&&fresh(x,r)&&x.seq>(p.lastExitSequence??p.entrySequence??0)){
  p.postExitObservedTrades=(p.postExitObservedTrades??0)+1;
  p.postExitPeakObservedFdvUsd=Math.max(p.postExitPeakObservedFdvUsd??0,x.fdvUsd);
  p.postExitTroughObservedFdvUsd=Math.min(p.postExitTroughObservedFdvUsd??x.fdvUsd,x.fdvUsd);
 }
 return {position:p,events};
}
export function advanceSelectiveFirstAlertLedger(positions,x,r=DEFAULT_SELECTIVE_FIRST_ALERT_RULES,options={}){
 const prior=positions.get(x.mint)||null;
 const {position,events}=stepSelectiveFirstAlert(prior,x,r,options);
 const changed=!!position&&(!prior||JSON.stringify(prior)!==JSON.stringify(position));
 if(changed)positions.set(x.mint,position);
 return {position,events,changed};
}
export function selectiveFirstAlertSummary(p){
 if(!p)return null;
 const r=p.ruleSnapshot||DEFAULT_SELECTIVE_FIRST_ALERT_RULES;
 const unrealizedProxyPnlUsd=p.status==='OPEN'&&good(p.units)&&good(p.lastObservedFdvUsd)?
  round(p.units*p.lastObservedFdvUsd*(1-(r.exitSlippageBps+r.feeBpsPerSide)/10000)-p.stakeUsd):null;
 return {strategy:'SELECTIVE_FIRST_ALERT_V2',paperOnly:true,shadowOnly:true,realOrders:false,
  status:p.status,alertAt:p.alertAt,alertFdvUsd:p.alertFdvUsd,
  setupType:p.setupType,openedAt:p.openedAt,closedAt:p.closedAt,
  entryFdvUsd:p.entryFdvUsd,entrySequence:p.entrySequence,
  entryLagMs:p.entryLagMs??null,entryTradeSide:p.entryTradeSide,
  signalEvidence:p.signalEvidence,entryEvidence:p.entryEvidence??null,
  filterReasons:p.filterReasons??[],reason:p.reason,
  pendingExit:p.pendingExit??null,exits:p.exits??[],
  lastObservedFdvUsd:p.lastObservedFdvUsd,
  peakObservedFdvUsd:p.peakObservedFdvUsd,
  lastExitReason:p.lastExitReason??null,
  lastExitObservedFdvUsd:p.lastExitObservedFdvUsd??null,
  remainingFraction:p.remainingFraction,stakeUsd:p.stakeUsd,
  realizedProxyPnlUsd:p.realizedProxyPnlUsd,
  unrealizedProxyPnlUsd,execution:summarizeExecution(p),
  note:'Research-only independent selective entry; all fills are observed-FDV proxies, not guaranteed executable prices.'};
}
export function summarizeSelectiveFirstAlert(positions,firstAlerts,enabled=true){
 const all=[...positions.values()],closed=all.filter(p=>p.status==='CLOSED');
 const paired=closed.filter(p=>firstAlerts.get(p.mint)?.status==='CLOSED');
 const sum=arr=>round(arr.reduce((n,p)=>n+(p.realizedProxyPnlUsd||0),0));
 const filtered=all.filter(p=>p.status==='CANCELLED');
 const reasons={};
 for(const p of filtered)for(const reason of p.filterReasons||[p.reason])
  reasons[reason]=(reasons[reason]||0)+1;
 return {enabled,strategy:'SELECTIVE_FIRST_ALERT_V2',total:all.length,
  filtered:filtered.length,filterReasons:reasons,
  pending:all.filter(p=>p.status==='PENDING_ENTRY').length,
  open:all.filter(p=>p.status==='OPEN').length,closed:closed.length,
  cancelled:filtered.length,unresolved:all.filter(p=>p.status==='UNRESOLVED').length,
  winners:closed.filter(p=>p.realizedProxyPnlUsd>0).length,
  totalClosedRealizedProxyPnlUsd:sum(closed),
  executionQuality:summarizeExecutionCohort(all),
  pairedWithFirstAlert:paired.length,
  pairedSelectiveProxyPnlUsd:sum(paired),
  pairedFirstAlertProxyPnlUsd:sum(paired.map(p=>firstAlerts.get(p.mint))),
  note:'No predeployment backfill. Selective entry observations can differ from First Alert; closed-pair comparison is selection-biased, not controlled execution evidence.'};
}
