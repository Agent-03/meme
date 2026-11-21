import {createReadStream} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
// PHASE A — descriptive market observation foundation, NOT a trading signal.
// Every measurement is based only on received launch/trade/subscription events.
// A first observed price above a threshold is NEVER counted as a crossing.
// One observed token is not evidence of market-wide Pump.fun coverage.
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const positive=x=>finite(x)&&x>0;
const round=x=>finite(x)?Math.round((x+Number.EPSILON)*1e6)/1e6:null;
const validMint=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
export const MARKET_OBSERVATION_VERSION=1;
export const MARKET_OBSERVATION_WINDOWS=Object.freeze([60000,180000,300000]);
export const MARKET_OBSERVATION_THRESHOLDS=Object.freeze([10000,20000]);
const maxQuoteAgeMs=90000;

function horizon(){
 return {trades:0,validPriceTrades:0,firstFdvUsd:null,firstAt:null,
  confirmedAt:null,coverageStatus:'UNCONFIRMED',knownGaps:0,
  peakFdvUsd:null,troughFdvUsd:null,lastFdvUsd:null,lastAt:null,
  maxObservedDrawdownPct:null,observedTenKCrossed:false,
  observedTwentyKCrossed:false,buySol:0,sellSol:0};
}
function tokenFromLaunch(mint,at,launchSeen=true){
 return {mint,launchedAt:launchSeen?at:null,launchSeen,firstConfirmedAt:null,
  coverageStatus:'UNCONFIRMED',coverageGaps:0,
  lastGapAt:null,lastGapReason:null,confirmedAt:null,
  firstTradeAt:null,lastTradeAt:null,tradeCount:0,validPriceTrades:0,
  buySol:0,sellSol:0,buyTrades:0,sellTrades:0,
  firstObservedFdvUsd:null,firstObservedAt:null,
  lastObservedFdvUsd:null,peakObservedFdvUsd:null,
  lowestObservedFdvUsd:null,maxObservedDrawdownPct:null,
  segmentLastFdvUsd:null,segmentPeakFdvUsd:null,
  observedTenKCrossedAt:null,observedTwentyKCrossedAt:null,
  observedRunnerContinuedAt:null,crossingSegment:null,
  observedTenKCrossingTradeCount:null,
  segment:0,priceSourceUnverified:0,unconfirmedTrades:0,
  horizons:Object.fromEntries(MARKET_OBSERVATION_WINDOWS.map(ms=>[ms,horizon()])),
  checkpoints:{},lastObservedAt:at};
}
const metricFromSample=s=>s&&finite(s.at)&&validMint(s.mint)&&
 ['buy','sell'].includes(s.side);
const countCrossings=(tokens,field,from,now)=>tokens.filter(t=>
 finite(t[field])&&t[field]>=from&&t[field]<=now).length;

