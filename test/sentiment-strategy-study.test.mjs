import test from 'node:test';
import assert from 'node:assert/strict';
import {
 captureSentimentAtSignal,validateSentimentTag,stampSentimentOnNewPosition,
 buildSentimentStrategyReport,sentimentStudyCsv,sentimentDecisionCsv,
 SENTIMENT_REGIMES,SENTIMENT_STRATEGIES
} from '../sentiment-strategy-study.mjs';
import {auditSentimentJournal} from '../sentiment-replay-audit.mjs';

const T=1_800_000_000_000;
const status=(regime='BULLISH',at=T-1000)=>({
 asOf:at,regime,score:regime==='BULLISH'?77:regime==='BEARISH'?22:50,
 confidence:'HIGH',classificationEligible:true,direction:'IMPROVING',
 coverage:{feedStatus:'HEALTHY',journalTailIncomplete:false,knownTruncation:false},
 reasons:[],controlsTrading:false
});
const frozen=(regime,at)=>captureSentimentAtSignal(status(regime,at-1000),at);
const pos=(mint,at,regime,pnl,stake=50,extra={})=>({
 mint,alertAt:at,entryFdvUsd:8000,peakObservedFdvUsd:8500,
 openedAt:at+100,closedAt:at+250,
 status:'CLOSED',stakeUsd:stake,realizedProxyPnlUsd:pnl,
 sentimentAtSignal:frozen(regime,at),...extra
});

