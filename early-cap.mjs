// Independent experimental $3k-$4k FDV entry, $8k FDV exit model.
// No wallet/order path. Every entry and exit is a distinct observed trade.
// The selected FDV is an indicative mark, not executable market cap/liquidity.
import {assessEntryExecution,assessExitExecution,summarizeExecution,summarizeExecutionCohort} from './execution.mjs';
const valid=x=>typeof x==='number'&&Number.isFinite(x);
const good=x=>valid(x)&&x>0;
const round=x=>Math.round((x+Number.EPSILON)*1e6)/1e6;
export const DEFAULT_EARLY_CAP_RULES=Object.freeze({
 enabled:true,stakeUsd:100,entryMinUsd:3000,entryMaxUsd:4000,
 targetUsd:8000,firstMilestoneUsd:6000,finalMilestoneUsd:10000,
 hardStopPct:.15,maxEntryWaitMs:10000,absoluteMaxHoldMs:120000,
 minBuySol3s:.35,minBuySol5s:.65,minNetBuySol3s:.2,
 minBuyers3s:3,minBuys3s:3,maxWalletConcentration:.80,
 quoteMaxAgeMs:90000,entrySlippageBps:100,exitSlippageBps:100,feeBpsPerSide:30
});
export function sniperEntryFailures(x,r=DEFAULT_EARLY_CAP_RULES){
 const m=x.metrics||{},errors=[];
 if(!x.isNewTrade||x.tradeSide!=='buy')errors.push('REQUIRES_NEW_BUY_OBSERVATION');
 if(x.entryDismissed||!x.tracking)errors.push('NO_CONFIRMED_MONITORING');
 if(!good(x.fdvUsd)||x.fdvUsd<r.entryMinUsd||x.fdvUsd>r.entryMaxUsd)
  errors.push('FDV_OUT_OF_EARLY_ENTRY_BAND');
 if(!valid(x.quoteAt)||x.now<x.quoteAt||x.now-x.quoteAt>r.quoteMaxAgeMs)
  errors.push('QUOTE_UNAVAILABLE_OR_STALE');
 if(m.volumeComplete3s!==true||m.volumeComplete5s!==true||m.coverageConfirmed!==true)
  errors.push('INCOMPLETE_OBSERVED_FLOW');
 if(!valid(m.buySol3s)||m.buySol3s<r.minBuySol3s||
    !valid(m.buySol5s)||m.buySol5s<r.minBuySol5s||
    !valid(m.netSol3s)||m.netSol3s<r.minNetBuySol3s)
  errors.push('INSUFFICIENT_BUY_PRESSURE');
 if(!valid(m.uniqueBuyers3s)||m.uniqueBuyers3s<r.minBuyers3s||
    !valid(m.buys3s)||m.buys3s<r.minBuys3s)
  errors.push('INSUFFICIENT_WALLET_BREADTH');
 if(valid(m.buyWalletConcentration5s)&&
    m.buyWalletConcentration5s>r.maxWalletConcentration)
  errors.push('CONCENTRATED_WALLET_VOLUME');
 if(valid(m.sellSol3s)&&valid(m.buySol3s)&&m.sellSol3s>=m.buySol3s)
  errors.push('SELLING_DOMINATES_3S');
 if(['DATA_GAP','DATA_STALE','MOMENTUM_WEAKENING','EXIT_WARNING'].includes(x.intelligenceState))
  errors.push('ADVERSE_RESEARCH_STATE');
 return errors;
}
const fresh=(x,r)=>x.isNewTrade===true&&Number.isSafeInteger(x.seq)&&
 x.tracking===true&&good(x.fdvUsd)&&valid(x.quoteAt)&&
 x.now>=x.quoteAt&&x.now-x.quoteAt<=r.quoteMaxAgeMs;
