// Offline replay from the actual append-only observation stream (no inferred trades).
import {createReadStream} from 'node:fs';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {isValidMint} from './journal.mjs';
import {auditReplayStrategies} from './replay-audit.mjs';
import {summarizeExecution} from './execution.mjs';

const number=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const val=(cap,usd)=>number(cap)!==null&&number(usd)!==null&&usd>0?cap*usd:null;
const HORIZONS=[60000,300000,600000];
const TARGETS={'1m':HORIZONS[0],'5m':HORIZONS[1],'10m':HORIZONS[2]};
const cleanEvent=e=>e&&e.schema===1&&typeof e.type==='string'&&typeof e.mint==='string'&&
 typeof e.at==='number'&&Number.isFinite(e.at);
export async function* streamJournal({directory='.data/journal',mint=null,fromAt=null,toAt=null}={}){
 if(mint!==null&&!isValidMint(mint))throw Error('Use a valid Solana mint');
 const names=(await readdir(directory).catch(e=>{
  if(e.code==='ENOENT')return [];
  throw e;
 })).filter(x=>/^\d{4}-\d{2}-\d{2}\.ndjson$/.test(x)).sort();
 const seen=new Set();
 for(const name of names){
  const read=createInterface({input:createReadStream(join(directory,name),{encoding:'utf8'}),crlfDelay:Infinity});
  try{
   for await(const line of read){
    if(!line)continue;
    let record;try{record=JSON.parse(line)}catch{continue}
    if(!cleanEvent(record)||(mint&&record.mint!==mint))continue;
    if(fromAt!==null&&record.at<fromAt||toAt!==null&&record.at>toAt)continue;
    const key=record.runId&&Number.isSafeInteger(record.seq)?record.runId+':'+record.seq:null;
    if(key&&seen.has(key))continue;
    if(key)seen.add(key);
    yield record;
   }
  }finally{read.close()}
 }
}
export function replayRecords(events,{mint=null,asOf=Date.now(),candleMs=5000,maxCandles=20000}={}){
 const ordered=[...events].filter(cleanEvent).filter(e=>!mint||e.mint===mint)
  .sort((a,b)=>a.at-b.at||(a.seq??0)-(b.seq??0));
 const seen=new Set();
 const unique=ordered.filter(e=>{
  const key=e.runId&&Number.isSafeInteger(e.seq)?e.runId+':'+e.seq:null;
  if(key&&seen.has(key))return false;
  if(key)seen.add(key);return true;
 });
 const first=unique.find(e=>e.type==='launch')||null;
 const pinned=unique.find(e=>e.type==='entry_signal')||null;
 const dismiss=unique.find(e=>e.type==='entry_dismiss')||null;
 const tradeEvents=unique.filter(e=>e.type==='trade');
 const gaps=unique.filter(e=>e.type==='coverage_gap'||e.type==='stream_disconnected');
 const confirmations=unique.filter(e=>e.type==='subscription_confirmed');
 const requests=unique.filter(e=>e.type==='subscription_requested');
 const timeouts=unique.filter(e=>e.type==='subscription_timeout');
 const changes=unique.filter(e=>e.type==='stage_transition');
 const checkpoints=unique.filter(e=>e.type==='outcome_checkpoint');
 const paperEvents=unique.filter(e=>e.type==='paper_trade'&&e.paperOnly===true);
 const firstAlertEvents=unique.filter(e=>e.type==='first_alert_trade'&&e.strategy==='FIRST_ALERT_ANY_SELL');
 const firstAlertSignal=firstAlertEvents.find(e=>e.action==='ALERT')||null;
 const firstAlertOpen=firstAlertEvents.find(e=>e.action==='OPEN')||null;
 const firstAlertExits=firstAlertEvents.filter(e=>e.action==='EXIT'&&e.exit);
 const firstAlertLast=firstAlertEvents.at(-1)||null;
 const selectiveEvents=unique.filter(e=>e.type==='selective_first_alert_trade'&&e.strategy==='SELECTIVE_FIRST_ALERT_V2');
 const selectiveAlert=selectiveEvents.find(e=>e.action==='ALERT'||e.action==='FILTERED')||null;
 const selectiveOpen=selectiveEvents.find(e=>e.action==='OPEN')||null;
 const selectiveExits=selectiveEvents.filter(e=>e.action==='EXIT'&&e.exit);
 const selectiveLast=selectiveEvents.at(-1)||null;
 const v21Events=unique.filter(e=>e.type==='selective_v21_trade'&&e.strategy==='SELECTIVE_FIRST_ALERT_V21');
 const v21Alert=v21Events.find(e=>e.action==='ALERT')||null;
 const v21Entry=v21Events.find(e=>e.action==='OPEN')||null;
 const v21Exits=v21Events.filter(e=>e.action==='EXIT'&&e.exit);
 const v21Last=v21Events.at(-1)||null;
 const earlyCapEvents=unique.filter(e=>e.type==='early_cap_trade'&&e.strategy==='EARLY_CAP_SNIPER');
 const earlyCapSignal=earlyCapEvents.find(e=>e.action==='ALERT')||null;
 const earlyCapOpen=earlyCapEvents.find(e=>e.action==='OPEN')||null;
 const earlyCapExits=earlyCapEvents.filter(e=>e.action==='EXIT'&&e.exit);
 const earlyCapLast=earlyCapEvents.at(-1)||null;
 const firstRunnerEvents=unique.filter(e=>e.type==='first_runner_trade'&&e.strategy==='FIRST_RUNNER_SIGNAL');
 const firstRunnerSignal=firstRunnerEvents.find(e=>e.action==='ALERT')||null;
 const firstRunnerOpen=firstRunnerEvents.find(e=>e.action==='OPEN')||null;
 const firstRunnerExits=firstRunnerEvents.filter(e=>e.action==='EXIT'&&e.exit);
 const firstRunnerLast=firstRunnerEvents.at(-1)||null;
 const runnerHoldEvents=unique.filter(e=>e.type==='runner_hold_trade'&&e.strategy==='RUNNER_HOLD');
 const runnerHoldOpen=runnerHoldEvents.find(e=>e.action==='OPEN')||null;
 const runnerHoldExits=runnerHoldEvents.filter(e=>e.action==='EXIT'&&e.exit);
 const runnerHoldLast=runnerHoldEvents.at(-1)||null;
 const shadowEvents=unique.filter(e=>e.type==='shadow_trade'&&e.shadowOnly===true);
 const shadowOpen=shadowEvents.find(e=>e.action==='OPEN')||null;
 const shadowExits=shadowEvents.filter(e=>e.action==='EXIT'&&e.exit);
 const shadowLast=shadowEvents.at(-1)||null;
 const paperDiagnostics=unique.filter(e=>e.type==='paper_entry_diagnostic');
 const paperSignal=paperEvents.find(e=>e.action==='SIGNAL')||null;
 const paperOpen=paperEvents.find(e=>e.action==='OPEN')||null;
 const paperExits=paperEvents.filter(e=>e.action==='EXIT'&&e.exit);
 const paperLast=paperEvents.at(-1)||null;
 const researchSignals=unique.filter(e=>e.type==='research_signal');
 const firstSignalOf=state=>researchSignals.find(e=>e.signal===state)||null;
 const signalSummaries={};
 for(const name of ['POTENTIAL_RUNNER','ENTRY_OPPORTUNITY','EXIT_ZONE_WATCH',
  'MOMENTUM_WEAKENING','EXIT_WARNING','DATA_GAP','DATA_STALE']){
  const matches=researchSignals.filter(e=>e.signal===name);
  signalSummaries[name]={events:matches.length,firstAt:matches[0]?.at??null,
   lastAt:matches.at(-1)?.at??null};
 }
 const metadata=unique.filter(e=>e.type==='metadata_resolved');
 const walletSet=new Set(),walletSells=new Set(),signatures=new Set();
 let buy=0,sell=0,buySol=0,sellSol=0,known=0,missing=0,capMissing=0,slotMissing=0;
 let capFirst=null,capLast=null,high=null,low=null,peakAt=null,lowAt=null;
 const candleMap=new Map();
 for(const t of tradeEvents){
  if(t.side!=='buy'&&t.side!=='sell')continue;
  if(t.side==='buy'){buy++;if(t.wallet)walletSet.add(t.wallet)}
  else{sell++;if(t.wallet)walletSells.add(t.wallet)}
  if(number(t.sol)!==null){known++;if(t.side==='buy')buySol+=t.sol;else sellSol+=t.sol}else missing++;
  if(number(t.slot)===null)slotMissing++;
  if(t.signature)signatures.add(t.signature);
  const fdv=val(t.capSol,t.solUsd);
  if(fdv===null)capMissing++;
  else{
   if(capFirst===null)capFirst=fdv;capLast=fdv;
   if(high===null||fdv>high){high=fdv;peakAt=t.at}
   if(low===null||fdv<low){low=fdv;lowAt=t.at}
  }
  const start=Math.floor(t.at/candleMs)*candleMs;
  let bar=candleMap.get(start);
  if(!bar){
   bar={at:start,openUsd:null,highUsd:null,lowUsd:null,closeUsd:null,
    buys:0,sells:0,buySol:0,sellSol:0,unknownVolume:0};
   candleMap.set(start,bar);
  }
  if(t.side==='buy')bar.buys++;else bar.sells++;
  if(number(t.sol)!==null){if(t.side==='buy')bar.buySol+=t.sol;else bar.sellSol+=t.sol}
  else bar.unknownVolume++;
  if(fdv!==null){
   if(bar.openUsd===null)bar.openUsd=fdv;
   bar.closeUsd=fdv;
   bar.highUsd=bar.highUsd===null?fdv:Math.max(bar.highUsd,fdv);
   bar.lowUsd=bar.lowUsd===null?fdv:Math.min(bar.lowUsd,fdv);
  }
 }
 const signal=pinned?.signal||null,entryAt=pinned?.at??null,entryFdv=number(signal?.capUsd);
 const outcomes={};
 for(const [name,ms] of Object.entries(TARGETS)){
  if(entryAt===null){
   outcomes[name]={status:'NO_RECORDED_ENTRY',peakObservedUsd:null,observedTrades:0};continue;
  }
  const until=entryAt+ms;
  const sample=tradeEvents.filter(t=>t.at>entryAt&&t.at<=until&&val(t.capSol,t.solUsd)!==null);
  const values=sample.map(t=>val(t.capSol,t.solUsd));
  const status=asOf<until?'WINDOW_NOT_ELAPSED':
   !values.length?'NO_OBSERVED_VALUATION':'OBSERVED_PARTIAL';
  const peak=values.length?values.reduce((a,b)=>Math.max(a,b),-Infinity):null;
  const trough=values.length?values.reduce((a,b)=>Math.min(a,b),Infinity):null;
  outcomes[name]={status,windowEndAt:until,observedTrades:sample.length,
   peakObservedUsd:peak,lowObservedUsd:trough,
   lastObservedUsd:values.length?values.at(-1):null,
   peakVsFirstSignalPct:entryFdv&&peak!==null?100*(peak/entryFdv-1):null,
   gapsObserved:gaps.filter(e=>e.at>entryAt&&e.at<=until).length,
   checkpoint:checkpoints.find(e=>e.horizonMs===ms)?
    (()=>{const e=checkpoints.find(x=>x.horizonMs===ms);return {
     recordedAt:e.at,targetAt:e.targetAt,lateByMs:e.lateByMs,
     observedNearCheckpoint:!!e.observedNearCheckpoint,
     capSol:e.capSol??null,solUsd:e.solUsd??null,
     source:'Recorded checkpoint, not independently verified on-chain'
    }})():null,
   caveat:'Only valuations received while subscribed; not a complete historical market high or executable return'};
 }
 const candles=[...candleMap.values()].sort((a,b)=>a.at-b.at);
 const chosen=candles.length>maxCandles?candles.slice(-maxCandles):candles;
 // Only contemporaneous evidence. Old historical records remain unassessed.
 const recordedExecution=(opened,exits,last)=>{
  if(!opened)return null;
  return summarizeExecution({
   status:last?.status??'OPEN',stakeUsd:opened.stakeUsd??null,
   entryExecution:opened.entryExecution??null,exits:exits.map(e=>e.exit)
  });
 };
 return {
  version:1,mint:mint||first?.mint||pinned?.mint||tradeEvents[0]?.mint||null,
  launch:first?{at:first.at,name:first.name,symbol:first.symbol,creator:first.creator,
   signature:first.signature,slot:first.slot,initialCapSol:first.capSol}:null,
  firstSignal:signal?{...signal,at:entryAt}:null,
  dismissed:!!dismiss,
  coverage:{subscriptionRequests:requests.length,confirmations:confirmations.length,
   recordedGaps:gaps.length,subscriptionTimeouts:timeouts.length,
   firstConfirmationAt:confirmations[0]?.at??null,
   firstTradeAt:tradeEvents[0]?.at??null,
   firstFiveSecondsMissed:first&&confirmations.length?confirmations[0].at-first.at>5000:null,
   providerSlotAvailableOnTrades:tradeEvents.length-slotMissing,
   slotMissingOnTrades:slotMissing,
   caveat:'No backfill; received timestamps are local. A recorded gap is not the only way events may be missing'},
  observations:{events:unique.length,trades:tradeEvents.length,buys:buy,sells:sell,
   distinctBuyingWallets:walletSet.size,distinctSellingWallets:walletSells.size,
   signatures:signatures.size,knownSolTrades:known,unknownSolTrades:missing,
   buySol:known?buySol:null,sellSol:known?sellSol:null,unknownFdvTrades:capMissing},
  valuation:{firstObservedUsd:capFirst,lastObservedUsd:capLast,
   peakObservedUsd:high,peakAt,lowObservedUsd:low,lowAt,
   observedChangePct:capFirst&&capLast!==null?100*(capLast/capFirst-1):null},
  outcomes,changes:changes.map(e=>({at:e.at,from:e.from,to:e.to,reason:e.reason})),
  latestMetadata:metadata.at(-1)?.metadata||null,
  paperSimulation:{
   available:paperEvents.length>0,paperOnly:true,
   status:paperLast?.status??'NO_RECORDED_PAPER_ACTION',
   route:paperSignal?.route??paperOpen?.route??'UNKNOWN',
   signalAt:paperSignal?.at??null,
   signalObservedFdvUsd:paperSignal?.signalFdvUsd??null,
   openedAt:paperOpen?.at??null,entryObservedFdvUsd:paperOpen?.entryFdvUsd??null,
   closedAt:paperExits.findLast(e=>e.status==='CLOSED')?.at??null,
   exits:paperExits.map(e=>({...e.exit})),
   execution:recordedExecution(paperOpen,paperExits,paperLast),
   realizedProxyPnlUsd:paperLast?.realizedProxyPnlUsd??null,
   events:paperEvents.map(e=>({at:e.at,action:e.action,status:e.status,
    entryFdvUsd:e.entryFdvUsd??null,lastObservedFdvUsd:e.lastObservedFdvUsd??null,
    realizedProxyPnlUsd:e.realizedProxyPnlUsd??null,
    reason:e.reason??e.exit?.reason??null,
    remainingFraction:e.remainingFraction??null})),
   caveat:'Only PAPER simulated proxy transactions. FDV is not an executable token price; no actual trades or verified fills occurred.'
  },
  shadowSimulation:{
   available:shadowEvents.length>0,shadowOnly:true,strategy:'FAST_MOMENTUM_FAILURE',
   status:shadowLast?.status??'NO_RECORDED_SHADOW_ACTION',
   openedAt:shadowOpen?.at??null,entryObservedFdvUsd:shadowOpen?.entryFdvUsd??null,
   closedAt:shadowExits.findLast(e=>e.status==='CLOSED')?.at??null,
   exits:shadowExits.map(e=>({...e.exit})),
   execution:recordedExecution(shadowOpen,shadowExits,shadowLast),
   realizedProxyPnlUsd:shadowLast?.realizedProxyPnlUsd??null,
   pairedPnlDifferenceUsd:
    shadowLast?.status==='CLOSED'&&paperLast?.status==='CLOSED'&&
    Number.isFinite(shadowLast?.realizedProxyPnlUsd)&&
    Number.isFinite(paperLast?.realizedProxyPnlUsd)?
    shadowLast.realizedProxyPnlUsd-paperLast.realizedProxyPnlUsd:null,
   events:shadowEvents.map(e=>({at:e.at,action:e.action,status:e.status,
    reason:e.reason??e.exit?.reason??null,
    samples:e.samples??null,realizedProxyPnlUsd:e.realizedProxyPnlUsd??null})),
   caveat:'Counterfactual only; identical observed entry, independent exit. No executable price, missing-tick backfill or automatic re-entry.'
  },
  firstAlertSimulation:{
   available:firstAlertEvents.length>0,shadowOnly:true,paperOnly:true,
   strategy:'FIRST_ALERT_ANY_SELL',
   status:firstAlertLast?.status??'NO_RECORDED_FIRST_ALERT',
   signalAt:firstAlertSignal?.at??null,
   signalObservedFdvUsd:firstAlertSignal?.alertFdvUsd??null,
   openedAt:firstAlertOpen?.at??null,
   entryObservedFdvUsd:firstAlertOpen?.entryFdvUsd??null,
   closedAt:firstAlertExits.findLast(e=>e.status==='CLOSED')?.at??null,
   exits:firstAlertExits.map(e=>({...e.exit})),
   execution:recordedExecution(firstAlertOpen,firstAlertExits,firstAlertLast),
   realizedProxyPnlUsd:firstAlertLast?.realizedProxyPnlUsd??null,
   pairedWithPaper:firstAlertLast?.status==='CLOSED'&&paperLast?.status==='CLOSED',
   pairedPnlDifferenceUsd:
    firstAlertLast?.status==='CLOSED'&&paperLast?.status==='CLOSED'&&
    Number.isFinite(firstAlertLast?.realizedProxyPnlUsd)&&
    Number.isFinite(paperLast?.realizedProxyPnlUsd)?
    firstAlertLast.realizedProxyPnlUsd-paperLast.realizedProxyPnlUsd:null,
   events:firstAlertEvents.map(e=>({at:e.at,action:e.action,status:e.status,
    reason:e.reason??e.exit?.reason??null,
    entryFdvUsd:e.entryFdvUsd??null,alertFdvUsd:e.alertFdvUsd??null,
    realizedProxyPnlUsd:e.realizedProxyPnlUsd??null})),
   caveat:'Independent first-alert counterfactual. Entry uses next observed trade after first watchlist alert; first sell or FDV below entry queues an exit for the next observed trade. All values are research-only, not executable quotes.'
  },
  selectiveFirstAlertSimulation:{
   available:selectiveEvents.length>0,paperOnly:true,shadowOnly:true,
   strategy:'SELECTIVE_FIRST_ALERT_V2',
   status:selectiveLast?.status??'NO_RECORDED_SELECTIVE_ALERT',
   signalAt:selectiveAlert?.at??null,
   signalObservedFdvUsd:selectiveAlert?.alertFdvUsd??null,
   openedAt:selectiveOpen?.at??null,
   entryObservedFdvUsd:selectiveOpen?.entryFdvUsd??null,
   entryObservedSequence:selectiveOpen?.observedSequence??null,
   signalEvidence:selectiveAlert?.signalEvidence??null,
   rejectedReasons:selectiveLast?.filterReasons??selectiveAlert?.filterReasons??[],
   exits:selectiveExits.map(e=>({...e.exit})),
   execution:recordedExecution(selectiveOpen,selectiveExits,selectiveLast),
   realizedProxyPnlUsd:selectiveLast?.realizedProxyPnlUsd??null,
   events:selectiveEvents.map(e=>({at:e.at,action:e.action,status:e.status,
    reason:e.reason??e.exit?.reason??null,observedSequence:e.observedSequence??null,
    filterReasons:e.filterReasons??[],signalEvidence:e.signalEvidence??null,
    entryEvidence:e.entryEvidence??null,
    entryFdvUsd:e.entryFdvUsd??null,realizedProxyPnlUsd:e.realizedProxyPnlUsd??null})),
   caveat:'Only captured observations and explicit filters; no backfill or demonstrated executable fills.'
  },
  selectiveV21Simulation:{
   available:v21Events.length>0,paperOnly:true,shadowOnly:true,
   strategy:'SELECTIVE_FIRST_ALERT_V21',
   status:v21Last?.status??'NO_RECORDED_V21',
   alertAt:v21Alert?.at??null,alertFdvUsd:v21Alert?.alertFdvUsd??null,
   openedAt:v21Entry?.at??null,entryObservedFdvUsd:v21Entry?.entryFdvUsd??null,
   entryMode:v21Entry?.entryMode??null,qualityAtSignal:v21Alert?.quality??null,
   entryQuality:v21Entry?.entryQuality??null,
   exits:v21Exits.map(e=>({...e.exit})),
   execution:recordedExecution(v21Entry,v21Exits,v21Last),
   realizedProxyPnlUsd:v21Last?.realizedProxyPnlUsd??null,
   events:v21Events.map(e=>({
    at:e.at,action:e.action,status:e.status,reason:e.reason??e.exit?.reason??null,
    observedSequence:e.observedSequence??null,
    entryMode:e.entryMode??null,quality:e.entryQuality??e.quality??null,
    exit:e.exit??null,remainingFraction:e.remainingFraction??null
   })),
   note:'Research ledger contains both observed trade/cash events and rejected candidates. A trigger never proves a realized sale.'
  },
  earlyCapSimulation:{
   available:earlyCapEvents.length>0,paperOnly:true,shadowOnly:true,
   strategy:'EARLY_CAP_SNIPER',
   status:earlyCapLast?.status??'NO_RECORDED_EARLY_CAP',
   signalAt:earlyCapSignal?.at??null,
   signalObservedFdvUsd:earlyCapSignal?.signalFdvUsd??null,
   openedAt:earlyCapOpen?.at??null,
   entryObservedFdvUsd:earlyCapOpen?.entryFdvUsd??null,
   entryObservedSequence:earlyCapOpen?.observedSequence??null,
   exits:earlyCapExits.map(e=>({...e.exit})),
   execution:recordedExecution(earlyCapOpen,earlyCapExits,earlyCapLast),
   realizedProxyPnlUsd:earlyCapLast?.realizedProxyPnlUsd??null,
   events:earlyCapEvents.map(e=>({at:e.at,action:e.action,status:e.status,
    reason:e.reason??e.exit?.reason??null,entryFdvUsd:e.entryFdvUsd??null,
    signalAt:e.signalAt??null,realizedProxyPnlUsd:e.realizedProxyPnlUsd??null})),
   caveat:'Three-to-four thousand USD indicative FDV entry, confirmation requires actual observed buying flow and a later distinct entry trade. $8K/15% are exit TRIGGERS only, not executable fills.'
  },
  firstRunnerSimulation:{
   available:firstRunnerEvents.length>0,paperOnly:true,shadowOnly:true,
   strategy:'FIRST_RUNNER_SIGNAL',
   status:firstRunnerLast?.status??'NO_RECORDED_FIRST_RUNNER',
   signalAt:firstRunnerSignal?.at??null,
   signalObservedFdvUsd:firstRunnerSignal?.runnerSignalFdvUsd??null,
   openedAt:firstRunnerOpen?.at??null,
   entryObservedFdvUsd:firstRunnerOpen?.entryFdvUsd??null,
   entryObservedSequence:firstRunnerOpen?.observedSequence??null,
   closedAt:firstRunnerExits.findLast(e=>e.status==='CLOSED')?.at??null,
   exits:firstRunnerExits.map(e=>({...e.exit})),
   execution:recordedExecution(firstRunnerOpen,firstRunnerExits,firstRunnerLast),
   realizedProxyPnlUsd:firstRunnerLast?.realizedProxyPnlUsd??null,
   pairedWithFirstAlert:firstRunnerLast?.status==='CLOSED'&&firstAlertLast?.status==='CLOSED',
   pairedPnlDifferenceUsd:firstRunnerLast?.status==='CLOSED'&&firstAlertLast?.status==='CLOSED'&&
    Number.isFinite(firstRunnerLast?.realizedProxyPnlUsd)&&
    Number.isFinite(firstAlertLast?.realizedProxyPnlUsd)?
    firstRunnerLast.realizedProxyPnlUsd-firstAlertLast.realizedProxyPnlUsd:null,
   events:firstRunnerEvents.map(e=>({at:e.at,action:e.action,status:e.status,
    reason:e.reason??e.exit?.reason??null,
    entryFdvUsd:e.entryFdvUsd??null,runnerSignalAt:e.runnerSignalAt??null,
    realizedProxyPnlUsd:e.realizedProxyPnlUsd??null})),
   caveat:'First confirmed POTENTIAL_RUNNER transition only, followed by a distinct observed trade for simulated entry. Uses First Alert first-sell / below-entry exits to isolate entry timing. No backfilled or executable prices.'
  },
  runnerHoldSimulation:{
   available:runnerHoldEvents.length>0,paperOnly:true,shadowOnly:true,
   strategy:'RUNNER_HOLD',status:runnerHoldLast?.status??'NO_RECORDED_RUNNER_HOLD',
   openedAt:runnerHoldOpen?.at??null,
   entryObservedFdvUsd:runnerHoldOpen?.entryFdvUsd??null,
   closedAt:runnerHoldExits.findLast(e=>e.status==='CLOSED')?.at??null,
   exits:runnerHoldExits.map(e=>({...e.exit})),
   execution:recordedExecution(runnerHoldOpen,runnerHoldExits,runnerHoldLast),
   realizedProxyPnlUsd:runnerHoldLast?.realizedProxyPnlUsd??null,
   pairedWithFirstAlert:runnerHoldLast?.status==='CLOSED'&&
    firstAlertLast?.status==='CLOSED'&&
    runnerHoldOpen?.entrySequence===firstAlertOpen?.observedSequence&&
    runnerHoldOpen?.entryFdvUsd===firstAlertOpen?.entryFdvUsd,
   pairedPnlDifferenceUsd:
    runnerHoldLast?.status==='CLOSED'&&firstAlertLast?.status==='CLOSED'&&
    Number.isFinite(runnerHoldLast?.realizedProxyPnlUsd)&&
    Number.isFinite(firstAlertLast?.realizedProxyPnlUsd)&&
    runnerHoldOpen?.entrySequence===firstAlertOpen?.observedSequence?
    runnerHoldLast.realizedProxyPnlUsd-firstAlertLast.realizedProxyPnlUsd:null,
   events:runnerHoldEvents.map(e=>({at:e.at,action:e.action,status:e.status,
    reason:e.reason??e.exit?.reason??null,
    entryFdvUsd:e.entryFdvUsd??null,
    realizedProxyPnlUsd:e.realizedProxyPnlUsd??null,
    observedSequence:e.observedSequence??null})),
   caveat:'Shares exact first-alert entry observation; independent hold/exit. Requires later trade to fill, no unobserved market path or executable quote.'
  },
  noPaperEntryAudit:{
   hasPinnedEntry:!!pinned,
   paperOpened:!!paperOpen,
   entryAt:pinned?.at??null,
   entryFdvUsd:number(pinned?.signal?.capUsd),
   diagnosticEvents:paperDiagnostics.length,
   firstDiagnosticAt:paperDiagnostics[0]?.at??null,
   firstDiagnostic:paperDiagnostics[0]?{
    at:paperDiagnostics[0].at,
    status:paperDiagnostics[0].status,
    mode:paperDiagnostics[0].mode??null,
    normalFailures:paperDiagnostics[0].normalFailures??[],
    fastFailures:paperDiagnostics[0].fastFailures??[],
    fdvUsd:paperDiagnostics[0].fdvUsd??null
   }:null,
   lastDiagnostic:paperDiagnostics.at(-1)?{
    at:paperDiagnostics.at(-1).at,
    status:paperDiagnostics.at(-1).status,
    mode:paperDiagnostics.at(-1).mode??null,
    normalFailures:paperDiagnostics.at(-1).normalFailures??[],
    fastFailures:paperDiagnostics.at(-1).fastFailures??[],
    fdvUsd:paperDiagnostics.at(-1).fdvUsd??null
   }:null,
   postAlertObserved:(()=>{
    if(!pinned)return {observations:0,peakUsd:null,lowUsd:null,hit10kAt:null,hit15kAt:null};
    const after=tradeEvents.filter(e=>e.at>pinned.at).map(e=>({at:e.at,fdv:val(e.capSol,e.solUsd)}))
     .filter(e=>e.fdv!==null);
    const firstHit=threshold=>after.find(e=>e.fdv>=threshold)?.at??null;
    return {observations:after.length,
     firstObservedAt:after[0]?.at??null,
     peakUsd:after.length?after.reduce((n,e)=>Math.max(n,e.fdv),-Infinity):null,
     lowUsd:after.length?after.reduce((n,e)=>Math.min(n,e.fdv),Infinity):null,
     hit10kAt:firstHit(10000),hit15kAt:firstHit(15000),
     gapEventsAfterAlert:gaps.filter(e=>e.at>=pinned.at).length};
   })(),
   note:'Historical observed valuation milestones are not executable trades. No backfilled ticks or proof that a token could be sold at these FDVs.'
  },
  signalHistory:{
   firstPotentialRunnerAt:firstSignalOf('POTENTIAL_RUNNER')?.at??null,
   firstExitZoneAt:firstSignalOf('EXIT_ZONE_WATCH')?.at??null,
   firstExitWarningAt:firstSignalOf('EXIT_WARNING')?.at??null,
   firstMomentumWeakeningAt:firstSignalOf('MOMENTUM_WEAKENING')?.at??null,
   runnerToEntryMs:firstSignalOf('POTENTIAL_RUNNER')&&pinned?
    pinned.at-firstSignalOf('POTENTIAL_RUNNER').at:null,
   counts:signalSummaries,events:researchSignals.map(e=>({
    at:e.at,from:e.priorState||null,to:e.signal,reason:e.reason||null,
    evidence:e.evidence||null,fdvUsd:
     number(e.capSol)!==null&&number(e.solUsd)!==null?e.capSol*e.solUsd:null,
    coverage:e.coverage||null
   })),
   caveat:'Journal records only signal transitions observed by this running collector. No future-profit guarantee.'
  },
  candles:{intervalMs:candleMs,rows:chosen,totalBars:candles.length,truncated:candles.length>maxCandles},
  strategyValidation:auditReplayStrategies(unique),
  integrity:{journalEvents:unique.length,
   duplicateRecordsIgnored:ordered.length-unique.length,
   observationsComplete:false,
   note:'Only recorded events from active subscriptions. No claim about missed trades, full-chain history, actual profit or sniper ownership'}
 };
}
export async function replayMint(mint,{directory='.data/journal',asOf=Date.now(),maxCandles=20000}={}){
 const events=[];
 for await(const e of streamJournal({directory,mint}))events.push(e);
 return replayRecords(events,{mint,asOf,maxCandles});
}
