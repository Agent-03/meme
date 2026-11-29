// OVE.1 — Organic Volume Expansion (experimental, observation-only).
// Independent from DIP retracement/reclaim research. No fills, P&L, wallet,
// lookahead classification, executable quote, or automatic trading.
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const validMint=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const copy=x=>JSON.parse(JSON.stringify(x));
export const OVE_VERSION=1;
export const OVE_RULES=Object.freeze({
 enabled:true,minFdvUsd:20000,maxFdvUsd:150000,
 baseWindowMs:35000,breakoutWindowMs:5000,minBaseSpanMs:12000,
 maxBaseRangePct:0.12,minBaseSamples:6,minRecentSamples:4,
 minUniqueBuyers:3,minBuySol:1.2,minBuyShare:0.68,
 minExpansionFactor:2,maxChasePct:0.09,breakoutPct:0.02,
 minCooldownMs:180000,maxSamples:128,maxSignals:500,
 horizonsMs:[30000,90000],outcomeDelayMs:15000
});
function baseStatus(evidence,reason){
 return {candidate:false,reason,evidence:evidence??null};
}
export function evaluateOrganicExpansion({at,fdvUsd,samples,risk,
 feedHealthy=true,coverageConfirmed=true,segment=null,rules=OVE_RULES}={}){
 if(!rules.enabled)return baseStatus(null,'DISABLED');
 if(!finite(at)||!finite(fdvUsd)||!Array.isArray(samples)||!finite(segment))
  return baseStatus(null,'MISSING_SOURCE');
 if(!feedHealthy||!coverageConfirmed)return baseStatus(null,'SOURCE_NOT_CONFIRMED');
 if(fdvUsd<rules.minFdvUsd||fdvUsd>rules.maxFdvUsd)
  return baseStatus(null,'OUTSIDE_FDV_RANGE');
 const prior=samples.filter(x=>x.at>=at-rules.baseWindowMs&&
  x.at<at-rules.breakoutWindowMs&&x.segment===segment&&
  finite(x.fdvUsd)&&x.fdvUsd>0);
 const recent=samples.filter(x=>x.at>=at-rules.breakoutWindowMs&&
  x.at<=at&&x.segment===segment&&finite(x.fdvUsd)&&x.fdvUsd>0);
 if(prior.length<rules.minBaseSamples||
  prior.at(-1).at-prior[0].at<rules.minBaseSpanMs||
  recent.length<rules.minRecentSamples)return baseStatus(null,'INSUFFICIENT_COVERED_BASE');
 const low=Math.min(...prior.map(x=>x.fdvUsd));
 const high=Math.max(...prior.map(x=>x.fdvUsd));
 if(high/low-1>rules.maxBaseRangePct)return baseStatus(null,'BASE_NOT_CONSOLIDATED');
 if(fdvUsd<high*(1+rules.breakoutPct))return baseStatus(null,'NO_FDV_BREAKOUT');
 if(fdvUsd>high*(1+rules.maxChasePct))return baseStatus(null,'OVEREXTENDED_BREAKOUT');
 const buys=recent.filter(x=>x.side==='buy'),sells=recent.filter(x=>x.side==='sell');
 const buyers=new Set(buys.map(x=>x.wallet).filter(Boolean));
 if(buyers.size<rules.minUniqueBuyers)return baseStatus(null,'BUYER_DIVERSITY_INSUFFICIENT');
 if(recent.some(x=>!finite(x.sol)))return baseStatus(null,'VOLUME_INCOMPLETE');
 const buySol=buys.reduce((n,x)=>n+x.sol,0);
 const sellSol=sells.reduce((n,x)=>n+x.sol,0);
 const buyShare=buySol+sellSol>0?buySol/(buySol+sellSol):null;
 if(buySol<rules.minBuySol||buyShare===null||buyShare<rules.minBuyShare)
  return baseStatus(null,'BUY_FLOW_TOO_WEAK');
 const previousBuys=prior.filter(x=>x.side==='buy');
 if(previousBuys.some(x=>!finite(x.sol)))return baseStatus(null,'PREVIOUS_VOLUME_INCOMPLETE');
 const priorBuySol=previousBuys.reduce((n,x)=>n+x.sol,0);
 const priorMs=prior.at(-1).at-prior[0].at;
 const expansion=priorBuySol>0?buySol/(rules.breakoutWindowMs/1000)/
  (priorBuySol/(priorMs/1000)):Infinity;
 if(expansion<rules.minExpansionFactor)return baseStatus(null,'VOLUME_NOT_EXPANDING');
 const evidence={asOf:at,sourceSegment:segment,baseLowUsd:low,baseHighUsd:high,
  breakoutFdvUsd:fdvUsd,priorSampleCount:prior.length,recentSampleCount:recent.length,
  uniqueObservedBuyerWallets:buyers.size,buySol,sellSol,buyShare,
  expansionFactor:Number.isFinite(expansion)?expansion:null,
  previousBuySol:priorBuySol};
 // A good price pattern is not a safe signal when on-chain risk coverage
 // is absent or a real risk/caution has been observed.
 if(!risk||risk.riskStatus!=='NO_CRITICAL_FLAGS_OBSERVED')
  return baseStatus(evidence,'RISK_NOT_VERIFIED');
 return {candidate:true,reason:'ORGANIC_VOLUME_EXPANSION_OBSERVED',evidence};
}
export class OrganicVolumeExpansion {
 constructor(rules={}){
  this.rules={...OVE_RULES,...rules};
  this.samples=new Map();
  this.signals=[];this.lastSignalByMint=new Map();
  this.stats={receipts:0,technicalCandidates:0,riskBlocked:0,signals:0,
   outcomes30s:0,outcomes90s:0,unresolved:0};
 }
 observe({mint,at,fdvUsd,sourceSegment,sequence,side,sol,wallet,
  risk,feedHealthy=true,coverageConfirmed=true}={}){
  if(!this.rules.enabled||!validMint(mint)||!finite(at)||
   !finite(fdvUsd)||fdvUsd<=0||!finite(sourceSegment)||!Number.isSafeInteger(sequence)||
   !['buy','sell'].includes(side))return {accepted:false,events:[]};
  let list=this.samples.get(mint)||[];
  if(list.length&&(list.at(-1).segment!==sourceSegment||
   at<list.at(-1).at||sequence<=list.at(-1).sequence)){
   this.interrupt(mint,at,'SEGMENT_OR_SEQUENCE_INTERRUPTED');
   list=[];
  }
  const sample={at,fdvUsd,segment:sourceSegment,sequence,side,
   sol:finite(sol)&&sol>=0?sol:null,wallet:typeof wallet==='string'?wallet:null};
  list.push(sample);
  list=list.filter(x=>at-x.at<=this.rules.baseWindowMs+this.rules.breakoutWindowMs)
   .slice(-this.rules.maxSamples);
  this.samples.set(mint,list);this.stats.receipts++;
  let changed=false;const events=[];
  for(const signal of this.signals){
   if(signal.mint!==mint||signal.status!=='MONITORING')continue;
   if(signal.segment!==sourceSegment){
    signal.status='UNRESOLVED_GAP';signal.unresolvedReason='SEGMENT_CHANGED';
    this.stats.unresolved++;changed=true;continue;
   }
   if(risk?.riskStatus==='HIGH_RISK'&&(risk.riskFlags||[]).length){
    signal.status='UNRESOLVED_RISK_ALERT';
    signal.unresolvedReason='NEW_HIGH_RISK_EVIDENCE';
    signal.riskFlags=(risk.riskFlags||[]).slice(0,5);
    this.stats.unresolved++;changed=true;continue;
   }
   for(const horizon of this.rules.horizonsMs){
    if(signal.outcomes[String(horizon)])continue;
    if(at>=signal.at+horizon){
     const delay=at-(signal.at+horizon);
     signal.outcomes[String(horizon)]=delay>this.rules.outcomeDelayMs?
      {status:'UNKNOWN_NO_TIMELY_PRICE',observedAt:at,delayMs:delay}:
      {status:'OBSERVED_FDV_CHANGE',observedAt:at,delayMs:delay,
       observedFdvUsd:fdvUsd,
       changePct:(fdvUsd/signal.fdvUsd-1)*100};
     if(horizon===30000)this.stats.outcomes30s++;
     if(horizon===90000)this.stats.outcomes90s++;
     events.push({type:'organic_volume_observed_horizon',mint,at,
      signalId:signal.id,horizonMs:horizon,
      outcome:copy(signal.outcomes[String(horizon)]),
      researchOnly:true,realOrdersEnabled:false});
     changed=true;
    }
   }
   if(this.rules.horizonsMs.every(h=>signal.outcomes[String(h)])){
    signal.status='COMPLETE';changed=true;
   }
  }
  const past=this.lastSignalByMint.get(mint);
  if(!past||at-past>=this.rules.minCooldownMs){
   const result=evaluateOrganicExpansion({
    at,fdvUsd,samples:list,risk,feedHealthy,coverageConfirmed,
    segment:sourceSegment,rules:this.rules
   });
   if(result.evidence){
    this.stats.technicalCandidates++;
    if(result.reason==='RISK_NOT_VERIFIED')this.stats.riskBlocked++;
   }
   if(result.candidate){
    const signal={id:mint+':'+sequence,mint,at,fdvUsd,
     segment:sourceSegment,sequence,status:'MONITORING',
     evidence:result.evidence,outcomes:{},
     rulesSnapshot:copy(this.rules),researchOnly:true,
     executableQuoteVerified:false,realOrdersEnabled:false};
    this.signals.push(signal);this.lastSignalByMint.set(mint,at);
    this.stats.signals++;changed=true;
    events.push({type:'organic_volume_expansion_observed',mint,at,
     id:signal.id,fdvUsd,sequence,sourceSegment,
     evidence:copy(result.evidence),researchOnly:true});
   }
  }
  if(this.signals.length>this.rules.maxSignals)
   this.signals.splice(0,this.signals.length-this.rules.maxSignals);
  return {accepted:true,changed,events};
 }
 expire(now=Date.now()){
  let changed=false;
  const last=Math.max(...this.rules.horizonsMs);
  for(const signal of this.signals)if(signal.status==='MONITORING'&&
   now>=signal.at+last+this.rules.outcomeDelayMs){
   signal.status='UNRESOLVED_NO_FUTURE_RECEIPT';
   signal.unresolvedAt=now;
   signal.unresolvedReason='NO_TIMELY_OBSERVED_TERMINAL_RECEIPT';
   this.stats.unresolved++;changed=true;
  }
  return changed;
 }
 interrupt(mint,at=Date.now(),reason='UNOBSERVED_FEED_GAP'){
  this.samples.delete(mint);
  let changed=false;
  for(const signal of this.signals)if(signal.mint===mint&&
   signal.status==='MONITORING'){
    signal.status='UNRESOLVED_GAP';signal.unresolvedAt=at;
    signal.unresolvedReason=reason;this.stats.unresolved++;changed=true;
   }
  return changed;
 }
 markRestart(at=Date.now()){
  this.samples.clear();
  for(const signal of this.signals)if(signal.status==='MONITORING'){
   signal.status='UNRESOLVED_RESTART';signal.unresolvedAt=at;
   this.stats.unresolved++;
  }
 }
 summary(limit=12){
  const complete=this.signals.filter(x=>x.status==='COMPLETE');
  const verifiedReturn=(h)=>complete.map(x=>x.outcomes[String(h)])
   .filter(x=>x?.status==='OBSERVED_FDV_CHANGE');
  const means={};
  for(const h of this.rules.horizonsMs){
   const known=verifiedReturn(h);
   means[String(h)]={n:known.length,
    meanObservedFdvChangePct:known.length?
     known.reduce((n,x)=>n+x.changePct,0)/known.length:null,
    positiveObservedFdvChanges:known.filter(x=>x.changePct>0).length};
  }
  return {version:OVE_VERSION,phase:'OVE_1_ORGANIC_VOLUME_EXPANSION',
   researchOnly:true,realOrdersEnabled:false,verifiedExecutableTrades:0,
   rules:{...this.rules},counts:{...this.stats,
    monitoring:this.signals.filter(s=>s.status==='MONITORING').length},
   outcomes:means,signals:this.signals.slice(-limit).reverse().map(copy),
   caveat:'Directional observed FDV changes, not fills, executions or trade P&L. Missing later covered trades remain unknown. Wallet addresses are not verified independent owners.'};
 }
 serialize(){return {version:OVE_VERSION,at:Date.now(),
  rulesAtCapture:copy(this.rules),signals:copy(this.signals),
  lastSignalByMint:[...this.lastSignalByMint],stats:{...this.stats}}}
 static restore(raw,rules={}){
  if(raw?.version!==OVE_VERSION||!Array.isArray(raw.signals))throw Error('Invalid OVE checkpoint');
  const x=new OrganicVolumeExpansion(rules);
  x.signals=raw.signals.filter(s=>validMint(s.mint)&&finite(s.at)&&
   s.researchOnly===true).slice(-x.rules.maxSignals).map(copy);
  x.lastSignalByMint=new Map((raw.lastSignalByMint||[]).filter(([m,at])=>
   validMint(m)&&finite(at)));
  for(const [k,v]of Object.entries(raw.stats||{}))if(k in x.stats&&
   Number.isSafeInteger(v)&&v>=0)x.stats[k]=v;
  x.markRestart();return x;
 }
}
