import test from 'node:test';
import assert from 'node:assert/strict';
import {TradeDeduplicator,normalizeTrade,rollup} from '../market.mjs';
import {paperEntryAssessment,DEFAULT_PAPER_RULES} from '../paper.mjs';

test('one missing sell quantity makes sell volume unknown, never synthetic zero',()=>{
 const at=100000;
 const trades=[
  {at:at-200,side:'buy',wallet:'A',sol:2.0,capSol:60},
  {at:at-170,side:'buy',wallet:'B',sol:1.5,capSol:61},
  {at:at-120,side:'sell',wallet:'S',sol:null,capSol:60}
 ];
 const m=rollup(trades,5000,at);
 assert.equal(m.buySol,3.5);
 assert.equal(m.sellSol,null);
 assert.equal(m.totalSol,null);
 assert.equal(m.solImbalance,null);
 assert.equal(m.volumeComplete,false);
 assert.equal(m.missingSellVolumeMessages,1);
 assert.equal(m.partial,true);
 const valid=rollup(trades.slice(0,2),5000,at);
 assert.equal(valid.buySol,3.5);
 assert.equal(valid.sellSol,0);
 assert.equal(valid.volumeComplete,true);
});
test('a missing BUY quantity does not get treated as complete buy volume',()=>{
 const m=rollup([{at:100,side:'buy',sol:1,wallet:'A'},
  {at:110,side:'buy',sol:null,wallet:'B'},
  {at:120,side:'sell',sol:.25,wallet:'S'}],5000,1000);
 assert.equal(m.buySol,null);
 assert.equal(m.sellSol,.25);
 assert.equal(m.missingBuyVolumeMessages,1);
 assert.equal(m.volumeComplete,false);
});
test('paper fast and standard routes reject incomplete 3s/5s trade coverage',()=>{
 const metrics={
  coverageConfirmed:true,volumeComplete3s:false,volumeComplete5s:false,
  buySol3s:1.8,buySol5s:3.5,sellSol3s:0,sellSol5s:0,
  netSol3s:1.8,uniqueBuyers3s:3,uniqueBuyers5s:3,buys5s:5,
  buyWalletConcentration5s:.3,drawdownFromObservedPeakPct:0,
  buySolPrevious3s:.5
 };
 const x={mint:'ABC',now:10000,isNewTrade:true,tradeSide:'buy',
  tracking:true,stage:'SAMPLING',entryDismissed:false,
  fdvUsd:6400,launchAt:9000,quoteAt:9900,lastTradeAt:10000,
  intelligence:{state:'POTENTIAL_RUNNER',metrics}};
 const a=paperEntryAssessment(x,DEFAULT_PAPER_RULES);
 assert.equal(a.eligible,false);
 assert.ok(a.normalFailures.includes('STANDARD_INCOMPLETE_VOLUME'));
 assert.ok(a.fastFailures.includes('FAST_INCOMPLETE_VOLUME'));
});
test('standard entry cannot be confirmed by a SELL even if old buying remains in window',()=>{
 const metrics={coverageConfirmed:true,volumeComplete3s:true,volumeComplete5s:true,
  buySol3s:1,buySol5s:2,netSol3s:.75,uniqueBuyers3s:4,
  buyWalletConcentration5s:.25,buySolPrevious3s:.5};
 const x={now:10000,isNewTrade:true,tradeSide:'sell',tracking:true,
  entryDismissed:false,stage:'SAMPLING',fdvUsd:6500,launchAt:9000,
  quoteAt:9800,lastTradeAt:10000,intelligence:{state:'POTENTIAL_RUNNER',metrics}};
 const a=paperEntryAssessment(x,{...DEFAULT_PAPER_RULES,fastVolumeEnabled:false});
 assert.equal(a.eligible,false);
 assert.ok(a.normalFailures.includes('STANDARD_REQUIRES_NEW_BUY_TRADE'));
});
test('replayed identical provider event counts once, even if retransmitted after a new trade',()=>{
 const d=new TradeDeduplicator({ttlMs:300000,maxEntries:200});
 const e={mint:'M',txType:'buy',signature:'TXSIG',traderPublicKey:'W',
  solAmount:1.2,tokenAmount:990,marketCapSol:50};
 const a=normalizeTrade(e,1000);
 assert.equal(d.isDuplicate(e.mint,a,e,1000),false);
 assert.equal(d.isDuplicate(e.mint,a,e,1100),true);
 const other={...e,tokenAmount:991};
 assert.equal(d.isDuplicate(e.mint,normalizeTrade(other,1200),other,1200),false);
 assert.equal(d.isDuplicate(e.mint,a,e,1300),true);
 assert.equal(d.status().duplicatesSkipped,2);
});
test('signature alone does not conflate different legitimate trades in one transaction',()=>{
 const d=new TradeDeduplicator();
 const base={txType:'buy',signature:'MULTI',traderPublicKey:'A',
  solAmount:1,tokenAmount:100,marketCapSol:50};
 const variations=[
  {...base,txType:'sell'},
  {...base,traderPublicKey:'B'},
  {...base,solAmount:2},
  {...base,tokenAmount:101},
  {...base,marketCapSol:51},
  {...base,instructionIndex:3}
 ];
 assert.equal(d.isDuplicate('M',normalizeTrade(base),base,100),false);
 for(const e of variations)
  assert.equal(d.isDuplicate('M',normalizeTrade(e),e,101),false);
});
test('unsigned events remain distinct; bounded dedup expires old signatures',()=>{
 const d=new TradeDeduplicator({ttlMs:1000,maxEntries:2});
 const unsigned={side:'buy',wallet:'A',sol:1,tokenAmount:10,capSol:50,signature:''};
 assert.equal(d.isDuplicate('M',unsigned,{},100),false);
 assert.equal(d.isDuplicate('M',unsigned,{},100),false);
 const e={...unsigned,signature:'S1'};
 assert.equal(d.isDuplicate('M',e,{},100),false);
 assert.equal(d.isDuplicate('M',e,{},150),true);
 assert.equal(d.isDuplicate('M',e,{},1101),false);
 assert.equal(d.seen.size<=2,true);
});
