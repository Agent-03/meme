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

test('MIXED synthetic market classifies TRANSITION only after repeated qualified observations',()=>{
 const {observations,engine}=fixture();
 for(let i=0;i<4;i++){
  for(let j=0;j<4;j++){
   const side=i<2?(j===3?'sell':'buy'):(j===0?'buy':'sell');
   const sol=(i<2?(side==='buy'?.6:.4):(side==='sell'?.6:.4));
   trade(observations,MINTS[i],BASE+1000+i*100+j*20,
    side,sol,85+2*j,'mixed-wallet-'+i+'-'+j);
  }
 }
 engine.calculate(observations,BASE+2200);
 assert.equal(engine.status().classificationEligible,true);
 assert.equal(engine.status().confidence,'MEDIUM');
 assert.equal(engine.status().direction,'FLAT');
 assert.equal(engine.status().candidateRegime,'TRANSITION');
 assert.equal(engine.status().regime,'UNKNOWN');
 assert.ok(engine.status().score>35&&engine.status().score<65,
  'Balanced buying and selling cannot classify as definitively bullish or bearish');
 // Time alone is not proof: two newer covered observations and 10s dwell.
 engine.calculate(observations,BASE+8000);
 assert.equal(engine.status().candidateConfirmations,1);
 trade(observations,MINTS[0],BASE+8001,'buy',.2,95);
 engine.calculate(observations,BASE+8200);
 assert.equal(engine.status().candidateConfirmations,2);
 trade(observations,MINTS[3],BASE+12001,'sell',.2,95);
 const events=engine.calculate(observations,BASE+12300);
 assert.equal(events.length,1);
 assert.equal(events[0].from,'UNKNOWN');
 assert.equal(events[0].to,'TRANSITION');
 assert.equal(engine.status().regime,'TRANSITION');
 assert.equal(engine.status().controlsTrading,false);
 assert.equal(engine.status().entryGate,false);
});
test('low observed coverage remains UNKNOWN regardless of apparent buying strength',()=>{
 const obs=new MarketObservationLedger();
 const engine=new MarketSentimentEngine();
 engine.startSession(BASE);
 obs.feed({at:BASE,status:'HEALTHY'});
 obs.launch({mint:MINTS[0],at:BASE});
 obs.coverage({mint:MINTS[0],at:BASE+10,kind:'CONFIRMED'});
 for(let j=0;j<25;j++)
  trade(obs,MINTS[0],BASE+100+j*10,'buy',3,90+j*.01,'solo-wallet-'+j);
 engine.calculate(obs,BASE+2000);
 assert.equal(engine.status().regime,'UNKNOWN');
 assert.equal(engine.status().classificationEligible,false);
 assert.ok(engine.status().reasons.includes('TOO_FEW_TRACKED_TOKENS'));
 assert.ok(engine.status().coverage.providerCompletenessVerified===false);
 // Large unconfirmed sell/buy events cannot create stronger evidence.
 obs.trade({mint:MINTS[1],at:BASE+2500,side:'buy',
  sol:10000,capSol:200,solUsd:100,solUsdAt:BASE+2500,
  wallet:'unverified',confirmed:false,feedHealthy:false});
 engine.calculate(obs,BASE+2600);
 assert.equal(engine.status().regime,'UNKNOWN');
 assert.equal(engine.status().coverage.observedTokens3m,1);
});
test('future $10K and later $20K events cannot leak into earlier regime scores',()=>{
 const {observations,engine}=fixture();
 populate(observations);
 engine.calculate(observations,BASE+2200);
 const before=engine.status();
 const f=BASE+100000;
 // The base bullish fixture already crosses $10K. Use a NEW fifth
 // token with crossings ONLY in the future, so this test fails if
 // its future runner activity leaks into an earlier score.
 observations.launch({mint:MINTS[4],at:f-100});
 observations.coverage({mint:MINTS[4],at:f-50,kind:'CONFIRMED'});
 trade(observations,MINTS[4],f,'buy',.5,90);
 trade(observations,MINTS[4],f+100,'buy',.5,110);
 trade(observations,MINTS[4],f+200,'buy',.5,210);
 trade(observations,MINTS[4],f+300,'buy',.5,215);
 assert.equal(observations.tokens.get(MINTS[4]).observedTenKCrossedAt,f+100);
 assert.equal(observations.tokens.get(MINTS[4]).observedRunnerContinuedAt,f+200,
  'Later distinct $20K trade is sufficient after the $10K trade at f+100');
 engine.calculate(observations,BASE+2500);
 const after=engine.status();
 assert.equal(after.breakouts.observedTenKCrossers,
  before.breakouts.observedTenKCrossers);
 assert.equal(after.breakouts.observedTenKToTwentyKContinuations,
  before.breakouts.observedTenKToTwentyKContinuations);
 assert.equal(after.score,before.score);
 assert.deepEqual(after.factors,before.factors);
 assert.equal(after.coverage.coveredTrades3m,before.coverage.coveredTrades3m);
});
test('confidence inspects gaps in old but actively traded tokens, not just newly launched ones',()=>{
 const obs=new MarketObservationLedger({retentionMs:900000});
 const engine=new MarketSentimentEngine();
 engine.startSession(BASE);
 obs.feed({at:BASE-400000,status:'HEALTHY'});
 const ids='ABCDEFGH'.split('').map(x=>x.repeat(38)+'pump');
 for(let i=0;i<ids.length;i++){
  const mint=ids[i];
  obs.launch({mint,at:BASE-400000+i});
  obs.coverage({mint,at:BASE-399000+i,kind:'CONFIRMED'});
  obs.coverage({mint,at:BASE-220000+i,kind:'GAP',reason:'old_interruption'});
  obs.coverage({mint,at:BASE-219000+i,kind:'CONFIRMED'});
  for(let j=0;j<7;j++)
   trade(obs,mint,BASE+1000+i*80+j*10,'buy',.5,88+j*.5,
    'old-active-buyer-'+i+'-'+j);
 }
 engine.calculate(obs,BASE+2200);
 assert.equal(engine.status().classificationEligible,true);
 assert.equal(engine.status().coverage.knownGapLaunches3m,0);
 assert.equal(engine.status().coverage.activeTokensWithRecordedGaps3m,8);
 assert.equal(engine.status().confidence,'MEDIUM',
  'HIGH confidence should not be granted when actively sampled tokens have known past gaps');
});
