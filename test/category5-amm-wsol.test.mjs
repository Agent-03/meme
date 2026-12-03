import test from 'node:test';
import assert from 'node:assert/strict';
import {base58Encode} from '../mi/native-decoder.mjs';
import {inspectAmmWsol} from '../mi/wallet-amm-wsol-research.mjs';
const key=n=>base58Encode(Buffer.alloc(32,n)),wallet=key(1),b=key(2),q=key(3),pool=key(4),bv=key(5),qv=key(6),fr=key(7),owner=key(8),mint=key(9),root=key(10),nonce=key(11),ev=key(12),tip=key(13),SOL='So11111111111111111111111111111111111111112',SYS='11111111111111111111111111111111',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',sysvar='SysvarRecentB1ockHashes11111111111111111111';
function fixture(buy,transient,exact){
 const keys=[wallet,b,q,pool,bv,qv,fr,owner,mint,root,nonce,ev,tip,SOL,SYS,TOKEN,ATA,AMM,sysvar],at=k=>keys.indexOf(k),pre=keys.map(()=>1000000),post=[...pre],fee=5000,external=10000,spend=buy?1040:960,base='10',rent=1488440;
 const rows=[],after=[],add=(k,m,o,decimals,x,y)=>{for(const [list,n] of [[rows,x],[after,y]])list.push({accountIndex:at(k),mint:m,owner:o,programId:TOKEN,uiTokenAmount:{amount:String(n),decimals}})};
 add(b,mint,wallet,6,buy?0:10,buy?10:0);add(bv,mint,pool,6,1000,buy?990:1010);add(qv,SOL,pool,9,10000,buy?11035:9035);add(fr,SOL,owner,9,100,105);
 post[at(qv)]+=buy?1035:-965;post[at(fr)]+=5;post[at(tip)]+=external;
 if(transient){pre[at(q)]=post[at(q)]=0;post[0]+=(buy?-spend:spend)-fee-external}else{add(q,SOL,wallet,9,2000,2000+(buy?-spend:spend));post[at(q)]+=buy?-spend:spend;post[0]-=fee+external}
 const parsed=(programId,stackHeight,type,info)=>({programId,stackHeight,parsed:{type,info}});
 const outer=[parsed(SYS,1,'advanceNonce',{nonceAuthority:wallet,nonceAccount:nonce,recentBlockhashesSysvar:sysvar})],inner=[];
 if(transient){outer.push(parsed(ATA,1,'create',{account:q,wallet,source:wallet,mint:SOL,tokenProgram:TOKEN,systemProgram:SYS}));inner.push({index:1,instructions:[parsed(TOKEN,2,'getAccountDataSize',{mint:SOL}),parsed(SYS,2,'createAccount',{source:wallet,newAccount:q,owner:TOKEN,space:165,lamports:rent}),parsed(TOKEN,2,'initializeImmutableOwner',{account:q}),parsed(TOKEN,2,'initializeAccount3',{account:q,mint:SOL,owner:wallet})]});if(buy)outer.push(parsed(SYS,1,'transfer',{source:wallet,destination:q,lamports:2000}),parsed(TOKEN,1,'syncNative',{account:q}));}
 const accounts=[wallet,b,q,pool,bv,qv,fr,mint,SOL],ri=outer.length;outer.push({programId:root,stackHeight:1,accounts});
 const transfer=(source,destination,mint,authority,amount,decimals)=>parsed(TOKEN,3,'transferChecked',{source,destination,mint,authority,tokenAmount:{amount:String(amount),decimals}});
 const payload='aabb';
 inner.push({index:ri,instructions:[{programId:AMM,stackHeight:2,accounts},transfer(buy?bv:b,buy?b:bv,mint,buy?pool:wallet,10,6),transfer(buy?q:qv,buy?qv:q,SOL,buy?wallet:pool,buy?1035:960,9),transfer(buy?q:qv,fr,SOL,buy?wallet:pool,5,9),{programId:AMM,stackHeight:3,accounts:[ev],data:base58Encode(Buffer.from('e445a52e51cb9a1d'+payload,'hex'))}]});
 if(transient)outer.push(parsed(TOKEN,1,'closeAccount',{account:q,owner:wallet,destination:wallet}));outer.push(parsed(SYS,1,'transfer',{source:wallet,destination:tip,lamports:external}));
 const event={program:'pumpswap',name:buy?'BuyEvent':'SellEvent',payload,fields:{user:wallet,pool,user_base_token_account:b,user_quote_token_account:q,user_base_token_reserves:buy?'0':'10',user_quote_token_reserves:transient?(buy?'2000':'0'):'2000',pool_base_token_reserves:'1000',pool_quote_token_reserves:'10000',base_amount_out:base,base_amount_in:base,quote_amount_in:exact?'1040':'1000',quote_amount_out:'1000',user_quote_amount_in:exact?'1000':'1040',user_quote_amount_out:'960',ix_name:exact?'buy_exact_quote_in_v2':'buy_v2',lp_fee:'20',protocol_fee:'10',coin_creator_fee:'10',buyback_fee:'5',cashback:'0'}};
 const tx={transaction:{message:{accountKeys:keys.map((pubkey,i)=>({pubkey,signer:i===0})),instructions:outer}},meta:{err:null,fee,preBalances:pre,postBalances:post,preTokenBalances:rows,postTokenBalances:after,innerInstructions:inner,logMessages:outer.flatMap((i,j)=>[[i.programId,1],...(inner.find(g=>g.index===j)?.instructions??[]).map(x=>[x.programId,x.stackHeight])]).map(([p,d])=>'Program '+p+' invoke ['+d+']')}};
 const change={mint,decimals:6,delta:buy?'10':'-10',accounts:[{address:b,preRaw:buy?'0':'10',postRaw:buy?'10':'0'}]},balance={tokenEvidencePartial:false,tokenDeltas:[change,...(transient?[]:[{mint:SOL,delta:String(buy?-spend:spend),accounts:[{address:q,preRaw:'2000',postRaw:String(2000+(buy?-spend:spend))}]}])]};
 return {tx,opts:{wallet,event,change,balance,cash:String((buy?-spend:spend)-fee-external),side:buy?'buy':'sell',base,quote:buy?event.fields.quote_amount_in:event.fields.quote_amount_out},roles:{assetAccountSigner:true,feePaidByAssetAccount:true}};
}
test('isolated mediated AMM proves persistent and transient WSOL, both buy variants, and rejects altered transfer or rent destination',()=>{
 for(const buy of [true,false])for(const transient of [true,false])for(const exact of [true,false]){
  if(!buy&&exact)continue;const {tx,opts,roles}=fixture(buy,transient,exact);const run=()=>inspectAmmWsol(tx,opts,roles);
  const r=run();assert.equal(r.qualified,true,r.reason);assert.equal(r.eventFeeReconciliation.expectedCashLamports,opts.cash);
  const ix=tx.meta.innerInstructions.at(-1).instructions[2],n=ix.parsed.info.tokenAmount.amount;ix.parsed.info.tokenAmount.amount=String(BigInt(n)+1n);assert.equal(run().qualified,false);ix.parsed.info.tokenAmount.amount=n;
  if(transient){const close=tx.transaction.message.instructions.find(i=>i.parsed?.type==='closeAccount');close.parsed.info.destination=tip;assert.equal(run().qualified,false)}
 }
});
