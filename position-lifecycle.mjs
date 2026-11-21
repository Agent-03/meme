// Update B: pure, deterministic paper position lifecycle reconciliation.
// An interruption or dismissal NEVER implies an executed order.
export const OPEN_STATES=new Set(['OPEN','PENDING_ENTRY','WATCHING']);
const state=(p)=>p?.status??null;
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const floorValue=v=>Number.isSafeInteger(v)&&v>=0?v:0;
export function positionSequenceFloor(...positions){
 let floor=0;
 for(const p of positions)if(p){
  floor=Math.max(floor,
   ...['alertSequence','entrySequence','signalSequence','lastExitSequence','lastObservedSequence','lastObservationSequence','lastOutcomeSequence','firstConfirmSequence','pullbackSequence']
    .map(k=>floorValue(p[k])),
   floorValue(p.pendingExit?.triggerSequence),
   ...(p.exits||[]).map(e=>floorValue(e.observedSequence)));
 }
 return floor;
}
export function positionRequiresCoverage(p){return !!p&&OPEN_STATES.has(p.status)}
export function transitionPositionOnDismiss(p,{at,strategy='paper_trade'}={}){
 if(!positionRequiresCoverage(p))return {position:p,changed:false,event:null};
 if(!finite(at))throw Error('dismissal requires finite timestamp');
 const result=structuredClone(p);
 const pending=result.status==='PENDING_ENTRY'||result.status==='WATCHING';
 result.status=pending?'CANCELLED':'UNRESOLVED';
 result.closedAt=at;
 result.reason=pending?'MANUALLY_DISMISSED_BEFORE_ENTRY':
  'MANUAL_DISMISS_MONITORING_ENDED_WITH_UNSOLD_PAPER_POSITION';
 if(!pending){
  result.coverage={...(result.coverage||{}),status:'ENDED',
   lastInterruptedAt:at,lastInterruptionReason:'entry_dismissed',
   interruptions:(result.coverage?.interruptions||0)+1};
  if(result.pendingExit)result.pendingExit.coverageGapAfterTrigger=true;
 }
 const type=['shadow_trade','first_alert_trade','runner_hold_trade','first_runner_trade','early_cap_trade','selective_first_alert_trade','selective_v21_trade'].includes(strategy)?
  strategy:'paper_trade';
 const action=pending?'CANCEL':'UNRESOLVED';
 const event={type,at,mint:p.mint,action,status:result.status,reason:result.reason,
  paperOnly:true,entryFdvUsd:p.entryFdvUsd??null,
  realizedProxyPnlUsd:p.realizedProxyPnlUsd??0,
  remainingFraction:p.remainingFraction??0,
  pendingExit:result.pendingExit??null,
  ...(type==='shadow_trade'?{strategy:'FAST_MOMENTUM_FAILURE',shadowOnly:true}:{}),
  ...(type==='selective_v21_trade'?{strategy:'SELECTIVE_FIRST_ALERT_V21',shadowOnly:true,
   alertAt:p.alertAt??null,alertSequence:p.alertSequence??null}:{}),
  ...(type==='selective_first_alert_trade'?{strategy:'SELECTIVE_FIRST_ALERT_V2',shadowOnly:true,
   alertAt:p.alertAt??null,alertSequence:p.alertSequence??null}:{}),
  ...(type==='selective_v21_trade'?{strategy:'SELECTIVE_FIRST_ALERT_V21',shadowOnly:true,
   alertAt:p.alertAt??null,alertSequence:p.alertSequence??null}:{}),
  ...(type==='first_alert_trade'?{strategy:'FIRST_ALERT_ANY_SELL',
   shadowOnly:true,alertAt:p.alertAt??null}:{}),
  ...(type==='runner_hold_trade'?{strategy:'RUNNER_HOLD',shadowOnly:true,
   alertAt:p.alertAt??null}:{}),
  ...(type==='first_runner_trade'?{strategy:'FIRST_RUNNER_SIGNAL',shadowOnly:true,
   runnerSignalAt:p.runnerSignalAt??p.alertAt??null}:{}),
  ...(type==='early_cap_trade'?{strategy:'EARLY_CAP_SNIPER',shadowOnly:true,
   signalAt:p.signalAt??null}:{})};
 return {position:result,changed:true,event};
}
export function interruptPositionCoverage(p,{at,reason}={}){
 if(!positionRequiresCoverage(p))return {position:p,changed:false};
 if(!finite(at)||!reason)throw Error('Coverage interruption must identify time and cause');
 const result=structuredClone(p),previous=result.coverage||{};
 if(previous.status==='INTERRUPTED'&&previous.lastInterruptionReason===reason)
  return {position:p,changed:false};
 result.coverage={...previous,status:'INTERRUPTED',
  lastInterruptedAt:at,lastInterruptionReason:reason,
  interruptions:(previous.interruptions||0)+1};
 if(result.pendingExit)result.pendingExit.coverageGapAfterTrigger=true;
 return {position:result,changed:true};
}
export function confirmPositionCoverage(p,{at}={}){
 if(!positionRequiresCoverage(p))return {position:p,changed:false};
 if(!finite(at))throw Error('Coverage confirmation requires timestamp');
 const previous=p.coverage||{};
 if(previous.status==='OBSERVING')return {position:p,changed:false};
 const result=structuredClone(p);
 result.coverage={...previous,status:'OBSERVING',lastResumedAt:at};
 return {position:result,changed:true};
}
export function reconcilePendingRestart(p,{at,reason,strategy='paper_trade'}={}){
 if(p?.status!=='PENDING_ENTRY'&&p?.status!=='WATCHING')return {position:p,changed:false,event:null};
 if(!finite(at)||!reason)throw Error('Pending restart cancellation requires timestamp and cause');
 const result=structuredClone(p);
 result.status='CANCELLED';result.closedAt=at;result.reason=reason;
 const type=['first_alert_trade','shadow_trade','runner_hold_trade','first_runner_trade','early_cap_trade','selective_first_alert_trade','selective_v21_trade'].includes(strategy)?strategy:'paper_trade';
 return {position:result,changed:true,event:{
  type,mint:p.mint,at,action:'CANCEL',status:'CANCELLED',reason,
  paperOnly:true,entryFdvUsd:null,realizedProxyPnlUsd:0,remainingFraction:0,
  ...(type==='first_alert_trade'?{strategy:'FIRST_ALERT_ANY_SELL',shadowOnly:true,
   alertAt:p.alertAt??null}:{}),
  ...(type==='shadow_trade'?{strategy:'FAST_MOMENTUM_FAILURE',shadowOnly:true}:{}),
  ...(type==='selective_v21_trade'?{strategy:'SELECTIVE_FIRST_ALERT_V21',shadowOnly:true,
   alertAt:p.alertAt??null,alertSequence:p.alertSequence??null}:{}),
  ...(type==='selective_first_alert_trade'?{strategy:'SELECTIVE_FIRST_ALERT_V2',shadowOnly:true,
   alertAt:p.alertAt??null,alertSequence:p.alertSequence??null}:{}),
  ...(type==='selective_v21_trade'?{strategy:'SELECTIVE_FIRST_ALERT_V21',shadowOnly:true,
   alertAt:p.alertAt??null,alertSequence:p.alertSequence??null}:{})
 }};
}
export function coverageSummary(p,token,feedStatus){
 if(!p)return null;
 if(p.status==='CLOSED'||p.status==='CANCELLED')
  return {status:'NOT_REQUIRED',continuous:false,reason:'Position no longer actively monitored',
   gaps:p.coverage?.interruptions??0,lastInterruptedAt:p.coverage?.lastInterruptedAt??null};
 if(p.status==='UNRESOLVED')
  return {status:'ENDED_UNRESOLVED',continuous:false,
   reason:'Monitoring ended; a simulated exit was not confirmed',
   gaps:p.coverage?.interruptions??0,lastInterruptedAt:p.coverage?.lastInterruptedAt??null};
 const observing=!!token?.tracking&&feedStatus==='HEALTHY';
 return {status:observing?'OBSERVING':'INTERRUPTED',
  continuous:observing&&!(p.coverage?.interruptions>0)&&!(token?.coverageGaps>0),
  reason:observing?'Trade observations currently arriving; historical gaps may remain':
   !token?.tracking?'No confirmed token trade subscription':
   'Feed is not verified HEALTHY; stops and exits cannot be relied on',
  pendingExitCoverageGap:!!p.pendingExit?.coverageGapAfterTrigger,
  gaps:p.coverage?.interruptions??0,
  lastInterruptedAt:p.coverage?.lastInterruptedAt??null,
  lastInterruptionReason:p.coverage?.lastInterruptionReason??null};
}