export class MarketObservationLedger {
 constructor({maxSamples=25000,maxTokens=6000,retentionMs=1800000}={}){
  if(!Number.isSafeInteger(maxSamples)||maxSamples<10||
   !Number.isSafeInteger(maxTokens)||maxTokens<10||
   !finite(retentionMs)||retentionMs<300000)
   throw Error('Invalid market observation capacity');
  this.maxSamples=maxSamples;this.maxTokens=maxTokens;
  this.retentionMs=retentionMs;
  this.tokens=new Map();this.samples=[];this.totalLaunches=0;
  this.totalAcceptedTrades=0;this.unknownLaunchTrades=0;
  this.droppedSamples=0;this.lastDroppedSampleAt=null;
  this.prunedTokens=0;this.lastPrunedTokenAt=null;
  this.feedStatus='DISCONNECTED';this.feedStatusAt=null;
  this.missingJournalTail=false;this.recoveredTailEvents=0;
  this.sessionRestartAt=null;this.lastEventAt=null;
 }
 ensure(mint,at,launchSeen=false){
  if(!validMint(mint)||!finite(at))return null;
  let t=this.tokens.get(mint);
  if(!t){
   t=tokenFromLaunch(mint,at,launchSeen);
   this.tokens.set(mint,t);
   if(launchSeen)this.totalLaunches++;else this.unknownLaunchTrades++;
  }
  return t;
 }
 launch({mint,at}={}){
  if(!validMint(mint)||!finite(at))return [];
  const existing=this.tokens.get(mint);
  if(existing){
   if(!existing.launchSeen&&existing.tradeCount===0){
    existing.launchSeen=true;existing.launchedAt=at;this.totalLaunches++;
   }
   return [];
  }
  this.ensure(mint,at,true);this.lastEventAt=at;
  this.prune(at);
  return [];
 }
 coverage({mint,at,kind,reason=null}={}){
  const t=this.ensure(mint,at,false);
  if(!t)return [];
  const priorGapCount=t.coverageGaps;
  if(kind==='CONFIRMED'){
   if(!finite(t.firstConfirmedAt))t.firstConfirmedAt=at;
   t.confirmedAt=at;t.coverageStatus='CONFIRMED';
   // New continuous segment: no price-pair inference from before this ACK.
   t.segment++;t.segmentLastFdvUsd=null;t.segmentPeakFdvUsd=null;
   t.crossingSegment=null;
  }else if(kind==='GAP'||kind==='CLOSED'||kind==='TIMEOUT'){
   // GAP is counted only after an actual confirmed period or explicit
   // recorded loss; a mere unconfirmed subscription is not full coverage.
   if(kind==='GAP'||t.coverageStatus==='CONFIRMED'){
    t.coverageGaps++;t.lastGapAt=at;t.lastGapReason=reason||kind;
   }
   t.coverageStatus=kind;t.segmentLastFdvUsd=null;
   t.segmentPeakFdvUsd=null;t.crossingSegment=null;
  }else if(kind==='REQUESTED'){
   t.coverageStatus='REQUESTED';
   t.segmentLastFdvUsd=null;t.segmentPeakFdvUsd=null;
  }else return [];
  // Freeze coverage evidence separately for each launch horizon. A later
  // disconnect must NEVER make a completed earlier minute look uncovered.
  if(finite(t.launchedAt)&&at>=t.launchedAt){
   for(const ms of MARKET_OBSERVATION_WINDOWS){
    if(at>t.launchedAt+ms)continue;
    const h=t.horizons[ms];
    if(kind==='CONFIRMED'&&!finite(h.confirmedAt))h.confirmedAt=at;
    h.coverageStatus=t.coverageStatus;
    h.knownGaps+=Math.max(0,t.coverageGaps-priorGapCount);
   }
  }
  t.lastObservedAt=at;this.lastEventAt=at;
  return [];
 }
 feed({at,status}={}){
  if(!finite(at)||typeof status!=='string')return [];
  this.feedStatus=status;this.feedStatusAt=at;this.lastEventAt=at;
  return [];
 }
 trade({mint,at,side,sol,capSol,solUsd,solUsdAt,wallet=null,
  confirmed=false,feedHealthy=false}={}){
  const t=this.ensure(mint,at,false);
  if(!t||!['buy','sell'].includes(side))return [];
  const events=[];
  const fxFresh=positive(solUsd)&&finite(solUsdAt)&&at>=solUsdAt&&
   at-solUsdAt<=maxQuoteAgeMs;
  const fdvUsd=positive(capSol)&&fxFresh?capSol*solUsd:null;
  const observedCovered=confirmed===true&&feedHealthy===true&&
   t.coverageStatus==='CONFIRMED';
  t.tradeCount++;t.lastTradeAt=at;this.totalAcceptedTrades++;
  if(!finite(t.firstTradeAt))t.firstTradeAt=at;
  if(side==='buy')t.buyTrades++;else t.sellTrades++;
  if(finite(sol)&&sol>=0){
   if(side==='buy')t.buySol+=sol;else t.sellSol+=sol;
  }
  if(!observedCovered)t.unconfirmedTrades++;
  const sample={mint,at,side,
   sol:finite(sol)&&sol>=0?sol:null,
   wallet:typeof wallet==='string'&&wallet.length<=80?wallet:null,
   fdvUsd:positive(fdvUsd)?round(fdvUsd):null,
   observedCovered,fxFresh,segment:t.segment};
  this.samples.push(sample);
  if(positive(fdvUsd)){
   t.validPriceTrades++;
   if(!positive(t.firstObservedFdvUsd)){
    t.firstObservedFdvUsd=fdvUsd;t.firstObservedAt=at;
   }
   t.lastObservedFdvUsd=fdvUsd;
   t.peakObservedFdvUsd=Math.max(t.peakObservedFdvUsd??0,fdvUsd);
   t.lowestObservedFdvUsd=Math.min(t.lowestObservedFdvUsd??fdvUsd,fdvUsd);
  }else t.priceSourceUnverified++;
  // Horizon buckets are updated incrementally. No event received after
  // the exact horizon boundary can change the earlier outcome.
  if(finite(t.launchedAt)&&at>=t.launchedAt){
   for(const ms of MARKET_OBSERVATION_WINDOWS){
    if(at>t.launchedAt+ms)continue;
    const h=t.horizons[ms];
    h.trades++;
    if(finite(sol)&&sol>=0){
     if(side==='buy')h.buySol+=sol;else h.sellSol+=sol;
    }
    if(positive(fdvUsd)){
     h.validPriceTrades++;
     if(!positive(h.firstFdvUsd)){h.firstFdvUsd=fdvUsd;h.firstAt=at}
     h.peakFdvUsd=Math.max(h.peakFdvUsd??0,fdvUsd);
     h.troughFdvUsd=Math.min(h.troughFdvUsd??fdvUsd,fdvUsd);
     h.lastFdvUsd=fdvUsd;h.lastAt=at;
     // Peak-to-trough only from consecutive observations in a continuous
     // coverage segment; no undocumented price path through feed gaps.
     if(observedCovered&&positive(t.segmentPeakFdvUsd)){
      const drawdown=(t.segmentPeakFdvUsd-fdvUsd)/t.segmentPeakFdvUsd;
      h.maxObservedDrawdownPct=Math.max(h.maxObservedDrawdownPct??0,drawdown);
     }
    }
   }
  }
  if(!observedCovered||!positive(fdvUsd)){
   // Future observed price must establish a NEW baseline after a gap,
   // an unconfirmed trade, or a stale SOL/USD reference.
   t.segmentLastFdvUsd=null;t.segmentPeakFdvUsd=null;
   t.crossingSegment=null;
  }else{
   const prev=t.segmentLastFdvUsd;
   if(positive(prev)){
    const from=Math.min(prev,fdvUsd),to=Math.max(prev,fdvUsd);
    for(const thresholdUsd of MARKET_OBSERVATION_THRESHOLDS){
     if(from<thresholdUsd&&prev<thresholdUsd&&fdvUsd>=thresholdUsd){
      const key=thresholdUsd===10000?'observedTenKCrossedAt':
       'observedTwentyKCrossedAt';
      if(!finite(t[key])){
       t[key]=at;
       events.push({type:'market_observation_crossing',at,mint,
        thresholdUsd,fromFdvUsd:round(prev),toFdvUsd:round(fdvUsd),
        coverage:'CONTINUOUS_CONFIRMED_RECEIVED_TRADES',
        note:'Observed under-to-over on two distinct received trade events; not a market-wide runner count or executable fill'});
       if(thresholdUsd===10000){
        t.crossingSegment=t.segment;
        t.observedTenKCrossingTradeCount=t.tradeCount;
       }
      }
     }
    }
   }
   // A single reference trade that jumps 9K->21K crosses BOTH levels,
   // but is NOT evidence of sustained 10K->20K continuation. Require
   // a genuinely LATER distinct received trade at/above $20K.
   if(t.crossingSegment===t.segment&&
    Number.isSafeInteger(t.observedTenKCrossingTradeCount)&&
    t.tradeCount>t.observedTenKCrossingTradeCount&&fdvUsd>=20000&&
    !finite(t.observedRunnerContinuedAt)){
    t.observedRunnerContinuedAt=at;
    events.push({type:'market_observation_continuation',at,mint,
     fromThresholdUsd:10000,toThresholdUsd:20000,
     coverage:'LATER_DISTINCT_RECEIVED_TRADE_SAME_CONFIRMED_SEGMENT'});
   }
   t.segmentPeakFdvUsd=Math.max(t.segmentPeakFdvUsd??0,fdvUsd);
   const drawdown=(t.segmentPeakFdvUsd-fdvUsd)/t.segmentPeakFdvUsd;
   t.maxObservedDrawdownPct=Math.max(t.maxObservedDrawdownPct??0,drawdown);
   t.segmentLastFdvUsd=fdvUsd;
  }
  for(const ms of MARKET_OBSERVATION_WINDOWS){
   if(finite(t.launchedAt)&&at<=t.launchedAt+ms){
    const h=t.horizons[ms];
    if(finite(t.observedTenKCrossedAt)&&t.observedTenKCrossedAt<=t.launchedAt+ms)
     h.observedTenKCrossed=true;
    if(finite(t.observedTwentyKCrossedAt)&&t.observedTwentyKCrossedAt<=t.launchedAt+ms)
     h.observedTwentyKCrossed=true;
   }
  }
  t.lastObservedAt=at;this.lastEventAt=at;this.prune(at);
  return events;
 }
 checkpoints(now){
  if(!finite(now))return [];
  const events=[];
  for(const t of this.tokens.values()){
   if(!finite(t.launchedAt))continue;
   for(const horizonMs of MARKET_OBSERVATION_WINDOWS){
    if(t.checkpoints[horizonMs]||now<t.launchedAt+horizonMs)continue;
    const h=t.horizons[horizonMs];
    const meaningfulCoverage=finite(h.confirmedAt)&&
     h.confirmedAt-t.launchedAt<=5000&&h.knownGaps===0&&
     h.coverageStatus==='CONFIRMED'&&h.trades>=2;
    const result={
     at:now,mint:t.mint,horizonMs,launchAt:t.launchedAt,
     coverage:meaningfulCoverage?'OBSERVED_SAMPLE_ONLY':'INSUFFICIENT_COVERAGE',
     firstObservedFdvUsd:round(h.firstFdvUsd),
     peakObservedFdvUsd:round(h.peakFdvUsd),
     lastObservedFdvUsd:round(h.lastFdvUsd),
     observedPeakGainPct:positive(h.firstFdvUsd)&&positive(h.peakFdvUsd)?
      round((h.peakFdvUsd-h.firstFdvUsd)/h.firstFdvUsd):null,
     observedTradeCount:h.trades,knownGaps:h.knownGaps,
     observedTenKCrossed:h.observedTenKCrossed,
     observedTwentyKCrossed:h.observedTwentyKCrossed,
     note:'Retrospective launch-horizon observation only. Not known at launch, never used by entry gates. Provider completeness is unverified.'
    };
    t.checkpoints[horizonMs]=result;
    events.push({type:'market_observation_outcome',...result});
   }
  }
  this.prune(now);
  return events;
 }
 prune(now){
  if(!finite(now))return;
  const cutoff=now-300000;
  while(this.samples.length&&this.samples[0].at<cutoff)this.samples.shift();
  while(this.samples.length>this.maxSamples){
   const sample=this.samples.shift();
   this.droppedSamples++;this.lastDroppedSampleAt=sample.at;
  }
  for(const [mint,t] of this.tokens){
   const last=t.lastObservedAt??t.launchedAt;
   if(finite(last)&&now-last>this.retentionMs&&
    Object.keys(t.checkpoints).length===MARKET_OBSERVATION_WINDOWS.length){
    this.tokens.delete(mint);this.prunedTokens++;this.lastPrunedTokenAt=now;
   }
  }
  while(this.tokens.size>this.maxTokens){
   const oldest=this.tokens.keys().next().value;
   this.tokens.delete(oldest);this.prunedTokens++;this.lastPrunedTokenAt=now;
  }
 }
 markRestart(now){
  this.sessionRestartAt=now;
  this.feedStatus='DISCONNECTED';this.feedStatusAt=now;
  for(const t of this.tokens.values()){
   if(t.coverageStatus==='CONFIRMED'){
    t.coverageGaps++;t.lastGapAt=now;
    t.lastGapReason='collector_restart_no_continuity';
   }
   t.coverageStatus='RESTART_UNCONFIRMED';
   t.segmentLastFdvUsd=null;t.segmentPeakFdvUsd=null;
   t.crossingSegment=null;
  }
 }
 summary(now=Date.now()){
  this.prune(now);
  const all=[...this.tokens.values()];
  const windows=Object.fromEntries(MARKET_OBSERVATION_WINDOWS.map(windowMs=>{
   const from=now-windowMs;
   const launches=all.filter(t=>finite(t.launchedAt)&&
    t.launchedAt>=from&&t.launchedAt<=now);
   const samples=this.samples.filter(s=>s.at>=from&&s.at<=now);
   const valid=samples.filter(s=>s.observedCovered&&s.fxFresh);
   const buy=valid.filter(s=>s.side==='buy');
   const sell=valid.filter(s=>s.side==='sell');
   const knownGaps=launches.filter(t=>t.coverageGaps>0).length;
   const withTrades=launches.filter(t=>t.tradeCount>0).length;
   const withPrice=launches.filter(t=>t.validPriceTrades>0).length;
   const crossing10k=countCrossings(all,'observedTenKCrossedAt',from,now);
   const crossing20k=countCrossings(all,'observedTwentyKCrossedAt',from,now);
   const continued=countCrossings(all,'observedRunnerContinuedAt',from,now);
   const sampleDropped=finite(this.lastDroppedSampleAt)&&
    now-this.lastDroppedSampleAt<=windowMs;
   const tokenDropped=finite(this.lastPrunedTokenAt)&&
    now-this.lastPrunedTokenAt<=windowMs;
   const sampleIncomplete=sampleDropped||tokenDropped||this.missingJournalTail;
   return [windowMs,{
    windowMs,fromAt:from,toAt:now,observedLaunches:launches.length,
    observedLaunchesWithTrades:withTrades,
    observedLaunchesWithFdv:withPrice,
    knownGapLaunches:knownGaps,
    observedTradeSamples:samples.length,
    observedCoveredSamples:valid.length,
    observedBuyTrades:buy.length,observedSellTrades:sell.length,
    observedBuySol:round(buy.reduce((v,s)=>v+(s.sol??0),0)),
    observedSellSol:round(sell.reduce((v,s)=>v+(s.sol??0),0)),
    distinctObservedBuyerWallets:new Set(buy.map(s=>s.wallet).filter(Boolean)).size,
    tenKCrossings:crossing10k,twentyKCrossings:crossing20k,
    observedTenKToTwentyKContinuations:continued,
    completedLaunchHorizons:all.filter(t=>finite(t.checkpoints[windowMs]?.at)&&
     t.checkpoints[windowMs].at>=from&&t.checkpoints[windowMs].at<=now).length,
    knownTruncation:sampleIncomplete,
    evidenceStatus:sampleIncomplete?'INCOMPLETE':
     this.feedStatus!=='HEALTHY'?'FEED_UNHEALTHY':
     !launches.length||!valid.length?'INSUFFICIENT_OBSERVATIONS':
     knownGaps?'COVERAGE_GAPS':'OBSERVED_SAMPLE_ONLY',
    note:'Only confirmed received trade observations; uncovered launches and provider omissions are unknown. Counts are not complete Pump.fun market statistics.'
   }];
  }));
  return {
   schema:MARKET_OBSERVATION_VERSION,phase:'A_FOUNDATION',
   entryGate:false,scoreEnabled:false,regimeEnabled:false,
   asOf:now,feedStatus:this.feedStatus,feedStatusAt:this.feedStatusAt,
   windowMs:MARKET_OBSERVATION_WINDOWS,windows,
   trackedLaunchOutcomes:all.filter(t=>t.launchSeen).length,
   journalRecovery:{tailEvents:this.recoveredTailEvents,tailIncomplete:this.missingJournalTail,
    lastRestartAt:this.sessionRestartAt},
   capacity:{recentTokenRecords:all.length,maxTokens:this.maxTokens,
    recentTradeSamples:this.samples.length,maxSamples:this.maxSamples,
    totalObservedLaunchesSinceActivation:this.totalLaunches,
    totalAcceptedTradeMessagesSinceActivation:this.totalAcceptedTrades,
    prunedTokenRecords:this.prunedTokens,droppedTradeSamples:this.droppedSamples},
   note:'Phase A collects causal evidence only. Launch outcomes after 1/3/5 minutes are hindsight analytics and NEVER modify First Alert or Selective 2.1. This feed is an incomplete provider subscription sample.'
  };
 }
 recentTokens({limit=50}={}){
  const n=Math.max(1,Math.min(200,Number.isSafeInteger(limit)?limit:50));
  return [...this.tokens.values()].filter(t=>t.launchSeen).sort((a,b)=>
   b.launchedAt-a.launchedAt).slice(0,n).map(t=>({
    mint:t.mint,launchedAt:t.launchedAt,firstConfirmedAt:t.firstConfirmedAt,
    coverageStatus:t.coverageStatus,coverageGaps:t.coverageGaps,
    observedTrades:t.tradeCount,firstObservedFdvUsd:round(t.firstObservedFdvUsd),
    peakObservedFdvUsd:round(t.peakObservedFdvUsd),
    lastObservedFdvUsd:round(t.lastObservedFdvUsd),
    maxObservedDrawdownPct:round(t.maxObservedDrawdownPct),
    observedTenKCrossedAt:t.observedTenKCrossedAt,
    observedTwentyKCrossedAt:t.observedTwentyKCrossedAt,
    observedRunnerContinuedAt:t.observedRunnerContinuedAt,
    checkpoints:t.checkpoints
   }));
 }
 serialize({savedAt=Date.now(),journalCursor=null}={}){
  this.prune(savedAt);
  return {version:MARKET_OBSERVATION_VERSION,savedAt,journalCursor,
   configuration:{maxSamples:this.maxSamples,maxTokens:this.maxTokens,
    retentionMs:this.retentionMs},
   totalLaunches:this.totalLaunches,totalAcceptedTrades:this.totalAcceptedTrades,
   unknownLaunchTrades:this.unknownLaunchTrades,
   droppedSamples:this.droppedSamples,lastDroppedSampleAt:this.lastDroppedSampleAt,
   prunedTokens:this.prunedTokens,lastPrunedTokenAt:this.lastPrunedTokenAt,
   feedStatus:this.feedStatus,feedStatusAt:this.feedStatusAt,lastEventAt:this.lastEventAt,
   missingJournalTail:this.missingJournalTail,
   tokens:[...this.tokens.values()],samples:this.samples};
 }
 static restore(raw,options={}){
  if(!raw||raw.version!==MARKET_OBSERVATION_VERSION||
   !Array.isArray(raw.tokens)||!Array.isArray(raw.samples))
   throw Error('Invalid or unsupported market observation checkpoint');
  const m=new MarketObservationLedger(options);
  for(const key of ['totalLaunches','totalAcceptedTrades','unknownLaunchTrades',
   'droppedSamples','prunedTokens']){
   if(Number.isSafeInteger(raw[key])&&raw[key]>=0)m[key]=raw[key];
  }
  for(const key of ['lastDroppedSampleAt','lastPrunedTokenAt','feedStatusAt','lastEventAt']){
   if(finite(raw[key]))m[key]=raw[key];
  }
  m.feedStatus=typeof raw.feedStatus==='string'?raw.feedStatus:'DISCONNECTED';
  m.missingJournalTail=raw.missingJournalTail===true;
  for(const t of raw.tokens){
   if(!validMint(t?.mint))continue;
   const clean=tokenFromLaunch(t.mint,t.launchedAt,t.launchSeen===true);
   Object.assign(clean,t);
   clean.horizons=Object.fromEntries(MARKET_OBSERVATION_WINDOWS.map(ms=>
    [ms,{...horizon(),...(t.horizons?.[ms]||{})}]));
   clean.checkpoints=t.checkpoints&&typeof t.checkpoints==='object'?t.checkpoints:{};
   m.tokens.set(clean.mint,clean);
  }
  m.samples=raw.samples.filter(metricFromSample);
  m.prune(finite(raw.savedAt)?raw.savedAt:Date.now());
  return m;
 }
}
// Parse known prior journal event shapes without reusing strategy results,
// scores, position outcomes or any later-looking market observations.
export function applyHistoricalMarketEvent(ledger,e){
 if(!e||!finite(e.at)||typeof e.type!=='string')return [];
 if(e.type==='launch')return ledger.launch({mint:e.mint,at:e.at});
 if(e.type==='subscription_confirmed')return ledger.coverage({
  mint:e.mint,at:e.at,kind:'CONFIRMED'});
 if(e.type==='subscription_requested')return ledger.coverage({
  mint:e.mint,at:e.at,kind:'REQUESTED'});
 if(e.type==='coverage_gap')return ledger.coverage({
  mint:e.mint,at:e.at,kind:'GAP',reason:e.reason});
 if(e.type==='subscription_closed')return ledger.coverage({
  mint:e.mint,at:e.at,kind:'CLOSED',reason:e.reason});
 if(e.type==='subscription_timeout')return ledger.coverage({
  mint:e.mint,at:e.at,kind:'TIMEOUT',reason:e.error});
 if(e.type==='feed_health_transition')return ledger.feed({at:e.at,status:e.to});
 if(e.type==='market_observation_outcome'&&
  MARKET_OBSERVATION_WINDOWS.includes(e.horizonMs)){
  const t=ledger.tokens.get(e.mint);
  if(t&&finite(t.launchedAt)&&e.at>=t.launchedAt+e.horizonMs&&
   !t.checkpoints[e.horizonMs]){
   // Preserve the actual original horizon checkpoint from its receipt
   // time, rather than re-deriving it with future events or a later gap.
   t.checkpoints[e.horizonMs]={
    at:e.at,mint:t.mint,horizonMs:e.horizonMs,launchAt:t.launchedAt,
    coverage:e.coverage,firstObservedFdvUsd:e.firstObservedFdvUsd??null,
    peakObservedFdvUsd:e.peakObservedFdvUsd??null,
    lastObservedFdvUsd:e.lastObservedFdvUsd??null,
    observedPeakGainPct:e.observedPeakGainPct??null,
    observedTradeCount:e.observedTradeCount??null,knownGaps:e.knownGaps??null,
    observedTenKCrossed:!!e.observedTenKCrossed,
    observedTwentyKCrossed:!!e.observedTwentyKCrossed,
    note:'Recovered original journaled horizon outcome; descriptive hindsight only.'
   };
  }
  return [];
 }
 if(e.type==='trade')return ledger.trade({
  mint:e.mint,at:e.at,side:e.side,sol:e.sol,capSol:e.capSol,
  solUsd:e.solUsd,solUsdAt:e.solUsdAt,wallet:e.wallet,
  confirmed:true,feedHealthy:ledger.feedStatus==='HEALTHY'});
 return [];
}

