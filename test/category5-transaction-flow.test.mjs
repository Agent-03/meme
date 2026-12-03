import test from 'node:test';
import assert from 'node:assert/strict';
import {transactionFlow} from '../mi/wallet-transaction-flow.mjs';
import {base58Encode} from '../mi/native-decoder.mjs';
const key=n=>base58Encode(Buffer.alloc(32,n)),w=key(1),b=key(2),q=key(3),source=key(4),pool=key(5),bv=key(6),qv=key(7),dest=key(8),root=key(9),payer=key(10),mint=key(11),ev=key(12),fee=key(13),TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',SOL='So11111111111111111111111111111111111111112';
function fixture(){
 const keys=[payer,w,b,q,source,pool,bv,qv,dest,root,mint,ev,fee],preBalances=keys.map(()=>10000),postBalances=[...preBalances],preTokenBalances=[],postTokenBalances=[];
 const add=(a,m,owner,x,y)=>{const i=keys.indexOf(a);for(const [list,n] of [[preTokenBalances,x],[postTokenBalances,y]])list.push({accountIndex:i,mint:m,owner,programId:TOKEN,uiTokenAmount:{amount:String(n),decimals:m===SOL?9:6}});if(m===SOL)postBalances[i]+=y-x};
 add(b,mint,w,0,0);add(q,SOL,w,0,0);add(source,mint,payer,100,0);add(bv,mint,pool,100,200);add(qv,SOL,pool,1000,902);add(dest,SOL,payer,0,97);add(fee,SOL,key(14),0,1);postBalances[0]-=5;
 const tr=(source,destination,authority,amount,stackHeight)=>({programId:TOKEN,stackHeight,parsed:{type:'transfer',info:{source,destination,authority,amount:String(amount)}}});
 const payload='abcd',ix={programId:root,stackHeight:1,accounts:keys},nested=[tr(source,b,payer,100,2),{programId:AMM,stackHeight:2,accounts:[w,b,q,pool]},tr(b,bv,w,100,3),tr(qv,q,pool,97,3),tr(qv,fee,pool,1,3),{programId:AMM,stackHeight:3,accounts:[ev],data:base58Encode(Buffer.from('e445a52e51cb9a1d'+payload,'hex'))},tr(q,dest,w,97,2)];
 const tx={transaction:{message:{accountKeys:keys.map((pubkey,i)=>({pubkey,signer:i===0})),instructions:[ix]}},meta:{err:null,fee:5,preBalances,postBalances,preTokenBalances,postTokenBalances,innerInstructions:[{index:0,instructions:nested}]}};
 const balance={tokenEvidencePartial:false,tokenDeltas:[{mint,decimals:6,accounts:[{address:b,preRaw:'0',postRaw:'0'}]},{mint:SOL,decimals:9,accounts:[{address:q,preRaw:'0',postRaw:'0'}]}]};
 const decoded={events:[{program:'pumpswap',name:'SellEvent',payload,fields:{user:w,pool,user_base_token_account:b,user_quote_token_account:q,base_amount_in:'100',quote_amount_out:'100',user_quote_amount_out:'97',lp_fee:'1',protocol_fee:'1',coin_creator_fee:'1',buyback_fee:'1',cashback:'0'}}]};
 return {tx,r:{balance},decoded,observed:[{program:'pumpswap',payload,mint,side:'sell',quoteSymbol:'SOL',baseRaw:'100',quoteRaw:'100'}],nested};
}
test('flow proves stable endpoint transfers without inferring trader profit; rejects amount and event mismatches',()=>{
 const {tx,r,decoded,observed,nested}=fixture(),run=()=>transactionFlow(tx,w,r,decoded,observed);
 const v=run();assert.equal(v.classification,'EXACT_FLAT_INTERMEDIARY_FLOW',v.reason);assert.equal(v.intermediateWsolRaw,'97');assert.equal(v.netProfitVerified,false);
 nested.at(-1).parsed.info.amount='96';assert.equal(run().classification,'FLOW_UNRESOLVED');nested.at(-1).parsed.info.amount='97';
 observed[0].baseRaw='99';assert.equal(run().classification,'FLOW_UNRESOLVED');
});
test('positive signed residual remains balance observation even with incomplete transfer reconciliation',()=>{
 const {tx,r,decoded,observed}=fixture();tx.transaction.message.accountKeys[1].signer=true;tx.meta.postBalances[1]+=10;
 const v=transactionFlow(tx,w,r,decoded,observed);assert.equal(v.classification,'SIGNED_POSITIVE_SOL_EQUIVALENT_RESIDUAL');assert.equal(v.residual.combinedLamportDelta,'10');assert.equal(v.netProfitVerified,false);
});
