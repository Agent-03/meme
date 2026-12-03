import test from 'node:test';
import assert from 'node:assert/strict';
import {complexEconomics} from '../mi/wallet-complex-economics.mjs';
import {base58Encode} from '../mi/native-decoder.mjs';
const k=n=>base58Encode(Buffer.alloc(32,n)),w=k(1),b=k(2),q=k(3),pool=k(4),bv=k(5),qv=k(6),bv2=k(7),qv2=k(8),pool2=k(9),root=k(10),venue2=k(11),fee=k(12),mint=k(13),tip=k(14),ev=k(15),SOL='So11111111111111111111111111111111111111112',SYS='11111111111111111111111111111111',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',T22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
function fixture(){
 const keys=[w,b,q,pool,bv,qv,bv2,qv2,pool2,root,venue2,fee,mint,tip,ev,SOL],preBalances=keys.map(()=>100000),postBalances=[...preBalances],preTokenBalances=[],postTokenBalances=[];
 const add=(a,m,o,x,y,program=TOKEN)=>{const i=keys.indexOf(a);for(const [list,n] of [[preTokenBalances,x],[postTokenBalances,y]])list.push({accountIndex:i,mint:m,owner:o,programId:program,uiTokenAmount:{amount:String(n),decimals:m===SOL?9:6}});if(m===SOL)postBalances[i]+=y-x};
 add(b,mint,w,0,0);add(q,SOL,w,1000,1020);add(bv,mint,pool,500,400);add(qv,SOL,pool,1000,1099);add(bv2,mint,pool2,100,200);add(qv2,SOL,pool2,1000,880);add(fee,SOL,k(16),0,1);postBalances[0]-=7;postBalances[keys.indexOf(tip)]+=2;
 const transfer=(source,destination,authority,amount,m)=>({programId:TOKEN,stackHeight:3,parsed:{type:'transferChecked',info:{source,destination,authority,mint:m,tokenAmount:{amount:String(amount),decimals:m===SOL?9:6}}}});
 const payload='abcd',nested=[{programId:AMM,stackHeight:2,accounts:[w,b,q,pool]},transfer(bv,b,pool,100,mint),transfer(q,qv,w,99,SOL),transfer(q,fee,w,1,SOL),{programId:AMM,stackHeight:3,accounts:[ev],data:base58Encode(Buffer.from('e445a52e51cb9a1d'+payload,'hex'))},{programId:venue2,stackHeight:2,accounts:keys},transfer(b,bv2,w,100,mint),transfer(qv2,q,pool2,120,SOL)];
 const tx={transaction:{message:{accountKeys:keys.map((pubkey,i)=>({pubkey,signer:i===0})),instructions:[{programId:root,stackHeight:1,accounts:keys},{programId:SYS,stackHeight:1,parsed:{type:'transfer',info:{source:w,destination:tip,lamports:2}}}]}},meta:{err:null,fee:5,preBalances,postBalances,preTokenBalances,postTokenBalances,innerInstructions:[{index:0,instructions:nested}]}};
 const decoded={events:[{program:'pumpswap',name:'BuyEvent',payload,fields:{user:w,pool,user_base_token_account:b,user_quote_token_account:q,base_amount_out:'100',quote_amount_in:'100',user_quote_amount_in:'97',lp_fee:'1',protocol_fee:'1',coin_creator_fee:'1',buyback_fee:'1',cashback:'0',ix_name:'buy_exact_quote_in_v2'}}]};
 const observed=[{wallet:w,program:'pumpswap',payload,mint,side:'buy',quoteSymbol:'SOL',baseRaw:'100',quoteRaw:'100',eventKey:'e1'}];
 return {tx,decoded,observed,r:{balance:{tokenEvidencePartial:false}},nested};
}
test('exact closed SOL cycle reconciles all token endpoints and deducts network and native payments once',()=>{
 const {tx,r,decoded,observed,nested}=fixture(),run=()=>complexEconomics(tx,w,r,decoded,observed);
 const v=run();assert.equal(v.graph.ownedExact,true);assert.equal(v.events.records[0].status,'EXACT_PARTICIPANT_LEG');assert.equal(v.cycle.status,'EXACT_OBSERVED_SOL_CYCLE');assert.equal(v.cycle.transactionNetLamports,'13');assert.equal(v.netProfitVerified,false);
 nested.at(-1).parsed.info.tokenAmount.amount='119';assert.notEqual(run().cycle.status,'EXACT_OBSERVED_SOL_CYCLE');
});
test('explicit Token-2022 fee uses gross debit and net credit; implicit residual stays unverified',()=>{
 const {tx,r,decoded,observed,nested}=fixture(),m=tx.meta,keys=tx.transaction.message.accountKeys.map(k=>k.pubkey),bi=keys.indexOf(b),vi=keys.indexOf(bv),v2=keys.indexOf(bv2);
 for(const row of [...m.preTokenBalances,...m.postTokenBalances])if([bi,vi,v2].includes(row.accountIndex))row.programId=T22;
 nested[1].programId=T22;nested[1].parsed.type='transferCheckedWithFee';nested[1].parsed.info.feeAmount={amount:'2',decimals:6};
 nested[6].programId=T22;nested[6].parsed.info.tokenAmount.amount='98';m.postTokenBalances.find(x=>x.accountIndex===v2).uiTokenAmount.amount='198';
 const run=()=>complexEconomics(tx,w,r,decoded,observed),v=run();assert.equal(v.fees.status,'EXPLICIT_FEE_RECONCILED');assert.equal(v.fees.explicitFees[0].creditRaw,'98');assert.notEqual(v.events.records[0].status,'EXACT_PARTICIPANT_LEG');
 nested[1].parsed.type='transferChecked';delete nested[1].parsed.info.feeAmount;const gap=run();assert.equal(gap.fees.status,'UNEXPLAINED_SHORTFALL');assert.equal(gap.fees.implicitCandidates[0].feeVerified,false);
});
test('duplicate event identity is not allocated twice and multi-asset vector preserves independent units',()=>{
 const {tx,r,decoded,observed}=fixture();decoded.events.push({...decoded.events[0]});const v=complexEconomics(tx,w,r,decoded,observed);assert.ok(v.events.records.every(e=>e.reason==='EVENT_CPI_AMBIGUOUS'));assert.notEqual(v.cycle.status,'EXACT_OBSERVED_SOL_CYCLE');assert.equal(v.assets.vector.length,2);assert.equal(v.assets.nonNativeAssetsPriced,false);assert.equal(v.assets.inventoryAdmission,false);
});

