// DR.1 — forward-only high-cap discovery and continuity research.
// NO orders, paper entries, rug-clearance, probability claims, or trade gates.
// A threshold crossing requires TWO distinct, covered, FX-valid received
// trade observations within ONE uninterrupted subscription segment.
export const DIP_DISCOVERY_VERSION=1;
export const DIP_LEVELS=Object.freeze([15000,30000,60000,100000]);
export const DEFAULT_DIP_DISCOVERY_RULES=Object.freeze({
 enabled:true,minimumObservedUsd:15000,
 candidateFloorUsd:12000,candidateCeilingUsd:250000,
 maxCandidateAgeMs:12*60000,candidateFreshMs:90000,
 maxQuoteAgeMs:90000,maxSegmentGapMs:30000,
 maxRecords:1600,maxSamplesPerToken:160,
 recordRetentionMs:4*3600000
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const safe=(x,n)=>typeof x==='string'?x.slice(0,n):null;
const mintOK=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const round=x=>Math.round((x+Number.EPSILON)*10000)/10000;
const allowedCoverage=new Set(['UNCONFIRMED','REQUESTED','CONFIRMED','CLOSED','GAP','TIMEOUT','RESTART']);
const validRules=r=>
 r.enabled===true||r.enabled===false;
function initial(mint,at,metadata={}){
 return {mint,name:safe(metadata.name,120),symbol:safe(metadata.symbol,60),
  creator:safe(metadata.creator,80),launchedAt:finite(at)?at:null,
  firstAbove15kAt:null,firstAbove15kFdvUsd:null,
  lastAt:null,lastFdvUsd:null,peakObservedFdvUsd:null,
  lastCoveredAt:null,segment:0,coverageStatus:'UNCONFIRMED',
  coverageGaps:0,lastGapAt:null,lastGapReason:null,
  segmentLastFdvUsd:null,segmentLastAt:null,segmentLastSequence:null,
  segmentPeakFdvUsd:null,segmentPeakAt:null,segmentLowAfterPeakFdvUsd:null,
  segmentDrawdownPct:null,segmentRecoveryPct:null,
  crossings:Object.fromEntries(DIP_LEVELS.map(level=>[level,null])),
  samples:[],acceptedTrades:0,rejectedTrades:0,
  lastRejectReason:null,lastSequence:null};
}
const safeStatus=x=>allowedCoverage.has(x)?x:'UNCONFIRMED';
export class DipDiscoveryEngine{
 constructor(rules={}){
  this.rules={...DEFAULT_DIP_DISCOVERY_RULES,...rules};
  const r=this.rules;
  if(!validRules(r)||!positive(r.minimumObservedUsd)||
   !positive(r.candidateFloorUsd)||r.candidateFloorUsd>=r.minimumObservedUsd||
   !positive(r.candidateCeilingUsd)||r.candidateCeilingUsd<=100000||
   !positive(r.maxCandidateAgeMs)||!positive(r.candidateFreshMs)||
   !positive(r.maxQuoteAgeMs)||!positive(r.maxSegmentGapMs)||
   !Number.isSafeInteger(r.maxRecords)||r.maxRecords<20||
   !Number.isSafeInteger(r.maxSamplesPerToken)||r.maxSamplesPerToken<10||
   !positive(r.recordRetentionMs))throw Error('Invalid DR.1 discovery configuration');
  this.records=new Map();this.totalCoveredTrades=0;
  this.totalRejectedTrades=0;this.totalCrossings=Object.fromEntries(
   DIP_LEVELS.map(level=>[level,0]));
  this.totalFirstObservedAbove=0;this.totalInterrupted=0;
  this.startedAt=null;this.restoredAt=null;this.recoveredTailEvents=0;
  this.recoveryIncomplete=false;
 }
 ensure(mint,at,metadata={}){
  if(!mintOK(mint))return null;
  let t=this.records.get(mint);
  if(!t){t=initial(mint,at,metadata);this.records.set(mint,t);}
  if(!t.name&&safe(metadata.name,120))t.name=safe(metadata.name,120);
  if(!t.symbol&&safe(metadata.symbol,60))t.symbol=safe(metadata.symbol,60);
  if(!t.creator&&safe(metadata.creator,80))t.creator=safe(metadata.creator,80);
  if(this.startedAt===null)this.startedAt=at;
  return t;
 }
 launch({mint,at,name=null,symbol=null,creator=null}={}){
  if(!finite(at)||!mintOK(mint))return false;
  const t=this.ensure(mint,at,{name,symbol,creator});
  if(t&&t.launchedAt===null)t.launchedAt=at;
  this.prune(at);return !!t;
 }
 resetSegment(t){
  t.segmentLastFdvUsd=null;t.segmentLastAt=null;
  t.segmentLastSequence=null;t.segmentPeakFdvUsd=null;
  t.segmentPeakAt=null;t.segmentLowAfterPeakFdvUsd=null;
  t.segmentDrawdownPct=null;t.segmentRecoveryPct=null;
 }
 coverage({mint,at,kind,reason=null}={}){
  if(!mintOK(mint)||!finite(at)||!allowedCoverage.has(kind))return false;
  const t=this.ensure(mint,at);
  if(!t)return false;
  if(kind==='CONFIRMED'){
   // Repeated confirmations cannot manufacture extra continuous segments.
   if(t.coverageStatus!=='CONFIRMED'){
    t.segment++;this.resetSegment(t);
   }
   t.coverageStatus='CONFIRMED';
  }else{
   if(t.coverageStatus==='CONFIRMED'&&kind!=='REQUESTED'){
    t.coverageGaps++;this.totalInterrupted++;
    t.lastGapAt=at;t.lastGapReason=safe(reason,100)||kind;
   }
   t.coverageStatus=kind;this.resetSegment(t);
  }
  this.prune(at);
  return true;
 }
 markRestart(at){
  for(const t of this.records.values()){
   // Per-token local paperSeq restarts from a newly recovered runtime;
   // never compare the new process sequence with a previous-run counter.
   t.lastSequence=null;t.segmentLastSequence=null;
   if(t.coverageStatus==='CONFIRMED'){
    t.coverageGaps++;this.totalInterrupted++;t.lastGapAt=at;
    t.lastGapReason='collector_restart_no_continuity';
    t.coverageStatus='RESTART';
   }
   this.resetSegment(t);
  }
  this.restoredAt=at;
 }
 trade({mint,at,capSol,solUsd,solUsdAt,
  confirmed=false,feedHealthy=false,sequence=null,
  side=null,sol=null,name=null,symbol=null,creator=null}={}){
  if(!mintOK(mint)||!finite(at))return {accepted:false,events:[]};
  const t=this.ensure(mint,at,{name,symbol,creator});
  if(!t)return {accepted:false,events:[]};
  if(finite(t.lastAt)&&at<t.lastAt||
   Number.isSafeInteger(sequence)&&Number.isSafeInteger(t.lastSequence)&&
   sequence<=t.lastSequence)
   return {accepted:false,events:[],reason:'OUT_OF_ORDER_OR_DUPLICATE'};
  const fxFresh=positive(solUsd)&&finite(solUsdAt)&&solUsdAt<=at&&
   at-solUsdAt<=this.rules.maxQuoteAgeMs;
  const validPrice=positive(capSol)&&fxFresh;
  const covered=confirmed===true&&feedHealthy===true&&
   t.coverageStatus==='CONFIRMED';
  let reason=null;
  if(!covered)reason='COVERAGE_NOT_CONFIRMED_HEALTHY';
  else if(!validPrice)reason='PRICE_OR_SOL_QUOTE_UNVERIFIED';
  else if(finite(t.segmentLastAt)&&at-t.segmentLastAt>this.rules.maxSegmentGapMs)
   reason='COVERED_TRADE_OBSERVATION_GAP';
  if(reason){
   t.rejectedTrades++;this.totalRejectedTrades++;t.lastRejectReason=reason;
   if(reason==='COVERED_TRADE_OBSERVATION_GAP'){
    t.coverageGaps++;this.totalInterrupted++;t.lastGapAt=at;
    t.lastGapReason=reason;t.segment++;this.resetSegment(t);
    // Still observe THIS trade as a new first reference, but don't
    // infer a crossing from a value before the unobserved interval.
   }else{
    // An unhealthy global feed or stale FX is a temporary observation
    // failure, NOT evidence that the provider unsubscribed this mint.
    // Keep CONFIRMED subscription state, cut the prior price segment,
    // and allow a LATER healthy price to establish a fresh baseline.
    // Only provider ack/close/gap events change subscription state.
    if(positive(t.segmentLastFdvUsd)){
     t.coverageGaps++;this.totalInterrupted++;t.segment++;
     t.lastGapAt=at;t.lastGapReason=reason;
    }
    this.resetSegment(t);
    t.lastAt=at;
    if(Number.isSafeInteger(sequence))t.lastSequence=sequence;
    return {accepted:false,events:[],reason};
   }
  }
  const fdvUsd=round(capSol*solUsd);
  if(!positive(fdvUsd)){
   t.rejectedTrades++;this.totalRejectedTrades++;
   this.resetSegment(t);
   return {accepted:false,events:[],reason:'FDV_UNAVAILABLE'};
  }
  const previous=t.segmentLastFdvUsd,previousAt=t.segmentLastAt;
  const events=[];
  if(t.firstAbove15kAt===null&&fdvUsd>=this.rules.minimumObservedUsd){
   t.firstAbove15kAt=at;t.firstAbove15kFdvUsd=fdvUsd;
   this.totalFirstObservedAbove++;
   events.push({type:'dip_first_above_threshold',mint,at,
    thresholdUsd:this.rules.minimumObservedUsd,observedFdvUsd:fdvUsd,
    crossingVerified:positive(previous)&&previous<this.rules.minimumObservedUsd,
    note:'First covered high-cap observation; a threshold crossing requires a previous covered value below it'});
  }
  if(positive(previous)&&finite(previousAt)&&previousAt<=at){
   for(const level of DIP_LEVELS){
    if(previous<level&&fdvUsd>=level&&t.crossings[level]===null){
     t.crossings[level]={at,fromFdvUsd:previous,toFdvUsd:fdvUsd,
      segment:t.segment,fromAt:previousAt,
      observedJumpPct:round((fdvUsd/previous-1)*100)};
     this.totalCrossings[level]++;
     events.push({type:'dip_milestone_crossed',at,mint,thresholdUsd:level,
      fromFdvUsd:previous,toFdvUsd:fdvUsd,fromAt:previousAt,
      segment:t.segment,crossingVerified:true,
      continuity:'DISTINCT_COVERED_TRADES_SAME_SEGMENT',
      note:'Observed under-to-over crossing; a jump is not evidence of sustained continuation or executable fill'});
    }
   }
  }
  if(!positive(t.segmentPeakFdvUsd)||fdvUsd>t.segmentPeakFdvUsd){
   t.segmentPeakFdvUsd=fdvUsd;t.segmentPeakAt=at;
   t.segmentLowAfterPeakFdvUsd=fdvUsd;
  }else t.segmentLowAfterPeakFdvUsd=Math.min(t.segmentLowAfterPeakFdvUsd,fdvUsd);
  t.segmentDrawdownPct=round(100*(t.segmentPeakFdvUsd-fdvUsd)/t.segmentPeakFdvUsd);
  t.segmentRecoveryPct=positive(t.segmentLowAfterPeakFdvUsd)?
   round(100*(fdvUsd/t.segmentLowAfterPeakFdvUsd-1)):null;
  t.segmentLastFdvUsd=fdvUsd;t.segmentLastAt=at;
  if(Number.isSafeInteger(sequence))t.segmentLastSequence=sequence;
  t.lastFdvUsd=fdvUsd;t.lastAt=at;t.lastCoveredAt=at;
  t.peakObservedFdvUsd=Math.max(t.peakObservedFdvUsd??0,fdvUsd);
  t.acceptedTrades++;this.totalCoveredTrades++;
  if(Number.isSafeInteger(sequence))t.lastSequence=sequence;
  t.lastRejectReason=null;
  t.samples.push({at,fdvUsd,segment:t.segment,
   sequence:Number.isSafeInteger(sequence)?sequence:null,
   side:side==='buy'||side==='sell'?side:null,sol:finite(sol)?sol:null});
  if(t.samples.length>this.rules.maxSamplesPerToken)
   t.samples.splice(0,t.samples.length-this.rules.maxSamplesPerToken);
  this.prune(at);
  return {accepted:true,events,fdvUsd,
   firstAbove:t.firstAbove15kAt===at,eligible:this.candidate(mint,at)};
 }
 candidate(mint,now=Date.now()){
  const t=this.records.get(mint),r=this.rules;
  return r.enabled===true&&!!t&&finite(t.firstAbove15kAt)&&
   finite(t.lastCoveredAt)&&now>=t.firstAbove15kAt&&
   now-t.firstAbove15kAt<=r.maxCandidateAgeMs&&
   now>=t.lastCoveredAt&&now-t.lastCoveredAt<=r.candidateFreshMs&&
   positive(t.lastFdvUsd)&&t.lastFdvUsd>=r.candidateFloorUsd&&
   t.lastFdvUsd<=r.candidateCeilingUsd;
 }
 prune(now=Date.now()){
  for(const [mint,t] of this.records)if(finite(t.lastAt??t.launchedAt)&&
   now-(t.lastAt??t.launchedAt)>this.rules.recordRetentionMs&&
   t.coverageStatus!=='CONFIRMED')this.records.delete(mint);
  if(this.records.size<=this.rules.maxRecords)return;
  const sorted=[...this.records.values()].sort((a,b)=>{
   // Keep actively covered records before expired observations when full.
   const active=Number(b.coverageStatus==='CONFIRMED')-
    Number(a.coverageStatus==='CONFIRMED');
   return active||(b.lastAt??b.launchedAt??0)-(a.lastAt??a.launchedAt??0);
  });
  const keep=new Set(sorted.slice(0,this.rules.maxRecords).map(t=>t.mint));
  for(const key of this.records.keys())if(!keep.has(key))this.records.delete(key);
 }
 summary({now=Date.now(),limit=25}={}){
  const recent=[...this.records.values()].filter(t=>t.firstAbove15kAt!==null)
   .sort((a,b)=>(b.lastCoveredAt??0)-(a.lastCoveredAt??0)||
    a.mint.localeCompare(b.mint));
  const selected=recent.slice(0,Math.max(1,Math.min(this.rules.maxRecords,limit)));
  const band=fdv=>!positive(fdv)?'UNKNOWN':fdv>=100000?'100K_PLUS':
   fdv>=60000?'60K_100K':fdv>=30000?'30K_60K':
   fdv>=15000?'15K_30K':'BELOW_15K';
  return {version:DIP_DISCOVERY_VERSION,phase:'DR1_HIGH_CAP_DISCOVERY',
   enabled:this.rules.enabled,researchOnly:true,controlsTrading:false,
   paperOrders:false,rugRiskVerified:false,exitLiquidityVerified:false,
   startedAt:this.startedAt,asOf:now,
   capacity:{maxRecords:this.rules.maxRecords,
    maxSamplesPerToken:this.rules.maxSamplesPerToken,
    candidateFreshMs:this.rules.candidateFreshMs,
    maxCandidateAgeMs:this.rules.maxCandidateAgeMs},
   counts:{trackedRecords:this.records.size,
    observedHighCap:recent.length,eligible:recent.filter(t=>this.candidate(t.mint,now)).length,
    coveredTrades:this.totalCoveredTrades,rejectedTrades:this.totalRejectedTrades,
    initialAbove15k:this.totalFirstObservedAbove,
    crossings:{...this.totalCrossings},interruptions:this.totalInterrupted},
   recovery:{recoveredTailEvents:this.recoveredTailEvents,
    incomplete:this.recoveryIncomplete,markedRestartAt:this.restoredAt},
   tokens:selected.map(t=>({
    mint:t.mint,name:t.name,symbol:t.symbol,
    lastObservedFdvUsd:t.lastFdvUsd,peakObservedFdvUsd:t.peakObservedFdvUsd,
    firstAbove15kAt:t.firstAbove15kAt,
    initialAboveIsCrossing:!!t.crossings[15000]&&
     t.crossings[15000].at===t.firstAbove15kAt,
    lastCoveredAt:t.lastCoveredAt,latestBand:band(t.lastFdvUsd),
    eligible:this.candidate(t.mint,now),
    coverageStatus:safeStatus(t.coverageStatus),
    coverageGaps:t.coverageGaps,segment:t.segment,
    segmentPeakFdvUsd:t.segmentPeakFdvUsd,
    segmentDrawdownPct:t.segmentDrawdownPct,
    segmentRecoveryPct:t.segmentRecoveryPct,
    acceptedTrades:t.acceptedTrades,rejectedTrades:t.rejectedTrades,
    crossings:{...t.crossings},
    latestSegmentSamples:t.samples.filter(s=>s.segment===t.segment).slice(-40)
   })),
   note:'Only received, confirmed, FX-valid observations; first price above a milestone is NOT a verified crossing. Price sequences reset after feed gaps and restart. No rug-risk clearance, trade signals, executable quotes, or P&L.'};
 }
 serialize({savedAt=Date.now(),journalCursor=null}={}){
  this.prune(savedAt);
  return {version:DIP_DISCOVERY_VERSION,savedAt,journalCursor,
   rulesAtCapture:{...this.rules},
   startedAt:this.startedAt,records:[...this.records.values()],
   totalCoveredTrades:this.totalCoveredTrades,
   totalRejectedTrades:this.totalRejectedTrades,
   totalCrossings:{...this.totalCrossings},
   totalFirstObservedAbove:this.totalFirstObservedAbove,
   totalInterrupted:this.totalInterrupted};
 }
 static restore(raw,rules={}){
  if(raw?.version!==DIP_DISCOVERY_VERSION||!Array.isArray(raw.records)||
   !finite(raw.savedAt))throw Error('Invalid DR1 high-cap checkpoint');
  const engine=new DipDiscoveryEngine(rules);
  for(const item of raw.records){
   if(!mintOK(item?.mint))continue;
   const t=initial(item.mint,item.launchedAt??raw.savedAt,item);
   Object.assign(t,item);
   t.coverageStatus=safeStatus(t.coverageStatus);
   t.samples=Array.isArray(item.samples)?item.samples.filter(s=>finite(s.at)&&
    positive(s.fdvUsd)&&Number.isSafeInteger(s.segment))
    .slice(-engine.rules.maxSamplesPerToken):[];
   t.crossings=Object.fromEntries(DIP_LEVELS.map(level=>[
    level,item.crossings?.[level]&&finite(item.crossings[level].at)?
     item.crossings[level]:null]));
   engine.records.set(t.mint,t);
  }
  for(const key of ['totalCoveredTrades','totalRejectedTrades',
   'totalFirstObservedAbove','totalInterrupted'])
   if(Number.isSafeInteger(raw[key])&&raw[key]>=0)engine[key]=raw[key];
  for(const level of DIP_LEVELS)
   if(Number.isSafeInteger(raw.totalCrossings?.[level])&&
    raw.totalCrossings[level]>=0)
    engine.totalCrossings[level]=raw.totalCrossings[level];
  engine.startedAt=finite(raw.startedAt)?raw.startedAt:raw.savedAt;
  engine.prune(raw.savedAt);
  return engine;
 }
}
// Replays only source receipts after an existing checkpoint. Without the
// original ack + feed + fresh USD quote, replay must not invent coverage.
export function applyDipHistoricalEvent(engine,event,feedStatus='UNKNOWN'){
 if(!event||!finite(event.at)||typeof event.type!=='string')return [];
 const e=event;
 if(e.type==='launch'){
  engine.launch({mint:e.mint,at:e.at,name:e.name,
   symbol:e.symbol,creator:e.creator});return [];
 }
 if(e.type==='subscription_confirmed'){
  engine.coverage({mint:e.mint,at:e.at,kind:'CONFIRMED'});return [];
 }
 if(e.type==='subscription_requested'){
  engine.coverage({mint:e.mint,at:e.at,kind:'REQUESTED'});return [];
 }
 if(e.type==='coverage_gap'||e.type==='subscription_closed'||
  e.type==='subscription_timeout'){
  engine.coverage({mint:e.mint,at:e.at,kind:e.type==='coverage_gap'?'GAP':
   e.type==='subscription_closed'?'CLOSED':'TIMEOUT',reason:e.reason});return [];
 }
 if(e.type==='trade'){
  return engine.trade({mint:e.mint,at:e.at,capSol:e.capSol,
   solUsd:e.solUsd,solUsdAt:e.solUsdAt,
   confirmed:engine.records.get(e.mint)?.coverageStatus==='CONFIRMED',
   feedHealthy:feedStatus==='HEALTHY',sequence:e.seq,
   side:e.side,sol:e.sol}).events;
 }
 return [];
}
