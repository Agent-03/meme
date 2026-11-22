// Phase D/E: immutable sentiment-at-signal cohorts and forward-only validation.
// No strategy execution, entry gating or fee/execution estimation is performed here.
export const SENTIMENT_TAG_VERSION=1;
export const SENTIMENT_REGIMES=Object.freeze(['BULLISH','BEARISH','TRANSITION','UNKNOWN']);
export const SENTIMENT_STRATEGIES=Object.freeze([
 {key:'firstAlert',label:'FIRST ALERT'},
 {key:'selectiveFirstAlert',label:'SELECTIVE 2.0'},
 {key:'selectiveV21',label:'SELECTIVE 2.1'}
]);
export const SENTIMENT_STUDY_RULES=Object.freeze({
 maxSnapshotAgeMs:15000,
 minClosedHoldout:30,
 minClosedPerRegime:10,
 holdoutFraction:.4,
 observedRunnerMultiple:2
});
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const valid=x=>finite(x)&&x>0;
const round=x=>Math.round((x+Number.EPSILON)*10000)/10000;
const safeText=(x,max=80)=>typeof x==='string'?x.slice(0,max):null;
const meaningfulRegime=x=>SENTIMENT_REGIMES.includes(x)?x:'UNKNOWN';

export function captureSentimentAtSignal(marketStatus,decisionAt,
 rules=SENTIMENT_STUDY_RULES){
 if(!finite(decisionAt)||decisionAt<=0)throw Error('Valid signal timestamp required');
 const asOf=finite(marketStatus?.asOf)?marketStatus.asOf:null;
 const ageMs=asOf===null?null:decisionAt-asOf;
 const reasons=[];
 if(asOf===null)reasons.push('NO_SENTIMENT_SNAPSHOT');
 else if(asOf>decisionAt)reasons.push('FUTURE_SENTIMENT_NOT_ALLOWED');
 else if(ageMs>rules.maxSnapshotAgeMs)reasons.push('SENTIMENT_SNAPSHOT_TOO_OLD');
 if(marketStatus?.classificationEligible!==true)
  reasons.push('INSUFFICIENT_CLASSIFICATION_COVERAGE');
 if(marketStatus?.coverage?.feedStatus!=='HEALTHY')
  reasons.push('TRADE_FEED_NOT_HEALTHY');
 if(marketStatus?.coverage?.journalTailIncomplete===true||
  marketStatus?.coverage?.knownTruncation===true)
  reasons.push('INCOMPLETE_OBSERVATION_HISTORY');
 if(!finite(marketStatus?.score)||marketStatus.score<0||marketStatus.score>100)
  reasons.push('SENTIMENT_SCORE_UNAVAILABLE');
 const statusRegime=meaningfulRegime(marketStatus?.regime);
 if(statusRegime==='UNKNOWN')reasons.push('REGIME_NOT_CONFIRMED');
 const safe=reasons.length===0;
 return {
  version:SENTIMENT_TAG_VERSION,
  source:'PHASE_B_OBSERVED_SAMPLE',
  decisionAt,asOf,ageMs,
  regime:safe?statusRegime:'UNKNOWN',
  score:safe&&finite(marketStatus.score)?marketStatus.score:null,
  confidence:safe?safeText(marketStatus.confidence,30)||'UNKNOWN':'INSUFFICIENT',
  direction:safe?safeText(marketStatus.direction,30)||'UNKNOWN':'UNKNOWN',
  reasons:reasons.length?reasons:
   (Array.isArray(marketStatus?.reasons)?marketStatus.reasons.slice(0,6)
    .map(x=>safeText(x,64)).filter(Boolean):[]),
  feedStatus:safeText(marketStatus?.coverage?.feedStatus,40)||'UNKNOWN',
  providerCompletenessVerified:false,
  controlsTrading:false,entryGate:false
 };
}
export function validateSentimentTag(tag,positionSignalAt=null,rules=SENTIMENT_STUDY_RULES){
 if(!tag||typeof tag!=='object')return ['NO_TAG'];
 const problems=[];
 if(tag.version!==SENTIMENT_TAG_VERSION)problems.push('UNSUPPORTED_TAG_VERSION');
 if(tag.source!=='PHASE_B_OBSERVED_SAMPLE')problems.push('UNKNOWN_TAG_SOURCE');
 if(!finite(tag.decisionAt)||tag.decisionAt<=0)problems.push('INVALID_DECISION_AT');
 if(finite(positionSignalAt)&&tag.decisionAt!==positionSignalAt)
  problems.push('DECISION_AT_MISMATCH');
 if(!SENTIMENT_REGIMES.includes(tag.regime))problems.push('INVALID_REGIME');
 if(tag.asOf!==null&&(!finite(tag.asOf)||tag.asOf>tag.decisionAt))
  problems.push('FUTURE_OR_INVALID_AS_OF');
 if(tag.regime!=='UNKNOWN'){
  if(!finite(tag.asOf))problems.push('CLASSIFIED_WITHOUT_SOURCE_TIME');
  if(finite(tag.asOf)&&finite(tag.decisionAt)&&
   tag.decisionAt-tag.asOf>rules.maxSnapshotAgeMs)
   problems.push('CLASSIFIED_WITH_STALE_EVIDENCE');
  if(!finite(tag.score)||tag.score<0||tag.score>100)
   problems.push('CLASSIFIED_WITHOUT_SCORE');
  if(!['LOW','MEDIUM','HIGH'].includes(tag.confidence))
   problems.push('CLASSIFIED_WITHOUT_CONFIDENCE');
 }
 if(tag.controlsTrading!==false||tag.entryGate!==false)
  problems.push('MUST_BE_RESEARCH_ONLY');
 return problems;
}
function signalAt(p){
 return finite(p?.alertAt)?p.alertAt:
  finite(p?.signalAt)?p.signalAt:
  finite(p?.runnerSignalAt)?p.runnerSignalAt:null;
}
const stampKey=p=>p?.sentimentAtSignal;
export function stampSentimentOnNewPosition(position,signal){
 if(!position||position.sentimentAtSignal!==undefined)return false;
 const observed=signal?.sentimentAtSignal;
 const at=signalAt(position);
 if(!finite(at))return false;
 // No retroactive label: if an older pinned signal lacked sentiment,
 // the missing evidence is explicitly UNKNOWN rather than calculated now.
 const tag=observed&&validateSentimentTag(observed,at).length===0?
  structuredClone(observed):captureSentimentAtSignal(null,at);
 position.sentimentAtSignal=tag;
 return true;
}
function bucket(rows,runnerMultiple=SENTIMENT_STUDY_RULES.observedRunnerMultiple){
 const closed=rows.filter(p=>p.status==='CLOSED'&&finite(p.realizedProxyPnlUsd));
 const wins=closed.filter(p=>p.realizedProxyPnlUsd>0);
 const stakeRows=closed.filter(p=>valid(p.stakeUsd));
 const returns=stakeRows.map(p=>p.realizedProxyPnlUsd/p.stakeUsd);
 const pnl=round(closed.reduce((n,p)=>n+p.realizedProxyPnlUsd,0));
 const profitRows=closed.filter(p=>p.realizedProxyPnlUsd>0);
 const lossRows=closed.filter(p=>p.realizedProxyPnlUsd<0);
 const ordered=[...stakeRows].sort((a,b)=>(a.closedAt??0)-(b.closedAt??0)||
  String(a.mint).localeCompare(String(b.mint)));
 let runningR=0,peakR=0,maxDrawdownR=0;
 for(const p of ordered){
  runningR+=p.realizedProxyPnlUsd/p.stakeUsd;
  peakR=Math.max(peakR,runningR);
  maxDrawdownR=Math.max(maxDrawdownR,peakR-runningR);
 }
 const observedRunners=closed.filter(p=>valid(p.entryFdvUsd)&&
  valid(p.peakObservedFdvUsd)&&p.peakObservedFdvUsd>=
  p.entryFdvUsd*runnerMultiple);
 const capturedRunners=observedRunners.filter(p=>p.realizedProxyPnlUsd>0);
 const runnerEvidenceAvailable=closed.filter(p=>valid(p.entryFdvUsd)&&
  valid(p.peakObservedFdvUsd)).length;
 const countStatus=x=>rows.filter(p=>p.status===x).length;
 return {
  signals:rows.length,entered:rows.filter(p=>valid(p.entryFdvUsd)).length,
  pending:countStatus('PENDING_ENTRY')+countStatus('WATCHING'),
  open:countStatus('OPEN'),closed:closed.length,cancelled:countStatus('CANCELLED'),
  unresolved:countStatus('UNRESOLVED'),
  wins:wins.length,losses:lossRows.length,breakeven:closed.length-wins.length-lossRows.length,
  winRatePct:closed.length?round(wins.length/closed.length*100):null,
  realizedProxyPnlUsd:pnl,
  meanReturnOnStakePct:returns.length?
   round(returns.reduce((n,r)=>n+r,0)/returns.length*100):null,
  closedStakeCoverage:stakeRows.length,
  sumReturnR:round(returns.reduce((n,r)=>n+r,0)),
  closedSequenceMaxDrawdownR:round(maxDrawdownR),
  observedRunners:observedRunners.length,
  capturedRunners:capturedRunners.length,
  observedRunnerCapturePct:observedRunners.length?
   round(capturedRunners.length/observedRunners.length*100):null,
  runnerEvidenceCoverage:runnerEvidenceAvailable,
  runnerDefinition:'Observed peak while OPEN at least '+runnerMultiple+
   '× paper entry FDV, with positive CLOSED proxy P&L. This does not measure executable runner profit.',
  positiveClosed:profitRows.length
 };
}
function collect(positions,rules){
 const input=positions instanceof Map?[...positions.values()]:
  Array.isArray(positions)?positions:[];
 const tagged=[],legacy=[],invalid=[];
 for(const p of input){
  const tag=stampKey(p);
  if(tag===undefined){legacy.push(p);continue;}
  const problems=validateSentimentTag(tag,signalAt(p),rules);
  if(problems.length){invalid.push({mint:p.mint,problems});continue;}
  tagged.push(p);
 }
 return {tagged,legacy,invalid};
}
function walkForward(rows,rules){
 const sorted=[...rows].sort((a,b)=>a.sentimentAtSignal.decisionAt-
  b.sentimentAtSignal.decisionAt||String(a.mint).localeCompare(String(b.mint)));
 const cut=Math.floor(sorted.length*(1-rules.holdoutFraction));
 const past=sorted.slice(0,cut),future=sorted.slice(cut);
 const grouped=x=>Object.fromEntries(SENTIMENT_REGIMES.map(regime=>[
  regime,bucket(x.filter(p=>p.sentimentAtSignal.regime===regime))
 ]));
 const pastRows=grouped(past),futureRows=grouped(future);
 const validated=Object.values(futureRows).reduce((n,b)=>n+b.closed,0);
 const eligibleGroups=SENTIMENT_REGIMES.filter(regime=>
  regime!=='UNKNOWN'&&futureRows[regime].closed>=rules.minClosedPerRegime);
 const closedLabeled=sorted.filter(p=>p.status==='CLOSED'&&
  p.sentimentAtSignal.regime!=='UNKNOWN').length;
 return {
  split:'FIRST_60_PERCENT_OF_TAGGED_SIGNALS_VS_LAST_40_PERCENT',
  discoverySignals:past.length,validationSignals:future.length,
  discovery:pastRows,validation:futureRows,
  validationClosed:validated,closedKnownRegime:closedLabeled,
  minimumHoldoutClosed:rules.minClosedHoldout,
  minimumPerRegimeClosed:rules.minClosedPerRegime,
  adequatelySampled:validated>=rules.minClosedHoldout&&eligibleGroups.length>=2,
  eligibleRegimes:eligibleGroups,
  validationStatus:validated<rules.minClosedHoldout?'INSUFFICIENT_CLOSED_TRADES':
   eligibleGroups.length<2?'INSUFFICIENT_REGIME_COVERAGE':'DESCRIPTIVE_HOLDOUT_ONLY',
  caveat:'Descriptive chronological split only; the first 60% is not training an optimized model. No parameter fitting or trading gates. A valid independent forward experiment requires unseen future sessions and verified execution.'
 };
}
export function buildSentimentStrategyReport(maps={},rules=SENTIMENT_STUDY_RULES){
 const strategies={};
 const totals={tagged:0,legacy:0,invalid:0,closed:0,knownRegime:0};
 const auditIssues=[];
 for(const spec of SENTIMENT_STRATEGIES){
  const {tagged,legacy,invalid}=collect(maps[spec.key],rules);
  totals.tagged+=tagged.length;totals.legacy+=legacy.length;
  totals.invalid+=invalid.length;
  const byRegime=Object.fromEntries(SENTIMENT_REGIMES.map(regime=>
   [regime,bucket(tagged.filter(p=>p.sentimentAtSignal.regime===regime),
    rules.observedRunnerMultiple)]));
  const overall=bucket(tagged,rules.observedRunnerMultiple);
  totals.closed+=overall.closed;
  totals.knownRegime+=tagged.filter(p=>
   p.sentimentAtSignal.regime!=='UNKNOWN').length;
  for(const issue of invalid.slice(0,25))auditIssues.push({strategy:spec.key,...issue});
  strategies[spec.key]={
   label:spec.label,tagged:tagged.length,legacyUntagged:legacy.length,
   invalid:invalid.length,overall,byRegime,
   walkForward:walkForward(tagged,rules)
  };
 }
 return {
  version:1,phase:'D_E_SENTIMENT_FORWARD_RESEARCH',researchOnly:true,
  controlsTrading:false,entryGate:false,totals,strategies,
  auditIssues:auditIssues.slice(0,40),
  methodology:{
   cohort:'New strategy positions only, tagged with last known sentiment when their FIRST signal was recorded; historical positions are not relabeled.',
   regimes:'BULLISH, BEARISH, TRANSITION, UNKNOWN; UNKNOWN is missing/unconfirmed, not bearish.',
   denominator:'Each strategy analyzed separately; mean return and maximum closed sequence drawdown normalized by original paper stake.',
   noLookahead:'Stamped sentiment source asOf must be <= exact signal timestamp; future or stale confidence is forced UNKNOWN.',
   noDoubleCounting:'A position is counted once per strategy. No adding three paper ledgers into a joint portfolio.',
   disclosure:'P&L is observed FDV proxy with unverified exits. Coverage and modeled impact are incomplete; closed-only drawdown ignores open loss.'
  }
 };
}
const csvCell=value=>{
 const raw=value==null?'':String(value);
 const guarded=/^\s*[=+@\-]/.test(raw)&&!/^\s*-?\d+(?:\.\d+)?$/.test(raw)?
  "'"+raw:raw;
 return '"'+guarded.replaceAll('"','""')+'"';
};
export function sentimentStudyCsv(report){
 const headings=['strategy','regime','signals','entered','closed','wins',
  'win_rate_pct','proxy_pnl_usd','mean_return_on_stake_pct',
  'closed_max_drawdown_r','observed_runners','captured_runners',
  'runner_capture_pct','legacy_untagged'];
 const rows=[headings.map(csvCell).join(',')];
 for(const spec of SENTIMENT_STRATEGIES){
  const data=report.strategies[spec.key];
  for(const regime of SENTIMENT_REGIMES){
   const b=data.byRegime[regime];
   rows.push([spec.key,regime,b.signals,b.entered,b.closed,b.wins,
    b.winRatePct,b.realizedProxyPnlUsd,b.meanReturnOnStakePct,
    b.closedSequenceMaxDrawdownR,b.observedRunners,b.capturedRunners,
    b.observedRunnerCapturePct,data.legacyUntagged].map(csvCell).join(','));
  }
 }
 return rows.join('\n')+'\n';
}
export function sentimentDecisionCsv(maps={}){
 const headings=['strategy','mint','status','signal_at','sentiment_asof',
  'sentiment_age_ms','regime','score','confidence','direction','reason_codes',
  'signal_fdv_usd','entry_fdv_usd','stake_usd','closed_at','proxy_pnl_usd'];
 const lines=[headings.map(csvCell).join(',')];
 for(const spec of SENTIMENT_STRATEGIES){
  for(const p of (maps[spec.key] instanceof Map?maps[spec.key].values():[])){
   if(!p.sentimentAtSignal)continue;
   const t=p.sentimentAtSignal;
   lines.push([spec.key,p.mint,p.status,signalAt(p),t.asOf,
    t.ageMs,t.regime,t.score,t.confidence,t.direction,
    (t.reasons||[]).join('|'),p.alertFdvUsd??p.signalFdvUsd,
    p.entryFdvUsd,p.stakeUsd,p.closedAt,
    p.status==='CLOSED'?p.realizedProxyPnlUsd:null].map(csvCell).join(','));
  }
 }
 return lines.join('\n')+'\n';
}
