import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {WalletStore} from '../mi/wallet-store.mjs';
import {accountObservedTrades} from '../mi/wallet-accounting.mjs';
// Deterministic accounting fixtures, not evidence of live strategy returns.
const wallet='5'.repeat(44),mint='6'.repeat(44),pair='7'.repeat(44),signature='3'.repeat(88);
const NOW=1800000000000;
const trade=(n,side,qty,usd,extra={})=>({eventKey:'e'+n,wallet,mint,pair,signature,slot:n,chainAt:NOW+n,receivedAt:NOW+n,
 program:'pumpfun',segment:'s1',side,baseRaw:String(qty),quoteRaw:'1000000000',quoteSymbol:'SOL',grossUsd:usd,...extra});
test('FIFO allocates exact raw units, remaining basis and matched gross proceeds',()=>{
 const x=accountObservedTrades([trade(1,'buy',1000000,10),trade(2,'buy',1000000,20),trade(3,'sell',1500000,45)],{marks:{[mint]:{segment:'s1',priceUsd:30}}});
 assert.equal(x.observedGrossPnlUsd,25);assert.equal(x.observedMatchedCostUsd,20);
 assert.equal(x.positions[0].remainingObservedRaw,'500000');
 assert.equal(x.positions[0].observedOpenBasisUsd,10);
 assert.equal(x.observedUnrealizedGrossUsd,5);
 assert.equal(x.observedWinRate,1);assert.equal(x.netProfitVerified,false);
 assert.equal(x.classification,'INSUFFICIENT_MATCHED_SAMPLE');
});
test('opening inventory unknown, oversells, gaps, missing USD and slot ordering fail closed',()=>{
 const x=accountObservedTrades([trade(1,'sell',100,100),trade(2,'buy',100,10),trade(3,'sell',101,500)]);
 assert.equal(x.unmatchedSells,2);assert.equal(x.observedGrossPnlUsd,null);
 const gap=accountObservedTrades([trade(1,'buy',100,10),trade(2,'sell',100,100,{segment:'s2'})]);
 assert.equal(gap.unmatchedSells,1);assert.equal(gap.observedGrossPnlUsd,null);
 const noUsd=accountObservedTrades([trade(1,'buy',100,null),trade(2,'sell',100,50)]);
 assert.equal(noUsd.unpricedMatches,1);assert.equal(noUsd.observedGrossPnlUsd,null);
 const ambiguous=accountObservedTrades([trade(1,'buy',100,10),trade(2,'sell',100,20,{slot:1})]);
 assert.equal(ambiguous.ambiguousGroups,1);assert.equal(ambiguous.observedGrossPnlUsd,null);
 const noMark=accountObservedTrades([trade(1,'buy',100,10)],{marks:{[mint]:{segment:'s2',priceUsd:1}}});
 assert.equal(noMark.observedUnrealizedGrossUsd,null);
});
test('raw quantities above safe integer range are accounted without float inventory rounding',()=>{
 const x=accountObservedTrades([trade(1,'buy','9007199254740993',90),trade(2,'sell','9007199254740992',100)]);
 assert.equal(x.positions[0].remainingObservedRaw,'1');
 assert.equal(x.observedGrossPnlUsd,10.000001);
});
test('wallet receipts persist, deduplicate across restart, and do not match across segments',()=>{
 const dir=mkdtempSync(join(tmpdir(),'mi4-wallet-'));const file=join(dir,'wallet.sqlite');let db;
 try{
  db=new WalletStore({file,now:()=>NOW});
  db.setConnected(true);const segment=db.segment;
  const buy=trade(1,'buy',100,10,{segment});
  assert.equal(db.observe(buy),true);assert.equal(db.observe(buy),false);
  assert.equal(db.observe(trade(2,'buy',0,10,{segment})),false);
  assert.equal(db.observe(trade(3,'sell',50,15,{segment})),true);
  assert.equal(db.status().receipts,2);assert.equal(db.list().wallets[0].buys,1);
  assert.equal(db.profile(wallet).observedGrossPnlUsd,10);
  assert.equal(db.tokenParticipants(mint).participants[0].observations,2);
  db.close();db=null;
  db=new WalletStore({file,now:()=>NOW+1000});db.setConnected(true);
  assert.notEqual(db.segment,segment);
  assert.equal(db.observe({...buy,segment:db.segment}),false);
  assert.equal(db.observe(trade(4,'sell',50,25,{segment:db.segment})),true);
  const profile=db.profile(wallet);
  assert.equal(profile.observedGrossPnlUsd,10);assert.equal(profile.unmatchedSells,1);
  assert.equal(profile.observations,3);assert.equal(db.status().segments,2);
  db.setConnected(false);assert.equal(db.observe(trade(5,'buy',10,5,{segment:db.segment})),false);
 }finally{db?.close();rmSync(dir,{recursive:true,force:true})}
});
test('out of order receipt insertion yields same accounting sorted by chain slot',()=>{
 const a=trade(1,'buy',100,10),b=trade(2,'sell',100,12);
 assert.deepEqual(accountObservedTrades([a,b]),accountObservedTrades([b,a]));
});