// Important: the generic per-mint replay API filters global events.
// This independent tail reader must also consume feed_health_transition,
// which has no mint, or post-checkpoint trades could be misclassified.
export async function* streamMarketObservationJournal({
 directory='.data/journal',fromAt=0
}={}){
 const startDay=new Date(Math.max(0,fromAt)).toISOString().slice(0,10);
 const names=(await readdir(directory).catch(e=>{
  if(e.code==='ENOENT')return [];
  throw e;
 })).filter(name=>/^\d{4}-\d{2}-\d{2}\.ndjson$/.test(name)&&
  name.slice(0,10)>=startDay).sort();
 const seen=new Set();
 for(const name of names){
  const read=createInterface({input:createReadStream(join(directory,name),
   {encoding:'utf8'}),crlfDelay:Infinity});
  try{
   for await(const line of read){
    if(!line.trim())continue;
    let e;
    try{e=JSON.parse(line)}catch{
     throw Error('Malformed NDJSON observation journal tail: '+name);
    }
    if(e?.schema!==1||!finite(e.at)||e.at<fromAt||
     typeof e.type!=='string')continue;
    const key=typeof e.runId==='string'&&Number.isSafeInteger(e.seq)?
     e.runId+':'+e.seq:null;
    if(key&&seen.has(key))continue;
    if(key)seen.add(key);
    yield e;
   }
  }finally{read.close()}
 }
}
