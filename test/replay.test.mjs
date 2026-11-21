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
