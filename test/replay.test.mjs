import test from 'node:test';
import assert from 'node:assert/strict';
import {replayRecords} from '../replay.mjs';

const MINT='So11111111111111111111111111111111111111112';
const at=Date.UTC(2026,10,20,14,0,0);
let seq=0;
const evt=(type,offset,extra={})=>({schema:1,runId:'test-run',seq:++seq,mint:MINT,
 type,at:at+offset,...extra});
test('replay reconstructs immutable original Entry, 5s bars, observed highs and explicit gaps',()=>{
 seq=0;
 const history=[
  evt('launch',0,{creator:'DEV',name:'Test coin',symbol:'TEST',slot:null,signature:'CREATE'}),
  evt('subscription_requested',1000),
  evt('subscription_confirmed',7000,{via:'provider_ack'}),
  evt('trade',8000,{side:'buy',wallet:'A',sol:.4,capSol:60,solUsd:150,signature:'S1',slot:null}),
  evt('trade',9000,{side:'buy',wallet:'B',sol:.3,capSol:64,solUsd:150,signature:'S2',slot:123}),
  evt('entry_signal',10000,{signal:{at:at+10000,setupType:'EARLY_ACCUMULATION',capUsd:9600}}),
  evt('trade',11000,{side:'sell',wallet:'DEV',sol:.2,capSol:59,solUsd:150,signature:'S3'}),
  evt('coverage_gap',12000,{reason:'network_disconnected'}),
  evt('subscription_confirmed',20000,{via:'provider_ack'}),
  evt('trade',45000,{side:'buy',wallet:'C',sol:.5,capSol:100,solUsd:150,signature:'S4'}),
  evt('outcome_checkpoint',71000,{horizonMs:60000,targetAt:at+70000,
    observedNearCheckpoint:false,capSol:null,solUsd:null}),
  evt('trade',250000,{side:'buy',wallet:'A',sol:null,capSol:80,solUsd:150,signature:'S5'}),
  evt('entry_dismiss',350000,{reason:'manual_dismiss'})
 ];
 const data=replayRecords(history,{mint:MINT,asOf:at+650000});
 assert.equal(data.launch.name,'Test coin');
 assert.equal(data.firstSignal.setupType,'EARLY_ACCUMULATION');
 assert.equal(data.firstSignal.capUsd,9600);
 assert.equal(data.observations.trades,5);
 assert.equal(data.observations.buys,4);
 assert.equal(data.observations.sells,1);
 assert.equal(data.observations.knownSolTrades,4);
 assert.equal(data.observations.unknownSolTrades,1);
 assert.equal(data.observations.distinctBuyingWallets,3);
 assert.equal(data.coverage.recordedGaps,1);
 assert.equal(data.coverage.firstFiveSecondsMissed,true);
 assert.equal(data.coverage.slotMissingOnTrades,4);
 assert.equal(data.valuation.peakObservedUsd,15000);
 assert.equal(data.outcomes['1m'].peakObservedUsd,15000);
 assert.equal(data.outcomes['1m'].checkpoint.observedNearCheckpoint,false);
 assert.equal(data.outcomes['5m'].peakObservedUsd,15000);
 assert.equal(data.outcomes['10m'].status,'OBSERVED_PARTIAL');
 assert.equal(data.dismissed,true);
 assert.ok(data.candles.totalBars>=3);
 assert.equal(data.integrity.observationsComplete,false);
});
test('no social, trade or price history is fabricated when there are no observations',()=>{
 seq=0;
 const history=[evt('launch',0,{slot:null}),evt('entry_signal',1000,
  {signal:{at:at+1000,setupType:'EARLY_ACCUMULATION',capUsd:9100}})];
 const data=replayRecords(history,{mint:MINT,asOf:at+500000});
 assert.equal(data.observations.trades,0);
 assert.equal(data.valuation.peakObservedUsd,null);
 assert.equal(data.outcomes['1m'].status,'NO_OBSERVED_VALUATION');
 assert.equal(data.outcomes['10m'].status,'WINDOW_NOT_ELAPSED');
 assert.equal(data.outcomes['1m'].peakVsFirstSignalPct,null);
});
test('journal retry duplicates are deduplicated by run-id/sequence number',()=>{
 seq=0;
 const x=evt('trade',0,{side:'buy',wallet:'A',sol:1,capSol:60,solUsd:150});
 const summary=replayRecords([x,x],{mint:MINT});
 assert.equal(summary.observations.trades,1);
 assert.equal(summary.integrity.duplicateRecordsIgnored,1);
});


