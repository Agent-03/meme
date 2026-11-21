// First Alert Sniper — Update B: read-only execution research audit.
// Computes ONLY from already-persisted sniper positions. Never changes
// price, signal, exit, funding, routing or trade decisions.
// Every "return" is a hypothetical observed-FDV proxy, NOT a real fill.
import {summarizeExecution} from './execution.mjs';

const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const round=x=>finite(x)?Math.round((x+Number.EPSILON)*1e6)/1e6:null;
const sort=n=>[...n].sort((a,b)=>a-b);
function median(values){
 const v=sort(values.filter(x=>finite(x)&&x>=0));
 return v.length?(v.length%2?v[(v.length-1)/2]:
  (v[v.length/2-1]+v[v.length/2])/2):null;
}
function avg(values){
 const v=values.filter(finite);
 return v.length?round(v.reduce((s,x)=>s+x,0)/v.length):null;
}
const sum=values=>round(values.reduce((s,x)=>s+(finite(x)?x:0),0));
const ranges=Object.freeze([
 {id:'4000_4999',label:'$4K–<$5K',min:4000,max:5000},
 {id:'5000_5999',label:'$5K–<$6K',min:5000,max:6000},
 {id:'6000_6900',label:'$6K–$6.9K',min:6000,max:6900.00000001}
]);
const isSniper=p=>p?.sniperMode==='FIRST_ALERT_SNIPER_V1';
const hasEntry=p=>positive(p.entryFdvUsd)&&finite(p.openedAt);
const isClosed=p=>p.status==='CLOSED'&&finite(p.realizedProxyPnlUsd)&&hasEntry(p);
const fullExit=p=>Array.isArray(p.exits)&&p.exits.length===1&&
 positive(p.exits[0]?.observedFdvUsd)&&
 (p.exits[0]?.fraction===1||p.exits[0]?.fraction===undefined);
