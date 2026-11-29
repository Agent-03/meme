// R.9 — Read-only survival audit for existing DR.1–DR.8 research.
// This is NOT an order engine, quote provider, performance certification,
// or claim that modeled fills represent executable trading outcomes.
import {DIP_ENTRY_MODELS} from './dip-entry-research.mjs';

export const SURVIVAL_AUDIT_VERSION=1;
export const DEFAULT_SURVIVAL_GATES=Object.freeze({
 minCompleted:100,minDistinctUtcDays:20,
 maxUnresolvedRatePct:5,minModeledFillCoveragePct:70
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const safe=n=>finite(n)?Math.round((n+Number.EPSILON)*1e6)/1e6:null;
const positive=x=>finite(x)&&x>0;
const date=ms=>finite(ms)?new Date(ms).toISOString().slice(0,10):null;
const sum=arr=>arr.reduce((n,x)=>n+x,0);
const worstCaseWriteoff=p=>{
 // Even modeled partial-exit proceeds are not verified money.
 // Assume the remaining position becomes entirely unsellable.
 const recovered=(p.exits||[]).reduce((v,e)=>
  v+(finite(e.stressProceedsUsd)?e.stressProceedsUsd:0),0);
 return safe(recovered-(positive(p.stakeUsd)?p.stakeUsd:0));
};
const percentile=(sorted,p)=>{
 if(!sorted.length)return null;
 const x=(sorted.length-1)*p,j=Math.floor(x);
 return sorted[j]+(sorted[Math.min(j+1,sorted.length-1)]-sorted[j])*(x-j);
};
function dailyResampling(rows,{seed=9345,iterations=500}={}){
 // Resample UTC *days* rather than treating same-token trades as IID.
 // Still descriptive: market regimes, execution feasibility and unseen
 // trading frictions are not established by this computation.
 const byDay=new Map();
 for(const p of rows){
  const d=date(p.entryAt);
  if(!d||!finite(p.contribution))continue;
  byDay.set(d,(byDay.get(d)||0)+p.contribution);
 }
 const days=[...byDay.values()];
 if(days.length<10)return {days:days.length,
  lower95UsdPerDay:null,upper95UsdPerDay:null,
  method:'INSUFFICIENT_DISTINCT_DAYS'};
 let state=seed>>>0,values=[];
 const rand=()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296};
 for(let i=0;i<iterations;i++){
  let total=0;
  for(let n=0;n<days.length;n++)total+=days[Math.floor(rand()*days.length)];
  values.push(total/days.length);
 }
 values.sort((a,b)=>a-b);
 return {days:days.length,lower95UsdPerDay:safe(percentile(values,.025)),
  upper95UsdPerDay:safe(percentile(values,.975)),
  method:'DESCRIPTIVE_UTC_DAY_BLOCK_BOOTSTRAP',
  caveat:'Daily sampling accounts for within-day dependence only. No independent-regime or executable-profit inference.'};
}
export function buildProfitabilitySurvival({
 paper,discovery,entryResearch,forward,feedStatus=null,journalStatus=null,
 now=Date.now(),gates=DEFAULT_SURVIVAL_GATES
}={}){
 if(!(paper?.positions instanceof Map)||!(paper?.pending instanceof Map))
  throw Error('R9_REQUIRES_UNTRUNCATED_DR5_LEDGER');
 const positions=[...paper.positions.values()],pending=[...paper.pending.values()];
 const accountList=DIP_ENTRY_MODELS.map(m=>paper.accounts?.[m]||{});
 const totalBlocked=sum(accountList.map(a=>a.blocked??0));
 const totalClosed=positions.filter(p=>p.status==='CLOSED').length;
 const totalUnresolved=positions.filter(p=>p.status==='UNRESOLVED').length;
 const globalLedgerReconciled=(
  (paper.attempts===undefined||paper.attempts===positions.length+pending.length+totalBlocked)&&
  (paper.modeledEntries===undefined||paper.modeledEntries===positions.length)&&
  (paper.closed===undefined||paper.closed===totalClosed)&&
  (paper.unresolved===undefined||paper.unresolved===totalUnresolved)&&
  (paper.blocked===undefined||paper.blocked===totalBlocked)
 );
 const allModels=[];
 for(const model of DIP_ENTRY_MODELS){
  const records=positions.filter(p=>p.model===model);
  const closed=records.filter(p=>p.status==='CLOSED');
  const open=records.filter(p=>p.status==='OPEN');
  const unresolved=records.filter(p=>p.status==='UNRESOLVED');
  const pendingCount=pending.filter(p=>p.model===model).length;
  const blocked=paper.accounts?.[model]?.blocked??0;
  const attempts=records.length+blocked+pendingCount;
  const modeledEntries=records.length;
  const statusCountsMatch=records.length===closed.length+open.length+unresolved.length&&
   closed.length===(paper.accounts?.[model]?.closed??-1)&&
   unresolved.length===(paper.accounts?.[model]?.unresolved??-1)&&
   attempts>=modeledEntries&&
   records.every(p=>positive(p.stakeUsd));
  const validClosed=closed.every(p=>finite(p.stressNetUsd)&&
   finite(p.modeledNetUsd)&&p.terminalAt>=p.entryAt);
  const stressClosed=validClosed?sum(closed.map(p=>p.stressNetUsd)):null;
  const modelClosed=validClosed?sum(closed.map(p=>p.modeledNetUsd)):null;
  const unresolvedOrOpen=[...unresolved,...open];
  const writeoff=unresolvedOrOpen.map(worstCaseWriteoff);
  const modeledWriteoffScenario=validClosed?
   safe(stressClosed+sum(writeoff)):null;
  const denominator=closed.length+open.length+unresolved.length;
  const unresolvedRate=denominator?100*unresolved.length/denominator:null;
  const modelCoverage=attempts?100*modeledEntries/attempts:null;
  const distinctDays=new Set(closed.map(p=>date(p.entryAt)).filter(Boolean)).size;
  const daily=validClosed?dailyResampling([
   ...closed.map(p=>({entryAt:p.entryAt,contribution:p.stressNetUsd})),
   ...unresolvedOrOpen.map(p=>({
    entryAt:p.entryAt,contribution:worstCaseWriteoff(p)
   }))
  ]):{days:0,lower95UsdPerDay:null,upper95UsdPerDay:null,
   method:'INVALID_CLOSED_PNL'};
  const forwardModel=forward?.models?.[model]||null;
  const survivalGates={
   ledgerReconciled:globalLedgerReconciled&&statusCountsMatch&&validClosed,
   feedCurrentlyHealthy:feedStatus==='HEALTHY',
   journalNoKnownGaps:journalStatus?.healthy===true&&
    journalStatus?.hasKnownGaps===false,
   paperLedgerEnabled:paper.rules?.enabled!==false,
   sufficientCompleted:closed.length>=gates.minCompleted,
   distinctDays:distinctDays>=gates.minDistinctUtcDays,
   modeledEntryCoverage:modelCoverage!==null&&
    modelCoverage>=gates.minModeledFillCoveragePct,
   unresolvedWithinLimit:unresolvedRate!==null&&
    unresolvedRate<=gates.maxUnresolvedRatePct,
   pessimisticWriteoffPositive:modeledWriteoffScenario!==null&&
    modeledWriteoffScenario>0,
   dayBlockLowerPositive:daily.lower95UsdPerDay!==null&&
    daily.lower95UsdPerDay>0,
   registeredForwardQualified:forwardModel?.status===
    'RESEARCH_QUALIFIED_MODEL_ONLY',
   // A provider-reported reserve scenario is NOT a route quote or fill.
   verifiedExecutableRoundTrips:false
  };
  const anyNegative=closed.length>=gates.minCompleted&&
   modeledWriteoffScenario!==null&&modeledWriteoffScenario<=0;
  const status=!survivalGates.ledgerReconciled?'AUDIT_FAILED':
   anyNegative?'NEGATIVE_MODELED_STRESS':
   Object.entries(survivalGates).filter(([k])=>k!=='verifiedExecutableRoundTrips')
    .every(([,v])=>v===true)?'RESEARCH_ONLY_NOT_EXECUTABLE':
   'INSUFFICIENT_EVIDENCE';
  allModels.push({
   model,status,attemptedModelCandidates:attempts,blocked,
   pending:pendingCount,modeledEntries,modeledCompleted:closed.length,
   open:open.length,unresolved:unresolved.length,
   modeledEntryCoveragePct:safe(modelCoverage),
   unresolvedRatePct:safe(unresolvedRate),
   distinctUtcDays:distinctDays,
   modeledClosedNetUsd:safe(modelClosed),
   modeledClosedStressNetUsd:safe(stressClosed),
   pessimisticWriteoffScenarioUsd:modeledWriteoffScenario,
   estimatedOpenOrUnresolvedExposureUsd:safe(sum(
    unresolvedOrOpen.map(x=>x.stakeUsd))),
   dailyStressResampling:daily,
   verifiedExecutableRoundTrips:0,
   routeQuoteCoveragePct:0,
   survivalGates,
   approvedForLiveTrading:false
  });
 }
 const problems=[
  ...(!journalStatus?.healthy||journalStatus?.hasKnownGaps?
   ['JOURNAL_HEALTH_NOT_VERIFIED']:[]),
  ...(feedStatus!=='HEALTHY'?['FEED_NOT_CURRENTLY_HEALTHY']:[]),
  'NO_VERIFIED_BUY_AND_SELL_QUOTES',
  'NO_REAL_FILLS',
  'MARKET_SELECTION_AND_MISSING_OPPORTUNITIES_NOT_YET_AUDITED'
 ];
 return {
  version:SURVIVAL_AUDIT_VERSION,phase:'R9_PROFITABILITY_SURVIVAL_GATE',
  at:now,researchOnly:true,realOrdersEnabled:false,
  realTradingApproved:false,profitableEdgeEstablished:false,
  dataLabel:'MODELED_OUTCOMES_ONLY_WITH_PESSIMISTIC_WRITEOFF_SCENARIO',
  sourceCounters:{
   ledgerCountersReconciled:globalLedgerReconciled,
   highCapFirstObserved:discovery?.totalFirstObservedAbove??null,
   highCapCoveredTrades:discovery?.totalCoveredTrades??null,
   entryProposals:entryResearch?.proposals??null,
   modeledEntryAttempts:paper.attempts??null,
   modeledEntries:paper.modeledEntries??null,
   modeledClosed:paper.closed??null,
   modeledUnresolved:paper.unresolved??null
  },
  controls:{...gates,realExecutionRequired:true},
  sourceStatus:{feedStatus,journalHealthy:journalStatus?.healthy===true,
   journalComplete:journalStatus?.fullyFlushed===true,
   hasJournalGaps:journalStatus?.hasKnownGaps??null},
  models:allModels,problems,
  nextDecision:'COLLECT_PROSPECTIVE_EXECUTABLE_QUOTE_EVIDENCE',
  caution:'Model-only prices, fees and stress reserves are not executable quotes. A writeoff scenario is a hypothesis, not a maximum loss guarantee. No trade deployment allowed.'
 };
}
