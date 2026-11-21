// Market Sentiment Phase B — causal research classification only.
// It is NOT an entry/exit gate or a market-wide Pump.fun census.
// Inputs are Phase A confirmed, deduplicated, received observations only.
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const clamp=(x,lo=0,hi=100)=>Math.max(lo,Math.min(hi,x));
const pct=x=>Math.round(x*1000)/10;
const round=x=>Math.round(x*100)/100;
const sum=(rows,key)=>rows.reduce((acc,r)=>acc+(finite(r[key])?r[key]:0),0);
const unique=(rows,key)=>new Set(rows.map(r=>r[key]).filter(v=>v!==null&&v!==undefined&&v!=='' ));
const hasPrice=s=>finite(s.fdvUsd)&&s.fdvUsd>0;
const windows=[60000,180000,300000];
export const MARKET_SENTIMENT_VERSION=1;
export const DEFAULT_SENTIMENT_RULES=Object.freeze({
 minCoveredTrades3m:10,minCoveredTokens3m:3,minBuyers3m:3,
 minVolumeSol3m:1,staleAfterMs:30000,
 minTransitionConfirmations:3,minTransitionDwellMs:10000,
 maxTimelinePoints:90,timelineSampleMs:10000
});

function sampleWindow(observations,now,ms,sessionStart){
 return observations.samples.filter(s=>s.at<=now&&s.at>=now-ms&&
  s.at>=sessionStart&&s.observedCovered===true&&s.fxFresh===true&&
  hasPrice(s));
}
function volumeMetrics(samples){
 const buy=samples.filter(s=>s.side==='buy'),sell=samples.filter(s=>s.side==='sell');
 const buySol=sum(buy,'sol'),sellSol=sum(sell,'sol'),total=buySol+sellSol;
 return {
  trades:samples.length,tokens:unique(samples,'mint').size,
  buyTrades:buy.length,sellTrades:sell.length,
  buyers:unique(buy,'wallet').size,buySol:round(buySol),
  sellSol:round(sellSol),
  netSol:round(buySol-sellSol),
  buyShare:total>0?buySol/total:null,
  latestAt:samples.length?Math.max(...samples.map(s=>s.at)):null
 };
}
function observedPriceRisk(samples){
 // Each segment is a separate continuous subscription. Never compare
 // consecutive prices separated by a gap, missed trades or restart.
 const bySegment=new Map();
 for(const s of samples){
  if(!Number.isSafeInteger(s.segment)||!hasPrice(s))continue;
  const id=s.mint+':'+s.segment,arr=bySegment.get(id)||[];
  arr.push(s);bySegment.set(id,arr);
 }
 const extremes=new Map();
 for(const arr of bySegment.values()){
  if(arr.length<2)continue;
  arr.sort((a,b)=>a.at-b.at);
  let peak=arr[0].fdvUsd,maxDecline=0;
  for(const s of arr.slice(1)){
   if(s.fdvUsd>peak)peak=s.fdvUsd;
   else maxDecline=Math.max(maxDecline,(peak-s.fdvUsd)/peak);
  }
  const mint=arr[0].mint;
  extremes.set(mint,Math.max(extremes.get(mint)||0,maxDecline));
 }
 const drops=[...extremes.values()];
 const collapsing=drops.filter(x=>x>=.30).length;
 return {observedPricePaths:drops.length,observedCollapseTokens:collapsing,
  collapseRate:drops.length?collapsing/drops.length:null};
}
function breadth(samples){
 const tokens=new Map();
 for(const s of samples){
  if(!finite(s.sol)||s.sol<0)continue;
  const x=tokens.get(s.mint)||{buy:0,sell:0,count:0};
  x.count++;x[s.side]+=s.sol;tokens.set(s.mint,x);
 }
 const eligible=[...tokens.values()].filter(x=>x.count>=2&&x.buy+x.sell>=.05);
 const positive=eligible.filter(x=>x.buy>x.sell).length;
 return {measuredTokens:eligible.length,buyDominatedTokens:positive,
  buyBreadth:eligible.length?positive/eligible.length:null};
}
function factor(name,value,weight,reason){
 return {name,score:finite(value)?round(clamp(value)):null,weight,
  available:finite(value),reason};
}
function computeSentimentEvidence(observations,now,sessionStartedAt,rules){
 const phase=observations.summary(now);
 const {samples=[]}=observations;
 const windowsOut=Object.fromEntries(windows.map(ms=>
  [ms,volumeMetrics(sampleWindow(observations,now,ms,sessionStartedAt))]));
 const one=windowsOut[60000],three=windowsOut[180000],five=windowsOut[300000];
 const threeSamples=sampleWindow(observations,now,180000,sessionStartedAt);
 const breadthInfo=breadth(threeSamples);
 const risk=observedPriceRisk(threeSamples);
 // Bound every timestamp by NOW, not merely a lower cutoff. This is
 // critical for synthetic replay, out-of-order test data and all future
 // event sources: a later $10K/$20K crossing must not leak into an
 // earlier sentiment classification. Never condition on lastTradeAt
 // being recent: a crossing itself is the causal observation.
 const from=Math.max(sessionStartedAt,now-180000);
 const current=[...observations.tokens.values()];
 const observedDuring=(t,key)=>finite(t[key])&&
  t[key]>=from&&t[key]<=now;
 const crossing=current.filter(t=>observedDuring(t,'observedTenKCrossedAt')).length;
 const continuation=current.filter(t=>
  observedDuring(t,'observedRunnerContinuedAt')).length;
 const mints=three.tokens;
 const crossingsFraction=mints>=3?Math.min(1,crossing/mints):null;
 const continuedFraction=crossing?Math.min(1,continuation/crossing):null;
 const deltaBuyShare=finite(one.buyShare)&&finite(five.buyShare)?
  one.buyShare-five.buyShare:null;
 // Neutral 50 for breakouts when none were observed; no missing-data
 // breakout is allowed to dominate flow and breadth. Continuation is
 // unavailable until a $10K crossing actually creates a denominator.
 const factors=[
  factor('Buy pressure',finite(three.buyShare)?three.buyShare*100:null,.32,
   'Observed 3-minute BUY SOL share'),
  factor('Token breadth',finite(breadthInfo.buyBreadth)?
   breadthInfo.buyBreadth*100:null,.25,
   'Share of measured tokens with buy SOL greater than sell SOL'),
  factor('Observed breakouts',finite(crossingsFraction)?
   50+50*crossingsFraction:null,.10,
   'New $10K crossings per observed 3-minute trade token; biased by selective subscriptions'),
  factor('Runner follow-through',finite(continuedFraction)?
   50+50*continuedFraction:null,.08,
   'Later $20K observed trades after a distinct $10K crossing'),
  factor('Collapse avoidance',finite(risk.collapseRate)?
   (1-risk.collapseRate)*100:null,.17,
   'Observed 30% drawdowns in uninterrupted covered token price paths'),
  factor('Momentum acceleration',finite(deltaBuyShare)?
   50+deltaBuyShare*120:null,.08,
   'Current 1-minute buy share compared with 5-minute buy share')
 ];
 const available=factors.filter(f=>f.available);
 const weight=available.reduce((v,f)=>v+f.weight,0);
 const score=weight>=.55?round(available.reduce((v,f)=>v+f.score*f.weight,0)/weight):null;
 const reasons=[];
 if(phase.feedStatus!=='HEALTHY')reasons.push('TRADE_FEED_NOT_HEALTHY');
 if(phase.journalRecovery?.tailIncomplete)reasons.push('JOURNAL_TAIL_INCOMPLETE');
 if(phase.windows?.[180000]?.knownTruncation)reasons.push('OBSERVATION_BUFFER_TRUNCATED');
 if(three.trades<rules.minCoveredTrades3m)reasons.push('TOO_FEW_COVERED_TRADES');
 if(mints<rules.minCoveredTokens3m)reasons.push('TOO_FEW_TRACKED_TOKENS');
 if(three.buyers<rules.minBuyers3m)reasons.push('TOO_FEW_DISTINCT_BUYERS');
 if(three.buySol+three.sellSol<rules.minVolumeSol3m)reasons.push('INSUFFICIENT_OBSERVED_VOLUME');
 if(!finite(three.latestAt)||now-three.latestAt>rules.staleAfterMs)
  reasons.push('OBSERVATIONS_STALE');
 if(!finite(score))reasons.push('SCORING_FACTORS_INCOMPLETE');
 const qualifying=reasons.length===0;
 // Launch-only gap counters miss gaps on tokens launched BEFORE the
 // 3-minute window that are still being actively traded. Audit all
 // tokens contributing actual covered trade samples in this window.
 const activeTokens=unique(threeSamples,'mint');
 const activeGapTokens=[...activeTokens].filter(mint=>
  (observations.tokens.get(mint)?.coverageGaps??0)>0).length;
 const gapTokens=Math.max(phase.windows?.[180000]?.knownGapLaunches??0,
  activeGapTokens);
 const confidence=qualifying?
  (three.trades>=50&&mints>=8&&three.buyers>=12&&gapTokens===0?
   'HIGH':'MEDIUM'):(reasons.some(x=>x==='TRADE_FEED_NOT_HEALTHY'||
    x==='JOURNAL_TAIL_INCOMPLETE'||x==='OBSERVATION_BUFFER_TRUNCATED')?
   'INSUFFICIENT':'LOW');
 const direction=finite(deltaBuyShare)?
  deltaBuyShare>=.08?'IMPROVING':deltaBuyShare<=-.08?'WEAKENING':'FLAT':'UNKNOWN';
 return {
  score,classificationEligible:qualifying,confidence,reasons,
  direction,momentumDeltaPct:finite(deltaBuyShare)?pct(deltaBuyShare):null,
  factors,windows:windowsOut,
  breadth:breadthInfo,risk,
  breakouts:{observedTenKCrossers:crossing,observedTenKToTwentyKContinuations:continuation,
   denominatorObservedTokens:mints},
  coverage:{feedStatus:phase.feedStatus,
   trackedLaunchOutcomes:phase.trackedLaunchOutcomes,
   observedTokens3m:mints,coveredTrades3m:three.trades,
   recentTradeAgeMs:finite(three.latestAt)?now-three.latestAt:null,
   knownGapLaunches3m:phase.windows?.[180000]?.knownGapLaunches??0,
   activeTokensWithRecordedGaps3m:activeGapTokens,
   providerCompletenessVerified:false,
   journalTailIncomplete:!!phase.journalRecovery?.tailIncomplete,
   knownTruncation:!!phase.windows?.[180000]?.knownTruncation},
  source:'CAUSAL_OBSERVED_SUBSCRIPTION_SAMPLE'
 };
}

