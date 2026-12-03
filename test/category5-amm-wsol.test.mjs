import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {base58Encode,base58Decode} from '../mi/native-decoder.mjs';
import {inspectAmmWsol} from '../mi/wallet-amm-wsol-research.mjs';
const key=n=>base58Encode(Buffer.alloc(32,n)),wallet=key(1),b=key(2),q=key(3),pool=key(4),bv=key(5),qv=key(6),fr=key(7),owner=key(8),mint=key(9),root=key(10),nonce=key(11),ev=key(12),tip=key(13),SOL='So11111111111111111111111111111111111111112',SYS='11111111111111111111111111111111',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',AMM='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',sysvar='SysvarRecentB1ockHashes11111111111111111111';
function fixture(buy,transient,exact){
 const keys=[wallet,b,q,pool,bv,qv,fr,owner,mint,root,nonce,ev,tip,SOL,SYS,TOKEN,ATA,AMM,sysvar],at=k=>keys.indexOf(k),pre=keys.map(()=>1000000),post=[...pre],fee=5,external=10,spend=buy?1040:960,base='10',rent=1488440;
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

test('AMM lifecycle admits exact nested seeded base opening and direct seeded quote round trip',()=>{
 const deriveSeed=seed=>base58Encode(createHash('sha256').update(base58Decode(wallet)).update(Buffer.from(seed)).update(base58Decode(TOKEN)).digest());
 const parsed=(programId,stackHeight,type,info)=>({programId,stackHeight,parsed:{type,info}});
 const logs=tx=>{const msg=tx.transaction.message,m=tx.meta;m.logMessages=msg.instructions.flatMap((i,j)=>[[i.programId,1],...(m.innerInstructions.find(g=>g.index===j)?.instructions??[]).map(x=>[x.programId,x.stackHeight])]).map(([p,d])=>'Program '+p+' invoke ['+d+']')};
 const rename=(x,from,to)=>JSON.parse(JSON.stringify(x).replaceAll(from,to));
 {
  const seed='base-fixture',address=deriveSeed(seed),{tx,opts,roles}=rename(fixture(true,false,true),b,address),m=tx.meta,msg=tx.transaction.message,i=msg.accountKeys.findIndex(k=>k.pubkey===address),rent=1488440;
  // Fund the synthetic payer before the transaction: the opening rent alone
  // exceeds the original fixture's 1,000,000 lamport wallet balance.
  m.preBalances[0]+=10000000;m.postBalances[0]+=10000000;
  m.preTokenBalances=m.preTokenBalances.filter(r=>r.accountIndex!==i);m.preBalances[i]=0;m.postBalances[i]=rent;m.postBalances[0]-=rent;
  assert.ok(m.postBalances[0]>=0,'synthetic payer must remain solvent');
  const g=m.innerInstructions[0];g.instructions.unshift(parsed(SYS,2,'createAccountWithSeed',{base:wallet,source:wallet,newAccount:address,owner:TOKEN,seed,space:165,lamports:rent}),parsed(TOKEN,2,'initializeAccount3',{account:address,mint,owner:wallet}));logs(tx);
  const run=()=>inspectAmmWsol(tx,opts,roles,{lifecycle:true});assert.equal(inspectAmmWsol(tx,opts,roles).qualified,false);
  const r=run();assert.equal(r.qualified,true,r.reason);assert.equal(r.eventFeeReconciliation.baseLifecycle.rentDeltaLamports,String(rent));
  g.instructions[0].parsed.info.seed='wrong';assert.equal(run().qualified,false);
  g.instructions[0].parsed.info.seed=seed;m.postBalances[0]=-1;assert.equal(run().reason,'AMM_ACCOUNT_EVIDENCE');
 }
 for(const buy of [true,false]){
  const seed='quote-fixture',address=deriveSeed(seed),{tx,opts,roles}=rename(fixture(buy,true,true),q,address),msg=tx.transaction.message,m=tx.meta,rent=1488440,venue=m.innerInstructions.at(-1).instructions;
  const funding=buy?2000:0,create=[parsed(SYS,1,'transfer',{source:wallet,destination:address,lamports:rent+funding}),parsed(SYS,1,'allocateWithSeed',{account:address,base:wallet,owner:TOKEN,seed,space:165}),parsed(TOKEN,1,'initializeAccount3',{account:address,mint:SOL,owner:wallet})];
  msg.instructions=[msg.instructions[0],...create,{...venue[0],stackHeight:1},...msg.instructions.slice(-2)];
  m.innerInstructions=[{index:4,instructions:venue.slice(1).map(i=>({...i,stackHeight:2}))}];logs(tx);
  const run=()=>inspectAmmWsol(tx,opts,roles,{lifecycle:true}),r=run();assert.equal(r.qualified,true,r.reason);assert.equal(r.eventFeeReconciliation.quoteAccountMode,'TRANSIENT_SEEDED');
  msg.instructions[2].parsed.info.seed='wrong';assert.equal(run().qualified,false);
 }
});

test('split-fee direct sale requires exact fee movements and seeded quote round trip',()=>{
 const seed='split-fixture',address=base58Encode(createHash('sha256').update(base58Decode(wallet)).update(Buffer.from(seed)).update(base58Decode(TOKEN)).digest());
 const {tx,opts,roles}=JSON.parse(JSON.stringify(fixture(false,true,false)).replaceAll(q,address)),msg=tx.transaction.message,m=tx.meta,venue=m.innerInstructions.at(-1).instructions;
 const rentSysvar='SysvarRent111111111111111111111111111111111',feeProgram='pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ',feeConfig='5PHirr8joyTMp9JMm6nW7hNDVyEYdkzDqazxPD7RaTjx',creator=key(21),buyback=key(22);
 const addKey=k=>{msg.accountKeys.push({pubkey:k,signer:false,writable:false});m.preBalances.push(1000000);m.postBalances.push(1000000);return msg.accountKeys.length-1};
 for(const k of [rentSysvar,feeProgram,feeConfig])addKey(k);
 msg.accountKeys.find(k=>k.pubkey===AMM).writable=false;
 const parsed=(programId,stackHeight,type,info)=>({programId,stackHeight,parsed:{type,info}});
 for(const [k,n] of [[creator,10],[buyback,5]]){const i=addKey(k);m.postBalances[i]+=n;for(const [list,v] of [[m.preTokenBalances,100],[m.postTokenBalances,100+n]])list.push({accountIndex:i,mint:SOL,owner,programId:TOKEN,uiTokenAmount:{amount:String(v),decimals:9}})}
 const qi=msg.accountKeys.findIndex(k=>k.pubkey===qv);m.postBalances[qi]-=15;m.postTokenBalances.find(r=>r.accountIndex===qi).uiTokenAmount.amount='9020';
 // Remove the external payment; the full four-instruction shape is required.
 m.postBalances[0]+=10;m.postBalances[msg.accountKeys.findIndex(k=>k.pubkey===tip)]-=10;opts.cash='955';opts.event.fields.user_quote_token_reserves='560840';opts.event.fields.protocol_fee_recipient=owner;opts.event.fields.protocol_fee_recipient_token_account=fr;
 const rootIx={...venue[0],stackHeight:1,accounts:[...venue[0].accounts,feeConfig,AMM,creator,buyback]};
 msg.instructions=[parsed(SYS,1,'createAccountWithSeed',{base:wallet,source:wallet,newAccount:address,owner:TOKEN,seed,space:165,lamports:2049280}),parsed(TOKEN,1,'initializeAccount',{account:address,mint:SOL,owner:wallet,rentSysvar}),rootIx,msg.instructions.at(-2)];
 const extra=(destination,amount)=>parsed(TOKEN,2,'transferChecked',{source:qv,destination,mint:SOL,authority:pool,tokenAmount:{amount:String(amount),decimals:9}});
 m.innerInstructions=[{index:2,instructions:[{programId:feeProgram,stackHeight:2,accounts:[feeConfig,AMM],data:base58Encode(Buffer.from('9aed8a5ca202a2bb01bda93734230000000000000000000000069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001','hex'))},...venue.slice(1,4).map(i=>({...i,stackHeight:2})),extra(creator,10),extra(buyback,5),{...venue.at(-1),stackHeight:2}]}];
 m.logMessages=msg.instructions.flatMap((i,j)=>[[i.programId,1],...(m.innerInstructions.find(g=>g.index===j)?.instructions??[]).map(x=>[x.programId,x.stackHeight])]).map(([p,d])=>'Program '+p+' invoke ['+d+']');
 const run=()=>inspectAmmWsol(tx,opts,roles,{lifecycle:true,split:true});
 const r=run();assert.equal(r.qualified,true,r.reason);assert.equal(r.eventFeeReconciliation.splitFeeTransfers.creatorTransferLamports,'10');
 m.innerInstructions[0].instructions[4].parsed.info.tokenAmount.amount='11';assert.equal(run().qualified,false);
});
