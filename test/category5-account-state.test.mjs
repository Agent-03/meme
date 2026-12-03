import test from 'node:test';
import assert from 'node:assert/strict';
import {replayAccountState} from '../mi/wallet-account-state.mjs';
import {base58Encode} from '../mi/native-decoder.mjs';
const k=n=>base58Encode(Buffer.alloc(32,n)),w=k(1),temp=k(2),vault=k(3),dest=k(4),mint=k(5),owner=k(6),SOL='So11111111111111111111111111111111111111112',SYS='11111111111111111111111111111111',TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',T22='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const ix=(programId,type,info)=>({programId,stackHeight:1,parsed:{type,info}});
function fixture(){
 const keys=[w,temp,vault,dest,mint,owner],preBalances=[10000,0,100,100,1,1],postBalances=[9995,0,100,100,1,1],rows=(v,d)=>[{accountIndex:2,mint,owner,programId:TOKEN,uiTokenAmount:{amount:String(v),decimals:6}},{accountIndex:3,mint,owner:w,programId:TOKEN,uiTokenAmount:{amount:String(d),decimals:6}}];
 const tr=(source,destination,authority,amount)=>ix(TOKEN,'transferChecked',{source,destination,authority,mint,tokenAmount:{amount:String(amount),decimals:6}});
 const instructions=[ix(SYS,'createAccount',{source:w,newAccount:temp,owner:TOKEN,lamports:100,space:165}),ix(TOKEN,'initializeAccount3',{account:temp,mint,owner:w}),tr(vault,temp,owner,10),tr(temp,dest,w,10),ix(TOKEN,'closeAccount',{account:temp,owner:w,destination:w})];
 return {transaction:{message:{accountKeys:keys.map((pubkey,i)=>({pubkey,signer:i===0})),instructions}},meta:{err:null,fee:5,preBalances,postBalances,preTokenBalances:rows(10,0),postTokenBalances:rows(0,10),innerInstructions:[]}};
}
const run=tx=>replayAccountState(tx,w,{events:[]},[]);
test('transient token account is initialized, transfers, closes and conserves rent',()=>{
 const tx=fixture(),v=run(tx);assert.equal(v.status,'OWNED_STATE_RECONCILED');assert.equal(v.allLamportsReconciled,true);assert.equal(v.accounts.find(a=>a.account===temp).exact,true);assert.equal(v.assets[0].deltaRaw,'10');assert.equal(v.inventoryAdmission,false);
 tx.transaction.message.instructions[3].parsed.info.tokenAmount.amount='9';assert.equal(run(tx).ownedExact,false);
});
test('persistent WSOL has observed reserve; transient unanchored WSOL is not assigned zero',()=>{
 const tx=fixture(),m=tx.meta,msg=tx.transaction.message;msg.accountKeys[4].pubkey=SOL;
 for(const b of [...m.preTokenBalances,...m.postTokenBalances]){b.mint=SOL;b.uiTokenAmount.decimals=9}
 for(const i of msg.instructions){if(i.parsed.info.mint){i.parsed.info.mint=SOL;if(i.parsed.info.tokenAmount)i.parsed.info.tokenAmount.decimals=9}}
 m.preBalances[2]=110;m.postBalances[2]=100;m.postBalances[3]=110;
 const v=run(tx);assert.equal(v.ownedExact,false);assert.equal(v.accounts.find(a=>a.account===temp).reserveLamports,null);
});
test('account-owner change remains visible and is not treated as trade income',()=>{
 const tx=fixture(),msg=tx.transaction.message;
 msg.instructions.splice(4,0,ix(TOKEN,'setAuthority',{account:dest,authority:w,authorityType:'accountOwner',newAuthority:owner}));
 tx.meta.postTokenBalances[1].owner=owner;
 const v=run(tx);assert.equal(v.accounts.find(a=>a.account===dest).exact,true);assert.equal(v.ownedExact,false);assert.ok(v.accountOwnerChanges.includes(dest));
});
test('implicit Token-2022 shortfall does not establish a historical fee',()=>{
 const tx=fixture(),msg=tx.transaction.message;
 for(const b of [...tx.meta.preTokenBalances,...tx.meta.postTokenBalances])b.programId=T22;
 msg.instructions[0].parsed.info.owner=T22;for(const i of msg.instructions.slice(1))i.programId=T22;
 tx.meta.postTokenBalances[1].uiTokenAmount.amount='9';
 const v=run(tx);assert.equal(v.ownedExact,false);assert.equal(v.accounts.find(a=>a.account===dest).unexplainedShortfallRaw,'1');assert.equal(v.historicalMintFeeScheduleVerified,false);
});
test('unsupported token instructions and overdraws remain fail closed',()=>{
 const tx=fixture(),msg=tx.transaction.message;msg.instructions.splice(3,0,ix(TOKEN,'batch',{account:temp}));assert.equal(run(tx).ownedExact,false);
 msg.instructions.splice(3,1);msg.instructions[3].parsed.info.tokenAmount.amount='11';assert.equal(run(tx).ownedExact,false);
});

