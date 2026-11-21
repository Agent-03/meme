import test from 'node:test';
import assert from 'node:assert/strict';
import {MarketObservationLedger} from '../market-observations.mjs';
import {MarketSentimentEngine} from '../market-sentiment.mjs';
const BASE=1000000;
const MINTS=[
 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump',
 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBpump',
 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCpump',
 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDpump',
 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEpump'
];
function fixture(){
 const observations=new MarketObservationLedger();
 observations.feed({at:BASE,status:'HEALTHY'});
 for(let i=0;i<4;i++){
  observations.launch({mint:MINTS[i],at:BASE+10+i});
  observations.coverage({mint:MINTS[i],at:BASE+50+i,kind:'CONFIRMED'});
 }
 const engine=new MarketSentimentEngine();
 engine.startSession(BASE);
 return {observations,engine};
}
function trade(ledger,mint,at,side='buy',sol=.5,capSol=100,wallet='wallet'+at){
 return ledger.trade({mint,at,side,sol,capSol,solUsd:100,
  solUsdAt:at,confirmed:true,feedHealthy:true,wallet});
}
function populate(ledger,{bear=false,time=BASE+1000}={}){
 for(let i=0;i<4;i++)for(let j=0;j<4;j++){
  const side=bear?j===0?'buy':'sell':'buy';
  const cap=bear?130-j*28:80+j*8;
  trade(ledger,MINTS[i],time+i*80+j*25,side,
   bear?side==='buy'?.05:.7:.6,cap,'buyer'+i+'-'+j);
 }
}
test('insufficient or stale observations are UNKNOWN, never bearish',()=>{
 const {observations,engine}=fixture();
 engine.calculate(observations,BASE+100);
 assert.equal(engine.status().regime,'UNKNOWN');
 assert.equal(engine.status().score,null);
 assert.equal(engine.status().entryGate,false);
 assert.equal(engine.status().controlsTrading,false);
 populate(observations);
 engine.calculate(observations,BASE+40000);
 assert.equal(engine.status().classificationEligible,false);
 assert.ok(engine.status().reasons.includes('OBSERVATIONS_STALE'));
 assert.equal(engine.status().regime,'UNKNOWN');
});
test('confidence requires more than one covered token and trustworthy feed',()=>{
 const {observations,engine}=fixture();
 populate(observations);
 engine.calculate(observations,BASE+2200);
 assert.equal(engine.status().classificationEligible,true);
 const reasons=engine.status().reasons;
 assert.deepEqual(reasons,[]);
 assert.equal(engine.status().source,'CAUSAL_OBSERVED_SUBSCRIPTION_SAMPLE');
 assert.equal(engine.status().coverage.providerCompletenessVerified,false);
 assert.equal(engine.status().regime,'UNKNOWN','candidate is not instantly the confirmed regime');
 assert.equal(engine.status().candidateRegime,'BULLISH');
 observations.feed({at:BASE+2500,status:'DISCONNECTED'});
 engine.calculate(observations,BASE+2700);
 assert.equal(engine.status().regime,'UNKNOWN');
 assert.ok(engine.status().reasons.includes('TRADE_FEED_NOT_HEALTHY'));
 assert.equal(engine.status().candidateRegime,null);
});
test('bullish sentiment requires multiple later trade observations and dwell time',()=>{
 const {observations,engine}=fixture();
 populate(observations);
 engine.calculate(observations,BASE+2200);
 assert.equal(engine.status().candidateConfirmations,1);
 engine.calculate(observations,BASE+8000);
 assert.equal(engine.status().candidateConfirmations,1,'No new trade means no new confirmation');
 trade(observations,MINTS[0],BASE+8001);
 engine.calculate(observations,BASE+8200);
 assert.equal(engine.status().candidateConfirmations,2);
 trade(observations,MINTS[1],BASE+12001);
 const changes=engine.calculate(observations,BASE+12300);
 assert.equal(changes.length,1);
 assert.equal(changes[0].type,'market_sentiment_transition');
 assert.equal(changes[0].to,'BULLISH');
 assert.equal(changes[0].entryGate,false);
 assert.equal(engine.status().regime,'BULLISH');
 assert.ok(engine.status().score>=65);
 assert.equal(engine.status().confidence,'MEDIUM');
 assert.ok(engine.status().timeline.length>0);
});
test('bearish classification uses actual sell pressure and observed drawdowns',()=>{
 const {observations,engine}=fixture();
 populate(observations,{bear:true});
 engine.calculate(observations,BASE+2200);
 assert.ok(engine.status().score<35,JSON.stringify(engine.status().factors));
 assert.equal(engine.status().candidateRegime,'BEARISH');
 assert.equal(engine.status().risk.observedCollapseTokens,4);
 assert.ok(engine.status().windows[180000].sellSol>engine.status().windows[180000].buySol);
 trade(observations,MINTS[0],BASE+8001,'sell',.7,25);
 engine.calculate(observations,BASE+8200);
 trade(observations,MINTS[1],BASE+12001,'sell',.7,25);
 const ev=engine.calculate(observations,BASE+12300);
 assert.equal(ev[0].to,'BEARISH');
 assert.equal(engine.status().regime,'BEARISH');
});
test('missing SOL/USD, coverage gap or journal tail never manufactures confident sentiment',()=>{
 const {observations,engine}=fixture();
 populate(observations);
 observations.missingJournalTail=true;
 engine.calculate(observations,BASE+2200);
 assert.equal(engine.status().regime,'UNKNOWN');
 assert.ok(engine.status().reasons.includes('JOURNAL_TAIL_INCOMPLETE'));
 observations.missingJournalTail=false;
 observations.feed({at:BASE+2200,status:'STALE'});
 engine.calculate(observations,BASE+2300);
 assert.ok(engine.status().reasons.includes('TRADE_FEED_NOT_HEALTHY'));
});
test('restoring Phase B research timeline never revives a stale bullish regime',()=>{
 const {observations,engine}=fixture();
 populate(observations);
 engine.calculate(observations,BASE+2200);
 trade(observations,MINTS[0],BASE+8100);
 engine.calculate(observations,BASE+8200);
 trade(observations,MINTS[1],BASE+12100);
 engine.calculate(observations,BASE+12300);
 assert.equal(engine.status().regime,'BULLISH');
 const saved=JSON.parse(JSON.stringify(engine.serialize()));
 const restored=MarketSentimentEngine.restore(saved);
 restored.startSession(BASE+300000);
 assert.equal(restored.status().regime,'UNKNOWN');
 assert.equal(restored.status().score,null);
 assert.equal(restored.status().lastKnownRegime,'BULLISH');
 assert.ok(restored.status().timeline.length>=1);
 assert.equal(restored.status().entryGate,false);
});
test('3-minute active sample only includes trades at or before now and since new session',()=>{
 const {observations,engine}=fixture();
 populate(observations);
 const future=BASE+100000;
 trade(observations,MINTS[0],future,'sell',100,5);
 engine.calculate(observations,BASE+2300);
 assert.equal(engine.status().windows[180000].sellSol,0);
 assert.ok(engine.status().windows[180000].buySol>0);
 assert.equal(engine.status().classificationEligible,true);
});

test('unconfirmed provider messages cannot add sentiment transition confirmations',()=>{
 const {observations,engine}=fixture();
 populate(observations);
 engine.calculate(observations,BASE+2200);
 assert.equal(engine.status().candidateConfirmations,1);
 observations.trade({mint:MINTS[0],at:BASE+8500,
  side:'buy',sol:2,capSol:125,solUsd:100,solUsdAt:BASE+8500,
  wallet:'unverified-buyer',confirmed:false,feedHealthy:false});
 engine.calculate(observations,BASE+9000);
 assert.equal(engine.status().candidateConfirmations,1);
 assert.equal(engine.status().regime,'UNKNOWN');
 trade(observations,MINTS[0],BASE+9200);
 engine.calculate(observations,BASE+9400);
 assert.equal(engine.status().candidateConfirmations,2);
});
