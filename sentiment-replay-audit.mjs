// Phase E deterministic journal-order audit of persisted signal-time labels.
// Replays received journal records; does NOT claim to reproduce timer-driven
// live Phase B hysteresis exactly or any executable order performance.
import {validateSentimentTag,SENTIMENT_REGIMES} from './sentiment-strategy-study.mjs';
const valid=x=>typeof x==='number'&&Number.isFinite(x);
const limit=50;
export async function auditSentimentJournal(entries){
 const runs=new Map(),reasons=new Map(),regimes=Object.fromEntries(
  SENTIMENT_REGIMES.map(x=>[x,0]));
 const report={
  version:1,mode:'FORWARD_JOURNAL_RECEIPT_ORDER_AUDIT',
  events:0,runs:0,entrySignals:0,taggedSignals:0,legacyMissingTags:0,
  verifiedCausalTags:0,unknownTags:0,knownRegimeTags:0,
  tradeObservations:0,sentimentTransitions:0,sequenceGaps:0,
  duplicateOrReverseSequence:0,chronologyIssues:0,
  invalidTags:0,issueCodes:{},regimes,issues:[],
  replayLimitations:[
   'Receive-order validation of persisted signal snapshots, not an exact reconstruction of the live 2.5-second sentiment timer or hysteresis.',
   'Historical records before Phase D tagging remain unlabelled.',
   'No future trades are used to assign earlier classifications.',
   'Provider feed coverage and simulated FDV exits are incomplete and not executable.'
  ]
 };
 const issue=(code,event)=>{
  report.issueCodes[code]=(report.issueCodes[code]??0)+1;
  if(report.issues.length<limit)report.issues.push({
   code,at:event?.at??null,mint:event?.mint??null,
   runId:event?.runId??null,seq:event?.seq??null
  });
 };
 for await(const e of entries){
  if(!e||!valid(e.at)||typeof e.type!=='string')continue;
  report.events++;
  if(typeof e.runId==='string'&&Number.isSafeInteger(e.seq)){
   const prev=runs.get(e.runId);
   if(prev!==undefined){
    if(e.seq<=prev){
     report.duplicateOrReverseSequence++;
     issue('DUPLICATE_OR_REVERSED_SEQUENCE',e);
    }else if(e.seq>prev+1){
     report.sequenceGaps++;
     issue('MISSING_JOURNAL_SEQUENCES',e);
    }
   }
   runs.set(e.runId,e.seq);
  }
  if(e.type==='trade')report.tradeObservations++;
  if(e.type==='market_sentiment_transition'){
   report.sentimentTransitions++;
   if(e.entryGate!==false)issue('MARKET_SENTIMENT_TRANSITION_WOULD_GATE_TRADING',e);
  }
  if(e.type!=='entry_signal')continue;
  report.entrySignals++;
  const t=e.signal?.sentimentAtSignal;
  if(!t){report.legacyMissingTags++;continue;}
  report.taggedSignals++;
  const errors=validateSentimentTag(t,e.signal?.at??e.at);
  if(t.decisionAt!==e.at||t.decisionAt!==e.signal?.at)
   errors.push('JOURNAL_SIGNAL_TIME_MISMATCH');
  if(valid(t.asOf)&&t.asOf>e.at)errors.push('POST_SIGNAL_SOURCE_TIME');
  if(errors.length){
   report.invalidTags++;
   for(const code of new Set(errors))issue(code,e);
   continue;
  }
  report.verifiedCausalTags++;
  const regime=t.regime;
  if(!SENTIMENT_REGIMES.includes(regime)){
   issue('INVALID_LABEL',e);continue;
  }
  report.regimes[regime]++;
  if(regime==='UNKNOWN')report.unknownTags++;
  else report.knownRegimeTags++;
 }
 report.runs=runs.size;
 report.ok=report.invalidTags===0&&report.sequenceGaps===0&&
  report.duplicateOrReverseSequence===0&&
  !(report.issueCodes.MARKET_SENTIMENT_TRANSITION_WOULD_GATE_TRADING);
 report.methods='Tags were stored at the original entry_signal, checked in journal receive order. Baseline and selective ledgers can be independently checked for the same frozen tag after restart.';
 return report;
}
