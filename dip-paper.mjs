// DR.5 — isolated model-only hypothetical paper execution.
// NEVER manufactures fills: only same-trade canonical-pool reserve scenarios
// are eligible. No wallet, swap, signing, orders or account integration.
import {assessEntryExecution,assessExitExecution} from './execution.mjs';
import {DIP_ENTRY_MODELS} from './dip-entry-research.mjs';
export const DIP_PAPER_VERSION=1;
export const DEFAULT_DIP_PAPER_RULES=Object.freeze({
 enabled:true,startingCashUsd:1000,stakeUsd:50,
 maxOpenPerModel:3,entryExpiryMs:20000,maxReceiveGapMs:30000,
 stopLossPct:12,firstTargetPct:25,firstTargetFraction:.5,
 trailingPct:15,maxHoldMs:180000,
 maxPositions:1500,maxEvents:2000
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const pos=x=>finite(x)&&x>0;
const mintOK=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const round=x=>finite(x)?Math.round((x+Number.EPSILON)*1e6)/1e6:null;
const copy=x=>structuredClone(x);
const futureProof=x=>x?.status==='MODEL_ONLY'&&
 pos(x.model?.normalizedUnits)&&pos(x.stress?.normalizedUnits);
const makeAccount=(model,starting)=>({
 model,startingCashUsd:starting,cashUsd:starting,
 stakesCommittedUsd:0,
 closed:0,blocked:0,unresolved:0,modeledClosedNetUsd:0,
 modeledClosedStressNetUsd:0
});
export class DipPaperEngine{
 constructor(rules={}){
  this.rules={...DEFAULT_DIP_PAPER_RULES,...rules};
  const r=this.rules;
  if(typeof r.enabled!=='boolean'||!pos(r.startingCashUsd)||
   !pos(r.stakeUsd)||r.stakeUsd>r.startingCashUsd||
   !Number.isSafeInteger(r.maxOpenPerModel)||r.maxOpenPerModel<1||
   !pos(r.entryExpiryMs)||!pos(r.maxReceiveGapMs)||
   !pos(r.stopLossPct)||r.stopLossPct>=100||
   !pos(r.firstTargetPct)||!pos(r.firstTargetFraction)||
   r.firstTargetFraction>=1||!pos(r.trailingPct)||
   !pos(r.maxHoldMs)||r.maxHoldMs<r.entryExpiryMs||
   !Number.isSafeInteger(r.maxPositions)||r.maxPositions<30||
   !Number.isSafeInteger(r.maxEvents)||r.maxEvents<50)
   throw Error('Invalid DR5 isolated paper rules');
  this.accounts=Object.fromEntries(DIP_ENTRY_MODELS.map(m=>[
   m,makeAccount(m,r.startingCashUsd)]));
  this.pending=new Map();this.positions=new Map();this.events=[];
  this.lastEventId=0;this.createdAt=null;this.restoredAt=null;
  this.attempts=0;this.blocked=0;this.modeledEntries=0;
  this.unresolved=0;this.closed=0;this.exitAttempts=0;
  this.unverifiedExitObservations=0;
 }
 event(type,at,extra={}){
  const e={version:DIP_PAPER_VERSION,
   type,at,...extra,id:++this.lastEventId,
   system:'DR5_HYPOTHETICAL_PAPER',
   source:'RECEIVED_COVERED_PRICE_AND_OPTIONAL_POOL_EVIDENCE',
   controlsTrading:false,realOrder:false,
   entryApproved:false,executionVerified:false};
  this.events.push(copy(e));
  if(this.events.length>this.rules.maxEvents)
   this.events.splice(0,this.events.length-this.rules.maxEvents);
  return e;
 }
 receiveModelEvents(events=[]){
  if(!this.rules.enabled)return [];
  const result=[];
  for(const e of events){
   if(!mintOK(e?.mint)||!finite(e.at))continue;
   if(e.type==='dip_entry_model_observed'&&
    DIP_ENTRY_MODELS.includes(e.model)&&
    e.structuralScreen==='WITHIN_EXPERIMENT'&&
    pos(e.observedFdvUsd)){
    const id=e.groupId+'|'+e.model;
    if(this.pending.has(id)||this.positions.has(id))continue;
    if(this.createdAt===null)this.createdAt=e.at;
    this.attempts++;
    const proposal={id,model:e.model,mint:e.mint,groupId:e.groupId,
     sourceSegment:e.sourceSegment,confirmedAt:e.at,
     confirmedFdvUsd:e.observedFdvUsd,
     riskAtSignal:copy(e.riskAtObservation||e.riskAtReclaim||{}),
     sourceEventId:e.id,deadline:e.at+this.rules.entryExpiryMs,
     status:'PENDING_NEXT_COVERED_RECEIPT'};
    if(proposal.riskAtSignal.classification==='CRITICAL_FLAGS_OBSERVED'){
     result.push(this.block(proposal,e.at,'CRITICAL_RUG_FLAGS_AT_MODEL'));
     continue;
    }
    this.pending.set(id,proposal);
    result.push(this.event('dip_paper_candidate_created',e.at,{
     candidateId:id,model:e.model,mint:e.mint,groupId:e.groupId,
     nextTradeRequired:true,neverSameEventFill:true
    }));
   }
   if(e.type==='dip_entry_group_closed'){
    for(const p of [...this.pending.values()])
     if(p.groupId===e.groupId){
      this.pending.delete(p.id);
      result.push(this.block(p,e.at,
       'DR4_RESEARCH_GROUP_'+String(e.reason||e.status).slice(0,65)));
     }
   }
  }
  return result;
 }
 block(p,at,reason,assessment=null){
  this.blocked++;this.accounts[p.model].blocked++;
  const detail=assessment?.evidenceAudit||null;
  return this.event('dip_paper_entry_blocked',at,{
   candidateId:p.id,model:p.model,mint:p.mint,groupId:p.groupId,
   reason,modeledFill:false,verifiedFill:false,
   // Preserve the precise missing quote/pool requirements alongside the
   // historical primary reason. No upgrade of failed MODEL_ONLY entries.
   quoteContextStatus:detail?.contextStatus??null,
   quoteContextProvenance:detail?.contextProvenance??null,
   quoteFailureReasons:(detail?.failedChecks||[]).slice(0,10),
   quoteFailureDetail:detail?.contextFailureDetail??null,
   quoteCorroborationMissing:(detail?.corroborationFailures||[]).slice(0,12),
   executableQuoteVerified:false
  });
 }
 interrupt(mint,at,reason='COVERAGE_INTERRUPTED'){
  const result=[];
  for(const p of [...this.pending.values()])if(p.mint===mint){
   this.pending.delete(p.id);
   result.push(this.block(p,at,'SOURCE_INTERRUPTED_'+reason));
  }
  for(const p of this.positions.values())
   if(p.mint===mint&&p.status==='OPEN'){
    p.status='UNRESOLVED';p.terminalAt=at;
    p.terminalReason='SOURCE_INTERRUPTED_'+reason;
    this.unresolved++;this.accounts[p.model].unresolved++;
    result.push(this.event('dip_paper_position_unresolved',at,{
     positionId:p.id,mint,model:p.model,reason:p.terminalReason,
     pnlUsd:null,unresolvedOriginalCostBasisUsd:
      round(p.stakeUsd*p.remainingFraction)
    }));
   }
  return result;
 }
 markRestart(at=Date.now()){
  const affected=new Set([
   ...[...this.pending.values()].map(p=>p.mint),
   ...[...this.positions.values()].filter(x=>x.status==='OPEN').map(p=>p.mint)
  ]);
  return [...affected].flatMap(m=>this.interrupt(m,at,
   'COLLECTOR_RESTART_NO_COVERED_EXIT'));
 }
 observe({mint,at,fdvUsd,sourceSegment,sequence,
  sourceAccepted=false,feedHealthy=false,
  executionEvidence=null,risk=null}={}){
  if(!this.rules.enabled||!mintOK(mint)||!finite(at)||
   !pos(fdvUsd)||!Number.isSafeInteger(sequence)||
   !Number.isSafeInteger(sourceSegment)||sourceSegment<1||
   !sourceAccepted||!feedHealthy)return [];
  const events=[];
  // Existing positions are assessed BEFORE newly pending candidates;
  // no order fills on the same observation as the model confirmation.
  for(const p of this.positions.values()){
   if(p.mint!==mint||p.status!=='OPEN')continue;
   if(p.sourceSegment!==sourceSegment){
    events.push(...this.interrupt(mint,at,'SOURCE_SEGMENT_CHANGED'));break;
   }
   if(sequence<=p.lastSequence||at<p.lastAt)continue;
   if(at-p.lastAt>this.rules.maxReceiveGapMs){
    events.push(...this.interrupt(mint,at,'RECEIPT_GAP'));break;
   }
   p.lastAt=at;p.lastSequence=sequence;
   p.highestFdvUsd=Math.max(p.highestFdvUsd,fdvUsd);
   const critical=risk?.riskFlags?.length>0||risk?.riskStatus==='HIGH_RISK';
   const stop=fdvUsd<=p.entryFdvUsd*(1-this.rules.stopLossPct/100);
   const trail=p.firstTargetTaken&&
    fdvUsd<=p.highestFdvUsd*(1-this.rules.trailingPct/100);
   const timeout=at-p.entryAt>=this.rules.maxHoldMs;
   const target=!p.firstTargetTaken&&
    fdvUsd>=p.entryFdvUsd*(1+this.rules.firstTargetPct/100);
   const reason=critical?'RUG_RISK_ESCALATION':stop?'STOP_LOSS':
    trail?'TRAILING_STOP':timeout?'TIME_STOP':
    target?'PARTIAL_PROFIT_TARGET':null;
   if(!reason)continue;
   this.exitAttempts++;
   const fraction=target?this.rules.firstTargetFraction:p.remainingFraction;
   const assessed=assessExitExecution({
    entryExecution:p.entryExecution,stakeUsd:p.stakeUsd,
    fdvUsd,fraction,evidence:executionEvidence
   });
   if(assessed.status!=='MODEL_ONLY'||!finite(assessed.model?.proceedsUsd)||
    !finite(assessed.stress?.proceedsUsd)){
    p.exitEvidenceUnavailable=true;p.lastExitBlock=assessed.reason;
    this.unverifiedExitObservations++;
    events.push(this.event('dip_paper_exit_unverified',at,{
     positionId:p.id,mint,model:p.model,reason,
     evidenceReason:assessed.reason,
     pnlUsd:null,executionVerified:false
    }));
    // A source with unknown sellability cannot be closed by an assumed
    // stop or timeout. It remains locked until evidence or interruption.
    continue;
   }
   p.exits.push({at,reason,fraction,fdvUsd,execution:assessed,
    proceedsUsd:assessed.model.proceedsUsd,
    stressProceedsUsd:assessed.stress.proceedsUsd});
   p.remainingFraction=round(Math.max(0,p.remainingFraction-fraction));
   this.accounts[p.model].cashUsd=round(
    this.accounts[p.model].cashUsd+assessed.model.proceedsUsd);
   if(target){
    p.firstTargetTaken=true;
    events.push(this.event('dip_paper_partial_exit_modeled',at,{
     positionId:p.id,mint,model:p.model,reason,
     fraction,modelProceedsUsd:assessed.model.proceedsUsd,
     status:'MODEL_ONLY'
    }));
   }else{
    p.status='CLOSED';p.terminalAt=at;p.terminalReason=reason;
    const gross=p.exits.reduce((sum,x)=>sum+x.proceedsUsd,0);
    const stress=p.exits.reduce((sum,x)=>sum+x.stressProceedsUsd,0);
    p.modeledNetUsd=round(gross-p.stakeUsd);
    p.stressNetUsd=round(stress-p.stakeUsd);
    this.accounts[p.model].modeledClosedNetUsd=round(
     this.accounts[p.model].modeledClosedNetUsd+p.modeledNetUsd);
    this.accounts[p.model].modeledClosedStressNetUsd=round(
     this.accounts[p.model].modeledClosedStressNetUsd+p.stressNetUsd);
    this.accounts[p.model].closed++;this.closed++;
    events.push(this.event('dip_paper_position_closed_modeled',at,{
     positionId:p.id,mint,model:p.model,reason,
     modeledNetUsd:p.modeledNetUsd,stressNetUsd:p.stressNetUsd,
     entryAt:p.entryAt,entryFdvUsd:p.entryFdvUsd,
     observedExitFdvUsd:fdvUsd,stakeUsd:p.stakeUsd,
     quoteSource:'MODEL_ONLY',realizedRealMoneyUsd:null
    }));
   }
  }
  for(const p of [...this.pending.values()]){
   if(p.mint!==mint)continue;
   if(at<=p.confirmedAt)continue;
   if(at>p.deadline){
    this.pending.delete(p.id);
    events.push(this.block(p,at,'NEXT_COVERED_RECEIPT_AFTER_DEADLINE'));
    continue;
   }
   if(sourceSegment!==p.sourceSegment){
    this.pending.delete(p.id);
    events.push(this.block(p,at,'SOURCE_SEGMENT_CHANGED'));
    continue;
   }
   if(risk?.riskStatus==='HIGH_RISK'||risk?.riskFlags?.length){
    this.pending.delete(p.id);
    events.push(this.block(p,at,'CRITICAL_RUG_FLAGS_AT_ENTRY'));
    continue;
   }
   const account=this.accounts[p.model];
   const open=[...this.positions.values()].filter(x=>
    x.model===p.model&&x.status==='OPEN').length;
   if(open>=this.rules.maxOpenPerModel||
    account.cashUsd+1e-7<this.rules.stakeUsd||
    this.positions.size>=this.rules.maxPositions){
    this.pending.delete(p.id);
    events.push(this.block(p,at,this.positions.size>=this.rules.maxPositions?
     'DURABLE_PAPER_LEDGER_CAPACITY_REACHED':'ACCOUNT_CAPACITY_OR_CASH'));
    continue;
   }
   const assessment=assessEntryExecution({
    stakeUsd:this.rules.stakeUsd,fdvUsd,evidence:executionEvidence
   });
   if(!futureProof(assessment)){
    this.pending.delete(p.id);
    events.push(this.block(p,at,'ENTRY_MODEL_UNVERIFIED_'+
     String(assessment.reason||'NO_QUOTE').slice(0,70),assessment));
    continue;
   }
   const posn={
    id:p.id,model:p.model,mint,groupId:p.groupId,
    status:'OPEN',stakeUsd:this.rules.stakeUsd,
    sourceSegment,entryAt:at,entrySequence:sequence,
    entryFdvUsd:fdvUsd,entryExecution:copy(assessment),
    riskAtEntry:copy(risk||{}),confirmationAt:p.confirmedAt,
    confirmationFdvUsd:p.confirmedFdvUsd,
    remainingFraction:1,firstTargetTaken:false,
    highestFdvUsd:fdvUsd,lastAt:at,lastSequence:sequence,
    terminalAt:null,terminalReason:null,
    modeledNetUsd:null,stressNetUsd:null,exits:[]
   };
   this.positions.set(p.id,posn);this.pending.delete(p.id);
   account.cashUsd=round(account.cashUsd-this.rules.stakeUsd);
   account.stakesCommittedUsd=round(
    account.stakesCommittedUsd+this.rules.stakeUsd);
   this.modeledEntries++;
   events.push(this.event('dip_paper_entry_modeled',at,{
    positionId:p.id,model:p.model,mint,groupId:p.groupId,
    stakeUsd:this.rules.stakeUsd,entryFdvUsd:fdvUsd,
    modelImpactPct:assessment.model.impactPct,
    stressImpactPct:assessment.stress.impactPct,
    confirmationAt:p.confirmedAt,executionStatus:'MODEL_ONLY',
    firstPostConfirmationCoveredTrade:true,
    realMoneyFill:false,verifiedFill:false
   }));
  }
  this.prune(at);return events;
 }
 prune(at=Date.now()){
  // DO NOT silently delete older CLOSED outcomes. They are the scientific
  // denominator for DR7 and DR8. The next modeled paper entry is BLOCKED
  // at capacity; snapshots remain complete and auditable.
  return this.positions.size<this.rules.maxPositions;
 }
 summary({now=Date.now(),limit=30,includeClosedHistory=true}={}){
  const positions=[...this.positions.values()];
  const open=positions.filter(x=>x.status==='OPEN');
  const unresolved=positions.filter(x=>x.status==='UNRESOLVED');
  const closed=positions.filter(x=>x.status==='CLOSED');
  const metrics={modeledEntries:this.modeledEntries,
   attempts:this.attempts,blocked:this.blocked,modeledClosed:this.closed,
   unresolved:this.unresolved,exitAttempts:this.exitAttempts,
   unverifiedExitObservations:this.unverifiedExitObservations,
   open:open.length,pending:this.pending.size,
   retainedPositions:positions.length,
   retentionCapacityReached:positions.length>=this.rules.maxPositions};
  return {version:DIP_PAPER_VERSION,phase:'DR5_PAPER_EXECUTION_AND_EXITS',
   enabled:this.rules.enabled,researchOnly:true,realOrdersEnabled:false,
   verifiedFills:0,modeledFillsOnly:true,entryApproval:false,
   at:now,rules:{...this.rules},metrics,
   accounts:Object.fromEntries(DIP_ENTRY_MODELS.map(m=>[
    m,{...this.accounts[m],
     currentOpen:open.filter(x=>x.model===m).length,
     currentUnresolved:unresolved.filter(x=>x.model===m).length,
     pending:[...this.pending.values()].filter(x=>x.model===m).length}
   ])),
   positions:positions.sort((a,b)=>b.entryAt-a.entryAt)
    .slice(0,Math.max(1,limit)).map(copy),
   pendingCandidates:[...this.pending.values()].slice(0,30).map(copy),
   recentEvents:this.events.slice(-50).map(copy),
   modelClosedPositions:(includeClosedHistory?closed:[]).map(x=>({
    id:x.id,groupId:x.groupId,model:x.model,mint:x.mint,
    stakeUsd:x.stakeUsd,entryAt:x.entryAt,terminalAt:x.terminalAt,
    modeledNetUsd:x.modeledNetUsd,stressNetUsd:x.stressNetUsd,
    termination:x.terminalReason,
    confirmedModelOnly:true,verifiedRealFill:false
   })),
   caveat:'Only provider canonical-pool constant-product scenarios. NO executed swaps or tradable quotes. Blocked and unresolved positions never receive fabricated P&L; paper cash is wholly isolated from other strategies.'
  };
 }
 serialize({savedAt=Date.now()}={}){
  return {version:DIP_PAPER_VERSION,savedAt,rulesAtCapture:{...this.rules},
   accounts:copy(this.accounts),pending:[...this.pending.values()].map(copy),
   positions:[...this.positions.values()].map(copy),
   events:this.events.map(copy),lastEventId:this.lastEventId,
   counters:{createdAt:this.createdAt,attempts:this.attempts,
    modeledEntries:this.modeledEntries,blocked:this.blocked,
    unresolved:this.unresolved,closed:this.closed,
    exitAttempts:this.exitAttempts,
    unverifiedExitObservations:this.unverifiedExitObservations}
  };
 }
 static restore(raw,rules={}){
  if(raw?.version!==DIP_PAPER_VERSION||
   !finite(raw.savedAt)||!Array.isArray(raw.positions)||
   !Array.isArray(raw.pending)||!Array.isArray(raw.events))
   throw Error('Invalid DR5 paper checkpoint');
  const e=new DipPaperEngine(rules);
  // Entire pre-registered exit logic must remain unchanged. A stop,
  // target or time-window update cannot silently rewrite open outcomes.
  if(JSON.stringify(raw.rulesAtCapture)!==JSON.stringify(e.rules))
   throw Error('DR5_ACCOUNT_RULE_DRIFT');
  for(const m of DIP_ENTRY_MODELS){
   const a=raw.accounts?.[m];
   if(!a||!finite(a.cashUsd)||a.cashUsd<0)
    throw Error('DR5_ACCOUNT_CHECKPOINT_INVALID');
   e.accounts[m]=copy(a);
  }
  if(raw.positions.length>e.rules.maxPositions)
   throw Error('DR5_PAPER_LEDGER_CAPACITY_CORRUPTED');
  for(const p of raw.positions){
   if(!mintOK(p?.mint)||!DIP_ENTRY_MODELS.includes(p.model)||
    typeof p.id!=='string'||!pos(p.stakeUsd)||
    !['OPEN','CLOSED','UNRESOLVED'].includes(p.status)||
    !Array.isArray(p.exits)||
    p.entryExecution?.status!=='MODEL_ONLY'||
    !futureProof(p.entryExecution)||
    e.positions.has(p.id))
    throw Error('DR5_POSITION_CHECKPOINT_INVALID');
   if(p.exits.some(x=>x?.execution?.status!=='MODEL_ONLY'||
    !finite(x.proceedsUsd)||!finite(x.stressProceedsUsd)))
    throw Error('DR5_UNVERIFIED_EXIT_IN_CLOSED_LEDGER');
   if(p.status==='CLOSED'){
    const expected=p.exits.reduce((n,x)=>n+x.proceedsUsd,0)-p.stakeUsd;
    const stressed=p.exits.reduce((n,x)=>n+x.stressProceedsUsd,0)-
     p.stakeUsd;
    if(!finite(p.modeledNetUsd)||!finite(p.stressNetUsd)||
     Math.abs(p.modeledNetUsd-expected)>.002||
     Math.abs(p.stressNetUsd-stressed)>.002||
     !finite(p.terminalAt))
     throw Error('DR5_MODELED_PNL_NOT_RECONCILED');
   }else if(p.modeledNetUsd!==null||p.stressNetUsd!==null)
    throw Error('DR5_OPEN_OR_UNRESOLVED_PNL_FABRICATED');
   e.positions.set(p.id,copy(p));
  }
  for(const p of raw.pending){
   if(!mintOK(p?.mint)||!DIP_ENTRY_MODELS.includes(p.model)||
    typeof p.id!=='string'||e.positions.has(p.id)||e.pending.has(p.id))
    throw Error('DR5_PENDING_CHECKPOINT_INVALID');
   e.pending.set(p.id,copy(p));
  }
  // Reconcile cash independently of saved summary counters. Never
  // silently rewrite conflicting evidence of modeled reserved stakes.
  for(const m of DIP_ENTRY_MODELS){
   const ps=[...e.positions.values()].filter(p=>p.model===m);
   const cash=e.rules.startingCashUsd-
    ps.reduce((sum,p)=>sum+p.stakeUsd,0)+
    ps.reduce((sum,p)=>sum+p.exits.reduce((q,x)=>q+x.proceedsUsd,0),0);
   if(Math.abs(cash-e.accounts[m].cashUsd)>.005)
    throw Error('DR5_PAPER_CASH_NOT_RECONCILED');
  }
  e.events=raw.events.filter(x=>x?.system==='DR5_HYPOTHETICAL_PAPER')
   .slice(-e.rules.maxEvents).map(copy);
  e.lastEventId=validInt(raw.lastEventId)?raw.lastEventId:0;
  for(const [k,v]of Object.entries(raw.counters||{}))
   if(k in e&&(finite(v)||v===null))e[k]=v;
  e.restoredAt=raw.savedAt;return e;
 }
}
function validInt(x){return Number.isSafeInteger(x)&&x>=0}
