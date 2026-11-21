// Independent paper-only Runner Hold experiment. Entry is an exact copy of
// a newly observed First Alert OPEN; never backfill or invent additional buys.
// Unlike First Alert, microscopic sells alone do not trigger an exit.
import {assessExitExecution,summarizeExecution,summarizeExecutionCohort} from './execution.mjs';
const valid=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>valid(x)&&x>0;
const round=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
export const DEFAULT_RUNNER_HOLD_RULES=Object.freeze({
 enabled:true,hardStopPct:.12,trailArmGainPct:.20,trailingStopPct:.15,
 significantSellSol:.40,flowSellSol3s:.80,flowSellDominance:1.5,
 softTimeMs:45000,softTimeMinGainPct:.08,absoluteMaxHoldMs:90000,
 exitSlippageBps:100,feeBpsPerSide:30,quoteMaxAgeMs:90000
});
const event=(p,action,at,extra={})=>({
 type:'runner_hold_trade',strategy:'RUNNER_HOLD',
 mint:p.mint,at,action,status:p.status,
 alertAt:p.alertAt??null,entryFdvUsd:p.entryFdvUsd??null,
 realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,
 paperOnly:true,shadowOnly:true,...extra
});
const fresh=(x,r)=>x.isNewTrade===true&&Number.isSafeInteger(x.seq)&&
 x.tracking===true&&positive(x.fdvUsd)&&valid(x.quoteAt)&&
 x.now>=x.quoteAt&&x.now-x.quoteAt<=r.quoteMaxAgeMs;