const event=(p,action,at,extra={})=>({
 type:'early_cap_trade',strategy:'EARLY_CAP_SNIPER',
 mint:p.mint,at,action,status:p.status,
 signalAt:p.signalAt??null,signalFdvUsd:p.signalFdvUsd??null,
 entryFdvUsd:p.entryFdvUsd??null,realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,
 paperOnly:true,shadowOnly:true,...extra
});
export function stepEarlyCap(previous,x,r=DEFAULT_EARLY_CAP_RULES){
 const p=previous?structuredClone(previous):null,events=[];
 if(!r.enabled)return {position:p,events};
 if(!p){
  const failures=sniperEntryFailures(x,r);
  if(failures.length||!Number.isSafeInteger(x.seq))return {position:null,events};
  const created={
   mint:x.mint,strategy:'EARLY_CAP_SNIPER',status:'PENDING_ENTRY',
   signalAt:x.now,signalSequence:x.seq,signalFdvUsd:x.fdvUsd,
   setupType:'EARLY_CAP_BUY_PRESSURE',entryFdvUsd:null,entrySequence:null,
   openedAt:null,closedAt:null,stakeUsd:r.stakeUsd,
   units:0,remainingFraction:0,realizedProxyPnlUsd:0,
   exits:[],pendingExit:null,entryExecution:null,
   reason:'Early-cap buying confirmed; entry requires next distinct trade',
   lastObservedFdvUsd:null,peakObservedFdvUsd:null,
   observedMilestones:{'6000':null,'10000':null},
   ruleSnapshot:{...r}
  };
  events.push(event(created,'ALERT',x.now,{
   observedSequence:x.seq,signalSequence:x.seq,
   setupType:created.setupType,entryFailures:[],
   note:'Qualified early buy-flow observation; NO purchase on signal tick'}));
  return {position:created,events};
 }
 if(p.status==='PENDING_ENTRY'){
  if(x.entryDismissed||x.now>p.signalAt+r.maxEntryWaitMs){
   p.status='CANCELLED';p.closedAt=x.now;
   p.reason=x.entryDismissed?'MANUAL_DISMISS_BEFORE_EARLY_ENTRY':'NO_NEXT_TRADE_BEFORE_ENTRY_TIMEOUT';
   events.push(event(p,'CANCEL',x.now,{reason:p.reason}));
  }else if(fresh(x,r)&&x.seq>p.signalSequence&&x.now>=p.signalAt){
   // A next buy or sell remains an observation, never the original signal tick.
   // Do not enter outside the band; cancellation prevents chasing rallies.
   if(x.fdvUsd<r.entryMinUsd||x.fdvUsd>r.entryMaxUsd){
    p.status='CANCELLED';p.closedAt=x.now;p.reason='NEXT_OBSERVED_TRADE_OUTSIDE_ENTRY_BAND';
    events.push(event(p,'CANCEL',x.now,{reason:p.reason,observedSequence:x.seq}));
   }else{
    p.status='OPEN';p.openedAt=x.now;p.entrySequence=x.seq;
    p.entryFdvUsd=x.fdvUsd;p.entryTradeSide=x.tradeSide??null;
    p.entryProxyFdvUsd=x.fdvUsd*(1+r.entrySlippageBps/10000);
    p.units=p.stakeUsd/(x.fdvUsd*(1+(r.entrySlippageBps+r.feeBpsPerSide)/10000));
    p.remainingFraction=1;p.lastObservedFdvUsd=x.fdvUsd;p.peakObservedFdvUsd=x.fdvUsd;
    p.entryExecution=assessEntryExecution({
     stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,evidence:x.executionEvidence,
     entrySlippageBps:r.entrySlippageBps,feeBpsPerSide:r.feeBpsPerSide
    });
    p.reason='Next observed trade after confirmed 3–4K buy flow (FDV proxy only)';
    events.push(event(p,'OPEN',x.now,{
     observedSequence:x.seq,entrySequence:x.seq,stakeUsd:p.stakeUsd,
     entryExecution:p.entryExecution,tradeSide:x.tradeSide??null,
     waitMs:x.now-p.signalAt,
     note:'Paper-only next-observation proxy, not actual execution'}));
    if(x.tradeSide==='sell'){
     p.pendingExit={reason:'ENTRY_ON_SELL_PRESSURE',triggerAt:x.now,
      triggerSequence:x.seq,triggerFdvUsd:x.fdvUsd};
     events.push(event(p,'EXIT_INTENT',x.now,{
      reason:'ENTRY_ON_SELL_PRESSURE',observedSequence:x.seq,
      note:'No same-trade sale; exit intent awaits subsequent observation'}));
    }
   }
  }
  return {position:p,events};
 }
 if(p.status==='OPEN'){
  if(x.entryDismissed){
   p.status='UNRESOLVED';p.closedAt=x.now;
   p.reason='Monitoring dismissed; simulated position remains unsold';
   events.push(event(p,'UNRESOLVED',x.now,{reason:p.reason}));
   return {position:p,events};
  }
  if(!fresh(x,r)||x.seq<=p.entrySequence||
     x.seq<=(p.lastObservedSequence??p.entrySequence))return {position:p,events};
  p.lastObservedSequence=x.seq;
  p.lastObservedFdvUsd=x.fdvUsd;
  p.peakObservedFdvUsd=Math.max(p.peakObservedFdvUsd||0,x.fdvUsd);
  for(const target of [r.firstMilestoneUsd,r.finalMilestoneUsd]){
   if(x.fdvUsd>=target&&p.observedMilestones[String(target)]==null)
    p.observedMilestones[String(target)]=x.now;
  }
  if(p.pendingExit){
   const trigger=p.pendingExit;
   if(x.seq>trigger.triggerSequence&&x.now>=trigger.triggerAt){
    const proceeds=p.units*x.fdvUsd*
     (1-(r.exitSlippageBps+r.feeBpsPerSide)/10000);
    const pnl=round(proceeds-p.stakeUsd);
    const exit={at:x.now,reason:trigger.reason,fraction:1,
     observedFdvUsd:x.fdvUsd,proxyFdvUsd:x.fdvUsd*(1-r.exitSlippageBps/10000),
     proceedsUsd:round(proceeds),costBasisUsd:p.stakeUsd,
     proxyPnlUsd:pnl,observedSequence:x.seq,
     triggerAt:trigger.triggerAt,triggerSequence:trigger.triggerSequence,
     triggerFdvUsd:trigger.triggerFdvUsd,waitMs:x.now-trigger.triggerAt,
     coverageGapAfterTrigger:!!trigger.coverageGapAfterTrigger,
     execution:assessExitExecution({
      entryExecution:p.entryExecution,stakeUsd:p.stakeUsd,fdvUsd:x.fdvUsd,
      fraction:1,evidence:x.executionEvidence,
      exitSlippageBps:r.exitSlippageBps,feeBpsPerSide:r.feeBpsPerSide
     })};
    p.exits.push(exit);p.status='CLOSED';p.closedAt=x.now;
    p.realizedProxyPnlUsd=pnl;p.remainingFraction=0;
    p.lastExitSequence=x.seq;p.lastExitReason=trigger.reason;
    p.pendingExit=null;p.reason='Closed at next observed trade after '+trigger.reason;
    events.push(event(p,'EXIT',x.now,{exit,observedSequence:x.seq,
     reason:trigger.reason}));
   }
   return {position:p,events};
  }
  // Hard protection is never blocked by a minimum holding window.
  const reason=x.fdvUsd<=p.entryFdvUsd*(1-r.hardStopPct)?'HARD_STOP':
   x.fdvUsd>=r.targetUsd?'TARGET_'+r.targetUsd:
   x.now-p.openedAt>=r.absoluteMaxHoldMs?'MAX_HOLD_TIME':null;
  if(reason){
   p.pendingExit={reason,triggerAt:x.now,triggerSequence:x.seq,
    triggerFdvUsd:x.fdvUsd};
   p.reason='Exit intent '+reason+'; waiting for a distinct later observation';
   events.push(event(p,'EXIT_INTENT',x.now,{
    reason,observedSequence:x.seq,triggerFdvUsd:x.fdvUsd,
    note:'Target/stop is a trigger, NOT a same-tick fill'}));
  }
  return {position:p,events};
 }
 return {position:p,events};
}
export function advanceEarlyCapLedger(positions,x,r=DEFAULT_EARLY_CAP_RULES){
 const prior=positions.get(x.mint)||null;
 const {position,events}=stepEarlyCap(prior,x,prior?.ruleSnapshot||r);
 const changed=!!position&&(!prior||JSON.stringify(prior)!==JSON.stringify(position));
 if(changed)positions.set(x.mint,position);
 return {position,events,changed};
}
export function earlyCapSummary(p){
 if(!p)return null;
 const r=p.ruleSnapshot||DEFAULT_EARLY_CAP_RULES;
 return {strategy:'EARLY_CAP_SNIPER',paperOnly:true,shadowOnly:true,realOrders:false,
  status:p.status,signalAt:p.signalAt,signalFdvUsd:p.signalFdvUsd,
  openedAt:p.openedAt,closedAt:p.closedAt,entryFdvUsd:p.entryFdvUsd,
  entrySequence:p.entrySequence,stakeUsd:p.stakeUsd,
  remainingFraction:p.remainingFraction,
  realizedProxyPnlUsd:p.realizedProxyPnlUsd,
  lastObservedFdvUsd:p.lastObservedFdvUsd,
  peakObservedFdvUsd:p.peakObservedFdvUsd,
  pendingExit:p.pendingExit,exits:p.exits,entryExecution:p.entryExecution,
  observedMilestones:p.observedMilestones,
  execution:summarizeExecution(p),lastExitReason:p.lastExitReason??null,
  ruleSnapshot:p.ruleSnapshot,reason:p.reason,
  note:'Experimental early FDV entry only; $8K target, 15% hard-stop trigger. Next-trade FDV is a proxy, not executable P&L.'};
}
export function summarizeEarlyCap(positions,enabled=true){
 const all=[...positions.values()],closed=all.filter(p=>p.status==='CLOSED');
 return {enabled,strategy:'EARLY_CAP_SNIPER',total:all.length,
  open:all.filter(p=>p.status==='OPEN').length,
  pending:all.filter(p=>p.status==='PENDING_ENTRY').length,
  closed:closed.length,cancelled:all.filter(p=>p.status==='CANCELLED').length,
  unresolved:all.filter(p=>p.status==='UNRESOLVED').length,
  winners:closed.filter(p=>p.realizedProxyPnlUsd>0).length,
  totalClosedRealizedProxyPnlUsd:round(closed.reduce((n,p)=>n+
   (p.realizedProxyPnlUsd??0),0)),
  executionQuality:summarizeExecutionCohort(all),
  reached6k:all.filter(p=>p.observedMilestones?.['6000']!=null).length,
  reached10k:all.filter(p=>p.observedMilestones?.['10000']!=null).length,
  pendingExits:all.filter(p=>p.status==='OPEN'&&p.pendingExit).length,
  note:'Out-of-sample paper-only early-cap strategy; no historical backfill or verified actual fills.'};
}