test('classification is stamped only with causally observed, healthy and confirmed sentiment',()=>{
 const live=captureSentimentAtSignal(status('BULLISH'),T);
 assert.equal(live.regime,'BULLISH');
 assert.equal(live.score,77);
 assert.equal(live.asOf,T-1000);
 assert.equal(live.ageMs,1000);
 assert.equal(live.controlsTrading,false);
 assert.equal(live.entryGate,false);
 assert.deepEqual(validateSentimentTag(live,T),[]);
 const future=captureSentimentAtSignal(status('BULLISH',T+1),T);
 assert.equal(future.regime,'UNKNOWN');
 assert.equal(future.score,null);
 assert.ok(future.reasons.includes('FUTURE_SENTIMENT_NOT_ALLOWED'));
 const stale=captureSentimentAtSignal(status('BEARISH',T-20000),T);
 assert.equal(stale.regime,'UNKNOWN');
 assert.ok(stale.reasons.includes('SENTIMENT_SNAPSHOT_TOO_OLD'));
 const missing=captureSentimentAtSignal(null,T);
 assert.equal(missing.regime,'UNKNOWN');
 assert.equal(missing.asOf,null);
 assert.ok(missing.reasons.includes('NO_SENTIMENT_SNAPSHOT'));
 const insufficient=captureSentimentAtSignal({
  ...status('BULLISH'),classificationEligible:false
 },T);
 assert.equal(insufficient.regime,'UNKNOWN');
 assert.ok(insufficient.reasons.includes('INSUFFICIENT_CLASSIFICATION_COVERAGE'));
 const notConfirmed=captureSentimentAtSignal(status('UNKNOWN'),T);
 assert.equal(notConfirmed.regime,'UNKNOWN');
 assert.ok(notConfirmed.reasons.includes('REGIME_NOT_CONFIRMED'));
});
test('provider-health and score guard cannot classify false evidence as bullish',()=>{
 for(const patch of [
  {coverage:{feedStatus:'STALE',journalTailIncomplete:false}},
  {coverage:{feedStatus:'HEALTHY',journalTailIncomplete:true}},
  {coverage:{feedStatus:'HEALTHY',knownTruncation:true}},
  {score:null}
 ]){
  const t=captureSentimentAtSignal({...status(),...patch},T);
  assert.equal(t.regime,'UNKNOWN');
  assert.equal(t.score,null);
 }
});
test('a new position gets an immutable as-of snapshot and historical positions are never relabeled',()=>{
 const tag=frozen('BEARISH',T);
 const signal={at:T,sentimentAtSignal:tag};
 const created={mint:'A',alertAt:T,status:'PENDING_ENTRY'};
 assert.equal(stampSentimentOnNewPosition(created,signal),true);
 assert.deepEqual(created.sentimentAtSignal,tag);
 signal.sentimentAtSignal.regime='BULLISH';
 assert.equal(created.sentimentAtSignal.regime,'BEARISH',
  'Tag must not change if market evidence changes after signal');
 assert.equal(stampSentimentOnNewPosition(created,signal),false);
 const old={mint:'OLD',alertAt:T-20000};
 assert.equal(stampSentimentOnNewPosition(old,{at:T-20000}),true);
 assert.equal(old.sentimentAtSignal.regime,'UNKNOWN');
 assert.equal(old.sentimentAtSignal.asOf,null);
 assert.deepEqual(validateSentimentTag(old.sentimentAtSignal,T-20000),[]);
});
test('tampered future stamps, mismatched times and executable gates are rejected',()=>{
 const tag=frozen('BULLISH',T);
 assert.ok(validateSentimentTag({...tag,asOf:T+1},T)
  .includes('FUTURE_OR_INVALID_AS_OF'));
 assert.ok(validateSentimentTag(tag,T+1)
  .includes('DECISION_AT_MISMATCH'));
 assert.ok(validateSentimentTag({...tag,controlsTrading:true},T)
  .includes('MUST_BE_RESEARCH_ONLY'));
 assert.ok(validateSentimentTag({...tag,regime:'BULLISH',score:null},T)
  .includes('CLASSIFIED_WITHOUT_SCORE'));
});
test('separate strategy cohorts calculate normalized return and closed-only drawdown',()=>{
 const first=new Map([
  ['A',pos('A',T,'BULLISH',25,50,{peakObservedFdvUsd:17000})],
  ['B',pos('B',T+1000,'BULLISH',-10)],
  ['C',pos('C',T+2000,'BEARISH',-50)],
  ['D',pos('D',T+3000,'UNKNOWN',0,50,{status:'OPEN',closedAt:null})],
  ['LEGACY',{mint:'LEGACY',alertAt:T-10000,status:'CLOSED',
   realizedProxyPnlUsd:900,stakeUsd:50}]
 ]);
 const selective=new Map([['E',pos('E',T+4000,'BULLISH',20,100)]]);
 const report=buildSentimentStrategyReport({
  firstAlert:first,selectiveFirstAlert:selective,
  selectiveV21:new Map()
 });
 const bull=report.strategies.firstAlert.byRegime.BULLISH;
 assert.equal(bull.signals,2);
 assert.equal(bull.closed,2);
 assert.equal(bull.wins,1);
 assert.equal(bull.winRatePct,50);
 assert.equal(bull.realizedProxyPnlUsd,15);
 assert.equal(bull.meanReturnOnStakePct,15);
 assert.equal(bull.closedSequenceMaxDrawdownR,.2);
 assert.equal(bull.observedRunners,1);
 assert.equal(bull.capturedRunners,1);
 assert.equal(bull.observedRunnerCapturePct,100);
 assert.equal(report.strategies.firstAlert.legacyUntagged,1);
 assert.equal(report.totals.tagged,5);
 assert.equal(report.strategies.selectiveFirstAlert.byRegime.BULLISH.meanReturnOnStakePct,20);
 assert.equal(report.strategies.selectiveV21.tagged,0);
 assert.equal(report.researchOnly,true);
 assert.equal(report.controlsTrading,false);
});
test('invalid or future tags never enter valid regime cohorts',()=>{
 const invalid=pos('M',T,'BULLISH',100);
 invalid.sentimentAtSignal.asOf=T+999;
 const report=buildSentimentStrategyReport({
  firstAlert:new Map([['M',invalid]])
 });
 assert.equal(report.strategies.firstAlert.invalid,1);
 assert.equal(report.strategies.firstAlert.tagged,0);
 assert.equal(report.strategies.firstAlert.overall.realizedProxyPnlUsd,0);
 assert.equal(report.auditIssues[0].problems[0],'FUTURE_OR_INVALID_AS_OF');
});
test('predefined chronological first 60% and last 40% split requires adequately sampled regimes',()=>{
 const rows=Array.from({length:100},(_,i)=>{
  const at=T+i*1000,regime=i%2?'BEARISH':'BULLISH';
  return [String(i),pos(String(i),at,regime,i%2?5:-5)];
 });
 const r=buildSentimentStrategyReport({selectiveV21:new Map(rows)});
 const f=r.strategies.selectiveV21.walkForward;
 assert.equal(f.discoverySignals,60);
 assert.equal(f.validationSignals,40);
 assert.equal(f.validationClosed,40);
 assert.equal(f.validationStatus,'DESCRIPTIVE_HOLDOUT_ONLY');
 assert.deepEqual(f.eligibleRegimes,['BULLISH','BEARISH']);
 assert.equal(f.adequatelySampled,true);
 const few=buildSentimentStrategyReport({
  selectiveV21:new Map(rows.slice(0,5))
 }).strategies.selectiveV21.walkForward;
 assert.equal(few.validationStatus,'INSUFFICIENT_CLOSED_TRADES');
});
test('CSV exports remain bounded read-only, include only tagged positions and protect spreadsheet formulas',()=>{
 const p=pos('=SUM(A1:A5)',T,'TRANSITION',12);
 const maps={firstAlert:new Map([[p.mint,p]])};
 const r=buildSentimentStrategyReport(maps);
 const matrix=sentimentStudyCsv(r);
 const decisions=sentimentDecisionCsv(maps);
 assert.ok(matrix.includes('max_drawdown'));
 assert.ok(matrix.includes('BULLISH'));
 assert.ok(decisions.includes('sentiment_asof'));
 assert.ok(decisions.includes("'=SUM"));
 assert.ok(decisions.includes('TRANSITION'));
 assert.equal((decisions.match(/\n/g)||[]).length,2);
 assert.deepEqual(SENTIMENT_REGIMES,['BULLISH','BEARISH','TRANSITION','UNKNOWN']);
 assert.equal(SENTIMENT_STRATEGIES.length,3);
});
test('journal replay validates recorded as-of tags without replacing or recalculating them',async()=>{
 const tag=frozen('BULLISH',T);
 const events=[
  {runId:'R',seq:1,type:'trade',at:T-1500,mint:'A'},
  {runId:'R',seq:2,type:'entry_signal',at:T,mint:'A',
   signal:{at:T,sentimentAtSignal:tag}},
  {runId:'R',seq:3,type:'market_sentiment_transition',at:T+300,
   from:'TRANSITION',to:'BULLISH',entryGate:false}
 ];
 const result=await auditSentimentJournal(events);
 assert.equal(result.events,3);
 assert.equal(result.taggedSignals,1);
 assert.equal(result.verifiedCausalTags,1);
 assert.equal(result.knownRegimeTags,1);
 assert.equal(result.regimes.BULLISH,1);
 assert.equal(result.invalidTags,0);
 assert.equal(result.sequenceGaps,0);
 assert.equal(result.ok,true);
});
test('journal replay exposes omitted, postdated and missing-sequence incidents',async()=>{
 const bad=frozen('BULLISH',T);
 bad.asOf=T+100;
 const result=await auditSentimentJournal([
  {runId:'R',seq:1,type:'entry_signal',at:T,mint:'A',signal:{at:T}},
  {runId:'R',seq:3,type:'entry_signal',at:T+20,mint:'B',
   signal:{at:T+20,sentimentAtSignal:bad}},
  {runId:'R',seq:4,type:'market_sentiment_transition',at:T+30,
   entryGate:true}
 ]);
 assert.equal(result.legacyMissingTags,1);
 assert.equal(result.invalidTags,1);
 assert.equal(result.sequenceGaps,1);
 assert.equal(result.verifiedCausalTags,0);
 assert.ok(result.issueCodes.DECISION_AT_MISMATCH>=1);
 assert.ok(result.issueCodes.POST_SIGNAL_SOURCE_TIME>=1);
 assert.ok(result.issueCodes.MISSING_JOURNAL_SEQUENCES>=1);
 assert.ok(result.issueCodes.MARKET_SENTIMENT_TRANSITION_WOULD_GATE_TRADING>=1);
 assert.equal(result.ok,false);
});
