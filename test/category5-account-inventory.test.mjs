import test from 'node:test';
import assert from 'node:assert/strict';
import {replayAccountInventory as replay,replayExternalPaymentSensitivity as sensitivity,compareTargetPaymentRecovery} from '../mi/wallet-account-inventory.mjs';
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

test('external payments are separate scenarios with identical matched quantities and strict ledger unchanged',()=>{
 const wallet='1'.repeat(32),destination='2'.repeat(32);
 const external=(i,pre,post,side,cash,amount)=>{const r=rec(i,pre,post,side,cash);return {...r,wallet,status:'SWAP_WITH_EXTERNAL_TRANSFERS',qualificationReason:'EXPLICIT_EXTERNAL_TRANSFER',walletAndTouchedTokenAccountsLamportDelta:(side==='buy'?'-':'')+cash,externalNativeTransferLamports:amount,externalNativeTransfers:[{destination,lamports:amount}],trade:{...r.trade,executionMode:'DIRECT',externalTransferLamports:amount}}};
 const records=[external(1,0,10,'buy','120','20'),external(2,10,0,'sell','160','10')];
 const r=sensitivity(records);
 assert.equal(replay(records).fullyMatchedSales,0);
 assert.equal(r.admittedPaymentRecords,2);assert.equal(r.observedAdmittedExternalLamports,'30');
 assert.equal(r.includingPayments.conditionalMatchedPnlLamports,'40');assert.equal(r.excludingPayments.conditionalMatchedPnlLamports,'70');
 assert.equal(r.matchedPaymentSensitivityLamports,'30');assert.equal(r.netProfitVerified,false);assert.equal(records[0].status,'SWAP_WITH_EXTERNAL_TRANSFERS');
 records[0].externalNativeTransfers[0].destination=wallet;
 const bad=sensitivity(records);assert.equal(bad.rejectedPaymentRecords,1);assert.equal(bad.includingPayments.fullyMatchedSales,0);
 records[0].externalNativeTransfers[0].destination=destination;records[0].externalNativeTransfers[0].lamports='21';
 assert.equal(sensitivity(records).rejectedPaymentRecords,1);
 records[0].externalNativeTransfers[0].lamports='20';records[0].walletAndTouchedTokenAccountsLamportDelta='-119';
 assert.equal(sensitivity(records).rejectedPaymentRecords,1);
});

test('target basis diagnostics identify unknown lot source without altering strict FIFO',()=>{
 const a=rec(1,0,10,'buy','100','a');
 const b=rec(2,10,20,null,'100','a',{qualificationReason:'EVENT_OR_BALANCE_PROOF_INCOMPLETE'});
 const c=rec(3,20,25,'buy','50','a');
 const d=rec(4,0,10,'buy','100','b');
 const e=rec(5,25,0,'sell','300','a');
 const rows=[a,b,c,d,e],plain=replay(rows),traced=replay(rows,{traceAccount:{account:'a',mint:'m'}});
 assert.equal(traced.qualifiedBuys,3);assert.equal(traced.targetTrace.qualifiedBuys,2);
 assert.equal(traced.targetTrace.unqualifiedMovements,1);
 assert.equal(traced.targetTrace.firstObservation.preRaw,'0');
 assert.equal(traced.outcomes[0].classification,'MIXED_UNKNOWN_BASIS');
 assert.equal(traced.outcomes[0].unknownBasisOrigins[0].signature,'s2');
 assert.equal(traced.outcomes[0].unknownBasisOrigins[0].quantityRaw,'20');
 assert.equal(traced.outcomes[0].unknownBasisOrigins[0].qualificationReason,'EVENT_OR_BALANCE_PROOF_INCOMPLETE');
 assert.equal(traced.conditionalMatchedPnlLamports,plain.conditionalMatchedPnlLamports);
 const opening=replay([rec(1,10,0,'sell')],{traceAccount:{account:'a',mint:'m'}});
 assert.equal(opening.outcomes[0].unknownBasisOrigins[0].reason,'NONZERO_FIRST_OBSERVED_BALANCE');
});

test('target payment comparison never counts strict recoveries or changed sale identity',()=>{
 const original={signature:'s',slot:5,transactionIndex:1,account:'a',mint:'m',quantityRaw:'10',proceedsLamports:'160',classification:'UNKNOWN_BASIS'};
 const a={...original,classification:'FULL_KNOWN_ACCOUNT_FIFO',conditionalPnlLamports:'40'};
 const b={...a,proceedsLamports:'170',conditionalPnlLamports:'70'};
 const scenarios={includingPayments:{outcomes:[a]},excludingPayments:{outcomes:[b]}};
 const x=compareTargetPaymentRecovery([original],[original],scenarios);
 assert.equal(x.scenarioMatched,1);assert.equal(x.includingPnlLamports,'40');assert.equal(x.excludingPnlLamports,'70');
 assert.equal(compareTargetPaymentRecovery([original],[a],scenarios).compared,0);
 assert.equal(compareTargetPaymentRecovery([original],[original],{...scenarios,excludingPayments:{outcomes:[{...b,quantityRaw:'11'}]}}).scenarioMatched,0);
 assert.equal(compareTargetPaymentRecovery([original],[original],{...scenarios,includingPayments:{outcomes:[{...a,proceedsLamports:'161'}]}}).identityMismatches,1);
});