test('fast research signals replay as an ordered timeline with runner-to-entry latency',()=>{
 seq=0;
 const events=[
  evt('launch',0,{symbol:'FAST'}),
  evt('subscription_confirmed',180,{via:'provider_ack'}),
  evt('research_signal',2200,{signal:'POTENTIAL_RUNNER',priorState:'SCANNING',
   reason:'Fast launch burst',evidence:{buySol3s:1.6,uniqueBuyers3s:5},capSol:41,solUsd:150}),
  evt('entry_signal',5100,{signal:{at:at+5100,capUsd:6400,setupType:'EARLY_ACCUMULATION'}}),
  evt('research_signal',5200,{signal:'ENTRY_OPPORTUNITY',priorState:'POTENTIAL_RUNNER',
   reason:'Fast entry',capSol:43,solUsd:150}),
  evt('research_signal',8000,{signal:'MOMENTUM_WEAKENING',priorState:'ENTRY_OPPORTUNITY',
   reason:'Buy volume faded',evidence:{buySol3s:.2,previous3sBuySol:1.8}}),
  evt('research_signal',12500,{signal:'EXIT_ZONE_WATCH',priorState:'MOMENTUM_WEAKENING',
   reason:'Exit zone',capSol:70,solUsd:150}),
  evt('research_signal',14500,{signal:'EXIT_WARNING',priorState:'EXIT_ZONE_WATCH',
   reason:'Heavy selling',evidence:{sellSol5s:2.5}})
 ];
 const replay=replayRecords(events,{mint:MINT,asOf:at+250000});
 assert.equal(replay.signalHistory.firstPotentialRunnerAt,at+2200);
 assert.equal(replay.signalHistory.firstExitZoneAt,at+12500);
 assert.equal(replay.signalHistory.firstExitWarningAt,at+14500);
 assert.equal(replay.signalHistory.firstMomentumWeakeningAt,at+8000);
 assert.equal(replay.signalHistory.runnerToEntryMs,2900);
 assert.equal(replay.signalHistory.counts.POTENTIAL_RUNNER.events,1);
 assert.equal(replay.signalHistory.events.length,5);
 assert.equal(replay.signalHistory.events.at(-1).to,'EXIT_WARNING');
 assert.equal(replay.signalHistory.events[0].fdvUsd,6150);
 assert.match(replay.signalHistory.caveat,/No future-profit guarantee/);
});


test('recorded paper-only signal, next-observation entry, partial take profit and stop replay without inventing fills',()=>{
 seq=0;
 const history=[
  evt('launch',0,{symbol:'PAPER'}),
  evt('research_signal',2000,{signal:'POTENTIAL_RUNNER',reason:'Fast volume'}),
  evt('paper_trade',2100,{action:'SIGNAL',status:'PENDING_ENTRY',
   paperOnly:true,signalFdvUsd:6300,entryFdvUsd:null,remainingFraction:0,
   realizedProxyPnlUsd:0}),
  evt('paper_trade',2700,{action:'OPEN',status:'OPEN',paperOnly:true,
   entryFdvUsd:6400,lastObservedFdvUsd:6400,remainingFraction:1,
   realizedProxyPnlUsd:0}),
  evt('paper_trade',8000,{action:'EXIT',status:'OPEN',paperOnly:true,
   entryFdvUsd:6400,lastObservedFdvUsd:10200,remainingFraction:0.3,
   realizedProxyPnlUsd:38.5,exit:{reason:'FIRST_TARGET',
    observedFdvUsd:10200,fraction:0.7,proxyPnlUsd:38.5}}),
  evt('paper_trade',15500,{action:'EXIT',status:'CLOSED',paperOnly:true,
   entryFdvUsd:6400,lastObservedFdvUsd:15050,remainingFraction:0,
   realizedProxyPnlUsd:78.3,exit:{reason:'FINAL_TARGET',
    observedFdvUsd:15050,fraction:0.3,proxyPnlUsd:39.8}})
 ];
 const r=replayRecords(history,{mint:MINT,asOf:at+100000});
 assert.equal(r.paperSimulation.available,true);
 assert.equal(r.paperSimulation.paperOnly,true);
 assert.equal(r.paperSimulation.status,'CLOSED');
 assert.equal(r.paperSimulation.signalObservedFdvUsd,6300);
 assert.equal(r.paperSimulation.entryObservedFdvUsd,6400);
 assert.equal(r.paperSimulation.exits.length,2);
 assert.equal(r.paperSimulation.exits[1].reason,'FINAL_TARGET');
 assert.equal(r.paperSimulation.realizedProxyPnlUsd,78.3);
 assert.match(r.paperSimulation.caveat,/no actual trades/);
 const unrecorded=replayRecords([evt('launch',0,{symbol:'NO_PAPER'})],{mint:MINT});
 assert.equal(unrecorded.paperSimulation.available,false);
 assert.equal(unrecorded.paperSimulation.realizedProxyPnlUsd,null);
});


