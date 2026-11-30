import test from 'node:test';
import assert from 'node:assert/strict';
import {fingerprint,compareFingerprints} from '../mi/wallet-fingerprint.mjs';
import {accountObservedTrades} from '../mi/wallet-accounting.mjs';
import {WalletStore} from '../mi/wallet-store.mjs';
const base=1795998589000;
// Actual 17 receipts from the 2026-11-30 exported wallet profile.
// Mint identifiers replaced by local labels; slots/times, direction,
// raw quantities and observed USD amounts preserved. No launch age in export.
const observed=[
[475560711,43,44375,'A','buy','982056153087','246913579',17.58217251121003],
[475560710,43,44018,'B','buy','5819213928308','246913579',17.58217251121003],
[475560707,42,43297,'C','buy','1504848731321','246913579',17.58217251121003],
[475560699,40,41452,'C','sell','1575186285365','254073000',18.09197912294919],
[475560696,40,40801,'A','sell','1390546110147','340039124',24.213437604129254],
[475560686,38,39072,'D','sell','2372508256914','224193006',15.964290515179584],
[475560657,31,32572,'E','buy','1823401766327','246913579',17.58217251121003],
[475560644,29,29832,'F','buy','3756426367133','246913579',17.58217251121003],
[475560635,27,28156,'G','buy','2631804628268','246913579',17.58217251121003],
[475560633,26,27610,'H','buy','3186259360989','246913579',17.58217251121003],
[475560619,23,24236,'E','sell','2361193844334','249711592',17.781412858597356],
[475560607,20,21668,'H','sell','3907974314383','248794438',17.716104340885796],
[475560598,18,19656,'F','sell','2757767792188','180460588',12.850201283139631],
[475560584,15,16932,'F','buy','2757767792188','246913579',17.58217251121003],
[475560575,14,14663,'I','sell','5919015208751','238423137',16.97758682359816],
[475560573,13,14304,'J','buy','3106733895877','246913579',17.58217251121003],
[475560515,0,1135,'D','buy','2372508256914','246913579',17.58217251121003]
].map(([slot,t,received,mint,side,baseRaw,quoteRaw,grossUsd],i)=>({slot,chainAt:base+t*1000,receivedAt:base+received,mint,side,baseRaw,quoteRaw,grossUsd,segment:'s',signature:'tx'+i,eventKey:'e'+i,quoteSymbol:'SOL',quoteDecimals:9}));
const calc=rows=>fingerprint(rows,accountObservedTrades(rows));
test('actual exported participant fingerprint matches all 17 observed receipts',()=>{
 const b=calc(observed);
 assert.equal(b.observations,17);assert.equal(b.frequency.distinctTransactions,17);
 assert.equal(b.frequency.observedSpanSeconds,43);
 assert.equal(b.fixedSizing.byQuote[0].modalRaw,'246913579');
 assert.equal(b.fixedSizing.byQuote[0].modalCount,10);
 assert.equal(b.fixedSizing.byQuote[0].modalShare,1);
 assert.equal(b.fixedSizing.byQuote[0].fixedSizeEvidence,true);
 assert.equal(b.diversification.distinctMints,10);
 assert.equal(b.holding.samples,2);assert.equal(b.holding.median,20.5);
 assert.equal(b.entryTiming.samples,0);assert.equal(b.entryTiming.unknownBuys,10);
 assert.equal(b.profitability.grossPnlUsd,-6.349854);
 assert.equal(b.profitability.unmatchedSells,5);
 assert.equal(b.patterns.threeTradeMotifs.find(x=>x.pattern==='BSB').count,1);
 assert.ok(Math.abs(b.capital.pricedBuyUsd-175.8217251121003)<1e-8);
 assert.equal(b.ownershipInferred,false);assert.equal(b.profitability.netProfitVerified,false);
});
test('entry age only uses causal launch evidence, never first seen or future evidence',()=>{
 const r=observed[0],launch={source:'NATIVE_CREATE_EVENT',chainAt:r.chainAt-15000,receivedAt:r.receivedAt-10,slot:r.slot-2};
 const a=calc([{...r,launchEvidence:launch},{...observed[1],launchEvidence:{...launch,receivedAt:observed[1].receivedAt+1}},
 {...observed[2],launchEvidence:{...launch,slot:observed[2].slot+1}},{...observed[6],launchEvidence:{...launch,source:'FIRST_SEEN'}}]);
 assert.equal(a.entryTiming.samples,1);assert.equal(a.entryTiming.median,15);assert.equal(a.entryTiming.unknownBuys,3);
});
test('holding excludes unknown inventory and same-slot order, spans do not cross gaps',()=>{
 const r=observed[16],s=observed[5];
 const gap=calc([r,{...s,segment:'other'}]);assert.equal(gap.holding.samples,0);assert.equal(gap.frequency.transactionsPerMinute,null);
 const amb=calc([r,{...s,slot:r.slot}]);assert.equal(amb.holding.samples,0);assert.equal(amb.patterns.ambiguousSequences,1);
 const multi=calc([r,{...r,eventKey:'extra',mint:'other'},s]);
 assert.equal(multi.frequency.distinctTransactions,2);
 assert.equal(multi.frequency.observedSpanSeconds,38);
});
test('sizes stay quote-specific and missing prices do not fabricate capital metrics',()=>{
 const a=calc([observed[0],{...observed[1],quoteSymbol:'USDC',quoteDecimals:6,grossUsd:null}]);
 assert.equal(a.fixedSizing.byQuote.length,2);assert.equal(a.fixedSizing.byQuote[0].fixedSizeEvidence,false);
 assert.equal(a.capital.grossBuyUsdPerObservedMinute,null);assert.equal(a.diversification.buyCapitalHhi,null);
});
test('similarity is descriptive, minimum sample gated, missing dimensions omitted',()=>{
 const a=calc(observed),b=calc(observed.map(r=>({...r,mint:'other-'+r.mint})));
 const c=compareFingerprints(a,b);assert.equal(c.similarity,1);assert.ok(c.dimensions>=4);
 assert.equal(c.ownershipInferred,false);assert.equal(c.coordinationVerified,false);
 assert.equal(compareFingerprints(a,calc(observed.slice(0,3))),null);
 assert.ok(!c.components.some(p=>p.name==='entry_age_median'));
});
test('SQLite profile exposes fingerprint and bounded similarity without new RPC',()=>{
 const store=new WalletStore({file:':memory:',now:()=>base});
 const addr='5'.repeat(44),other='6'.repeat(44),pair='7'.repeat(44);
 try{
  store.setConnected(true);
  for(const [w,prefix] of [[addr,'a'],[other,'b']])for(const [i,r] of observed.entries()){
   assert.equal(store.observe({...r,wallet:w,segment:store.segment,pair,mint:'8'.repeat(43)+(r.mint==='I'?'K':r.mint),
    program:'pumpfun',signature:'3'.repeat(86)+'123456789ABCDEFGH'[i]+'4',eventKey:prefix+r.eventKey}),true,`fixture receipt ${prefix}${i} must satisfy native ledger validation`);
  }
  const p=store.profile(addr);assert.equal(p.behavior.fixedSizing.byQuote[0].modalCount,10);
  assert.equal(p.behavior.holding.median,20.5);assert.equal(p.matchedHoldingSeconds,undefined);
  const result=store.similar(addr);assert.equal(result.candidatesExamined,1);
  assert.equal(result.matches[0].wallet,other);assert.equal(result.matches[0].similarity,1);
  assert.equal(result.matches[0].ownershipInferred,false);
 }finally{store.close()}
});
