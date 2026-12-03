import test from 'node:test';
import assert from 'node:assert/strict';
import {base58Encode} from '../mi/native-decoder.mjs';
import {passThroughSell} from '../mi/wallet-routing-research.mjs';
test('transaction-local pass through needs exact incoming and outgoing quantities and no inventory change',()=>{
 const k=n=>base58Encode(Buffer.alloc(32,n)),w=k(1),payer=k(2),b=k(3),q=k(4),mint=k(5),root=k(6),next=k(7),source=k(8),pool=k(9),out=k(10);
 const sol='So11111111111111111111111111111111111111112',amm='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',token='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',payload='aabb';
 const row=(accountIndex,mint,decimals)=>({accountIndex,mint,owner:w,programId:token,uiTokenAmount:{amount:'0',decimals}});
 const transfer=(source,destination,mint,amount,decimals,stackHeight,authority)=>({programId:token,stackHeight,parsed:{type:'transferChecked',info:{source,destination,mint,authority,tokenAmount:{amount,decimals}}}});
 const tx={transaction:{message:{accountKeys:[{pubkey:payer,signer:true},{pubkey:w,signer:false},{pubkey:b},{pubkey:q}],instructions:[{programId:root,accounts:[w]}]}},meta:{err:null,preBalances:[100,10,1,1],postBalances:[99,10,1,1],preTokenBalances:[row(2,mint,6),row(3,sol,9)],postTokenBalances:[row(2,mint,6),row(3,sol,9)],innerInstructions:[{index:0,instructions:[transfer(source,b,mint,'10',6,2,payer),{programId:amm,stackHeight:2,accounts:[w,b,q]},transfer(b,pool,mint,'10',6,3,w),transfer(pool,q,sol,'20',9,3,pool),{programId:amm,stackHeight:3,data:base58Encode(Buffer.from('e445a52e51cb9a1d'+payload,'hex'))},{programId:next,stackHeight:2,accounts:[w,q]},transfer(q,out,sol,'20',9,3,w)]}]}};
 const r={walletAndTouchedTokenAccountsLamportDelta:'0',balance:{tokenEvidencePartial:false,walletNativeLamportDelta:'0',tokenDeltas:[{mint,decimals:6,accounts:[{address:b,preRaw:'0',postRaw:'0'}]},{mint:sol,decimals:9,accounts:[{address:q,preRaw:'0',postRaw:'0'}]}]}};
 const decoded={events:[{program:'pumpswap',name:'SellEvent',payload,fields:{user:w,user_base_token_account:b,user_quote_token_account:q,base_amount_in:'10',quote_amount_out:'21',user_quote_amount_out:'20'}}]};
 const observed=[{program:'pumpswap',side:'sell',quoteSymbol:'SOL',mint,payload,baseRaw:'10',quoteRaw:'21'}];
 assert.equal(passThroughSell(tx,w,r,decoded,observed).role,'OBSERVED_PASS_THROUGH_SELL_LEG');
 tx.meta.innerInstructions[0].instructions.at(-1).parsed.info.tokenAmount.amount='19';
 assert.equal(passThroughSell(tx,w,r,decoded,observed),null);
 tx.meta.innerInstructions[0].instructions.at(-1).parsed.info.tokenAmount.amount='20';tx.transaction.message.accountKeys[1].signer=true;
 assert.equal(passThroughSell(tx,w,r,decoded,observed),null);
});