export class MarketSentimentEngine {
 constructor(rules={}){
  this.rules={...DEFAULT_SENTIMENT_RULES,...rules};
  this.sessionStartedAt=0;this.regime='UNKNOWN';this.lastKnownRegime=null;
  this.lastTransitionAt=null;this.pending=null;
  this.lastObservedTrades=-1;this.lastUpdatedAt=null;
  this.snapshot=null;this.timeline=[];
 }
 startSession(now){
  this.sessionStartedAt=now;
  this.regime='UNKNOWN';this.pending=null;
  this.lastObservedTrades=-1;this.snapshot=null;
 }
 calculate(observations,now){
  const m=computeSentimentEvidence(observations,now,this.sessionStartedAt,this.rules);
  const events=[];
  const prior=this.regime;
  if(!m.classificationEligible){
   this.regime='UNKNOWN';this.pending=null;
   if(prior!=='UNKNOWN')events.push({
    type:'market_sentiment_transition',at:now,from:prior,to:'UNKNOWN',
    score:m.score,confidence:m.confidence,
    reasonCodes:m.reasons,entryGate:false});
  }else{
   let candidate=m.score>=65?'BULLISH':m.score<=35?'BEARISH':'TRANSITION';
   // Hysteresis: existing bullish/bearish classifications do not drop
   // immediately at 65/35, reducing oscillation around thresholds.
   if(this.regime==='BULLISH'&&m.score>=55)candidate='BULLISH';
   if(this.regime==='BEARISH'&&m.score<=45)candidate='BEARISH';
   // Confirm only with a newer COVERED, FX-valid price observation;
   // an unconfirmed provider message must not count as evidence of a
   // sentiment transition. latestAt is strictly causal (no future sample).
   const sequence=m.windows[180000].latestAt;
   if(candidate===this.regime){
    this.pending=null;
   }else if(this.pending?.regime!==candidate){
    this.pending={regime:candidate,since:now,confirmations:1,sequence};
   }else if(finite(sequence)&&sequence>this.pending.sequence){
    this.pending.sequence=sequence;
    this.pending.confirmations++;
    if(this.pending.confirmations>=this.rules.minTransitionConfirmations&&
     now-this.pending.since>=this.rules.minTransitionDwellMs){
     this.regime=candidate;
     this.lastKnownRegime=candidate;this.lastTransitionAt=now;
     events.push({type:'market_sentiment_transition',at:now,
      from:prior,to:candidate,score:m.score,confidence:m.confidence,
      reasonCodes:[],momentumDeltaPct:m.momentumDeltaPct,
      sampleTrades3m:m.coverage.coveredTrades3m,entryGate:false,
      source:'OBSERVER_ONLY_NO_TRADING_CONTROL'});
     this.pending=null;
    }
   }
  }
  this.lastUpdatedAt=now;this.lastObservedTrades=observations.totalAcceptedTrades;
  const possible=this.regime==='BEARISH'&&m.direction==='IMPROVING'&&
   m.score>35?'POSSIBLE_BULLISH_TRANSITION':
   this.regime==='BULLISH'&&m.direction==='WEAKENING'&&m.score<65?
   'POSSIBLE_BEARISH_TRANSITION':null;
  this.snapshot={...m,regime:this.regime,
   candidateRegime:this.pending?.regime??null,
   candidateConfirmations:this.pending?.confirmations??0,
   candidateRequired:this.rules.minTransitionConfirmations,
   possibleTransition:possible,
   asOf:now,phase:'B_SENTIMENT_RESEARCH',entryGate:false,
   controlsTrading:false,
   note:'Research-only scoring on a partial observed subscription sample. UNKNOWN is not bearish. Score, transitions and confidence cannot prove real Pump.fun-wide cycles.'};
  const prev=this.timeline.at(-1);
  if(m.classificationEligible&&finite(m.score)&&
   (!prev||now-prev.at>=this.rules.timelineSampleMs)&&
   observations.totalAcceptedTrades!==prev?.tradeCount){
   this.timeline.push({at:now,score:m.score,regime:this.regime,
    confidence:m.confidence,direction:m.direction,
    tradeCount:observations.totalAcceptedTrades});
   if(this.timeline.length>this.rules.maxTimelinePoints)
    this.timeline.splice(0,this.timeline.length-this.rules.maxTimelinePoints);
  }
  return events;
 }
 status(){
  return {
   ...(this.snapshot||{score:null,confidence:'INSUFFICIENT',
    reasons:['WAITING_FOR_NEW_OBSERVATIONS'],direction:'UNKNOWN',
    windows:{},regime:'UNKNOWN',factors:[],
    coverage:{providerCompletenessVerified:false},
    phase:'B_SENTIMENT_RESEARCH',asOf:this.lastUpdatedAt}),
   timeline:this.timeline.map(({tradeCount,...p})=>p),
   sessionStartedAt:this.sessionStartedAt,
   lastKnownRegime:this.lastKnownRegime,
   lastTransitionAt:this.lastTransitionAt,
   entryGate:false,controlsTrading:false
  };
 }
 serialize(){
  return {version:MARKET_SENTIMENT_VERSION,regime:this.regime,
   lastKnownRegime:this.lastKnownRegime,lastTransitionAt:this.lastTransitionAt,
   timeline:this.timeline,lastUpdatedAt:this.lastUpdatedAt};
 }
 static restore(value,rules={}){
  if(value?.version!==MARKET_SENTIMENT_VERSION)throw Error('Unsupported sentiment checkpoint');
  const m=new MarketSentimentEngine(rules);
  m.lastKnownRegime=['BEARISH','BULLISH','TRANSITION'].includes(value.lastKnownRegime)?
   value.lastKnownRegime:null;
  m.lastTransitionAt=finite(value.lastTransitionAt)?value.lastTransitionAt:null;
  m.timeline=Array.isArray(value.timeline)?
   value.timeline.filter(x=>finite(x?.at)&&finite(x?.score)&&
    x.score>=0&&x.score<=100).slice(-m.rules.maxTimelinePoints):[];
  // Never trust a previously saved regime as current after a restart.
  m.regime='UNKNOWN';m.pending=null;return m;
 }
}
