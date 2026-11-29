// DR.3 — causal pullback STRUCTURE research on actual DR.1 covered trades.
// No orders, trade authorization, "dip-buy" recommendation, inferred candles,
// prices during coverage gaps, rug-certification, or future-looking pivots.
export const DIP_STRUCTURE_VERSION=1;
export const DIP_DEPTH_LEVELS=Object.freeze([10,15,20,30]);
export const DIP_STAGES=Object.freeze([
 'OBSERVING','IMPULSE_OBSERVED','PULLBACK_OBSERVED',
 'STABILIZING_PRICE','RECLAIM_FLOW_OBSERVED',
 'COLLAPSE_RISK','INTERRUPTED'
]);
export const DEFAULT_DIP_STRUCTURE_RULES=Object.freeze({
 enabled:true,minHighCapUsd:15000,minImpulsePct:20,
 minImpulseTrades:3,minImpulseSpanMs:250,
 minPullbackPct:10,collapsePct:50,
 stabilizationBouncePct:2,stabilizationTradesAfterLow:3,
 stabilizationSpanMs:600,
 reclaimBouncePct:6,reclaimMinBuyers:2,
 reclaimMinTrades:3,reclaimBuySellRatio:1.2,
 flowWindowMs:15000,sellWeakeningRatio:.7,
 maxCoveredGapMs:30000,maxRecords:1600,
 maxSamplesPerToken:180,maxEpisodesPerToken:12,maxEvents:1200,
 retentionMs:6*3600000
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const whole=x=>Number.isSafeInteger(x)&&x>=0;
const mintOK=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const sane=(x,max=120)=>typeof x==='string'?x.slice(0,max):null;
const round=x=>Math.round((x+Number.EPSILON)*10000)/10000;
const pct=(a,b)=>positive(b)?round(100*(a/b-1)):null;
const drop=(peak,value)=>positive(peak)?Math.max(0,round(100*(peak-value)/peak)):null;
const clone=x=>structuredClone(x);
const make=(mint,at,metadata={})=>({
 mint,name:sane(metadata.name),symbol:sane(metadata.symbol,60),
 creator:sane(metadata.creator,60),createdAt:at,
 stage:'OBSERVING',sourceSegment:null,lastAt:null,lastSequence:null,
 lastFdvUsd:null,coveredSampleCount:0,segmentFirstAt:null,
 baseLowFdvUsd:null,baseLowAt:null,
 impulseLowFdvUsd:null,impulseLowAt:null,
 impulseHighFdvUsd:null,impulseHighAt:null,
 impulseIncreasePct:null,episodeCounter:0,activeEpisode:null,
 episodes:[],samples:[],completedEpisodes:0,
 interruptions:0,observedReclaims:0,observedCollapses:0
});
function validateRules(r){
 return typeof r.enabled==='boolean'&&positive(r.minHighCapUsd)&&
  positive(r.minImpulsePct)&&whole(r.minImpulseTrades)&&r.minImpulseTrades>=2&&
  whole(r.minImpulseSpanMs)&&positive(r.minPullbackPct)&&
  r.minPullbackPct<DIP_DEPTH_LEVELS[0]+1&&
  r.collapsePct>DIP_DEPTH_LEVELS.at(-1)&&r.collapsePct<=100&&
  positive(r.stabilizationBouncePct)&&positive(r.reclaimBouncePct)&&
  r.stabilizationBouncePct<r.reclaimBouncePct&&
  whole(r.stabilizationTradesAfterLow)&&r.stabilizationTradesAfterLow>=2&&
  whole(r.stabilizationSpanMs)&&whole(r.reclaimMinBuyers)&&
  r.reclaimMinBuyers>=2&&whole(r.reclaimMinTrades)&&r.reclaimMinTrades>=2&&
  positive(r.reclaimBuySellRatio)&&positive(r.flowWindowMs)&&
  positive(r.sellWeakeningRatio)&&r.sellWeakeningRatio<1&&
  positive(r.maxCoveredGapMs)&&whole(r.maxRecords)&&r.maxRecords>=20&&
  whole(r.maxSamplesPerToken)&&r.maxSamplesPerToken>=10&&
  whole(r.maxEpisodesPerToken)&&r.maxEpisodesPerToken>=2&&
  whole(r.maxEvents)&&r.maxEvents>=50&&positive(r.retentionMs);
}
function validRiskContext(r,at){
 if(!r||r.researchOnly!==true||!finite(r.at)||r.at>at)
  return {status:'INCOMPLETE',asOf:null,
   flags:[],cautions:[],unknowns:['NO_AS_OF_RUG_RISK_EVIDENCE'],
   entryApproved:false,exitVerified:false};
 return {status:['HIGH_RISK','CAUTION','INCOMPLETE',
  'NO_CRITICAL_FLAGS_OBSERVED'].includes(r.riskStatus)?r.riskStatus:'INCOMPLETE',
  asOf:r.at,flags:(r.riskFlags||[]).filter(x=>typeof x==='string').slice(0,8),
  cautions:(r.cautions||[]).filter(x=>typeof x==='string').slice(0,8),
  unknowns:(r.unknowns||[]).filter(x=>typeof x==='string').slice(0,8),
  entryApproved:false,exitVerified:false};
}
function flowSinceLow(record,at,ep,rules){
 const post=record.samples.filter(s=>s.sourceSegment===record.sourceSegment&&
  s.sequence>ep.lowSequence&&s.at>=at-rules.flowWindowMs&&s.at<=at);
 const before=record.samples.filter(s=>s.sourceSegment===record.sourceSegment&&
  s.sequence<=ep.lowSequence&&s.at>=ep.lowAt-rules.flowWindowMs&&
  s.at<=ep.lowAt);
 const amountsAvailable=post.every(x=>finite(x.sol)&&x.sol>=0);
 const walletsAvailable=post.filter(x=>x.side==='buy').every(x=>!!x.wallet);
 const buys=post.filter(x=>x.side==='buy');
 const sells=post.filter(x=>x.side==='sell');
 const sum=rows=>round(rows.reduce((n,x)=>n+x.sol,0));
 const buySol=amountsAvailable?sum(buys):null;
 const sellSol=amountsAvailable?sum(sells):null;
 const buyers=new Set(buys.map(x=>x.wallet).filter(Boolean));
 const buyDominance=post.length>=rules.reclaimMinTrades&&
  amountsAvailable&&walletsAvailable&&buyers.size>=rules.reclaimMinBuyers&&
  buySol>0&&buySol>=sellSol*rules.reclaimBuySellRatio;
 const beforeSell=before.filter(x=>x.side==='sell');
 const preCovered=beforeSell.length>=2&&before.every(x=>finite(x.sol)&&x.sol>=0);
 const earlierSellSol=preCovered?sum(beforeSell):null;
 const sellerWeakening=preCovered&&amountsAvailable?
  (sellSol<=earlierSellSol*rules.sellWeakeningRatio?
   'REDUCED_OBSERVED_SELL_SOL':'NOT_REDUCED'):
  'UNKNOWN';
 return {asOf:at,lowAt:ep.lowAt,windowMs:rules.flowWindowMs,
  postLowTrades:post.length,postLowBuys:buys.length,
  postLowSells:sells.length,postLowBuyerWallets:buyers.size,
  volumeComplete:amountsAvailable,walletsComplete:walletsAvailable,
  buySol,sellSol,earlierSellSol,sellerWeakening,
  buyDominanceObserved:buyDominance,
  classification:buyDominance?'BUY_DOMINANCE_OBSERVED':
   !amountsAvailable||!walletsAvailable?'FLOW_UNVERIFIED':'INSUFFICIENT_BUY_DOMINANCE',
  caveat:'Only distinct post-low covered trade messages. Reduced sell SOL is NOT proof that sellers are exhausted; unread trades and linked wallet behavior remain unknown.'};
}
export class DipStructureEngine{
 constructor(rules={}){
  this.rules={...DEFAULT_DIP_STRUCTURE_RULES,...rules};
  if(!validateRules(this.rules))throw Error('Invalid DR.3 pullback rules');
  this.records=new Map();this.events=[];this.createdAt=null;
  this.totalCoveredObservations=0;this.totalRejected=0;
  this.totalImpulses=0;this.totalEpisodes=0;this.totalReclaims=0;
  this.totalCollapses=0;this.totalInterruptions=0;
  this.totalEvictedRecords=0;
  this.depthObservations=Object.fromEntries(
   DIP_DEPTH_LEVELS.map(x=>[x,0]));
  this.restoredAt=null;this.lastEventId=0;
 }
 ensure(mint,at,metadata={}){
  if(!mintOK(mint)||!finite(at))return null;
  let r=this.records.get(mint);
  if(!r){r=make(mint,at,metadata);this.records.set(mint,r)}
  if(!r.name&&sane(metadata.name))r.name=sane(metadata.name);
  if(!r.symbol&&sane(metadata.symbol,60))r.symbol=sane(metadata.symbol,60);
  if(!r.creator&&sane(metadata.creator,60))r.creator=sane(metadata.creator,60);
  if(this.createdAt===null)this.createdAt=at;
  return r;
 }
 emit(record,type,at,details={},risk=null){
  const event=Object.freeze({
   version:DIP_STRUCTURE_VERSION,id:++this.lastEventId,type,mint:record.mint,
   at,sourceSegment:record.sourceSegment,
   priceEvidence:'RECEIVED_COVERED_DR1_TRADE',
   researchOnly:true,controlsTrading:false,
   paperEntry:false,action:'OBSERVE_ONLY',
   riskAsOf:validRiskContext(risk,at),...details
  });
  this.events.push(event);
  if(this.events.length>this.rules.maxEvents)
   this.events.splice(0,this.events.length-this.rules.maxEvents);
  return event;
 }
 closeEpisode(r,at,outcome,risk=null){
  const ep=r.activeEpisode;
  if(!ep)return null;
  const final={
   ...ep,outcome,completedAt:at,
   sourceSegment:r.sourceSegment
  };
  r.episodes.push(clone(final));
  if(r.episodes.length>this.rules.maxEpisodesPerToken)
   r.episodes.splice(0,r.episodes.length-this.rules.maxEpisodesPerToken);
  r.completedEpisodes++;
  r.activeEpisode=null;
  return this.emit(r,'dip_episode_closed',at,{
   episodeId:ep.id,outcome,peakFdvUsd:ep.peakFdvUsd,
   lowFdvUsd:ep.lowFdvUsd,pullbackDepthPct:ep.maxDepthPct,
   reclaimPreviouslyObserved:finite(ep.reclaimAt)
  },risk);
 }
 resetSegment(r,segment,at,reason='NEW_COVERAGE_SEGMENT'){
  const events=[];
  if(r.activeEpisode)
   events.push(this.closeEpisode(r,at,'INTERRUPTED_COVERAGE',null));
  if(r.sourceSegment!==null){
   r.interruptions++;this.totalInterruptions++;
   events.push(this.emit(r,'dip_price_segment_interrupted',at,{
    reason,previousSegment:r.sourceSegment,nextSegment:segment
   }));
  }
  r.sourceSegment=segment;
  r.stage='OBSERVING';
  r.segmentFirstAt=null;r.lastAt=null;r.lastSequence=null;
  r.lastFdvUsd=null;r.coveredSampleCount=0;
  r.baseLowFdvUsd=null;r.baseLowAt=null;
  r.impulseLowFdvUsd=null;r.impulseLowAt=null;
  r.impulseHighFdvUsd=null;r.impulseHighAt=null;
  r.impulseIncreasePct=null;r.samples=[];
  return events;
 }
 interrupt(mint,at,reason='COVERAGE_INTERRUPTED'){
  const r=this.records.get(mint);
  if(!r||!finite(at))return [];
  const events=this.resetSegment(r,null,at,reason);
  r.stage='INTERRUPTED';
  return events;
 }
 markRestart(now=Date.now()){
  for(const r of this.records.values())this.interrupt(r.mint,now,
   'COLLECTOR_RESTART_NO_PRICE_CONTINUITY');
  this.restoredAt=now;
 }
 observe({mint,at,fdvUsd,sourceSegment,sequence,sourceAccepted=false,
  coverageStatus=null,feedHealthy=false,
  side=null,sol=null,wallet=null,name=null,symbol=null,creator=null,
  risk=null}={}){
  if(!this.rules.enabled||!mintOK(mint)||!finite(at)||!positive(fdvUsd)||
   !Number.isSafeInteger(sourceSegment)||sourceSegment<1||
   !Number.isSafeInteger(sequence)||sequence<1||
   sourceAccepted!==true||coverageStatus!=='CONFIRMED'||
   feedHealthy!==true||!['buy','sell'].includes(side)){
   this.totalRejected++;return {accepted:false,events:[],reason:'UNVERIFIED_DR1_PRICE_OR_COVERAGE'};
  }
  const r=this.ensure(mint,at,{name,symbol,creator});
  if(!r)return {accepted:false,events:[],reason:'INVALID_MINT'};
  if(finite(r.lastAt)&&at<r.lastAt&&r.sourceSegment===sourceSegment||
   r.sourceSegment===sourceSegment&&whole(r.lastSequence)&&
    sequence<=r.lastSequence){
   this.totalRejected++;
   return {accepted:false,events:[],reason:'OUT_OF_ORDER_OR_DUPLICATE'};
  }
  let events=[];
  if(r.sourceSegment!==sourceSegment){
   events.push(...this.resetSegment(r,sourceSegment,at));
  }else if(finite(r.lastAt)&&at-r.lastAt>this.rules.maxCoveredGapMs){
   // DR.1 normally increments its segment first. Fail closed if the
   // source accidentally presents a long unattended gap as continuous.
   events.push(...this.resetSegment(r,sourceSegment,at,'UNVERIFIED_RECEIVE_GAP'));
  }
  r.lastAt=at;r.lastSequence=sequence;r.lastFdvUsd=fdvUsd;
  r.coveredSampleCount++;
  if(r.segmentFirstAt===null)r.segmentFirstAt=at;
  if(r.baseLowFdvUsd===null||fdvUsd<r.baseLowFdvUsd){
   r.baseLowFdvUsd=fdvUsd;r.baseLowAt=at;
  }
  r.samples.push({at,fdvUsd,sourceSegment,sequence,side,
   sol:finite(sol)&&sol>=0?sol:null,wallet:sane(wallet,70)});
  if(r.samples.length>this.rules.maxSamplesPerToken)
   r.samples.splice(0,r.samples.length-this.rules.maxSamplesPerToken);
  this.totalCoveredObservations++;
  // Only a past observed low and multiple distinct covered messages
  // can establish the first price impulse; no look-ahead pivots.
  if(r.stage==='OBSERVING'||r.stage==='INTERRUPTED'||
   r.stage==='COLLAPSE_RISK'){
   const isImpulse=fdvUsd>=this.rules.minHighCapUsd&&
    r.coveredSampleCount>=this.rules.minImpulseTrades&&
    at-r.baseLowAt>=this.rules.minImpulseSpanMs&&
    pct(fdvUsd,r.baseLowFdvUsd)>=this.rules.minImpulsePct;
   if(isImpulse){
    r.stage='IMPULSE_OBSERVED';r.impulseLowFdvUsd=r.baseLowFdvUsd;
    r.impulseLowAt=r.baseLowAt;r.impulseHighFdvUsd=fdvUsd;
    r.impulseHighAt=at;r.impulseIncreasePct=pct(fdvUsd,r.baseLowFdvUsd);
    this.totalImpulses++;
    events.push(this.emit(r,'dip_impulse_observed',at,{
     lowFdvUsd:r.impulseLowFdvUsd,lowAt:r.impulseLowAt,
     highFdvUsd:fdvUsd,advancePct:r.impulseIncreasePct,
     coveredSamples:r.coveredSampleCount,
     note:'Observed upward price impulse, not evidence of entry quality or long-term trend.'
    },risk));
   }
  }else if(r.stage==='IMPULSE_OBSERVED'){
   if(fdvUsd>=r.impulseHighFdvUsd){
    if(fdvUsd>r.impulseHighFdvUsd){
     r.impulseHighFdvUsd=fdvUsd;r.impulseHighAt=at;
     r.impulseIncreasePct=pct(fdvUsd,r.impulseLowFdvUsd);
    }
   }else if(drop(r.impulseHighFdvUsd,fdvUsd)>=this.rules.minPullbackPct){
    r.stage='PULLBACK_OBSERVED';r.episodeCounter++;
    r.activeEpisode={
     id:r.mint+':'+r.sourceSegment+':'+r.episodeCounter,
     sourceSegment:r.sourceSegment,impulseLowFdvUsd:r.impulseLowFdvUsd,
     impulseLowAt:r.impulseLowAt,
     peakFdvUsd:r.impulseHighFdvUsd,peakAt:r.impulseHighAt,
     startedAt:at,lowFdvUsd:fdvUsd,lowAt:at,lowSequence:sequence,
     maxDepthPct:drop(r.impulseHighFdvUsd,fdvUsd),
     reachedDepths:[],stabilizationAt:null,reclaimAt:null,
     reboundPct:0,lastFlow:null
    };
    this.totalEpisodes++;
    events.push(this.emit(r,'dip_pullback_observed',at,{
     episodeId:r.activeEpisode.id,
     peakFdvUsd:r.impulseHighFdvUsd,peakAt:r.impulseHighAt,
     lowFdvUsd:fdvUsd,depthPct:r.activeEpisode.maxDepthPct
    },risk));
    events.push(...this.depthEvents(r,at,risk));
    if(r.activeEpisode.maxDepthPct>=this.rules.collapsePct)
     events.push(...this.collapse(r,at,risk));
   }
  }else if(r.activeEpisode){
   const ep=r.activeEpisode;
   if(fdvUsd>=ep.peakFdvUsd){
    events.push(this.closeEpisode(r,at,'RETURNED_TO_PRIOR_HIGH',risk));
    r.stage='IMPULSE_OBSERVED';
    r.impulseLowFdvUsd=ep.lowFdvUsd;r.impulseLowAt=ep.lowAt;
    r.impulseHighFdvUsd=fdvUsd;r.impulseHighAt=at;
    r.impulseIncreasePct=pct(fdvUsd,ep.lowFdvUsd);
    // No buy/reclaim assertion if price just jumped directly to peak.
   }else{
    if(fdvUsd<ep.lowFdvUsd){
     if(r.stage==='RECLAIM_FLOW_OBSERVED')
      events.push(this.emit(r,'dip_reclaim_later_invalidated',at,{
       episodeId:ep.id,newLowFdvUsd:fdvUsd
      },risk));
     ep.lowFdvUsd=fdvUsd;ep.lowAt=at;ep.lowSequence=sequence;
     ep.stabilizationAt=null;
     r.stage='PULLBACK_OBSERVED';
    }
    ep.maxDepthPct=Math.max(ep.maxDepthPct,drop(ep.peakFdvUsd,fdvUsd));
    ep.reboundPct=Math.max(0,pct(fdvUsd,ep.lowFdvUsd));
    events.push(...this.depthEvents(r,at,risk));
    if(ep.maxDepthPct>=this.rules.collapsePct)
     events.push(...this.collapse(r,at,risk));
    else{
     const flow=flowSinceLow(r,at,ep,this.rules);
     ep.lastFlow=flow;
     const passedLow=sequence>ep.lowSequence;
     const postLowEnough=passedLow&&
      flow.postLowTrades>=this.rules.stabilizationTradesAfterLow&&
      at-ep.lowAt>=this.rules.stabilizationSpanMs;
     if(r.stage==='PULLBACK_OBSERVED'&&
      postLowEnough&&ep.reboundPct>=this.rules.stabilizationBouncePct){
      r.stage='STABILIZING_PRICE';ep.stabilizationAt=at;
      events.push(this.emit(r,'dip_price_stabilization_observed',at,{
       episodeId:ep.id,lowFdvUsd:ep.lowFdvUsd,
       observedReboundPct:ep.reboundPct,
       postLowTrades:flow.postLowTrades,
       sellFlowWeakeningProxy:flow.sellerWeakening,
       caveat:'Price-only stabilization, no verified seller exhaustion or actionable reversal.'
      },risk));
     }else if(r.stage==='STABILIZING_PRICE'&&
      at>ep.stabilizationAt&&
      ep.reboundPct>=this.rules.reclaimBouncePct&&
      flow.buyDominanceObserved===true&&ep.reclaimAt===null){
      r.stage='RECLAIM_FLOW_OBSERVED';ep.reclaimAt=at;
      r.observedReclaims++;this.totalReclaims++;
      events.push(this.emit(r,'dip_reclaim_observed',at,{
       episodeId:ep.id,lowFdvUsd:ep.lowFdvUsd,
       peakFdvUsd:ep.peakFdvUsd,
       reboundPct:ep.reboundPct,flowEvidence:clone(flow),
       note:'Observed price rebound and buy-dominant covered trade flow; no entry authorization, rug clearance or executable fill.'
      },risk));
     }
    }
   }
  }
  events.push(...this.prune(at));
  return {accepted:true,events,stage:r.stage,
   activeEpisode:r.activeEpisode?clone(r.activeEpisode):null};
 }
 depthEvents(r,at,risk){
  const ep=r.activeEpisode;if(!ep)return [];
  const emitted=[];
  for(const threshold of DIP_DEPTH_LEVELS){
   if(ep.maxDepthPct>=threshold&&!ep.reachedDepths.includes(threshold)){
    ep.reachedDepths.push(threshold);
    this.depthObservations[threshold]++;
    emitted.push(this.emit(r,'dip_depth_observed',at,{
     episodeId:ep.id,thresholdPct:threshold,
     depthPct:ep.maxDepthPct,peakFdvUsd:ep.peakFdvUsd,
     lowFdvUsd:ep.lowFdvUsd,
     note:'A depth threshold is a measurement, not a reason to buy.'
    },risk));
   }
  }
  return emitted;
 }
 collapse(r,at,risk){
  const ep=r.activeEpisode;
  if(!ep)return [];
  const events=[this.emit(r,'dip_collapse_risk_observed',at,{
   episodeId:ep.id,depthPct:ep.maxDepthPct,
   lowFdvUsd:ep.lowFdvUsd,peakFdvUsd:ep.peakFdvUsd,
   note:'Observed extreme price decline; rug or permanent loss cannot be diagnosed from price alone.'
  },risk)];
  events.push(this.closeEpisode(r,at,'COLLAPSE_RISK',risk));
  r.observedCollapses++;this.totalCollapses++;
  r.stage='COLLAPSE_RISK';r.baseLowFdvUsd=ep.lowFdvUsd;
  r.baseLowAt=ep.lowAt;r.coveredSampleCount=1;
  r.impulseLowFdvUsd=null;r.impulseHighFdvUsd=null;
  return events;
 }
 prune(at=Date.now()){
  for(const [mint,r]of this.records){
   if(finite(r.lastAt)&&at-r.lastAt>this.rules.retentionMs&&
    !r.activeEpisode)this.records.delete(mint);
  }
  if(this.records.size<=this.rules.maxRecords)return [];
  const selected=[...this.records.values()].sort((a,b)=>
   Number(!!b.activeEpisode)-Number(!!a.activeEpisode)||
   (b.lastAt??0)-(a.lastAt??0));
  const keep=new Set(selected.slice(0,this.rules.maxRecords).map(x=>x.mint));
  const events=[];
  for(const [mint,r]of this.records)if(!keep.has(mint)){
   // Even active research episodes cannot bypass the memory bound.
   // Emit a visible, journalable terminal receipt rather than silently
   // counting an abandoned pullback as a successful recovery.
   if(r.activeEpisode){
    events.push(this.closeEpisode(r,at,'RESEARCH_CAPACITY_EVICTED'));
   }
   r.interruptions++;this.totalInterruptions++;
   events.push(this.emit(r,'dip_price_segment_interrupted',at,{
    reason:'RESEARCH_CAPACITY_EVICTED',
    previousSegment:r.sourceSegment,nextSegment:null
   }));
   this.totalEvictedRecords++;
   this.records.delete(mint);
  }
  return events;
 }
 summary({now=Date.now(),limit=25}={}){
  const sorted=[...this.records.values()].filter(r=>
   r.impulseHighFdvUsd!==null||r.episodes.length||
    r.activeEpisode!==null)
   .sort((a,b)=>(b.lastAt??0)-(a.lastAt??0)||
    a.mint.localeCompare(b.mint));
  const stageCounts=Object.fromEntries(DIP_STAGES.map(s=>[s,0]));
  for(const r of this.records.values()){
   stageCounts[r.stage]??=0;stageCounts[r.stage]++;
  }
  return {
   version:DIP_STRUCTURE_VERSION,phase:'DR3_ADVANCED_PULLBACK_RECOGNITION',
   enabled:this.rules.enabled,researchOnly:true,controlsTrading:false,
   paperEntriesEnabled:false,tradeSignalsEnabled:false,
   futureDataUsed:false,lookaheadLabels:false,
   asOf:now,createdAt:this.createdAt,restoredAt:this.restoredAt,
   rules:{...this.rules},
   counts:{tracked:this.records.size,visible:sorted.length,
    coveredObservations:this.totalCoveredObservations,
    rejected:this.totalRejected,impulses:this.totalImpulses,
    episodes:this.totalEpisodes,reclaims:this.totalReclaims,
    collapses:this.totalCollapses,interruptions:this.totalInterruptions,
    evictedRecords:this.totalEvictedRecords,
    depthObservations:{...this.depthObservations},
    byStage:stageCounts},
   tokens:sorted.slice(0,Math.max(1,Math.min(this.rules.maxRecords,limit)))
    .map(r=>({
     mint:r.mint,name:r.name,symbol:r.symbol,stage:r.stage,
     sourceSegment:r.sourceSegment,lastAt:r.lastAt,
     evidenceFresh:finite(r.lastAt)&&now>=r.lastAt&&
      now-r.lastAt<=this.rules.maxCoveredGapMs&&
      r.sourceSegment!==null&&r.stage!=='INTERRUPTED',
     lastObservationAgeMs:finite(r.lastAt)&&now>=r.lastAt?now-r.lastAt:null,
     lastFdvUsd:r.lastFdvUsd,coveredSampleCount:r.coveredSampleCount,
     impulseLowFdvUsd:r.impulseLowFdvUsd,
     impulseHighFdvUsd:r.impulseHighFdvUsd,
     impulseIncreasePct:r.impulseIncreasePct,
     activeEpisode:r.activeEpisode?clone(r.activeEpisode):null,
     episodesCompleted:r.completedEpisodes,
     reclaimsObserved:r.observedReclaims,
     collapsesObserved:r.observedCollapses,
     interruptions:r.interruptions,
     samples:r.samples.slice(-32)
    })),
   recentEvents:this.events.slice(-50).map(x=>clone(x)),
   caveat:'Observational receipt-order structure only; no future pivot identification, unobserved price inference, rug certification, executable sell quotes, entries or P&L.'
  };
 }
 serialize({savedAt=Date.now()}={}){
  this.prune(savedAt);
  return {version:DIP_STRUCTURE_VERSION,savedAt,rulesAtCapture:{...this.rules},
   createdAt:this.createdAt,lastEventId:this.lastEventId,
   counters:{
    totalCoveredObservations:this.totalCoveredObservations,
    totalRejected:this.totalRejected,totalImpulses:this.totalImpulses,
    totalEpisodes:this.totalEpisodes,totalReclaims:this.totalReclaims,
    totalCollapses:this.totalCollapses,totalInterruptions:this.totalInterruptions,
    totalEvictedRecords:this.totalEvictedRecords
   },
   depthObservations:{...this.depthObservations},
   records:[...this.records.values()].map(x=>clone(x)),
   events:this.events.map(x=>clone(x))
  };
 }
 static restore(raw,rules={}){
  if(raw?.version!==DIP_STRUCTURE_VERSION||!finite(raw.savedAt)||
   !Array.isArray(raw.records)||!Array.isArray(raw.events)||
   !whole(raw.lastEventId))
   throw Error('Invalid DR.3 structure checkpoint');
  const e=new DipStructureEngine(rules);
  for(const rec of raw.records){
   if(!mintOK(rec?.mint))continue;
   const r=make(rec.mint,rec.createdAt??raw.savedAt,rec);
   Object.assign(r,rec);
   r.stage=DIP_STAGES.includes(rec.stage)?rec.stage:'INTERRUPTED';
   r.samples=Array.isArray(rec.samples)?
    rec.samples.filter(s=>finite(s?.at)&&positive(s.fdvUsd)&&
     whole(s.sourceSegment)&&whole(s.sequence)).slice(-e.rules.maxSamplesPerToken):[];
   r.episodes=Array.isArray(rec.episodes)?
    rec.episodes.slice(-e.rules.maxEpisodesPerToken):[];
   if(!rec.activeEpisode||typeof rec.activeEpisode!=='object')
    r.activeEpisode=null;
   e.records.set(r.mint,r);
  }
  e.events=raw.events.filter(x=>x&&mintOK(x.mint)&&finite(x.at)&&
   x.researchOnly===true).slice(-e.rules.maxEvents);
  for(const [name,val]of Object.entries(raw.counters||{})){
   if(name in e&&whole(val))e[name]=val;
  }
  for(const level of DIP_DEPTH_LEVELS)
   if(whole(raw.depthObservations?.[level]))
    e.depthObservations[level]=raw.depthObservations[level];
  e.lastEventId=raw.lastEventId;
  e.createdAt=finite(raw.createdAt)?raw.createdAt:raw.savedAt;
  e.restoredAt=raw.savedAt;
  e.prune(raw.savedAt);
  return e;
 }
}
