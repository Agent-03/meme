import test from 'node:test';
import assert from 'node:assert/strict';
import {qualificationShape,groupQualification} from '../mi/wallet-qualification-research.mjs';
test('qualification diagnostics preserve rejected identities and distinguish overlapping proof gaps',()=>{
 const wallet='w',pump='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
 const tx={meta:{innerInstructions:[{index:0,instructions:[{programId:pump,stackHeight:2}]}],preBalances:[10,1],postBalances:[8,2]},transaction:{message:{accountKeys:[{pubkey:wallet,signer:true},{pubkey:'a'}],instructions:[{programId:'executor'}]}}};
 const r={status:'ACCOUNT_CHANGES_ONLY',qualificationReason:'OWNED_ACCOUNT_LAMPORT_CHANGE',balance:{tokenDeltas:[{mint:'m',delta:'1',accounts:[{address:'a'}]}],tokenEvidencePartial:false},walletAndTouchedTokenAccountsLamportDelta:'-1'};
 const decoded={events:[{program:'pumpfun',name:'TradeEvent',fields:{user:wallet}}]};
 const shape=qualificationShape(tx,wallet,r,decoded,[{program:'pumpfun',quoteSymbol:'SOL'}]);
 assert.equal(shape.ownedLamportChangeCount,1);assert.equal(shape.nestedVenueCalls[0].outerProgram,'executor');assert.deepEqual(shape.issues,[]);
 const other=qualificationShape(tx,wallet,{...r,balance:null}, {...decoded,truncated:true},[{program:'pumpfun',quoteSymbol:'SOL'}]);
 assert(other.issues.includes('BALANCE_EVIDENCE_ABSENT'));assert(other.issues.includes('DECODER_TRUNCATED'));
 const g=groupQualification([{shape,witness:{wallet,signature:'s'}},{shape,witness:{wallet,signature:'t'}},{shape:other,witness:{wallet:'v',signature:'u'}}]);
 assert.equal(g.participantRecords,3);assert.equal(g.reasons[0].count,3);assert.equal(g.reasons[0].wallets,2);assert.equal(g.shapes[0].count,2);
});
