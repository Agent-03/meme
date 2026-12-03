import test from 'node:test';
import assert from 'node:assert/strict';
import {replayAccountInventory as replay} from '../mi/wallet-account-inventory.mjs';
const rec=(i,pre,post,side=null,cash='100',account='a',extra={})=>({signature:'s'+i,slot:i,transactionIndex:0,blockTime:100+i,status:side?'SINGLE_SWAP_CASH_FLOW_CANDIDATE':'ACCOUNT_CHANGES_ONLY',balance:{tokenEvidencePartial:false,tokenDeltas:[{mint:'m',delta:String(post-pre),accounts:[{address:account,preRaw:String(pre),postRaw:String(post)}]}]},trade:side?{mint:'m',side,baseRaw:String(Math.abs(post-pre)),cashLamports:cash}:null,...extra});
test('unknown opening is consumed before known purchases; mixed sales excluded',()=>{
 const l=replay([rec(1,100,150,'buy','500'),rec(2,150,30,'sell','1200'),rec(3,30,0,'sell','600')]);
 assert.equal(l.qualifiedBuys,1);assert.equal(l.mixedBasisSales,1);assert.equal(l.fullyMatchedSales,1);assert.equal(l.outcomes[0].knownBasisQuantityRaw,'20');assert.equal(l.outcomes[0].conditionalPnlLamports,null);assert.equal(l.conditionalMatchedPnlLamports,'300');assert.equal(l.positions[0].observedRaw,'0');assert.equal(l.netProfitVerified,false);
});
test('unclassified movements invalidate known basis, not observed quantity',()=>{
 const l=replay([rec(1,0,10,'buy'),rec(2,10,20),rec(3,20,0,'sell','500')]);
 assert.equal(l.unknownBasisSales,1);assert.equal(l.fullyMatchedSales,0);assert.equal(l.conditionalMatchedPnlLamports,null);
});
test('missing evidence and discontinuity do not preserve known costs',()=>{
 const l=replay([rec(1,0,10,'buy'),{slot:2,signature:'missing',status:'MISSING_TRANSACTION'},rec(3,10,0,'sell')]);assert.equal(l.unknownBasisSales,1);assert.equal(l.partialEvidenceBarriers,1);
 const d=replay([rec(1,0,10,'buy'),rec(2,12,0,'sell')]);assert.equal(d.continuityResets,1);assert.equal(d.fullyMatchedSales,0);
});
test('account-local sale cannot consume another account purchase',()=>{
 const l=replay([rec(1,0,10,'buy'),rec(2,10,0,'sell','500','b')]);assert.equal(l.unknownBasisSales,1);assert.equal(l.positions.find(p=>p.account==='a').knownBasisRaw,'10');
});
test('failed transactions preserve basis; same-slot ambiguous order fails closed',()=>{
 const l=replay([rec(1,0,10,'buy'),{slot:2,signature:'f',status:'FAILED_TRANSACTION'},rec(3,10,0,'sell','200')]);assert.equal(l.conditionalMatchedPnlLamports,'100');
 const a=replay([rec(1,0,10,'buy'),{...rec(2,10,0,'sell'),slot:1}]);assert.equal(a.fullyMatchedSales,0);assert.equal(a.ambiguousOrderBarriers,2);
});
test('excluded external transfers and invalid token delta cannot generate profit',()=>{
 const l=replay([rec(1,0,10,'buy','100','a',{status:'SWAP_WITH_EXTERNAL_TRANSFERS'}),rec(2,10,0,'sell')]);assert.equal(l.unknownBasisSales,1);
 const bad=rec(1,0,10,'buy');bad.balance.tokenDeltas[0].delta='11';assert.throws(()=>replay([bad]),/conservation/);
});