test('a promoted Entry with no paper trade exposes fast and normal rejection diagnostics and later observed $10K/$15K milestones',()=>{
 seq=0;
 const history=[
  evt('launch',0,{symbol:'MLP-LIKE'}),
  evt('entry_signal',8000,{signal:{at:at+8000,capUsd:7400,setupType:'EARLY_ACCUMULATION'}}),
  evt('paper_entry_diagnostic',8100,{
   status:'NO_QUALIFYING_PAPER_SETUP',mode:null,fdvUsd:7350,
   normalFailures:['INSUFFICIENT_DISTINCT_BUYERS'],
   fastFailures:['FAST_INSUFFICIENT_5S_BUY_SOL']
  }),
  evt('trade',8500,{side:'buy',wallet:'B',sol:.7,capSol:68,solUsd:150}),
  evt('trade',8800,{side:'buy',wallet:'C',sol:.9,capSol:74,solUsd:150}),
  evt('trade',11000,{side:'sell',wallet:'D',sol:.4,capSol:102,solUsd:150}),
  evt('coverage_gap',14000,{reason:'subscription_rotated'})
 ];
 const audit=replayRecords(history,{mint:MINT,asOf:at+240000}).noPaperEntryAudit;
 assert.equal(audit.hasPinnedEntry,true);
 assert.equal(audit.paperOpened,false);
 assert.equal(audit.diagnosticEvents,1);
 assert.ok(audit.lastDiagnostic.normalFailures.includes('INSUFFICIENT_DISTINCT_BUYERS'));
 assert.ok(audit.lastDiagnostic.fastFailures.includes('FAST_INSUFFICIENT_5S_BUY_SOL'));
 assert.equal(audit.postAlertObserved.peakUsd,15300);
 assert.equal(audit.postAlertObserved.hit10kAt,at+8500);
 assert.equal(audit.postAlertObserved.hit15kAt,at+11000);
 assert.equal(audit.postAlertObserved.gapEventsAfterAlert,1);
 assert.match(audit.note,/not executable trades/);
});

test('post-exit monitoring events do not rewrite the actual trade close timestamp',()=>{
 seq=0;
 const history=[
  evt('paper_trade',1000,{action:'SIGNAL',status:'PENDING_ENTRY',paperOnly:true}),
  evt('paper_trade',2000,{action:'OPEN',status:'OPEN',paperOnly:true,
   entryFdvUsd:6500,remainingFraction:1}),
  evt('paper_trade',3000,{action:'EXIT_INTENT',status:'OPEN',paperOnly:true,
   reason:'CONFIRMED_SELL_PRESSURE'}),
  evt('paper_trade',4000,{action:'EXIT',status:'CLOSED',paperOnly:true,
   realizedProxyPnlUsd:25,remainingFraction:0,
   exit:{at:at+4000,reason:'CONFIRMED_SELL_PRESSURE',fraction:1,
    observedFdvUsd:8300,proxyPnlUsd:25}}),
  evt('paper_trade',5000,{action:'POST_EXIT_PEAK',status:'CLOSED',paperOnly:true,
   realizedProxyPnlUsd:25,observedFdvUsd:13000}),
  evt('paper_trade',8000,{action:'POST_EXIT_RECOVERY',status:'CLOSED',paperOnly:true,
   realizedProxyPnlUsd:25,observedFdvUsd:15000})
 ];
 const result=replayRecords(history,{mint:MINT,asOf:at+10000});
 assert.equal(result.paperSimulation.closedAt,at+4000);
 assert.equal(result.paperSimulation.status,'CLOSED');
 assert.equal(result.paperSimulation.realizedProxyPnlUsd,25);
 assert.equal(result.paperSimulation.exits.length,1);
});

