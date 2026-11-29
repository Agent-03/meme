// DR.8 — prospective, pre-registered, append-only shadow validation.
// "Research-qualified" does NOT authorize trading. All receipts are
// MODEL_ONLY; no verified fills, real execution or live profitability.
import {createHash} from 'node:crypto';
import {DIP_ENTRY_MODELS} from './dip-entry-research.mjs';
import {analyzeDipStrategyResearch} from './dip-research-analysis.mjs';
export const DIP_FORWARD_VERSION=1;
export const DEFAULT_DIP_FORWARD_RULES=Object.freeze({
 enabled:true,minClosedPerModel:50,minDistinctDays:12,
 minModeledEntryRatePct:70,maxUnresolvedPct:5,
 maxModeledDrawdownPct:15,requirePositiveChronologicalFolds:true,
 requireStressBootstrapPositive:true,maxRecordsPerModel:2500
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const whole=x=>Number.isSafeInteger(x)&&x>=0;
const round=x=>finite(x)?Math.round((x+Number.EPSILON)*1e6)/1e6:null;
const copy=x=>structuredClone(x);
export function registrationDigest(config){
 return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}
function initialModel(){
 return {entries:0,blocked:0,unresolved:0,
  entryReceipts:{},closed:[],blockedReasons:{},
  lastAcceptedCloseId:0};
}
export class DipForwardValidator{
 constructor(rules={}){
  this.rules={...DEFAULT_DIP_FORWARD_RULES,...rules};
  if(typeof this.rules.enabled!=='boolean'||
   !whole(this.rules.minClosedPerModel)||
   this.rules.minClosedPerModel<10||
   !whole(this.rules.minDistinctDays)||this.rules.minDistinctDays<2||
   !finite(this.rules.minModeledEntryRatePct)||
   this.rules.minModeledEntryRatePct<0||
   this.rules.minModeledEntryRatePct>100||
   !finite(this.rules.maxUnresolvedPct)||this.rules.maxUnresolvedPct<0||
   this.rules.maxUnresolvedPct>100||
   !finite(this.rules.maxModeledDrawdownPct)||
   this.rules.maxModeledDrawdownPct<=0||
   typeof this.rules.requirePositiveChronologicalFolds!=='boolean'||
   typeof this.rules.requireStressBootstrapPositive!=='boolean'||
   !whole(this.rules.maxRecordsPerModel)||this.rules.maxRecordsPerModel<100)
   throw Error('Invalid DR8 validation rules');
  this.registeredAt=null;this.configHash=null;this.lockedConfig=null;
  this.registrationEventCursor=null;this.lastConsumedEventId=null;
  this.quarantinedReason=null;this.eventsConsumed=0;this.restarts=0;
  this.records=Object.fromEntries(DIP_ENTRY_MODELS.map(m=>[m,initialModel()]));
 }
 register({config,now=Date.now(),paperEventCursor=0}={}){
  if(!this.rules.enabled||!finite(now)||!whole(paperEventCursor))
   throw Error('DR8_INVALID_REGISTRATION');
  const hash=registrationDigest(config);
  if(this.registeredAt===null){
   this.registeredAt=now;this.configHash=hash;
   this.lockedConfig=copy(config);
   this.registrationEventCursor=paperEventCursor;
   this.lastConsumedEventId=paperEventCursor;
  }else if(this.configHash!==hash){
   this.quarantinedReason='PRE_REGISTERED_CONFIG_CHANGED';
  }
  return this.configHash;
 }
 consume(events=[]){
  if(!this.rules.enabled||this.registeredAt===null||
   this.quarantinedReason)return 0;
  let used=0;
  for(const event of events){
   if(!whole(event?.id)||!finite(event.at))continue;
   if(event.id<=this.lastConsumedEventId)continue;
   if(event.id!==this.lastConsumedEventId+1){
    this.quarantinedReason='DR5_EVENT_STREAM_GAP';
    return used;
   }
   this.lastConsumedEventId=event.id;this.eventsConsumed++;used++;
   if(event.at<this.registeredAt)continue;
   const model=event.model;
   if(!DIP_ENTRY_MODELS.includes(model))continue;
   const r=this.records[model];
   if(event.type==='dip_paper_entry_blocked'){
    r.blocked++;
    const reason=String(event.reason||'UNKNOWN').slice(0,80);
    r.blockedReasons[reason]=(r.blockedReasons[reason]||0)+1;
   }
   if(event.type==='dip_paper_entry_modeled'){
    const id=event.positionId;
    if(typeof id!=='string'||!finite(event.stakeUsd)||
     !finite(event.entryFdvUsd)||event.entryFdvUsd<=0||
     Object.hasOwn(r.entryReceipts,id)){
     this.quarantinedReason='INVALID_OR_DUPLICATE_ENTRY_RECEIPT';return used;
    }
    r.entryReceipts[id]={id,model,mint:event.mint,
     entryAt:event.at,stakeUsd:event.stakeUsd,
     groupId:event.groupId,entryFdvUsd:event.entryFdvUsd};
    r.entries++;
   }
   if(event.type==='dip_paper_position_unresolved'){
    const id=event.positionId;
    if(!r.entryReceipts[id]||
     r.entryReceipts[id].closed||r.entryReceipts[id].unresolved){
     this.quarantinedReason='UNATTRIBUTED_UNRESOLVED_POSITION';return used;
    }
    r.entryReceipts[id].unresolved=true;
    r.unresolved++;
   }
   if(event.type==='dip_paper_position_closed_modeled'){
    const id=event.positionId,entry=r.entryReceipts[id];
    if(!entry||entry.closed||entry.unresolved||
     !finite(event.modeledNetUsd)||!finite(event.stressNetUsd)||
     event.entryAt!==entry.entryAt||
     event.at<entry.entryAt||
     event.stakeUsd!==entry.stakeUsd){
     this.quarantinedReason='CLOSE_RECEIPT_NOT_PRE_REGISTERED_ENTRY';
     return used;
    }
    entry.closed=true;
    r.closed.push({...entry,terminalAt:event.at,
     modeledNetUsd:event.modeledNetUsd,
     stressNetUsd:event.stressNetUsd,
     confirmedModelOnly:true,verifiedRealFill:false});
    if(r.closed.length>this.rules.maxRecordsPerModel){
     this.quarantinedReason='DR8_COHORT_RETENTION_CAP_EXCEEDED';
     return used;
    }
    r.lastAcceptedCloseId=event.id;
   }
  }
  return used;
 }
 markRestart(){
  this.restarts++;
  // Do not magically repair lost observations; DR5 will mark open
  // positions unresolved, which arrives as a forward event receipt.
 }
 summary({now=Date.now()}={}){
  const result={};
  for(const model of DIP_ENTRY_MODELS){
   const r=this.records[model];
   const closed=r.closed;
   const accounts={[model]:{startingCashUsd:this.lockedConfig?.paperRules?.
    startingCashUsd??1000,blocked:r.blocked,unresolved:r.unresolved,
    currentOpen:r.entries-r.unresolved-closed.length}};
   const analysis=analyzeDipStrategyResearch({
    modelClosedPositions:closed,
    accounts,
    metrics:{open:Math.max(0,r.entries-r.unresolved-closed.length),
     blocked:r.blocked,unresolved:r.unresolved}
   });
   const stats=analysis.models.find(x=>x.model===model);
   const days=new Set(closed.map(x=>
    new Date(x.entryAt).toISOString().slice(0,10))).size;
   const attempts=r.entries+r.blocked;
   const modeledRate=attempts?100*r.entries/attempts:null;
   const unresolvedRate=r.entries?100*r.unresolved/r.entries:null;
   const folds=(stats?.timeFolds||[]).filter(x=>x.n);
   const gates={
    registrationIntact:this.quarantinedReason===null,
    minimumClosed:closed.length>=this.rules.minClosedPerModel,
    independentDays:days>=this.rules.minDistinctDays,
    sufficientModeledEntryCoverage:modeledRate!==null&&
     modeledRate>=this.rules.minModeledEntryRatePct,
    controlledUnresolved:unresolvedRate!==null&&
     unresolvedRate<=this.rules.maxUnresolvedPct,
    boundedModeledDrawdown:stats?.maxModeledDrawdownPct!==null&&
     stats.maxModeledDrawdownPct<=this.rules.maxModeledDrawdownPct,
    positiveStressMean:stats?.meanStressNetUsd!==null&&
     stats.meanStressNetUsd>0,
    positiveStressBootstrap:!this.rules.requireStressBootstrapPositive||
     stats?.bootstrapStressMean?.lower95Usd>0,
    positiveChronologicalFolds:
     !this.rules.requirePositiveChronologicalFolds||
     (folds.length===3&&folds.every(x=>x.meanUsd>0)),
    noRealExecutionClaim:true
   };
   const checks=Object.entries(gates).filter(([k])=>k!=='noRealExecutionClaim');
   const enough=gates.minimumClosed&&gates.independentDays;
   const status=this.quarantinedReason?'QUARANTINED':
    !enough?'COLLECTING_FORWARD_DATA':
    checks.every(([,v])=>v)?'RESEARCH_QUALIFIED_MODEL_ONLY':
    'NO_PROFITABLE_MODEL_EDGE_ESTABLISHED';
   result[model]={model,status,acceptedClosed:closed.length,
    entryCount:r.entries,blockedCount:r.blocked,
    unresolvedCount:r.unresolved,distinctUtcDays:days,
    modeledEntryCoveragePct:round(modeledRate),
    unresolvedPct:round(unresolvedRate),gates,
    descriptiveStats:stats,blockedReasons:{...r.blockedReasons},
    approvedToTradeRealMoney:false,
    caveat:'Research qualification is never permission to trade. Non-executable prices, correlated markets and unknown rug ownership prevent live performance claims.'};
  }
  return {version:DIP_FORWARD_VERSION,phase:'DR8_INDEPENDENT_FORWARD_VALIDATION',
   researchOnly:true,realOrdersEnabled:false,realTradingApproved:false,
   lockedAt:this.registeredAt,
   configHash:this.configHash,registeredEventCursor:this.registrationEventCursor,
   lastConsumedEventId:this.lastConsumedEventId,
   quarantinedReason:this.quarantinedReason,
   eventsConsumed:this.eventsConsumed,restarts:this.restarts,
   rules:{...this.rules},models:result,at:now,
   caveat:'Prospective cohort begins AFTER registration. Closed trades are MODEL_ONLY; no validated real execution, no safe-token guarantee, and no automated deployment.'};
 }
 serialize({savedAt=Date.now()}={}){
  return {version:DIP_FORWARD_VERSION,savedAt,
   rulesAtCapture:{...this.rules},registeredAt:this.registeredAt,
   configHash:this.configHash,lockedConfig:copy(this.lockedConfig),
   registrationEventCursor:this.registrationEventCursor,
   lastConsumedEventId:this.lastConsumedEventId,
   quarantinedReason:this.quarantinedReason,
   eventsConsumed:this.eventsConsumed,restarts:this.restarts,
   records:copy(this.records)};
 }
 static restore(raw,rules={}){
  if(raw?.version!==DIP_FORWARD_VERSION||!finite(raw.savedAt)||
   !finite(raw.registeredAt)||typeof raw.configHash!=='string'||
   !whole(raw.lastConsumedEventId)||!raw.records)
   throw Error('Invalid DR8 immutable registration checkpoint');
  if(!raw.lockedConfig||
   registrationDigest(raw.lockedConfig)!==raw.configHash)
   throw Error('DR8_CONFIG_FINGERPRINT_MISMATCH');
  const e=new DipForwardValidator(rules);
  for(const model of DIP_ENTRY_MODELS){
   const x=raw.records[model];
   if(!x||!Array.isArray(x.closed)||!x.entryReceipts||
    !whole(x.entries)||!whole(x.blocked)||!whole(x.unresolved))
    throw Error('DR8_REGISTRATION_COHORT_CORRUPTED');
   e.records[model]=copy(x);
  }
  e.registeredAt=raw.registeredAt;e.configHash=raw.configHash;
  e.lockedConfig=copy(raw.lockedConfig);
  e.registrationEventCursor=raw.registrationEventCursor;
  e.lastConsumedEventId=raw.lastConsumedEventId;
  e.quarantinedReason=raw.quarantinedReason??null;
  e.eventsConsumed=raw.eventsConsumed??0;
  e.restarts=raw.restarts??0;
  return e;
 }
}
