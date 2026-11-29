// DR.4 — forward-only, observation-only entry-model research.
// No buy/sell instructions, paper fills, trade approvals or profitability.
// A structural confirmation is NOT a validated, executable or safe trade.
export const DIP_ENTRY_RESEARCH_VERSION=1;
export const DIP_ENTRY_MODELS=Object.freeze([
 'FLOW_RECLAIM','RETEST_BOUNCE','CONTINUATION_BREAK'
]);
export const DEFAULT_DIP_ENTRY_RULES=Object.freeze({
 enabled:true,minDepthPct:10,maxDepthPct:30,
 minFdvUsd:15000,maxFdvUsd:250000,
 maxCandidateAgeMs:90000,maxObservationGapMs:30000,
 retestUpperPct:3,retestLowerPct:6,
 retestBouncePct:1,
 continuationThresholdPct:5,continuationMaxChasePct:12,
 minPostReclaimBuyWallets:2,
 maxGroups:800,maxEvents:1500,retentionMs:6*3600000
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const validInt=x=>Number.isSafeInteger(x)&&x>=0;
const mintOK=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const round=x=>Math.round((x+Number.EPSILON)*10000)/10000;
const copy=x=>structuredClone(x);
function validRules(r){
 return typeof r.enabled==='boolean'&&
  positive(r.minDepthPct)&&positive(r.maxDepthPct)&&
  r.minDepthPct<r.maxDepthPct&&r.maxDepthPct<50&&
  positive(r.minFdvUsd)&&positive(r.maxFdvUsd)&&
  r.maxFdvUsd>r.minFdvUsd&&
  positive(r.maxCandidateAgeMs)&&positive(r.maxObservationGapMs)&&
  r.maxObservationGapMs<=r.maxCandidateAgeMs&&
  positive(r.retestUpperPct)&&positive(r.retestLowerPct)&&
  r.retestUpperPct<20&&r.retestLowerPct<20&&
  positive(r.retestBouncePct)&&r.retestBouncePct<10&&
  positive(r.continuationThresholdPct)&&
  r.continuationMaxChasePct>r.continuationThresholdPct&&
  r.continuationMaxChasePct<35&&
  validInt(r.minPostReclaimBuyWallets)&&r.minPostReclaimBuyWallets>=2&&
  validInt(r.maxGroups)&&r.maxGroups>=20&&
  validInt(r.maxEvents)&&r.maxEvents>=50&&
  positive(r.retentionMs);
}
const makeModel=kind=>({
 model:kind,status:'WAITING',observedAt:null,observedFdvUsd:null,
 touchAt:null,touchFdvUsd:null,touchSequence:null,
 buyersAfterTouch:[],evidence:null,closeReason:null
});
export function screenRiskAsOf(risk,at){
 const answer={asOf:at,sourceAsOf:null,classification:'UNVERIFIED',
  riskFlags:[],cautions:[],unknowns:['NO_CAUSAL_RISK_EVIDENCE'],
  noCurrentCriticalFlagsEstablished:false,
  executableExitVerified:false,entryApproved:false,
  caveat:'No rug-risk flag proves a token safe. Linked wallets and actual executable sell routing remain unverified.'};
 if(!risk||risk.researchOnly!==true||
  !finite(risk.at)||risk.at>at)return answer;
 answer.sourceAsOf=risk.at;
 answer.riskFlags=(Array.isArray(risk.riskFlags)?risk.riskFlags:[])
  .filter(x=>typeof x==='string').slice(0,15);
 answer.cautions=(Array.isArray(risk.cautions)?risk.cautions:[])
  .filter(x=>typeof x==='string').slice(0,15);
 answer.unknowns=(Array.isArray(risk.unknowns)?risk.unknowns:[])
  .filter(x=>typeof x==='string').slice(0,15);
 answer.classification=answer.riskFlags.length||
  risk.riskStatus==='HIGH_RISK'?'CRITICAL_FLAGS_OBSERVED':
  answer.cautions.length||risk.riskStatus==='CAUTION'?
   'OBSERVED_CAUTION':'INCOMPLETE_RISK_CONTEXT';
 // Distinct from approval: it only describes the listed current checks.
 answer.noCurrentCriticalFlagsEstablished=
  risk.riskStatus==='NO_CRITICAL_FLAGS_OBSERVED'&&
  answer.riskFlags.length===0;
 return answer;
}
function snapshotData(g){
 return {
  groupId:g.id,mint:g.mint,episodeId:g.episodeId,
  sourceSegment:g.sourceSegment,structuralScreen:g.structuralScreen,
  depthPct:g.depthPct,reclaimFdvUsd:g.reclaimFdvUsd,
  lowFdvUsd:g.lowFdvUsd,peakFdvUsd:g.peakFdvUsd,
  riskAtReclaim:copy(g.riskAtReclaim)
 };
}
export class DipEntryResearchEngine{
 constructor(rules={}){
  this.rules={...DEFAULT_DIP_ENTRY_RULES,...rules};
  if(!validRules(this.rules))throw Error('Invalid DR.4 entry research rules');
  this.groups=new Map();this.events=[];
  this.createdAt=null;this.restoredAt=null;
  this.lastEventId=0;this.receiptsAccepted=0;this.receiptsRejected=0;
  this.proposals=0;this.qualifiedStructure=0;
  this.hazardousAtReclaim=0;this.missingRiskAtReclaim=0;
  this.invalidations=0;this.expirations=0;this.interruptions=0;
  this.evictions=0;
  this.observedModels=Object.fromEntries(
   DIP_ENTRY_MODELS.map(k=>[k,0]));
 }
 event(type,at,g,extras={},risk=null){
  const out={
   version:DIP_ENTRY_RESEARCH_VERSION,id:++this.lastEventId,
   type,at,...snapshotData(g),...extras,
   riskAtObservation:screenRiskAsOf(risk,at),
   researchOnly:true,controlsTrading:false,
   paperEntry:false,entryApproved:false,
   executableSellVerified:false,action:'OBSERVE_ONLY'
  };
  this.events.push(copy(out));
  if(this.events.length>this.rules.maxEvents)
   this.events.splice(0,this.events.length-this.rules.maxEvents);
  return out;
 }
 close(g,at,status,reason,risk=null){
  if(g.status!=='ACTIVE')return [];
  g.status=status;g.closedAt=at;g.closeReason=reason;
  for(const model of Object.values(g.models)){
   if(['WAITING','TOUCHED'].includes(model.status)){
    model.status=status;model.closeReason=reason;
   }
  }
  if(status==='INVALIDATED')this.invalidations++;
  if(status==='EXPIRED')this.expirations++;
  if(status==='INTERRUPTED')this.interruptions++;
  return [this.event('dip_entry_group_closed',at,g,{status,reason},risk)];
 }
 invalidateMint(mint,at,reason='SOURCE_INTERRUPTED'){
  if(!mintOK(mint)||!finite(at))return [];
  const events=[];
  for(const g of this.groups.values())if(g.mint===mint&&g.status==='ACTIVE')
   events.push(...this.close(g,at,'INTERRUPTED',reason));
  return events;
 }
 markRestart(now=Date.now()){
  const receipts=[];
  for(const g of this.groups.values())if(g.status==='ACTIVE')
   receipts.push(...this.close(g,now,'INTERRUPTED',
    'COLLECTOR_RESTART_NO_CONTINUOUS_PRICE'));
  this.restoredAt=now;
  return receipts;
 }
 createFromReclaim({mint,at,fdvUsd,sourceSegment,sequence,
  structureRecord,reclaim,risk}){
  const ep=structureRecord?.activeEpisode;
  if(!ep||!reclaim||reclaim.type!=='dip_reclaim_observed'||
   reclaim.mint!==mint||reclaim.at!==at||
   reclaim.sourceSegment!==sourceSegment||
   reclaim.episodeId!==ep.id||ep.reclaimAt!==at||
   reclaim.flowEvidence?.buyDominanceObserved!==true)
   return [];
  const id=ep.id;
  if(typeof id!=='string'||this.groups.has(id))return [];
  const depth=ep.maxDepthPct;
  const structuralReasons=[];
  if(!finite(depth)||depth<this.rules.minDepthPct||
   depth>this.rules.maxDepthPct)structuralReasons.push('DIP_DEPTH_OUT_OF_RESEARCH_RANGE');
  if(fdvUsd<this.rules.minFdvUsd||
   fdvUsd>this.rules.maxFdvUsd)
   structuralReasons.push('FDV_OUT_OF_RESEARCH_RANGE');
  if(!positive(ep.lowFdvUsd)||!positive(ep.peakFdvUsd)||
   ep.lowFdvUsd>=ep.peakFdvUsd||
   !finite(ep.lowAt)||ep.lowAt>=at)
   structuralReasons.push('INVALID_PRIOR_LOW_OR_PEAK');
  const riskAtReclaim=screenRiskAsOf(risk,at);
  const models=Object.fromEntries(DIP_ENTRY_MODELS.map(x=>[x,makeModel(x)]));
  const g={
   id,mint,episodeId:id,sourceSegment,
   at,reclaimSequence:sequence,reclaimFdvUsd:fdvUsd,
   depthPct:finite(depth)?round(depth):null,
   lowFdvUsd:ep.lowFdvUsd,lowAt:ep.lowAt,
   peakFdvUsd:ep.peakFdvUsd,peakAt:ep.peakAt,
   structuralScreen:structuralReasons.length?
    'OUTSIDE_EXPERIMENT':'WITHIN_EXPERIMENT',
   structuralReasons,status:structuralReasons.length?
    'SCREENED_OUT':'ACTIVE',
   riskAtReclaim,models,postReclaimBuyers:[],
   observedPostTrades:0,lastSequence:sequence,
   lastAt:at,lastFdvUsd:fdvUsd,
   closedAt:structuralReasons.length?at:null,
   closeReason:structuralReasons.length?'STRUCTURAL_SCREEN':null
  };
  this.groups.set(id,g);this.proposals++;
  if(!structuralReasons.length)this.qualifiedStructure++;
  if(riskAtReclaim.classification==='CRITICAL_FLAGS_OBSERVED')
   this.hazardousAtReclaim++;
  if(riskAtReclaim.classification==='INCOMPLETE_RISK_CONTEXT'||
   riskAtReclaim.classification==='UNVERIFIED')
   this.missingRiskAtReclaim++;
  const events=[this.event('dip_entry_research_proposed',at,g,{
   structuralReasons,
   entryScreen:'OBSERVATIONAL_ONLY_NEVER_APPROVED',
   note:'A captured reclaim is a research candidate, not a safe, profitable or executable trade.'
  },risk)];
  if(g.status==='ACTIVE'){
   const first=g.models.FLOW_RECLAIM;
   first.status='OBSERVED';first.observedAt=at;
   first.observedFdvUsd=fdvUsd;
   first.evidence={sourceEventId:reclaim.id||null,
    buyDominanceObserved:true,
    note:'First structural reclaim observed on this trade. Not a same-trade paper fill.'};
   this.observedModels.FLOW_RECLAIM++;
   events.push(this.event('dip_entry_model_observed',at,g,{
    model:'FLOW_RECLAIM',modelStatus:'OBSERVED',
    observedFdvUsd:fdvUsd,
    firstObservedAtReclaim:true,
    executionFill:false
   },risk));
  }
  return events;
 }
 observe({mint,at,fdvUsd,sourceSegment,sequence,
  side,wallet=null,sourceAccepted=false,feedHealthy=false,
  structureRecord=null,structureEvents=[],risk=null}={}){
  if(!this.rules.enabled||!mintOK(mint)||!finite(at)||
   !positive(fdvUsd)||!validInt(sourceSegment)||sourceSegment<1||
   !validInt(sequence)||sequence<1||
   !['buy','sell'].includes(side)||sourceAccepted!==true||
   feedHealthy!==true||structureRecord?.sourceSegment!==sourceSegment||
   structureRecord?.lastAt!==at){
   this.receiptsRejected++;
   return {accepted:false,events:[],reason:'MISSING_DR3_CAUSAL_COVERAGE'};
  }
  this.receiptsAccepted++;
  if(this.createdAt===null)this.createdAt=at;
  let events=[];
  const relevant=(Array.isArray(structureEvents)?structureEvents:[])
   .filter(x=>x?.mint===mint&&x.at===at);
  const terminated=new Map();
  for(const e of relevant){
   if(e.type==='dip_reclaim_later_invalidated')
    terminated.set(e.episodeId,'LOWER_LOW_AFTER_RECLAIM');
   if(e.type==='dip_episode_closed')
    terminated.set(e.episodeId,
     e.outcome==='RETURNED_TO_PRIOR_HIGH'?
      'PRIOR_PEAK_REVISITED':
      'DR3_EPISODE_'+String(e.outcome).slice(0,50));
   if(e.type==='dip_price_segment_interrupted'){
    events.push(...this.invalidateMint(mint,at,'DR3_PRICE_COVERAGE_INTERRUPTED'));
   }
  }
  for(const g of this.groups.values()){
   if(g.mint!==mint||g.status!=='ACTIVE')continue;
   if(g.sourceSegment!==sourceSegment){
    events.push(...this.close(g,at,'INTERRUPTED','SOURCE_SEGMENT_CHANGED',risk));
    continue;
   }
   if(sequence<=g.lastSequence)continue;
   if(at<g.lastAt||at-g.lastAt>this.rules.maxObservationGapMs){
    events.push(...this.close(g,at,'INTERRUPTED','MISSING_CONTINUOUS_RECEIPTS',risk));
    continue;
   }
   if(terminated.has(g.episodeId)){
    const reason=terminated.get(g.episodeId);
    events.push(...this.close(g,at,
     reason==='PRIOR_PEAK_REVISITED'?'COMPLETED':'INVALIDATED',
     reason,risk));
    continue;
   }
   if(fdvUsd<g.lowFdvUsd){
    events.push(...this.close(g,at,'INVALIDATED',
     'OBSERVED_BELOW_PRE_RECLAIM_LOW',risk));
    continue;
   }
   if(at-g.at>this.rules.maxCandidateAgeMs){
    events.push(...this.close(g,at,'EXPIRED','RESEARCH_WINDOW_ELAPSED',risk));
    continue;
   }
   g.lastAt=at;g.lastSequence=sequence;g.lastFdvUsd=fdvUsd;
   g.observedPostTrades++;
   if(side==='buy'&&typeof wallet==='string'&&wallet.length){
    if(!g.postReclaimBuyers.includes(wallet))
     g.postReclaimBuyers.push(wallet.slice(0,70));
    if(g.postReclaimBuyers.length>40)
     g.postReclaimBuyers.splice(0,g.postReclaimBuyers.length-40);
   }
   const retest=g.models.RETEST_BOUNCE;
   if(retest.status==='WAITING'&&
    fdvUsd<=g.reclaimFdvUsd*(1+this.rules.retestUpperPct/100)&&
    fdvUsd>=g.reclaimFdvUsd*(1-this.rules.retestLowerPct/100)&&
    fdvUsd>g.lowFdvUsd&&at>g.at){
    retest.status='TOUCHED';retest.touchAt=at;retest.touchFdvUsd=fdvUsd;
    retest.touchSequence=sequence;retest.buyersAfterTouch=[];
    events.push(this.event('dip_entry_retest_touched',at,g,{
     model:'RETEST_BOUNCE',observedFdvUsd:fdvUsd,
     note:'Price retested a band around the earlier reclaim. This is not confirmation.'
    },risk));
   }else if(retest.status==='TOUCHED'&&
    sequence>retest.touchSequence){
    if(side==='buy'&&typeof wallet==='string'&&wallet.length&&
     !retest.buyersAfterTouch.includes(wallet))
     retest.buyersAfterTouch.push(wallet.slice(0,70));
    if(side==='buy'&&
     retest.buyersAfterTouch.length>=this.rules.minPostReclaimBuyWallets&&
     fdvUsd>=retest.touchFdvUsd*(1+this.rules.retestBouncePct/100)&&
     fdvUsd<=g.reclaimFdvUsd*(1+this.rules.continuationMaxChasePct/100)){
     retest.status='OBSERVED';retest.observedAt=at;
     retest.observedFdvUsd=fdvUsd;
     retest.evidence={retestAt:retest.touchAt,
      distinctBuyWallets:retest.buyersAfterTouch.length,
      sourceSequence:sequence};
     this.observedModels.RETEST_BOUNCE++;
     events.push(this.event('dip_entry_model_observed',at,g,{
      model:'RETEST_BOUNCE',modelStatus:'OBSERVED',
      observedFdvUsd:fdvUsd,executionFill:false
     },risk));
    }
   }
   const continuation=g.models.CONTINUATION_BREAK;
   if(continuation.status==='WAITING'&&side==='buy'&&
    g.observedPostTrades>=this.rules.minPostReclaimBuyWallets&&
    g.postReclaimBuyers.length>=this.rules.minPostReclaimBuyWallets&&
    fdvUsd>=g.reclaimFdvUsd*(1+this.rules.continuationThresholdPct/100)&&
    fdvUsd<=g.reclaimFdvUsd*(1+this.rules.continuationMaxChasePct/100)){
    continuation.status='OBSERVED';continuation.observedAt=at;
    continuation.observedFdvUsd=fdvUsd;
    continuation.evidence={
     buyerWallets:g.postReclaimBuyers.length,
     sourceSequence:sequence,
     jumpPct:round(100*(fdvUsd/g.reclaimFdvUsd-1))
    };
    this.observedModels.CONTINUATION_BREAK++;
    events.push(this.event('dip_entry_model_observed',at,g,{
     model:'CONTINUATION_BREAK',modelStatus:'OBSERVED',
     observedFdvUsd:fdvUsd,executionFill:false
    },risk));
   }
  }
  for(const reclaim of relevant.filter(e=>e.type==='dip_reclaim_observed'))
   events.push(...this.createFromReclaim({
    mint,at,fdvUsd,sourceSegment,sequence,
    structureRecord,reclaim,risk
   }));
  events.push(...this.prune(at));
  return {accepted:true,events,groupsActive:[...this.groups.values()]
   .filter(g=>g.mint===mint&&g.status==='ACTIVE').length};
 }
 prune(at=Date.now()){
  const events=[];
  for(const [id,g]of this.groups)if(at>=g.lastAt&&
   at-g.lastAt>this.rules.retentionMs&&g.status!=='ACTIVE')
   this.groups.delete(id);
  if(this.groups.size<=this.rules.maxGroups)return events;
  const sorted=[...this.groups.values()].sort((a,b)=>
   Number(b.status==='ACTIVE')-Number(a.status==='ACTIVE')||
   b.lastAt-a.lastAt);
  const keep=new Set(sorted.slice(0,this.rules.maxGroups).map(g=>g.id));
  for(const [id,g]of this.groups)if(!keep.has(id)){
   events.push(...this.close(g,at,'INTERRUPTED','RESEARCH_CAPACITY_EVICTED'));
   this.evictions++;this.groups.delete(id);
  }
  return events;
 }
 summary({now=Date.now(),limit=20}={}){
  const list=[...this.groups.values()].sort((a,b)=>b.at-a.at||
   a.id.localeCompare(b.id));
  const counts={
   proposed:this.proposals,withinStructureRange:this.qualifiedStructure,
   withCriticalRiskAtReclaim:this.hazardousAtReclaim,
   incompleteRiskAtReclaim:this.missingRiskAtReclaim,
   invalidated:this.invalidations,expired:this.expirations,
   interrupted:this.interruptions,evicted:this.evictions,
   acceptedReceipts:this.receiptsAccepted,rejectedReceipts:this.receiptsRejected,
   modelsObserved:{...this.observedModels},
   currentActive:list.filter(g=>g.status==='ACTIVE').length,
   totalStored:list.length
  };
  return {
   version:DIP_ENTRY_RESEARCH_VERSION,phase:'DR4_ENTRY_CONFIRMATION_RESEARCH',
   enabled:this.rules.enabled,researchOnly:true,
   controlsTrading:false,paperEntriesEnabled:false,
   tradeSignalsEnabled:false,entryApproved:false,
   realOrdersEnabled:false,executionVerified:false,
   at:now,createdAt:this.createdAt,restoredAt:this.restoredAt,
   rules:{...this.rules},counts,
   groups:list.slice(0,Math.max(1,Math.min(this.rules.maxGroups,limit)))
    .map(g=>copy(g)),
   recentEvents:this.events.slice(-50).map(x=>copy(x)),
   caveat:'Three predefined structural models for independent forward comparison. Risk unknowns remain unresolved, no entries are approved and no P&L or trade fills are claimed.'
  };
 }
 serialize({savedAt=Date.now()}={}){
  this.prune(savedAt);
  return {version:DIP_ENTRY_RESEARCH_VERSION,savedAt,
   rulesAtCapture:{...this.rules},
   createdAt:this.createdAt,lastEventId:this.lastEventId,
   counters:{
    receiptsAccepted:this.receiptsAccepted,
    receiptsRejected:this.receiptsRejected,proposals:this.proposals,
    qualifiedStructure:this.qualifiedStructure,
    hazardousAtReclaim:this.hazardousAtReclaim,
    missingRiskAtReclaim:this.missingRiskAtReclaim,
    invalidations:this.invalidations,expirations:this.expirations,
    interruptions:this.interruptions,evictions:this.evictions
   },
   observedModels:{...this.observedModels},
   groups:[...this.groups.values()].map(x=>copy(x)),
   events:this.events.map(x=>copy(x))
  };
 }
 static restore(saved,rules={}){
  if(saved?.version!==DIP_ENTRY_RESEARCH_VERSION||
   !finite(saved.savedAt)||!Array.isArray(saved.groups)||
   !Array.isArray(saved.events)||!validInt(saved.lastEventId))
   throw Error('Invalid DR.4 entry confirmation checkpoint');
  const e=new DipEntryResearchEngine(rules);
  for(const raw of saved.groups){
   if(!mintOK(raw?.mint)||typeof raw.id!=='string'||
    typeof raw.episodeId!=='string'||!finite(raw.at)||
    !positive(raw.reclaimFdvUsd))continue;
   const g=copy(raw);
   g.postReclaimBuyers=Array.isArray(g.postReclaimBuyers)?
    g.postReclaimBuyers.slice(-40):[];
   const models={};
   for(const model of DIP_ENTRY_MODELS)
    models[model]=g.models?.[model]&&
     typeof g.models[model].status==='string'?
     g.models[model]:makeModel(model);
   g.models=models;e.groups.set(g.id,g);
  }
  e.events=saved.events.filter(x=>x&&mintOK(x.mint)&&finite(x.at)&&
   x.researchOnly===true).slice(-e.rules.maxEvents).map(copy);
  for(const [k,v]of Object.entries(saved.counters||{}))
   if(k in e&&validInt(v))e[k]=v;
  for(const model of DIP_ENTRY_MODELS)
   if(validInt(saved.observedModels?.[model]))
    e.observedModels[model]=saved.observedModels[model];
  e.createdAt=finite(saved.createdAt)?saved.createdAt:saved.savedAt;
  e.lastEventId=saved.lastEventId;e.restoredAt=saved.savedAt;
  e.prune(saved.savedAt);
  return e;
 }
}