test('replay shows shadow-only decision and next-trade fill without confusing it with main paper',()=>{
 seq=0;
 const history=[
  evt('paper_trade',100,{action:'OPEN',status:'OPEN',paperOnly:true,entryFdvUsd:6500}),
  evt('shadow_trade',100,{action:'OPEN',status:'OPEN',shadowOnly:true,paperOnly:true,
   entryFdvUsd:6500}),
  evt('shadow_trade',13000,{action:'MOMENTUM_FAILURE_SAMPLE',status:'OPEN',shadowOnly:true,
   samples:1,realizedProxyPnlUsd:0}),
  evt('shadow_trade',15000,{action:'EXIT_INTENT',status:'OPEN',shadowOnly:true,
   reason:'EARLY_MOMENTUM_FAILURE_SHADOW',realizedProxyPnlUsd:0}),
  evt('shadow_trade',15500,{action:'EXIT',status:'CLOSED',shadowOnly:true,
   exit:{reason:'EARLY_MOMENTUM_FAILURE_SHADOW',observedFdvUsd:6500,
    triggerFdvUsd:6500,waitMs:500,proxyPnlUsd:-2.5},
   realizedProxyPnlUsd:-2.5}),
  evt('paper_trade',17000,{action:'EXIT',status:'CLOSED',paperOnly:true,
   exit:{reason:'BELOW_ENTRY',observedFdvUsd:4000,proxyPnlUsd:-40},
   realizedProxyPnlUsd:-40}),
 ];
 const result=replayRecords(history,{mint:MINT,asOf:at+20000});
 assert.equal(result.shadowSimulation.available,true);
 assert.equal(result.shadowSimulation.status,'CLOSED');
 assert.equal(result.shadowSimulation.exits[0].waitMs,500);
 assert.equal(result.shadowSimulation.pairedPnlDifferenceUsd,37.5);
 assert.equal(result.paperSimulation.exits.length,1);
 assert.equal(result.shadowSimulation.events.filter(e=>e.action==='MOMENTUM_FAILURE_SAMPLE').length,1);
});

test('first-alert replay preserves buy-after-alert, first sell trigger, later exit fill',()=>{
 seq=0;
 const history=[
  evt('entry_signal',1000,{signal:{at:at+1000,setupType:'EARLY_ACCUMULATION',capUsd:6400}}),
  evt('first_alert_trade',1000,{strategy:'FIRST_ALERT_ANY_SELL',action:'ALERT',
   paperOnly:true,shadowOnly:true,status:'PENDING_ENTRY',alertFdvUsd:6400}),
  evt('first_alert_trade',1500,{strategy:'FIRST_ALERT_ANY_SELL',action:'OPEN',
   paperOnly:true,shadowOnly:true,status:'OPEN',entryFdvUsd:7100,
   realizedProxyPnlUsd:0}),
  evt('first_alert_trade',1700,{strategy:'FIRST_ALERT_ANY_SELL',action:'EXIT_INTENT',
   paperOnly:true,shadowOnly:true,status:'OPEN',reason:'FIRST_OBSERVED_SELL',
   triggerFdvUsd:7300,realizedProxyPnlUsd:0}),
  evt('first_alert_trade',1800,{strategy:'FIRST_ALERT_ANY_SELL',action:'EXIT',
   paperOnly:true,shadowOnly:true,status:'CLOSED',realizedProxyPnlUsd:-5,
   exit:{at:at+1800,reason:'FIRST_OBSERVED_SELL',fraction:1,
    triggerAt:at+1700,triggerFdvUsd:7300,observedFdvUsd:7000,
    waitMs:100,proxyPnlUsd:-5}})
 ];
 const data=replayRecords(history,{mint:MINT,asOf:at+10000});
 assert.equal(data.firstAlertSimulation.available,true);
 assert.equal(data.firstAlertSimulation.status,'CLOSED');
 assert.equal(data.firstAlertSimulation.openedAt,at+1500);
 assert.equal(data.firstAlertSimulation.entryObservedFdvUsd,7100);
 assert.equal(data.firstAlertSimulation.exits[0].triggerFdvUsd,7300);
 assert.equal(data.firstAlertSimulation.exits[0].observedFdvUsd,7000);
 assert.equal(data.firstAlertSimulation.closedAt,at+1800);
 assert.equal(data.firstAlertSimulation.pairedWithPaper,false);
 assert.equal(data.paperSimulation.available,false);
});