test('rent and native receipts are independently reconciled; temporary transfers cannot become arbitrary cycle profit',()=>{
 const tx=fixture(),v=run(tx);assert.equal(v.cycle.status,'UNRESOLVED');assert.equal(v.intermediary.status,'UNRESOLVED');
 tx.meta.postBalances[0]++;const invalid=run(tx);assert.equal(invalid.allLamportsReconciled,false);assert.equal(invalid.cycle.status,'UNRESOLVED');
});

const run2=tx=>replayAccountState(tx,w,{events:[]},[],{lifecycleV2:true});
test('funded allocate and assign can initialize a token account under one invocation',()=>{
 const tx=fixture(),msg=tx.transaction.message,old=msg.instructions[0];msg.accountKeys[1].writable=true;
 const parent={programId:k(8),stackHeight:1,accounts:[w,temp]};
 msg.instructions.splice(0,1,ix(SYS,'transfer',{source:w,destination:temp,lamports:100}),parent);
 tx.meta.innerInstructions=[{index:1,instructions:[{...ix(SYS,'allocate',{account:temp,space:165}),stackHeight:2},{...ix(SYS,'assign',{account:temp,owner:TOKEN}),stackHeight:2}]}];
 const v=run2(tx);assert.equal(v.ownedExact,true);assert.equal(v.allLamportsReconciled,true);assert.ok(v.operations.some(o=>o.type==='assign'));
 tx.meta.innerInstructions[0].instructions.reverse();assert.equal(run2(tx).ownedExact,false);
});
test('ordered legacy transfer batch expands with distinct logical orders; unsupported batch stays partial',()=>{
 const tx=fixture(),msg=tx.transaction.message,parts=msg.instructions.slice(2,4).map(i=>i.parsed);
 msg.instructions.splice(2,2,ix(TOKEN,'batch',{instructions:parts}));
 const v=run2(tx);assert.equal(v.ownedExact,true);assert.equal(v.transfers.length,2);assert.deepEqual(v.transfers.map(l=>l.batchIndex),[0,1]);assert.notEqual(v.transfers[0].order,v.transfers[1].order);
 parts[1]={type:'setAuthority',info:{account:temp}};assert.equal(run2(tx).ownedExact,false);
});
test('closed address may be recreated for native replay but is not promoted to exact token economics',()=>{
 const tx=fixture(),msg=tx.transaction.message;
 msg.instructions.push(ix(SYS,'createAccount',{source:w,newAccount:temp,owner:TOKEN,lamports:100,space:165}),ix(TOKEN,'initializeAccount3',{account:temp,mint,owner:w}),ix(TOKEN,'closeAccount',{account:temp,owner:w,destination:w}));
 const v=run2(tx);assert.equal(v.allLamportsReconciled,true);assert.equal(v.ownedExact,false);assert.deepEqual(v.reusedAccounts,[temp]);assert.equal(v.retiredAccountGenerations.length,1);
});
test('temporary WSOL sync and close can reconcile native movements without assuming rent reserve',()=>{
 const tx=fixture(),m=tx.meta,msg=tx.transaction.message;msg.accountKeys[4].pubkey=SOL;
 for(const b of [...m.preTokenBalances,...m.postTokenBalances]){b.mint=SOL;b.uiTokenAmount.decimals=9}
 for(const i of msg.instructions){if(i.parsed.info.mint){i.parsed.info.mint=SOL;if(i.parsed.info.tokenAmount)i.parsed.info.tokenAmount.decimals=9}}
 m.preBalances[2]=110;m.postBalances[2]=100;m.postBalances[3]=110;
 msg.instructions.splice(2,0,ix(TOKEN,'syncNative',{account:temp}));
 const v=run2(tx);assert.equal(v.allLamportsReconciled,true);assert.equal(v.ownedExact,false);assert.ok(v.unanchoredNativeReserveAccounts.includes(temp));assert.ok(v.operations.some(o=>o.type==='syncNative'&&o.reserveUnverified));
});
