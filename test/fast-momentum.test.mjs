import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateIntelligence,transitionIntelligence} from '../intelligence.mjs';

const now=200000;
const tr=(age,side,wallet,sol,capSol=45)=>({at:now-age,side,wallet,sol,capSol});
const base=(over={})=>({mint:'COIN',launched:now-2000,tracking:true,
 stage:'SAMPLING',entryPinnedAt:null,entryDismissed:false,
 capSol:45,peakCapSol:46,trades:[],decision:{qualified:false},...over});

test('fast new launch gets potential-runner watch inside three seconds with real SOL volume',()=>{
 const trades=[
  tr(1900,'buy','A',.42),tr(1500,'buy','B',.35),tr(950,'buy','C',.31),tr(250,'buy','D',.29)
 ];
 const a=evaluateIntelligence(base({trades}),now,150);
 assert.equal(a.state,'POTENTIAL_RUNNER');
 assert.ok(a.metrics.buySol3s>1.3);
 const initial=transitionIntelligence(null,a,now);
 assert.equal(initial.state,'POTENTIAL_RUNNER');
 assert.equal(initial.firstRunnerAt,now);
});
test('continuous-volume requirement blocks a single older burst disguised as current activity',()=>{
 const t=base({launched:now-14000,trades:[
  tr(4700,'buy','A',.65),tr(4400,'buy','B',.65),tr(4100,'buy','C',.65),
  tr(1200,'buy','D',.11),tr(700,'buy','E',.12),tr(400,'buy','F',.12)
 ]});
 const a=evaluateIntelligence(t,now,150);
 assert.equal(a.state,'SCANNING');
 assert.ok(a.metrics.buySolPrevious3s>1);
});
test('pinned $6.5K original Entry gets exit-zone alert near $10.5K without auto selling',()=>{
 const t=base({launched:now-20000,entryPinnedAt:now-12000,
  firstSignal:{at:now-12000,capUsd:6500},capSol:70,peakCapSol:71,
  trades:[tr(1100,'buy','A',.6,70)]});
 const a=evaluateIntelligence(t,now,150);
 assert.equal(a.state,'EXIT_ZONE_WATCH');
 assert.equal(a.metrics.fdvUsd,10500);
 assert.equal(a.metrics.researchOnly,true);
 assert.equal(transitionIntelligence({state:'ENTRY_OPPORTUNITY'},a,now).state,'EXIT_ZONE_WATCH');
 assert.match(a.reason,/exit-watch zone/);
});
test('when FDV jumps past $11K, exit-zone watch still reports missed valuation band',()=>{
 const a=evaluateIntelligence(base({launched:now-20000,entryPinnedAt:now-12000,
  firstSignal:{capUsd:6300},capSol:82,peakCapSol:82,
  trades:[tr(500,'buy','A',.4,82)]}),now,150);
 assert.equal(a.state,'EXIT_ZONE_WATCH');
 assert.match(a.reason,/above the preferred/);
});
test('brief three-second volume fade stays informational until five-second selling or drawdown confirms weakness',()=>{
 const t=base({launched:now-30000,entryPinnedAt:now-20000,
  firstSignal:{capUsd:6600},capSol:62,peakCapSol:65,
  trades:[
   tr(5500,'buy','A',.65),tr(4200,'buy','B',.60),tr(3500,'buy','C',.45),
   tr(1250,'buy','D',.14),tr(450,'sell','S',.18)
  ]});
 const a=evaluateIntelligence(t,now,150);
 assert.equal(a.state,'PINNED_MONITORING');
 assert.equal(a.metrics.volumeFade,true);
 assert.equal(a.metrics.volumeFadeConfirmed,false);
 assert.ok(a.metrics.continuousBuyRatio3s<.42);
});
test('no trades after a connection gap causes DATA_GAP, not an exit signal',()=>{
 const t=base({entryPinnedAt:now-7000,tracking:false,
  trades:[tr(10000,'sell','S1',8)]});
 assert.equal(evaluateIntelligence(t,now,150).state,'DATA_GAP');
});
test('sell collapse overrides exit-zone signal in fast exit monitoring',()=>{
 const t=base({launched:now-30000,entryPinnedAt:now-12000,
  firstSignal:{capUsd:6400},capSol:70,peakCapSol:72,
  trades:[tr(2400,'buy','B',.2),
   tr(2150,'sell','S1',.3),tr(1550,'sell','S2',.3),
   tr(1300,'sell','S3',.3),tr(900,'sell','S4',.3),tr(400,'sell','S5',.3)]});
 assert.equal(evaluateIntelligence(t,now,150).state,'EXIT_WARNING');
});
