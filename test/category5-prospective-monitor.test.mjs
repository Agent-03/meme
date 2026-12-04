import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeContext,nextWindow,summarizeWindow,windowTiming,monitorDelayMs} from '../mi/wallet-prospective-monitor.mjs';
import {observeWindow} from '../mi/wallet-trading-intelligence.mjs';
test('prospective windows advance without overlap or premature sealing',()=>{assert.equal(nextWindow(100,147,32,16),null);assert.deepEqual(nextWindow(100,148,32,16),{lower:101,upper:132});assert.deepEqual(nextWindow(132,180,32,16),{lower:133,upper:164})});
test('native evidence remains a separate signed conditional context',()=>{assert.equal(nativeContext(null,'SOL'),'NO_MATCHED_NATIVE_SAMPLE');const p={nativeEvidence:{strict:{matched:3,conditionalPnlLamports:'10'},afterWindowFailedFeesLamports:'-1'}};assert.equal(nativeContext(p,'SOL'),'CONDITIONAL_NATIVE_NEGATIVE');assert.equal(nativeContext(p,'USDC'),'NATIVE_SOL_NOT_COMPARABLE')});
test('monitor preserves all token groups and highlights mixed candidate and native evidence',()=>{
 const profile=w=>({wallet:w,quotes:{SOL:{tier:'OBSERVED_POSITIVE_CANDIDATE',meanBuyEventRaw:'100',matchedSales:40,matchedFraction:.9,conditionalGrossReturn:.1}},nativeEvidence:w==='a'?{strict:{matched:3,conditionalPnlLamports:'-10'}}:null});
 const profiles=new Map(['a','b','c'].map(w=>[w,profile(w)]));
 const row=(wallet,eventKey,side='buy',mint='m')=>({wallet,eventKey,signature:'s'+eventKey,slot:110,mint,side,quoteSymbol:'SOL',baseRaw:'10',quoteRaw:'100'});
 const o=observeWindow([row('a','1'),row('b','2'),row('c','3','sell'),row('d','4','buy','other')],profiles,{lower:101,upper:132});
 const r=summarizeWindow(o,profiles);assert.equal(r.events,4);assert.equal(r.tokens.length,2);assert.equal(r.convergenceCandidates,1);assert.equal(r.nativeNegativeConvergenceCandidates,1);assert.equal(r.mixedFlowConvergenceCandidates,1);
 o.tokens[0].buyRaw='1';assert.throws(()=>summarizeWindow(o,profiles));
});

test('catch-up reports projection backlog and only waits on idle reads',()=>{
 assert.deepEqual(windowTiming(100,148,32,16),{projectionLagSlots:48,pendingEligibleWindows:1,caughtUpAtRead:false});
 assert.deepEqual(windowTiming(132,148,32,16),{projectionLagSlots:16,pendingEligibleWindows:0,caughtUpAtRead:true});
 assert.throws(()=>windowTiming(132,147,32,16));
 assert.equal(monitorDelayMs(true,10),25);assert.equal(monitorDelayMs(false,10),10000);
});