export function stepRunnerHold(previous,firstAlert,x,
 r=DEFAULT_RUNNER_HOLD_RULES,{openedFirstAlertOnThisTick=false}={}){
 const p=previous?structuredClone(previous):null,events=[];
 if(!r.enabled)return {position:p,events};
 if(!p){
  // Never create a second trade from an already-open/historical First Alert.
  if(!openedFirstAlertOnThisTick||firstAlert?.status!=='OPEN'||
   firstAlert?.entrySequence!==x.seq||!fresh(x,r)||x.entryDismissed)return {position:null,events};
  const position={
   mint:x.mint,strategy:'RUNNER_HOLD',status:'OPEN',
   alertAt:firstAlert.alertAt,alertFdvUsd:firstAlert.alertFdvUsd,
   setupType:firstAlert.setupType,openedAt:firstAlert.openedAt,
   entrySequence:firstAlert.entrySequence,entryFdvUsd:firstAlert.entryFdvUsd,
   entryProxyFdvUsd:firstAlert.entryProxyFdvUsd,
   entryExecution:structuredClone(firstAlert.entryExecution??null),
   entryTradeSide:firstAlert.entryTradeSide??null,
   stakeUsd:firstAlert.stakeUsd,units:firstAlert.units,remainingFraction:1,
   realizedProxyPnlUsd:0,lastObservedFdvUsd:firstAlert.entryFdvUsd,
   peakObservedFdvUsd:firstAlert.entryFdvUsd,lastExitReason:null,
   pendingExit:null,exits:[],closedAt:null,
   ignoredSmallSells:0,significantSellTriggers:0,ruleSnapshot:{...r},
   reason:'Same observed entry as First Alert; independent holding rules'
  };
  events.push(event(position,'OPEN',x.now,{
   entrySequence:position.entrySequence,entryFdvUsd:position.entryFdvUsd,
   observedSequence:x.seq,entryExecution:position.entryExecution,
   stakeUsd:position.stakeUsd,
   note:'Copies First Alert observed entry and fees, without new paper order or second fill'}));
  return {position,events};
 }
 if(p.status==='OPEN'&&x.entryDismissed){
  p.status='UNRESOLVED';p.closedAt=x.now;
  p.reason='Monitoring dismissed; unsold simulated position unresolved';
  events.push(event(p,'UNRESOLVED',x.now,{reason:p.reason}));
  return {position:p,events};
 }
 if(p.status!=='OPEN'){
  // Preserve closed result. No re-entry or false new peak when disconnected.
  if(p.status==='CLOSED'&&fresh(x,r)&&x.seq>(p.lastExitSequence??p.entrySequence)&&
   x.now>=p.closedAt){
   p.postExitObservedTrades=(p.postExitObservedTrades??0)+1;
   p.postExitPeakObservedFdvUsd=Math.max(p.postExitPeakObservedFdvUsd??0,x.fdvUsd);
   p.postExitTroughObservedFdvUsd=Math.min(
    p.postExitTroughObservedFdvUsd??x.fdvUsd,x.fdvUsd);
  }
  return {position:p,events};
 }
 if(!fresh(x,r)||x.seq<=p.entrySequence||
  x.seq<=(p.lastObservedSequence??p.entrySequence))return {position:p,events};
 p.lastObservedSequence=x.seq;
 p.lastObservedFdvUsd=x.fdvUsd;
 p.peakObservedFdvUsd=Math.max(p.peakObservedFdvUsd??p.entryFdvUsd,x.fdvUsd);
 if(p.pendingExit){
  if(x.seq>p.pendingExit.triggerSequence&&x.now>=p.pendingExit.triggerAt){
   const trigger=p.pendingExit,rate=(r.exitSlippageBps+r.feeBpsPerSide)/10000;
   const proceeds=p.units*x.fdvUsd*(1-rate),pnl=proceeds-p.stakeUsd;
   const exit={
    at:x.now,reason:trigger.reason,fraction:1,
    observedFdvUsd:x.fdvUsd,
    proxyFdvUsd:x.fdvUsd*(1-r.exitSlippageBps/10000),
    proceedsUsd:round(proceeds),costBasisUsd:p.stakeUsd,
    proxyPnlUsd:round(pnl),observedSequence:x.seq,
    triggerAt:trigger.triggerAt,triggerSequence:trigger.triggerSequence,
    triggerFdvUsd:trigger.triggerFdvUsd,waitMs:x.now-trigger.triggerAt,
    coverageGapAfterTrigger:!!trigger.coverageGapAfterTrigger,
    execution:assessExitExecution({
     entryExecution:p.entryExecution,stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,
     fraction:1,evidence:x.executionEvidence,
     exitSlippageBps:r.exitSlippageBps,feeBpsPerSide:r.feeBpsPerSide
    })
   };
   p.exits.push(exit);p.status='CLOSED';p.closedAt=x.now;
   p.realizedProxyPnlUsd=round(pnl);p.remainingFraction=0;
   p.lastExitReason=trigger.reason;p.lastExitSequence=x.seq;
   p.lastExitObservedFdvUsd=x.fdvUsd;p.pendingExit=null;
   p.postExitPeakObservedFdvUsd=x.fdvUsd;
   p.postExitTroughObservedFdvUsd=x.fdvUsd;p.postExitObservedTrades=0;
   p.reason='Closed on the next distinct observed trade after '+trigger.reason;
   events.push(event(p,'EXIT',x.now,{exit,reason:trigger.reason,
    observedSequence:x.seq,triggerFdvUsd:trigger.triggerFdvUsd}));
  }
  return {position:p,events};
 }
 const held=x.now-p.openedAt;
 const sell=x.tradeSide==='sell';
 const largeSell=sell&&valid(x.tradeSol)&&x.tradeSol>=r.significantSellSol;
 const m=x.metrics||{};
 const flowDominant=sell&&valid(m.sellSol3s)&&valid(m.buySol3s)&&
  m.sellSol3s>=r.flowSellSol3s&&
  m.sellSol3s>=m.buySol3s*r.flowSellDominance;
 let reason=null;
 // Hard protection and trailing protection always override the time review.
 if(x.fdvUsd<=p.entryFdvUsd*(1-r.hardStopPct))reason='HARD_STOP';
 else if(p.peakObservedFdvUsd>=p.entryFdvUsd*(1+r.trailArmGainPct)&&
  x.fdvUsd<=p.peakObservedFdvUsd*(1-r.trailingStopPct))reason='TRAILING_STOP';
 else if(largeSell||flowDominant)reason=largeSell?'SIGNIFICANT_SELL':'SELL_FLOW_BREAKDOWN';
 else if(held>=r.absoluteMaxHoldMs)reason='ABSOLUTE_TIME_LIMIT';
 else if(held>=r.softTimeMs&&
  (x.fdvUsd<=p.entryFdvUsd*(1+r.softTimeMinGainPct)||
   valid(m.buySol3s)&&m.buySol3s<.15))reason='WEAK_TIME_EXIT';
 if(!reason){
  if(sell&&!largeSell&&!flowDominant)p.ignoredSmallSells=(p.ignoredSmallSells??0)+1;
  return {position:p,events};
 }
 if(largeSell||flowDominant)p.significantSellTriggers=(p.significantSellTriggers??0)+1;
 p.pendingExit={reason,triggerAt:x.now,triggerSequence:x.seq,
  triggerFdvUsd:x.fdvUsd,triggerTradeSide:x.tradeSide??null};
 p.reason='Runner Hold exit intent: '+reason+'; awaiting a subsequent actual trade';
 events.push(event(p,'EXIT_INTENT',x.now,{reason,observedSequence:x.seq,
  triggerFdvUsd:x.fdvUsd,observedSellSol:valid(x.tradeSol)?x.tradeSol:null,
  sellSol3s:valid(m.sellSol3s)?m.sellSol3s:null,
  buySol3s:valid(m.buySol3s)?m.buySol3s:null,
  note:'Exit is an intent, not an executed fill; a later trade is required'}));
 return {position:p,events};
}
export function advanceRunnerHoldLedger(positions,firstAlert,x,r=DEFAULT_RUNNER_HOLD_RULES,options={}){
 const prior=positions.get(x.mint)||null;
 const {position,events}=stepRunnerHold(prior,firstAlert,x,r,options);
 const changed=!!position&&(!prior||JSON.stringify(prior)!==JSON.stringify(position));
 if(changed)positions.set(x.mint,position);
 return {position,events,changed};
}
export function runnerHoldSummary(p){
 if(!p)return null;
 const r=p.ruleSnapshot||DEFAULT_RUNNER_HOLD_RULES;
 const unrealizedProxyPnlUsd=p.status==='OPEN'&&positive(p.lastObservedFdvUsd)&&positive(p.units)?
  round(p.units*p.lastObservedFdvUsd*
   (1-(r.exitSlippageBps+r.feeBpsPerSide)/10000)-p.stakeUsd):null;
 return {
  strategy:'RUNNER_HOLD',paperOnly:true,shadowOnly:true,realOrders:false,
  status:p.status,alertAt:p.alertAt,alertFdvUsd:p.alertFdvUsd??null,
  setupType:p.setupType,openedAt:p.openedAt??null,closedAt:p.closedAt??null,
  entryFdvUsd:p.entryFdvUsd??null,entrySequence:p.entrySequence,
  lastObservedFdvUsd:p.lastObservedFdvUsd??null,
  peakObservedFdvUsd:p.peakObservedFdvUsd??null,
  lastExitObservedFdvUsd:p.lastExitObservedFdvUsd??null,
  lastExitReason:p.lastExitReason??null,pendingExit:p.pendingExit??null,
  exits:p.exits??[],entryExecution:p.entryExecution??null,
  execution:summarizeExecution(p),
  stakeUsd:p.stakeUsd,remainingFraction:p.remainingFraction,
  realizedProxyPnlUsd:p.realizedProxyPnlUsd,
  unrealizedProxyPnlUsd,ignoredSmallSells:p.ignoredSmallSells??0,
  significantSellTriggers:p.significantSellTriggers??0,
  postExitPeakObservedFdvUsd:p.postExitPeakObservedFdvUsd??null,
  postExitTroughObservedFdvUsd:p.postExitTroughObservedFdvUsd??null,
  postExitObservedTrades:p.postExitObservedTrades??0,
  ruleSnapshot:p.ruleSnapshot,reason:p.reason,
  note:'Runner Hold uses the same entry as First Alert but exits only after a hard stop, armed trailing stop, significant observed selling, or time rule; actual exit requires a later trade.'
 };
}
export function summarizeRunnerHold(holds,firstAlerts,enabled=true){
 const all=[...holds.values()],closed=all.filter(p=>p.status==='CLOSED');
 const paired=closed.filter(p=>firstAlerts.get(p.mint)?.status==='CLOSED'&&
  firstAlerts.get(p.mint)?.entrySequence===p.entrySequence&&
  firstAlerts.get(p.mint)?.entryFdvUsd===p.entryFdvUsd);
 const sum=a=>round(a.reduce((n,p)=>n+(p.realizedProxyPnlUsd??0),0));
 const pairedFirstAlert=sum(paired.map(p=>firstAlerts.get(p.mint)));
 return {
  enabled,strategy:'RUNNER_HOLD',total:all.length,
  open:all.filter(p=>p.status==='OPEN').length,
  closed:closed.length,cancelled:all.filter(p=>p.status==='CANCELLED').length,
  unresolved:all.filter(p=>p.status==='UNRESOLVED').length,
  pendingExits:all.filter(p=>p.status==='OPEN'&&p.pendingExit).length,
  winners:closed.filter(p=>p.realizedProxyPnlUsd>0).length,
  totalClosedRealizedProxyPnlUsd:sum(closed),
  executionQuality:summarizeExecutionCohort(all),
  pairedWithFirstAlert:paired.length,pairedRunnerPnlUsd:sum(paired),
  pairedFirstAlertPnlUsd:pairedFirstAlert,
  pairedDifferenceUsd:round(sum(paired)-pairedFirstAlert),
  ignoredSmallSells:all.reduce((n,p)=>n+(p.ignoredSmallSells??0),0),
  exitsByReason:Object.fromEntries(
   [...new Set(closed.map(p=>p.lastExitReason))].filter(Boolean)
    .map(reason=>[reason,closed.filter(p=>p.lastExitReason===reason).length])),
  note:'Paired comparison includes only CLOSED positions with identical First Alert entry sequence and FDV. Proxy P&L is not a verified executable return.'
 };
}
