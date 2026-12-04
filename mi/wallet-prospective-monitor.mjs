// A separate prospective monitoring layer; preserve V1 research definitions.
import assert from 'node:assert/strict';
export const MONITOR_VERSION='CATEGORY5-PROSPECTIVE-MONITOR-1';
const safe=n=>Number.isSafeInteger(n)&&n>=0;
const signed=x=>typeof x==='string'&&/^-?\d+$/.test(x);
export function nativeContext(p,quote){
 if(quote!=='SOL')return 'NATIVE_SOL_NOT_COMPARABLE';
 const e=p?.nativeEvidence;
 if(!e||!e.strict?.matched)return 'NO_MATCHED_NATIVE_SAMPLE';
 const v=e.afterWindowFailedFeesLamports??e.strict.conditionalPnlLamports;
 if(!signed(v))return 'NATIVE_SAMPLE_VALUE_UNAVAILABLE';
 return BigInt(v)>0n?'CONDITIONAL_NATIVE_POSITIVE':BigInt(v)<0n?'CONDITIONAL_NATIVE_NEGATIVE':'CONDITIONAL_NATIVE_FLAT';
}
export function nextWindow(previousUpper,latestSlot,width,lag){
 assert([previousUpper,latestSlot,width,lag].every(safe)&&width>0&&lag>0,'invalid slot bounds');
 const lower=previousUpper+1,upper=previousUpper+width;
 assert(safe(upper),'slot overflow');
 return latestSlot>=upper+lag?{lower,upper}:null;
}
// Lag is relative to the retained canonical projection, never a claim of
// network finality or current chain head.
export function windowTiming(upper,latestSlot,width,lag){
 assert([upper,latestSlot,width,lag].every(safe)&&width>0&&lag>0&&latestSlot>=upper+lag,'window not eligible');
 const projectionLagSlots=latestSlot-upper;
 const pendingEligibleWindows=Math.floor((projectionLagSlots-lag)/width);
 return {projectionLagSlots,pendingEligibleWindows,caughtUpAtRead:pendingEligibleWindows===0};
}
export function monitorDelayMs(processed,pollSeconds){
 assert(typeof processed==='boolean'&&safe(pollSeconds)&&pollSeconds>=5,'invalid polling cadence');
 return processed?25:pollSeconds*1000;
}
export function compactQuality(p){
 return {wallet:p.wallet,excludedRole:p.excludedRole,participantRole:p.participantContext?.role??'UNRESOLVED_PARTICIPANT_ROLE',systematicSizingObserved:p.participantContext?.systematicSizingObserved??p.behavior?.systematicSizingObserved??false,quotes:Object.fromEntries(Object.entries(p.quotes??{}).map(([q,x])=>[q,{tier:x.tier,meanBuyEventRaw:x.meanBuyEventRaw,matchedSales:x.matchedSales,matchedFraction:x.matchedFraction,conditionalGrossReturn:x.conditionalGrossReturn}])),nativeEvidence:p.nativeEvidence?{strict:p.nativeEvidence.strict,afterWindowFailedFeesLamports:p.nativeEvidence.afterWindowFailedFeesLamports}:null};
}
export function summarizeWindow(observed,profiles){
 const totals={},tokens=[];
 let events=0;
 for(const t of observed.tokens){
  let buy=0n,sell=0n,n=0;const members=[];
  for(const m of t.members){
   buy+=BigInt(m.buyRaw);sell+=BigInt(m.sellRaw);n+=m.buyEvents+m.sellEvents;
   if(m.quality==='OBSERVED_POSITIVE_CANDIDATE'){
    const p=profiles.get(m.wallet),q=p?.quotes[t.quote];
    members.push({...m,nativeContext:nativeContext(p,t.quote),participantRole:p?.participantRole??'UNRESOLVED_PARTICIPANT_ROLE',systematicSizingObserved:p?.systematicSizingObserved??false,historicalMatchedSales:q?.matchedSales??null,historicalMatchedFraction:q?.matchedFraction??null,conditionalHistoricalGrossReturn:q?.conditionalGrossReturn??null});
   }
  }
  assert(buy===BigInt(t.buyRaw)&&sell===BigInt(t.sellRaw)&&n===t.events,'token/member flow mismatch');
  events+=n;const a=totals[t.quote]??={buy:0n,sell:0n};a.buy+=buy;a.sell+=sell;
  const {members:all,...rest}=t;void all;
  const accumulating=members.filter(m=>m.accumulating);
  tokens.push({...rest,candidateMembers:members,candidateNativeNegative:accumulating.filter(m=>m.nativeContext==='CONDITIONAL_NATIVE_NEGATIVE').length,candidateNativePositive:accumulating.filter(m=>m.nativeContext==='CONDITIONAL_NATIVE_POSITIVE').length,candidateNativeUnconfirmed:accumulating.filter(m=>!['CONDITIONAL_NATIVE_NEGATIVE','CONDITIONAL_NATIVE_POSITIVE'].includes(m.nativeContext)).length,conflictingCandidateFlow:t.candidateAccumulatingAddresses>0&&t.candidateDistributingAddresses>0,overallQuoteFlowNegative:BigInt(t.netQuoteBuyRaw)<0n});
 }
 assert(events===observed.events,'window event conservation mismatch');
 for(const [q,t] of Object.entries(totals))for(const side of ['buy','sell'])assert(t[side]===BigInt(observed.rawFlows[q+':'+side]?.quote??'0'),'window quote conservation mismatch');
 return {events,tokens,convergenceCandidates:tokens.filter(t=>t.convergenceCandidate).length,nativeNegativeConvergenceCandidates:tokens.filter(t=>t.convergenceCandidate&&t.candidateNativeNegative>0).length,mixedFlowConvergenceCandidates:tokens.filter(t=>t.convergenceCandidate&&(t.conflictingCandidateFlow||t.overallQuoteFlowNegative)).length};
}