test('two distinct venue events bind independently and the transaction fee is never duplicated',()=>{
 const {tx,r,decoded,observed,nested}=fixture(),m=tx.meta,keys=tx.transaction.message.accountKeys.map(x=>x.pubkey),payload='cdef';
 nested[5].programId=AMM;nested[5].accounts=[w,b,q,pool2];
 nested.push({programId:AMM,stackHeight:3,accounts:[ev],data:base58Encode(Buffer.from('e445a52e51cb9a1d'+payload,'hex'))});
 decoded.events.push({program:'pumpswap',name:'SellEvent',payload,fields:{user:w,pool:pool2,user_base_token_account:b,user_quote_token_account:q,base_amount_in:'100',quote_amount_out:'123',user_quote_amount_out:'120',lp_fee:'1',protocol_fee:'1',coin_creator_fee:'1',buyback_fee:'1',cashback:'0'}});
 observed.push({wallet:w,program:'pumpswap',payload,mint,side:'sell',quoteSymbol:'SOL',baseRaw:'100',quoteRaw:'123',eventKey:'e2'});
 const run=()=>complexEconomics(tx,w,r,decoded,observed),v=run();
 assert.equal(v.events.status,'ALL_EVENT_LEGS_RECONCILED');assert.equal(v.events.records.length,2);assert.equal(v.events.transactionNetworkFeeLamports,'5');assert.equal(v.events.feeAllocatedToEvents,false);assert.equal(v.cycle.transactionNetLamports,'13');
 tx.transaction.message.instructions[1].parsed.info.lamports=25;m.postBalances[0]-=23;m.postBalances[keys.indexOf(tip)]+=23;
 const loss=run();assert.equal(loss.cycle.status,'EXACT_OBSERVED_SOL_CYCLE');assert.equal(loss.cycle.transactionNetLamports,'-10');assert.equal(loss.cycle.positive,false);
});
test('nonpayer flat intermediary has an exact event leg but no cycle or wallet-profit admission',()=>{
 const {tx,r,decoded,observed,nested}=fixture(),msg=tx.transaction.message,m=tx.meta,ti=msg.accountKeys.findIndex(x=>x.pubkey===tip),qi=msg.accountKeys.findIndex(x=>x.pubkey===q),v2=msg.accountKeys.findIndex(x=>x.pubkey===qv2);
 nested.at(-1).parsed.info.tokenAmount.amount='100';m.postTokenBalances.find(x=>x.accountIndex===qi).uiTokenAmount.amount='1000';m.postTokenBalances.find(x=>x.accountIndex===v2).uiTokenAmount.amount='900';m.postBalances[qi]-=20;m.postBalances[v2]+=20;
 msg.instructions.pop();m.postBalances[0]=m.preBalances[0];m.postBalances[ti]=m.preBalances[ti]-5;
 for(const a of [msg.accountKeys,m.preBalances,m.postBalances])[a[0],a[ti]]=[a[ti],a[0]];
 msg.accountKeys[0].signer=true;msg.accountKeys[ti].signer=false;
 const v=complexEconomics(tx,w,r,decoded,observed);assert.equal(v.intermediary.status,'RECONCILED_FLAT_INTERMEDIARY_ACTIVITY');assert.equal(v.cycle.status,'UNRESOLVED');assert.equal(v.netProfitVerified,false);
});

test('repeated single signer authority is preserved; mismatched and ambiguous authority representations fail closed',()=>{
 const {tx,r,decoded,observed,nested}=fixture(),z=nested[6].parsed.info,run=()=>complexEconomics(tx,w,r,decoded,observed);
 delete z.authority;z.multisigAuthority=w;z.signers=[w];
 const v=run();assert.equal(v.cycle.status,'EXACT_OBSERVED_SOL_CYCLE');assert.equal(v.graph.transfers.find(l=>l.source===b).authorityEncoding,'REPEATED_SINGLE_SIGNER');
 z.signers=[pool];const mismatch=run();assert.notEqual(mismatch.cycle.status,'EXACT_OBSERVED_SOL_CYCLE');assert.ok(mismatch.graph.tokenIssues.some(i=>i.blocker==='TOKEN_AUTHORITY_REPRESENTATION_UNSUPPORTED'));
 z.signers=[w];z.authority=w;assert.notEqual(run().cycle.status,'EXACT_OBSERVED_SOL_CYCLE');
});
