import test from 'node:test';
import assert from 'node:assert/strict';
import {behaviorResearch,feeEconomics} from '../mi/wallet-behavior-research.mjs';
test('fixed-window behavior preserves unknown sales, empty blocks and concentration',()=>{
 const sale=(signature,slot,classification,pnl)=>({signature,slot,transactionIndex:0,account:'a',mint:'m',quantityRaw:'1',proceedsLamports:'10',classification,conditionalPnlLamports:pnl,holdingSeconds:5});
 const full=sale('s',1,'FULL_KNOWN_ACCOUNT_FIFO','4'),unknown=sale('t',2,'UNKNOWN_BASIS',null);
 const b=sale('u',3,'FULL_KNOWN_ACCOUNT_FIFO','-1');
 const rows=[{wallet:'a',original:full,strict:full},{wallet:'a',original:unknown,strict:unknown},{wallet:'b',original:b,strict:b}];
 const base={wallets:[{wallet:'a',providerTransactions:2,matchedCanonical:2,externalPaymentSensitivity:{includingPayments:{outcomes:[{...unknown,classification:full.classification}]},excludingPayments:{outcomes:[{...unknown,classification:full.classification,proceedsLamports:'11'}]}}},{wallet:'b',providerTransactions:1,matchedCanonical:1},{wallet:'c',providerTransactions:0,matchedCanonical:0}]};
 const activity=new Map([['a',[{signature:'s',slot:1,blockTime:100},{signature:'t',slot:2,blockTime:101}]],['b',[{signature:'u',slot:3,blockTime:102}]]]);
 const r=behaviorResearch({rows,base:{slotWindow:{lower:1,upper:8}}},base,activity);
 assert.equal(r.selectedWallets,3);assert.equal(r.matchedSales,2);assert.equal(r.conditionalPnlLamports,'3');
 assert.equal(r.originalStrictUnmatchedWithAnyRetainedScenario,1);assert.equal(r.originalStrictUnmatchedWithoutRetainedScenario,0);
 assert.equal(r.concentration.withoutLargestWalletConditionalPnlLamports,'-1');assert.equal(r.blocks[3].originalSales,0);
 assert.equal(r.wallets[2].matchedFraction,null);assert.equal(r.systematicTraderVerified,false);
 assert.throws(()=>behaviorResearch({rows:[...rows,rows[0]],base:{slotWindow:{lower:1,upper:8}}},base,activity));
});

test('failed fee economics attributes only explicit signed payer and never deducts successful fees twice',()=>{
 const matched=[{strict:{conditionalPnlLamports:'100'}}];
 const f={signature:'f',slot:1,feePayer:true,feePayerSigner:true,networkFeeLamports:'20',failed:true,failureShape:{outerInstructionIndex:1,outerProgram:'p',error:{Custom:1}}};
 const a=[f,{...f,signature:'s',failed:false,networkFeeLamports:'30'},{...f,signature:'other',feePayer:false,networkFeeLamports:'999'}];
 const r=feeEconomics(a,matched);
 assert.equal(r.observedFailedFeesLamports,'20');
 assert.equal(r.observedSuccessfulFeesLamports,'30');
 assert.equal(r.observedTotalFeesLamports,'50');
 assert.equal(r.matchedAfterAllObservedWindowFailedFeesLamports,'80');
 assert.equal(r.failureShapes[0].transactions,1);
 assert.equal(feeEconomics([...a,{...f,signature:'unknown',feePayerSigner:false}],matched).matchedAfterAllObservedWindowFailedFeesLamports,null);
 assert.equal(feeEconomics(a,[]).matchedAfterAllObservedWindowFailedFeesLamports,null);
});