function inspectClosed(p){
 const exit=p.exits[0];
 const entry=p.entryFdvUsd,stake=positive(p.stakeUsd)?p.stakeUsd:50;
 const gross=stake*(exit.observedFdvUsd/entry-1);
 const net=p.realizedProxyPnlUsd;
 const lag=finite(exit.triggerAt)&&finite(exit.at)&&exit.at>=exit.triggerAt?
  exit.at-exit.triggerAt:null;
 const trigger=positive(exit.triggerFdvUsd)?exit.triggerFdvUsd:null;
 // Movement from when the simulated sell was TRIGGERED to when a
 // later distinct received trade supplied the paper exit observation.
 // This is NOT venue "slippage" or a verified bid/ask spread.
 const movement=trigger===null?null:
  (exit.observedFdvUsd/trigger-1)*100;
 return {p,net,gross,drag:gross-net,lag,triggerMovementPct:movement,
  holdMs:finite(p.openedAt)&&finite(p.closedAt)&&p.closedAt>=p.openedAt?
   p.closedAt-p.openedAt:null};
}
function bucket(positions,{id,label,min,max}){
 const entered=positions.filter(p=>hasEntry(p)&&p.entryFdvUsd>=min&&p.entryFdvUsd<max);
 const closed=entered.filter(p=>isClosed(p)&&fullExit(p)).map(inspectClosed);
 const win=closed.filter(q=>q.net>0).length;
 return {id,label,entered:entered.length,closed:closed.length,
  open:entered.filter(p=>p.status==='OPEN').length,
  unresolved:entered.filter(p=>p.status==='UNRESOLVED').length,
  wins:win,winRatePct:closed.length?round(win/closed.length*100):null,
  netAfterAssumedFrictionUsd:sum(closed.map(q=>q.net)),
  grossBeforeAssumedFrictionUsd:sum(closed.map(q=>q.gross)),
  avgNetPerClosedUsd:avg(closed.map(q=>q.net))};
}
function drawdown(closed){
 const ordered=[...closed].sort((a,b)=>
  (a.p.closedAt??Infinity)-(b.p.closedAt??Infinity)||
  String(a.p.mint).localeCompare(String(b.p.mint)));
 let equity=0,peak=0,largest=0;
 for(const q of ordered){
  equity+=q.net;peak=Math.max(peak,equity);
  largest=Math.max(largest,peak-equity);
 }
 return round(largest);
}
export function summarizeSniperAudit(positions=new Map()){
 const rows=positions instanceof Map?[...positions.values()]:
  Array.isArray(positions)?positions:[];
 const sniper=rows.filter(isSniper);
 const entered=sniper.filter(hasEntry);
 const closedPositions=entered.filter(isClosed);
 const analysable=closedPositions.filter(fullExit).map(inspectClosed);
 const incompleteExits=closedPositions.length-analysable.length;
 const allClosed=analysable.map(x=>x.p);
 const cancelled=sniper.filter(p=>p.status==='CANCELLED');
 const outOfBand=entered.filter(p=>{
  const lo=positive(p.ruleSnapshot?.sniperMinFdvUsd)?
   p.ruleSnapshot.sniperMinFdvUsd:4000;
  const hi=positive(p.ruleSnapshot?.sniperMaxFdvUsd)?
   p.ruleSnapshot.sniperMaxFdvUsd:6900;
  return p.entryFdvUsd<lo||p.entryFdvUsd>hi;
 });
 const sameTradeEntries=entered.filter(p=>
  Number.isSafeInteger(p.alertSequence)&&Number.isSafeInteger(p.entrySequence)&&
  p.entrySequence<=p.alertSequence);
 const invalidExitOrders=analysable.filter(q=>
  Number.isSafeInteger(q.p.exits[0].triggerSequence)&&
  Number.isSafeInteger(q.p.exits[0].observedSequence)&&
  q.p.exits[0].observedSequence<=q.p.exits[0].triggerSequence);
 const wins=analysable.filter(x=>x.net>0),losses=analysable.filter(x=>x.net<0);
 const entryWaits=entered.map(p=>p.entryLagMs).filter(x=>finite(x)&&x>=0);
 const closeWaits=analysable.map(x=>x.lag).filter(finite);
 const holds=analysable.map(x=>x.holdMs).filter(finite);
 const triggerMovements=analysable.map(x=>x.triggerMovementPct).filter(finite);
 const mfe=entered.filter(p=>positive(p.peakObservedFdvUsd))
  .map(p=>100*(p.peakObservedFdvUsd/p.entryFdvUsd-1));
 // Older sniper snapshots did not include a trough. Null is unknown,
 // NOT an invented 0% adverse excursion.
 const mae=entered.filter(p=>positive(p.troughObservedFdvUsd))
  .map(p=>100*(p.troughObservedFdvUsd/p.entryFdvUsd-1));
 const capCancelled=cancelled.filter(p=>
  p.reason==='SNIPER_NEXT_TRADE_OUTSIDE_4000_6900');
 const capHigh=capCancelled.filter(p=>positive(p.cancelObservedFdvUsd)&&
  p.cancelObservedFdvUsd>(p.ruleSnapshot?.sniperMaxFdvUsd??6900));
 const capLow=capCancelled.filter(p=>positive(p.cancelObservedFdvUsd)&&
  p.cancelObservedFdvUsd<(p.ruleSnapshot?.sniperMinFdvUsd??4000));
 const costs=analysable.map(q=>q.drag);
 const quality=analysable.map(x=>summarizeExecution(x.p));
 const modeled=quality.filter(x=>x.status==='MODEL_ONLY');
 const unknown=quality.filter(x=>x.status!=='MODEL_ONLY');
 return {
  version:1,phase:'B_SNIPER_EXECUTION_AUDIT',paperOnly:true,
  realOrders:false,verifiedFills:0,changesTrading:false,
  sniperMode:'FIRST_ALERT_SNIPER_V1',
  performanceStatus:analysable.length===0?'NO_CLOSED_SNIPER_TRADES':
   analysable.length<30?'SMALL_CLOSED_SAMPLE':'UNVERIFIED_PAPER_SAMPLE',
  cohort:{
   totalSignals:sniper.length,entered:entered.length,
   entryConversionPct:sniper.length?round(entered.length/sniper.length*100):null,
   pending:sniper.filter(p=>p.status==='PENDING_ENTRY').length,
   open:entered.filter(p=>p.status==='OPEN').length,
   closed:closedPositions.length,
   unresolved:entered.filter(p=>p.status==='UNRESOLVED').length,
   cancelled:cancelled.length,capRejected:capCancelled.length,
   capRejectedTooHigh:capHigh.length,capRejectedTooLow:capLow.length,
   capRejectedWithUnknownObservedPrice:capCancelled.length-capHigh.length-capLow.length,
   timedOut:cancelled.filter(p=>
    p.reason==='NO_NEXT_OBSERVED_TRADE_WITHIN_ENTRY_WINDOW').length,
   insufficientCash:cancelled.filter(p=>
    p.reason==='INSUFFICIENT_FIRST_ALERT_ACCOUNT_CASH').length,
   modeledImpactRejected:cancelled.filter(p=>
    p.reason==='MODELED_POOL_IMPACT_EXCEEDS_ACCOUNT_LIMIT').length,
   manualCancelled:cancelled.filter(p=>
    p.reason==='MANUAL_DISMISS_BEFORE_FIRST_ALERT_ENTRY').length,
   completedFullExitEvidence:analysable.length,
   incompleteExitEvidence:incompleteExits
  },
  performance:{
   closedWithFullExitEvidence:analysable.length,
   wins:wins.length,losses:losses.length,
   breakeven:analysable.length-wins.length-losses.length,
   winRatePct:analysable.length?round(wins.length/analysable.length*100):null,
   totalGrossBeforeAssumedFrictionUsd:analysable.length?
    sum(analysable.map(x=>x.gross)):null,
   totalNetAfterAssumedFrictionUsd:analysable.length?
    sum(analysable.map(x=>x.net)):null,
   totalAssumedFrictionDragUsd:analysable.length?sum(costs):null,
   avgNetPerClosedUsd:avg(analysable.map(x=>x.net)),
   avgWinnerNetUsd:avg(wins.map(x=>x.net)),
   avgLoserNetUsd:avg(losses.map(x=>x.net)),
   closedOnlySequenceDrawdownUsd:analysable.length?drawdown(analysable):null,
   winnersToLossesRatio:losses.length&&wins.length?
    round(wins.length/losses.length):null
  },
  observedTiming:{
   entrySamples:entryWaits.length,exitSamples:closeWaits.length,
   medianSignalToEntryMs:median(entryWaits),
   meanSignalToEntryMs:avg(entryWaits),
   medianIntentToObservedExitMs:median(closeWaits),
   meanIntentToObservedExitMs:avg(closeWaits),
   medianEntryToObservedExitMs:median(holds),
   meanEntryToObservedExitMs:avg(holds),
   medianTriggerToObservedFdvMovementPct:median(triggerMovements.map(Math.abs)),
   avgTriggerToObservedFdvMovementPct:avg(triggerMovements),
   favorableExcursionSamples:mfe.length,
   avgObservedFavorableExcursionPct:avg(mfe),
   adverseExcursionSamples:mae.length,
   avgObservedAdverseExcursionPct:avg(mae)
  },
  exitReasons:Object.fromEntries([
   'FIRST_OBSERVED_SELL','FDV_BELOW_ENTRY','SNIPER_FAST_PROFIT_TARGET',
   'SNIPER_MAX_HOLD'].map(reason=>[reason,analysable.filter(
    q=>q.p.lastExitReason===reason||q.p.exits[0]?.reason===reason).length])),
  rejectedContinuation:{
   capRejected:capCancelled.length,
   withLaterObservedTrades:capCancelled.filter(p=>
    (p.postCancelObservedTrades??0)>0).length,
   laterObserved10kOrMore:capCancelled.filter(p=>
    positive(p.postCancelPeakLaterFdvUsd)&&p.postCancelPeakLaterFdvUsd>=10000).length,
   note:'Only subsequent RECEIVED monitored trades after a cap rejection are inspected. Missing or ended subscriptions are unknown. Later $10K FDV does NOT mean a legal $6.9K entry was possible.'
  },
  exitExecutionQuality:{
   modeledClosed:modeled.length,unverifiedOrLegacyClosed:unknown.length,
   modeledSubsetPnlUsd:modeled.length?sum(modeled.map(
    x=>x.modeledRealizedPnlUsd)):null,
   stressedModeledSubsetPnlUsd:modeled.length?sum(modeled.map(
    x=>x.stressRealizedPnlUsd)):null,
   modelingCoveragePct:analysable.length?
    round(modeled.length/analysable.length*100):null
  },
  entryIntegrity:{
   aboveOrBelowSavedBand:outOfBand.length,
   sameOrPriorTradeEntries:sameTradeEntries.length,
   exitSequenceViolations:invalidExitOrders.length,
   reliableAgainstRules:outOfBand.length===0&&sameTradeEntries.length===0&&
    invalidExitOrders.length===0
  },
  bands:ranges.map(b=>bucket(sniper,b)),
  exclusions:{
   historicalNonSniperPositions:rows.length-sniper.length,
   unfilledExcludedFromWinRate:sniper.length-closedPositions.length,
   unresolvedExcludedFromClosedPnl:sniper.filter(p=>p.status==='UNRESOLVED').length,
   openExcludedFromClosedPnl:sniper.filter(p=>p.status==='OPEN').length,
   closedWithoutFullExitEvidence:incompleteExits
  },
  caveats:[
   'Observed FDV ratio is not a swap quote or guaranteed executable HFT fill.',
   'Net is the existing hypothetical FDV proxy with assumed fee and slippage, NOT real net account profits.',
   'Costs, realized returns and drawdown cover only closed, full-exit evidence; open and unresolved risks are excluded.',
   'Latency is the interval between RECEIVED trade observations; not infrastructure or transaction inclusion time.',
   'Model-stressed returns cover only complete canonical pool evidence and are not comparable to all-trade net totals.',
   'Later observed runner activity after rejected trades is descriptive, biased by continuing feed coverage, and is not a missed fill.'
  ]
 };
}
