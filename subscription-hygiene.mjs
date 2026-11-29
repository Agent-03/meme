// Reasoned subscription eviction for evidence-based token monitoring.
// Unknown risk does NOT imply a rug; a global feed outage does NOT imply no volume.
// Does not place trades, rewrite checkpoints, or settle active paper exposures.
import {rollup} from './market.mjs';

export const DEFAULT_SUBSCRIPTION_HYGIENE=Object.freeze({
 enabled:true,initialGraceMs:35000,zeroVolumeMs:40000,
 lowVolumeWindowMs:30000,minWindowTrades:3,minBuySol:0.18,
 cooldownMs:120000,maxAgeMs:300000
});
const numeric=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const finiteTrade=(x,now)=>Number.isFinite(x?.at)&&x.at<=now&&
 x.at>=now-30000;
export function hasLegacyOpenExposure(t){
 return ['paperStatus','shadowStatus','firstAlertStatus','selectiveFirstAlertStatus',
  'selectiveV21Status','runnerHoldStatus','firstRunnerStatus','earlyCapStatus']
  .some(k=>t?.[k]==='OPEN');
}
export function subscriptionHygieneDecision(t,{
 now=Date.now(),rules=DEFAULT_SUBSCRIPTION_HYGIENE,feedHealthy=false,
 risk=null,protectedOpen=hasLegacyOpenExposure(t)
}={}){
 const config={...DEFAULT_SUBSCRIPTION_HYGIENE,...rules};
 const keep=(reason,extras={})=>({eligible:true,reason,until:null,...extras});
 const drop=(reason,extras={})=>({eligible:false,reason,
  until:now+config.cooldownMs,...extras});
 if(!config.enabled)return keep('POLICY_DISABLED');
 if(protectedOpen)return keep('OPEN_POSITION_EXIT_MONITORING');
 if(!t?.mint)return keep('UNKNOWN_TOKEN');
 // A verified high-risk flag, e.g. retained mint authority or creator
 // dumping during observed drawdown, is cause to stop optional monitoring.
 // The unknown/incomplete state is never silently promoted to rug status.
 if(risk?.riskStatus==='HIGH_RISK'&&Array.isArray(risk.riskFlags)&&
  risk.riskFlags.length>0)
  return {...drop('CONFIRMED_HIGH_RISK',{evidence:risk.riskFlags.slice(0,5)}),
   until:Number.MAX_SAFE_INTEGER};
 // Additional source-only collapse evidence for younger (<15K FDV) launches
 // that may not yet have a DR.2 RPC risk record. These are NOT rug verdicts.
 // Never bridge coverage gaps or compare stale valuation receipts.
 const peak=numeric(t.peakCapSol),cap=numeric(t.capSol);
 const priceTime=numeric(t.capObserved);
 const continuous=t.coverageGaps===0&&peak!==null&&peak>0&&
  cap!==null&&cap>0&&priceTime!==null&&now>=priceTime&&
  now-priceTime<=15000;
 const recentTrades=(Array.isArray(t.trades)?t.trades:[])
  .filter(x=>finiteTrade(x,now));
 if(continuous&&recentTrades.length>=6&&cap/peak<=0.30)
  return drop('OBSERVED_SEVERE_COLLAPSE',{
   peakCapSol:peak,currentCapSol:cap,dropPct:(1-cap/peak)*100});
 const creator=t.creator;
 const matchedSells=typeof creator==='string'&&
  /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(creator)?
  recentTrades.filter(x=>x.side==='sell'&&x.wallet===creator&&
   numeric(x.sol)!==null):[];
 if(continuous&&cap/peak<=0.55&&matchedSells.length>=2&&
  matchedSells.reduce((n,x)=>n+x.sol,0)>=1)
  return drop('OBSERVED_CREATOR_SELL_COLLAPSE',{
   observedCreatorSellSol:matchedSells.reduce((n,x)=>n+x.sol,0),
   peakCapSol:peak,currentCapSol:cap});
 const first=numeric(t.startedTrackingAt)??numeric(t.firstConfirmedAt);
 const latest=numeric(t.totals?.lastObservedAt);
 const age=first===null?null:Math.max(0,now-first);
 if(!feedHealthy)return keep('GLOBAL_FEED_NOT_HEALTHY');
 if(first===null||age<config.initialGraceMs)
  return keep('INITIAL_SAMPLE_WINDOW');
 if(age>config.maxAgeMs)return drop('MAX_MONITOR_AGE');
 if(latest===null||now-latest>=config.zeroVolumeMs)
  return drop('NO_RECENT_TRADES',{lastObservedAt:latest});
 const flow=rollup(Array.isArray(t.trades)?t.trades:[],
  config.lowVolumeWindowMs,now);
 if(flow.count<config.minWindowTrades)
  return drop('THIN_TRADE_ACTIVITY',{observedTrades:flow.count});
 // Missing SOL sizes should not be interpreted as zero volume.
 if(flow.volumeComplete===true&&flow.buySol<config.minBuySol)
  return drop('LOW_BUY_VOLUME',{buySol:flow.buySol,observedTrades:flow.count});
 return keep('ACTIVITY_PRESENT',{observedTrades:flow.count,
  buySol:flow.buySol,volumeComplete:flow.volumeComplete});
}
export class SubscriptionHygiene {
 constructor(rules={}){
  this.rules={...DEFAULT_SUBSCRIPTION_HYGIENE,...rules};
  if(!Number.isFinite(this.rules.initialGraceMs)||
   !Number.isFinite(this.rules.zeroVolumeMs)||
   !Number.isFinite(this.rules.lowVolumeWindowMs)||
   !Number.isFinite(this.rules.cooldownMs)||
   this.rules.initialGraceMs<5000||this.rules.zeroVolumeMs<=0||
   this.rules.lowVolumeWindowMs<=0||this.rules.cooldownMs<1000)
   throw Error('Invalid subscription hygiene settings');
  this.excluded=new Map();
  this.counts={highRisk:0,severeCollapse:0,creatorDump:0,
   noTrades:0,lowVolume:0,thinTrades:0,maxAge:0,
   unsubscribeRequests:0,unsubscribeAcknowledged:0};
 }
 evaluate(t,options={}){
  const now=options.now??Date.now();
  const old=this.excluded.get(t.mint);
  if(old&&now<old.until&&!hasLegacyOpenExposure(t))
   return {eligible:false,reason:old.reason,until:old.until,
    evidence:old.evidence||null,alreadyExcluded:true};
  if(old&&now>=old.until)this.excluded.delete(t.mint);
  const result=subscriptionHygieneDecision(t,{...options,now,rules:this.rules});
  if(!result.eligible){
   this.excluded.set(t.mint,{
    reason:result.reason,until:result.until,evidence:result.evidence||null
   });
   if(!old||old.until<=now){
    const key={CONFIRMED_HIGH_RISK:'highRisk',
     OBSERVED_SEVERE_COLLAPSE:'severeCollapse',
     OBSERVED_CREATOR_SELL_COLLAPSE:'creatorDump',
     NO_RECENT_TRADES:'noTrades',
     LOW_BUY_VOLUME:'lowVolume',THIN_TRADE_ACTIVITY:'thinTrades',
     MAX_MONITOR_AGE:'maxAge'}[result.reason];
    if(key)this.counts[key]++;
   }
  }
  return result;
 }
 recordRelease(mint){
  if(this.excluded.has(mint))this.counts.unsubscribeRequests++;
 }
 confirmRelease(mint){
  if(this.excluded.has(mint))this.counts.unsubscribeAcknowledged++;
 }
 snapshot(now=Date.now(),limit=12){
  for(const [mint,row]of this.excluded)
   if(row.until<=now)this.excluded.delete(mint);
  return {enabled:this.rules.enabled,counts:{...this.counts},
   currentlyExcluded:this.excluded.size,
   lastExcluded:[...this.excluded].slice(-limit).reverse()
    .map(([mint,row])=>({mint,reason:row.reason,until:row.until,
     evidence:row.evidence}))};
 }
}
