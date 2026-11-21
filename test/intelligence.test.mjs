import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateIntelligence,transitionIntelligence,INTELLIGENCE_RULES} from '../intelligence.mjs';
const NOW=100000;
const trade=(age,side,wallet,sol,cap=65)=>({at:NOW-age,side,wallet,sol,capSol:cap});
const token=(x={})=>({
 mint:'MEME',launched:NOW-8000,trades:[],capSol:65,peakCapSol:68,tracking:true,
 stage:'SAMPLING',entryPinnedAt:null,entryDismissed:false,decision:{qualified:false},...x
});
test('potential runner flags fast early economic buying before full entry confirmation',()=>{
 const trades=[
  trade(4000,'buy','A',.40),trade(2800,'buy','B',.35),
  trade(1600,'buy','C',.30),trade(450,'buy','D',.40)];
 const a=evaluateIntelligence(token({trades,capSol:42,peakCapSol:42}),NOW,150);
 assert.equal(a.state,'POTENTIAL_RUNNER');
 assert.ok(a.metrics.buySol5s>=1.4);
 assert.equal(a.metrics.uniqueBuyers5s,4);
 assert.equal(a.metrics.observedEarlyBuyerSales.ownerLinksVerified,false);
});
test('repeated-wallet wash-like buy flow cannot appear as an independently broad runner',()=>{
 const trades=['A','A','A','A','A','A'].map((wallet,i)=>trade(4000-i*300,'buy',wallet,.5));
 const a=evaluateIntelligence(token({trades}),NOW,150);
 assert.equal(a.state,'SCANNING');
 assert.equal(a.metrics.uniqueBuyers5s,1);
});
test('price alone or missing SOL amounts cannot qualify as runner',()=>{
 const trades=[trade(3500,'buy','A',null),trade(2500,'buy','B',null),
  trade(1500,'buy','C',null),trade(500,'buy','D',null)];
 assert.equal(evaluateIntelligence(token({trades,capSol:120}),NOW,150).state,'SCANNING');
 const healthy=trades.map(x=>({...x,sol:.4}));
 assert.equal(evaluateIntelligence(token({trades:healthy,capSol:500}),NOW,150).state,'SCANNING');
});
test('pinned entry gets caution from net 5s selling without being dismissed',()=>{
 const trades=[
  trade(4700,'buy','A',.15),trade(4300,'buy','B',.15),
  trade(3800,'sell','S1',.25),trade(2500,'sell','S2',.3),
  trade(1000,'sell','S3',.33)];
 const a=evaluateIntelligence(token({trades,entryPinnedAt:NOW-6000}),NOW,150);
 assert.equal(a.state,'MOMENTUM_WEAKENING');
 assert.equal(a.evidence.sells5s,3);
});
test('pinned entry signals urgent exit on concentrated rapid sell pressure',()=>{
 const trades=[
  trade(4700,'buy','A',.20),
  trade(4300,'sell','S1',.26),trade(3600,'sell','S2',.29),
  trade(2800,'sell','S3',.31),trade(1700,'sell','S4',.32),
  trade(600,'sell','S5',.4)];
 const a=evaluateIntelligence(token({trades,entryPinnedAt:NOW-4000}),NOW,150);
 assert.equal(a.state,'EXIT_WARNING');assert.ok(a.evidence.sellSol5s>1.5);
 const prev={state:'ENTRY_OPPORTUNITY',since:NOW-4000,reason:'good'};
 const change=transitionIntelligence(prev,a,NOW);
 assert.equal(change.state,'EXIT_WARNING');assert.equal(change.changed,true);
});
test('large drawdown plus selling can trigger exit warning without a five-second sell swarm',()=>{
 const trades=[
  trade(11000,'buy','A',.1,95),
  trade(9000,'sell','S1',.5,80),trade(7000,'sell','S2',.4,70),
  trade(1800,'sell','S3',.3,60)];
 const a=evaluateIntelligence(token({trades,capSol:60,peakCapSol:100,entryPinnedAt:NOW-5000}),NOW,150);
 assert.equal(a.state,'EXIT_WARNING');
});
test('stale and disconnected data are not falsely categorized as a sell warning',()=>{
 const p=token({entryPinnedAt:NOW-4000,
  trades:[trade(20000,'sell','S',2.5)]});
 assert.equal(evaluateIntelligence(p,NOW,150).state,'DATA_STALE');
 assert.equal(evaluateIntelligence({...p,tracking:false},NOW,150).state,'DATA_GAP');
});
test('weakening requires a dwell; recovery from exit-warning needs sustained improvement',()=>{
 const p={state:'SCANNING',reason:'screening',since:NOW-5000};
 const weaken={state:'MOMENTUM_WEAKENING',reason:'sells',metrics:{},at:NOW};
 const one=transitionIntelligence(p,weaken,NOW);
 assert.equal(one.state,'SCANNING');assert.equal(one.pendingState,'MOMENTUM_WEAKENING');
 const two=transitionIntelligence(one,weaken,NOW+1400);
 assert.equal(two.state,'MOMENTUM_WEAKENING');
 const clear={state:'ENTRY_OPPORTUNITY',reason:'buyers recovered',metrics:{}};
 const early=transitionIntelligence(two,clear,NOW+1500);
 assert.equal(early.state,'MOMENTUM_WEAKENING');
 const late=transitionIntelligence(early,clear,NOW+5600);
 assert.equal(late.state,'ENTRY_OPPORTUNITY');
});
test('no simulated performance or insider linkage is claimed by signal engine',()=>{
 const a=evaluateIntelligence(token(),NOW,150);
 assert.equal(a.metrics.observedEarlyBuyerSales.ownerLinksVerified,false);
 assert.match(a.metrics.note,/No confirmed insider relationships/);
});


test('short 3-second buy slowdown alone is not a sell warning while 5-second SOL flow stays bullish',()=>{
 const trades=[
  trade(5500,'buy','A',1.2),trade(5000,'buy','B',1.2),
  trade(4600,'buy','C',1.2),trade(4000,'buy','D',1.0),
  trade(1500,'buy','E',.4),trade(1000,'buy','F',.2),
  trade(450,'sell','S',.15)
 ];
 const t=token({trades,capSol:70,peakCapSol:72,
  entryPinnedAt:NOW-7000,firstSignal:{capUsd:6500}});
 const a=evaluateIntelligence(t,NOW,150);
 assert.equal(a.metrics.volumeFade,true);
 assert.equal(a.metrics.volumeFadeConfirmed,false);
 assert.notEqual(a.state,'MOMENTUM_WEAKENING');
 assert.notEqual(a.state,'EXIT_WARNING');
});
