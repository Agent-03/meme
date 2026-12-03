import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {PROGRAMS,HeliusCollector} from '../mi/helius-collector.mjs';
import {NATIVE_SCHEMAS} from '../mi/native-schema.mjs';
import {base58Encode,base58Decode} from '../mi/native-decoder.mjs';
import {deriveHistoryEvidence,reconstructHistory,historyFingerprint,lighthouseSlotGuard,lighthouseTokenAmountGuard} from '../mi/wallet-history-accounting.mjs';
import {externalPaymentEvidence} from '../mi/wallet-account-inventory.mjs';
import {selectHistoryCohort,evaluateHistoryCohort} from '../mi/wallet-history-validation.mjs';
import {WalletStore} from '../mi/wallet-store.mjs';
import {WalletResearch} from '../mi/wallet-research.mjs';
import {WalletHistory} from '../mi/wallet-history.mjs';
import {partitionSlots} from '../mi/wallet-history-recovery.mjs';
const NOW=1800000000000,pk=n=>base58Encode(Buffer.alloc(32,n)),sig=n=>base58Encode(Buffer.alloc(64,n));
const wallet=pk(7),mint=pk(3),token=pk(9),zero='1'.repeat(32);
function encode(program,name,values={},schema=NATIVE_SCHEMAS[program][name]){
 const field=(t,v)=>{
  if(t==='pubkey')return base58Decode(v??pk(1));
  if(t==='bool'||t==='u8')return Buffer.from([Number(v??0)]);
  if(t==='u16'){const b=Buffer.alloc(2);b.writeUInt16LE(Number(v??0));return b}
  if(t==='u64'||t==='i64'){const b=Buffer.alloc(8);if(t==='u64')b.writeBigUInt64LE(BigInt(v??0));else b.writeBigInt64LE(BigInt(v??0));return b}
  if(t==='i128'){const b=Buffer.alloc(16),x=BigInt(v??0);b.writeBigUInt64LE(BigInt.asUintN(64,x));b.writeBigInt64LE(x>>64n,8);return b}
  if(t==='string'){const text=Buffer.from(v??''),n=Buffer.alloc(4);n.writeUInt32LE(text.length);return Buffer.concat([n,text])}
  if(t?.vec){const items=v||[],n=Buffer.alloc(4);n.writeUInt32LE(items.length);return Buffer.concat([n,...items.map(x=>field(t.vec,x))])}
  if(t?.defined)return Buffer.concat(NATIVE_SCHEMAS[program][t.defined.name].fields.map(([key,type])=>field(type,v?.[key])));
  throw Error('fixture type');
 };
 return Buffer.concat([Buffer.from(schema.discriminator),...schema.fields.map(([key,type])=>field(type,values[key]))]);
}

function tx(n,side,{external=false,preRaw=side==='buy'?'0':'1000000',postRaw=side==='buy'?'1000000':'0'}={}){
 const buy=side==='buy',signature=sig(n),slot=100+n,quote=buy?1000000000:1200000000,fee=5000,externalAmount=external?10000:0;
 const payload=encode('pumpfun','TradeEvent',{mint,user:wallet,is_buy:buy,quote_mint:zero,quote_amount:quote,token_amount:1000000,fee:1000,timestamp:NOW/1000+n});
 const instructions=[{programId:PROGRAMS.pumpfun}];
 if(external)instructions.push({programId:zero,parsed:{type:'transfer',info:{source:wallet,destination:pk(10),lamports:externalAmount}}});
 return {slot,blockTime:NOW/1000+n,transaction:{signatures:[signature],message:{accountKeys:[{pubkey:wallet,signer:true},{pubkey:token}],instructions}},
 meta:{err:null,fee,preBalances:[5000000000,2039280],postBalances:[5000000000+(buy?-quote:quote)-fee-externalAmount,2039280],
 preTokenBalances:[{accountIndex:1,mint,owner:wallet,uiTokenAmount:{amount:preRaw,decimals:6}}],
 postTokenBalances:[{accountIndex:1,mint,owner:wallet,uiTokenAmount:{amount:postRaw,decimals:6}}],
 logMessages:['Program '+PROGRAMS.pumpfun+' invoke [1]','Program data: '+payload.toString('base64'),'Program '+PROGRAMS.pumpfun+' success'],innerInstructions:[]}};
}
const derive=x=>deriveHistoryEvidence(x,{wallet,signature:x.transaction.signatures[0],slot:x.slot});
test('durable nonce only admitted with canonical first instruction and unchanged non-token balance',()=>{
 const x=tx(1,'buy'),msg=x.transaction.message,nonce=pk(19),sysvar='SysvarRecentB1ockHashes11111111111111111111';
 msg.accountKeys.push({pubkey:nonce},{pubkey:sysvar});x.meta.preBalances.push(1000000,1);x.meta.postBalances.push(1000000,1);
 msg.instructions.unshift({programId:zero,parsed:{type:'advanceNonce',info:{nonceAccount:nonce,nonceAuthority:wallet,recentBlockhashesSysvar:sysvar}}});
 assert.equal(derive(x).trade.cashLamports,'1000005000');assert.equal(derive(x).qualifiedAdministrativeInstructions[0].type,'DURABLE_NONCE_ADVANCE_NO_BALANCE_CHANGE');
 x.meta.postBalances[2]++;assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');x.meta.postBalances[2]--;
 msg.instructions.reverse();assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');msg.instructions.reverse();
 msg.instructions[0].parsed.info.nonceAuthority=nonce;assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
});
test('owned token account closure counts rent internally only with matching program and owner evidence',()=>{
 const x=tx(2,'sell'),program='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
 x.meta.preTokenBalances[0].programId=program;x.meta.postTokenBalances=[];
 x.meta.postBalances[0]+=x.meta.preBalances[1];x.meta.postBalances[1]=0;
 x.transaction.message.instructions.push({programId:program,parsed:{type:'closeAccount',info:{account:token,owner:wallet,destination:wallet}}});
 assert.equal(derive(x).trade.cashLamports,'1199995000');assert.equal(derive(x).qualifiedAdministrativeInstructions[0].type,'OWNED_TOKEN_ACCOUNT_CLOSE_RENT_INTERNAL');
 x.transaction.message.instructions[1].parsed.info.destination=pk(20);assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
 x.transaction.message.instructions[1].parsed.info.destination=wallet;delete x.meta.preTokenBalances[0].programId;assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
});

test('third-party idempotent ATA check admits only existing matching account without inner calls',()=>{
 const x=tx(1,'buy'),msg=x.transaction.message,third=pk(20),account=pk(21),program='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
 msg.accountKeys.push({pubkey:account});x.meta.preBalances.push(1488440);x.meta.postBalances.push(1488440);
 const b={accountIndex:2,mint,owner:third,programId:program,uiTokenAmount:{amount:'0',decimals:6}};
 x.meta.preTokenBalances.push(b);x.meta.postTokenBalances.push({...b});
 msg.instructions.unshift({programId:'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',parsed:{type:'createIdempotent',info:{account,mint,wallet:third,source:wallet,systemProgram:zero,tokenProgram:program}}});
 assert.equal(derive(x).trade.cashLamports,'1000005000');
 assert.equal(derive(x).qualifiedAdministrativeInstructions[0].type,'THIRD_PARTY_ATA_IDEMPOTENT_EXISTING_NO_FUNDING');
 x.meta.innerInstructions=[{index:0,instructions:[{programId:zero}]}];assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
 x.meta.innerInstructions=[];x.meta.postTokenBalances[1].programId='wrong';assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
});
test('seeded owned token creation and allocation reconcile rent but never erase external transfer',()=>{
 const program='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',seed='fixture-seed',account=base58Encode(createHash('sha256').update(base58Decode(wallet)).update(seed).update(base58Decode(program)).digest()),rent=2039280;
 for(const allocate of [false,true]){
  const x=tx(1,'buy'),msg=x.transaction.message;msg.accountKeys[1].pubkey=account;x.meta.preBalances[1]=0;x.meta.preTokenBalances=[];x.meta.postTokenBalances[0].programId=program;x.meta.postBalances[0]-=rent;
  const setup=allocate?[{programId:zero,parsed:{type:'transfer',info:{source:wallet,destination:account,lamports:rent}}},{programId:zero,parsed:{type:'allocateWithSeed',info:{account,base:wallet,owner:program,space:165,seed}}}]:[{programId:zero,parsed:{type:'createAccountWithSeed',info:{newAccount:account,source:wallet,base:wallet,owner:program,space:165,seed,lamports:rent}}}];
  msg.instructions.unshift(...setup,{programId:program,parsed:{type:'initializeAccount3',info:{account,mint,owner:wallet}}});
  assert.equal(derive(x).trade.cashLamports,'1000005000');
  assert.equal(derive(x).qualifiedAdministrativeInstructions.length,2);
  msg.instructions.push({programId:zero,parsed:{type:'transfer',info:{source:wallet,destination:pk(23),lamports:1000}}});x.meta.postBalances[0]-=1000;
  assert.equal(derive(x).status,'SWAP_WITH_EXTERNAL_TRANSFERS');assert.equal(derive(x).externalNativeTransferLamports,'1000');
  setup.at(-1).parsed.info.seed='wrong';assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
 }
});

test('native historical swap evidence preserves exact fee-inclusive SOL cash and FIFO basis',()=>{
 const a=derive(tx(1,'buy')),b=derive(tx(2,'sell'));
 assert.equal(a.status,'SINGLE_SWAP_CASH_FLOW_CANDIDATE');assert.equal(a.trade.cashLamports,'1000005000');assert.equal(a.trade.feeFields.fee,'1000');
 assert.equal(b.trade.cashLamports,'1199995000');
 const ledger=reconstructHistory([a,b]);assert.equal(ledger.matchedSales,1);assert.equal(ledger.matchedCashFlowPnlLamports,'199990000');
 assert.equal(ledger.networkFeesLamports,'10000');assert.equal(ledger.netProfitVerified,false);
 assert.equal(historyFingerprint([a,b],ledger).medianMatchedHoldingSeconds,1);
});
test('unattributed transfers, missing history, nonzero opening balance and same-slot order fail closed',()=>{
 const a=derive(tx(1,'buy',{external:true})),b=derive(tx(2,'sell'));
 assert.equal(a.status,'SWAP_WITH_EXTERNAL_TRANSFERS');assert.equal(a.externalNativeTransferLamports,'10000');
 assert.equal(reconstructHistory([a,b]).matchedSales,0);
 assert.equal(reconstructHistory([a,b],{includeExternalTransfers:true}).matchedCashFlowPnlLamports,'199980000');
 const buy=derive(tx(1,'buy'));
 assert.equal(reconstructHistory([buy,{slot:101.5,signature:sig(5),status:'MISSING_TRANSACTION'},b]).matchedSales,0);
 assert.equal(reconstructHistory([buy,{...b,slot:buy.slot}]).matchedSales,0);
 assert.equal(reconstructHistory([derive(tx(1,'buy',{preRaw:'1000000',postRaw:'2000000'})),derive(tx(2,'sell',{preRaw:'2000000',postRaw:'1000000'}))]).matchedSales,0);
});
test('history page checkpoints retain old anchor on gaps and recover exact raw evidence',async()=>{
 let now=NOW;const store=new WalletStore({file:':memory:',now:()=>now}),research=new WalletResearch({store,now:()=>now});
 const h=new WalletHistory({store,research,now:()=>now,autoLimit:0});
 try{
  h.track(wallet);h.applyPage(h.st.target.get(wallet),'back',[{signature:sig(2),slot:102,blockTime:NOW/1000+2,err:null},{signature:sig(1),slot:101,blockTime:NOW/1000+1,err:null}]);
  assert.equal(h.st.target.get(wallet).back_done,1);
  assert.equal(h.snapshot().addressSignatures,2);assert.equal(h.st.target.get(wallet).head,sig(2));
  h.applyPage(h.st.target.get(wallet),'refresh',[{signature:sig(3),slot:103,blockTime:NOW/1000+3,err:null}]);
  assert.equal(h.st.target.get(wallet).head,sig(2));assert.equal(h.st.target.get(wallet).gaps,1);
  h.applyPage(h.st.target.get(wallet),'refresh',[{signature:sig(3),slot:103,blockTime:NOW/1000+3,err:null},{signature:sig(2),slot:102,blockTime:NOW/1000+2,err:null}]);
  assert.equal(h.st.target.get(wallet).head,sig(3));assert.equal(h.snapshot().addressSignatures,3);
  const collector={canNativeRpc:()=>true,stopped:false,nativeSignatures:async()=>[],nativeTransaction:async s=>s===sig(1)?tx(1,'buy'):s===sig(2)?tx(2,'sell'):null};
  now+=1000;await h.tick(collector);await h.tick(collector);await h.tick(collector);
  assert.equal(h.snapshot().rawTransactions,2);assert.equal(h.snapshot().evidenceRecords,2);
  h.analyze();const p=h.profile(wallet);assert.equal(p.coverageComplete,false);assert.equal(p.netProfitVerified,false);
 }finally{await h.close();await research.close();store.close()}
});
test('nominal forward test remains unavailable before the fixed deadline or incomplete coverage',()=>{
 const cohort={selectedAt:NOW,deadlineAt:NOW+7*86400000,cutoffSlot:100,priorMints:[],fixedMintSample:20,ordinal:1,alpha:.025};
 const records=[derive(tx(1,'buy')),derive(tx(2,'sell'))];
 assert.equal(evaluateHistoryCohort(records,cohort,{now:NOW+1000,coverageReady:true}).pValue,null);
 const incomplete=evaluateHistoryCohort(records,cohort,{now:cohort.deadlineAt,coverageReady:false});
 assert.equal(incomplete.status,'WAITING_ADDRESS_HISTORY_EVIDENCE');assert.equal(incomplete.statisticalEdgeVerified,false);
});
test('native address RPC uses finalized pagination and shared accounting',async()=>{
 let called=null;const collector=new HeliusCollector({apiKey:'fixture',journal:{append(){}},now:()=>NOW,config:{rpcPerMinute:30,rpcDailyCap:100},
 fetchFn:async(_url,o)=>{called=JSON.parse(o.body);return {ok:true,text:async()=>JSON.stringify({result:[{signature:sig(1),slot:101,err:null,blockTime:NOW/1000}]})}}});
 const rows=await collector.nativeSignatures(wallet,sig(2));
 assert.equal(rows.length,1);assert.equal(called.method,'getSignaturesForAddress');
 assert.equal(called.params[1].commitment,'finalized');assert.equal(called.params[1].before,sig(2));assert.equal(collector.counters.rpcRequests,1);
});

test('known purchases cannot hide an earlier unpriced opening position',()=>{
 const a=derive(tx(1,'buy',{preRaw:'1000000',postRaw:'2000000'}));
 const b=derive(tx(2,'buy',{preRaw:'2000000',postRaw:'3000000'}));
 const c=derive(tx(3,'sell',{preRaw:'3000000',postRaw:'2000000'}));
 const ledger=reconstructHistory([a,b,c]);
 assert.equal(ledger.matchedSales,0);assert.ok(ledger.unknownOpeningBasis>=3);
});

test('canonical same-slot order yields exact FIFO; duplicate or absent indices fail closed',()=>{
 const a=derive(tx(1,'buy')),b=derive(tx(2,'sell'));
 const buy={...a,slot:101,transactionIndex:3},sell={...b,slot:101,transactionIndex:7};
 const ledger=reconstructHistory([sell,buy]);
 assert.equal(ledger.matchedSales,1);assert.equal(ledger.matchedCashFlowPnlLamports,'199990000');
 assert.equal(ledger.canonicalOrderedTransactions,2);assert.equal(ledger.ambiguousTransactions,0);
 assert.equal(reconstructHistory([buy,{...sell,transactionIndex:3}]).matchedSales,0);
 assert.equal(reconstructHistory([buy,{...sell,transactionIndex:null}]).matchedSales,0);
 assert.equal(reconstructHistory([buy,{...sell,transactionIndex:2}]).matchedSales,0);
});
test('owned-token-account-only inbound transfer is evidence, not zero-cost acquisition',()=>{
 const t=tx(1,'buy');t.transaction.message.accountKeys[0]={pubkey:pk(11),signer:true};
 t.transaction.message.instructions=[];t.meta.logMessages=[];
 const e=derive(t);assert.equal(e.walletAddressPresent,false);assert.equal(e.balance.tokenDeltas[0].delta,'1000000');assert.equal(e.trade,null);
 const s=derive(tx(2,'sell'));
 assert.equal(reconstructHistory([e,s]).matchedSales,0);
});
test('streaming ledger supports histories above the former 20000-signature cap',()=>{
 function* rows(){for(let i=0;i<25001;i++)yield {slot:i,signature:String(i),status:'FAILED_TRANSACTION',feeLamports:'1',feePayer:true}}
 const ledger=reconstructHistory(rows(),{presorted:true});
 assert.equal(ledger.transactions,25001);assert.equal(ledger.failedTransactionFeesLamports,'25001');
});
test('concurrent batch transport matches out-of-order IDs and reserves logical RPC attempts',async()=>{
 let now=NOW,resolveFirst,requests=[];
 const collector=new HeliusCollector({apiKey:'fixture',journal:{append(){}},now:()=>now,config:{rpcPerMinute:600,rpcDailyCap:100},
 fetchFn:async(_url,o)=>{const body=JSON.parse(o.body);requests.push(body);if(requests.length===1)return new Promise(resolve=>resolveFirst=resolve);return {ok:true,text:async()=>JSON.stringify({id:1,result:77})}}});
 const calls=[{method:'getTransaction',params:[sig(1)]},{method:'getTransaction',params:[sig(2)]}];
 const p=collector.historyRpc(calls);
 assert.equal(collector.historyInflight,1);assert.equal(collector.counters.rpcRequests,2);
 now+=200;const q=await collector.historyRpc([{method:'getSlot',params:[]}]);
 assert.equal(q.results[0].result,77);assert.equal(collector.historyInflight,1);
 resolveFirst({ok:true,text:async()=>JSON.stringify([{id:2,result:'second'},{id:1,result:'first'}])});
 const r=await p;assert.deepEqual(r.results.map(x=>x.result),['first','second']);assert.equal(collector.historyInflight,0);
 assert.equal(collector.counters.rpcRequests,3);
});
test('batch transport rejects duplicate response IDs and falls back on unsupported batches',async()=>{
 let now=NOW,calls=0;
 const collector=new HeliusCollector({apiKey:'fixture',journal:{append(){}},now:()=>now,config:{rpcPerMinute:600,rpcDailyCap:100},fetchFn:async()=>{calls++;return calls===1?{ok:true,text:async()=>JSON.stringify([{id:1,result:'x'},{id:1,result:'y'}])}:{ok:true,text:async()=>JSON.stringify({error:{code:-32600}})}}});
 const request=[{method:'getSlot',params:[]},{method:'getSlot',params:[]}];
 const r=await collector.historyRpc(request);assert.deepEqual(r.results.map(x=>x.status),['MISSING_RESPONSE','MISSING_RESPONSE']);
 now+=200;assert.equal((await collector.historyRpc(request)).status,'BATCH_UNSUPPORTED');
});
test('full pages commit canonical positions, owned accounts, raw evidence and nonempty matched cash flow',async()=>{
 let now=NOW;const store=new WalletStore({file:':memory:',now:()=>now}),research=new WalletResearch({store,now:()=>now});
 const h=new WalletHistory({store,research,now:()=>now,autoLimit:0,recoveryOptions:{focusWallet:wallet,pageSize:100}});
 try{
  h.track(wallet);const r=h.fastRecovery;
  assert.equal(h.st.target.get(wallet).priority,1000);
  r.st.rangeAdd.run(wallet,101,102,'OBSERVED');let range=r.st.rangeReady.all(now)[0];
  const buy={...tx(1,'buy'),transactionIndex:2},sell={...tx(2,'sell'),transactionIndex:3};
  r.applyFullPage(range,{data:[buy],paginationToken:'101:2'});
  range=r.st.rangeRead.get(range.id);
  assert.throws(()=>r.applyFullPage(range,{data:[buy],paginationToken:'101:3'}));
  assert.equal(r.st.rangeRead.get(range.id).cursor,'101:2');
  r.applyFullPage(range,{data:[sell],paginationToken:null});
  const snap=h.snapshot();
  assert.equal(snap.rawTransactions,2);assert.equal(snap.evidenceRecords,2);assert.equal(snap.recovery.orderedSignatures,2);
  assert.equal(snap.recovery.ownedAccountObservations,1);assert.equal(snap.recovery.completedRanges,1);
  h.analyze();const p=h.profile(wallet);
  assert.equal(p.matchedCashFlowPnlLamports,'199990000');assert.equal(p.matchedSales,1);assert.equal(p.netProfitVerified,false);
  assert.equal(p.analysisMode,'SQLITE_STREAMING_SLOT_GROUPS');
 }finally{await h.close();await research.close();store.close()}
});

test('standard owned-account fallback admits only contemporaneously proven participants',async()=>{
 let now=NOW;const store=new WalletStore({file:':memory:',now:()=>now}),research=new WalletResearch({store,now:()=>now});
 const h=new WalletHistory({store,research,now:()=>now,autoLimit:0,recoveryOptions:{focusWallet:wallet,fullPages:false}});
 try{
  h.track(wallet);const r=h.fastRecovery,o=r.ownedRecovery,program='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  o.plan();const snapshot=o.st.snapshotReady.all(now).find(x=>x.program===program);
  o.applySnapshot(snapshot,{context:{slot:102},value:[{pubkey:token,account:{owner:program,data:{parsed:{info:{owner:wallet,mint}}}}}]});
  const scan=o.st.scanReady.all(now)[0];
  o.applyPage(scan,[{signature:sig(2),slot:102,blockTime:NOW/1000+2,err:null},{signature:sig(1),slot:101,blockTime:NOW/1000+1,err:null}],100);
  assert.equal(h.st.totals.get().addressSignatures,0);
  assert.equal(r.st.jobsFallback.all(now,10).length,2);
  const ownedTx=tx(1,'buy');ownedTx.transaction.message.accountKeys[0]={pubkey:pk(11),signer:true};ownedTx.transaction.message.instructions=[];ownedTx.meta.logMessages=[];
  const otherTx=tx(2,'sell');otherTx.transaction.message.accountKeys[0]={pubkey:pk(11),signer:true};otherTx.transaction.message.instructions=[];otherTx.meta.logMessages=[];
  for(const x of [...otherTx.meta.preTokenBalances,...otherTx.meta.postTokenBalances])x.owner=pk(11);
  h.atomic(()=>r.storeTx(ownedTx,sig(1),101));h.atomic(()=>r.storeTx(otherTx,sig(2),102));
  assert.equal(h.st.totals.get().addressSignatures,1);assert.equal(h.st.totals.get().evidenceRecords,1);
  assert.equal(o.snapshot().verified,1);assert.equal(o.snapshot().candidates,2);
  assert.equal(store.db.prepare("SELECT status FROM wallet_history_account_candidates WHERE signature=?").get(sig(2)).status,'OTHER_OWNER_AT_TRANSACTION');
  h.track(wallet,{enabled:false});assert.equal(r.st.jobsFallback.all(now,10).length,0);
 }finally{await h.close();await research.close();store.close()}
});
test('nonempty historical evidence export reproduces canonical order and matched cash flow',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'mi4-recovery-export-')),file=join(dir,'wallet.sqlite'),out=join(dir,'audit.ndjson'),report=join(dir,'verify.json');
 let store,research,h;
 try{
  store=new WalletStore({file,now:()=>NOW});research=new WalletResearch({store,now:()=>NOW});
  h=new WalletHistory({store,research,now:()=>NOW,autoLimit:0,recoveryOptions:{focusWallet:wallet}});
  h.track(wallet);const r=h.fastRecovery;r.st.rangeAdd.run(wallet,101,102,'OBSERVED');
  const parent=r.st.rangeReady.all(NOW)[0],buy={...tx(1,'buy'),transactionIndex:2},sell={...tx(2,'sell'),transactionIndex:3};
  r.applyFullPage(parent,{data:[buy],paginationToken:'101:2'});r.splitFocusRanges();
  const parts=r.st.rangeReady.all(NOW);assert.equal(parts.length,2);
  r.applyFullPage(parts[0],{data:[buy],paginationToken:null});r.applyFullPage(parts[1],{data:[sell],paginationToken:null});
  h.analyze();
  const e=spawnSync(process.execPath,['scripts/export-mi4-wallet.mjs','--db',file,'--out',out,'--no-live'],{encoding:'utf8',timeout:30000});
  assert.equal(e.status,0,e.stderr);
  const v=spawnSync(process.execPath,['scripts/verify-mi4-history.mjs',out,report],{encoding:'utf8',timeout:30000});
  assert.equal(v.status,0,v.stderr);
  const j=JSON.parse(readFileSync(report,'utf8'));
  assert.equal(j.acceptance.status,'NONEMPTY_REPLAY_PASSED');assert.equal(j.historicalEvidence.reproduced,2);assert.equal(j.historicalEvidence.orderedChecks,2);assert.equal(j.historicalEvidence.rangeChecks,3);assert.equal(j.historicalEvidence.rangeSplitChecks,1);assert.equal(j.historicalEvidence.matchedSales,1);assert.equal(j.acceptance.netProfitVerified,false);
 }finally{await h?.close();await research?.close();store?.close();rmSync(dir,{recursive:true,force:true})}
});

test('parallel partitions are disjoint, inclusive and cover the requested slots',()=>{
 for(const [lo,hi,n] of [[100,109,8],[3,3,8],[0,10001,32],[111491819,111491823,8]]){
  const p=partitionSlots(lo,hi,n);assert.equal(p[0].lo,lo);assert.equal(p.at(-1).hi,hi);
  assert.equal(p.length,Math.min(n,hi-lo+1));
  assert.ok(p.every((x,i)=>x.lo<=x.hi&&(!i||x.lo===p[i-1].hi+1)));
 }
 assert.throws(()=>partitionSlots(10,9,8));
});
test('split partial focus history preserves original cursor, receipts and boundary slot',async()=>{
 const store=new WalletStore({file:':memory:',now:()=>NOW}),research=new WalletResearch({store,now:()=>NOW});
 const h=new WalletHistory({store,research,now:()=>NOW,autoLimit:0,recoveryOptions:{focusWallet:wallet,focusPartitions:4}});
 try{
  h.track(wallet);const r=h.fastRecovery;
  r.st.rangeAdd.run(wallet,100,109,'OBSERVED');const parent=r.st.rangeReady.all(NOW)[0];
  const buy={...tx(1,'buy'),transactionIndex:2};
  r.applyFullPage(parent,{data:[buy],paginationToken:'101:2'});
  r.splitFocusRanges();
  const original=r.st.rangeRead.get(parent.id);assert.equal(original.cursor,'101:2');assert.equal(original.transactions,1);assert.equal(original.done,0);
  const parts=r.st.rangeReady.all(NOW);assert.equal(parts.length,4);assert.equal(parts[0].lo,101);assert.equal(parts.at(-1).hi,109);
  assert.ok(parts.every((p,i)=>p.id!==parent.id&&(!i||p.lo===parts[i-1].hi+1)));
  const effective=store.db.prepare('SELECT lo,hi,done FROM wallet_history_effective_ranges WHERE id=?').get(parent.id);
  assert.deepEqual({...effective},{lo:100,hi:100,done:1});
  assert.throws(()=>r.applyFullPage(original,{data:[],paginationToken:null}),/STALE_RANGE/);
  r.applyFullPage(parts[0],{data:[buy],paginationToken:null});
  assert.equal(h.st.totals.get().rawTransactions,1);assert.equal(h.st.totals.get().addressSignatures,1);
  r.splitFocusRanges();assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM wallet_history_range_splits').get().n,1);
 }finally{await h.close();await research.close();store.close()}
});
test('historical admission can overlap live RPC without bypassing shared rate pacing',async()=>{
 let now=NOW,requests=0;
 const collector=new HeliusCollector({apiKey:'fixture',journal:{append(){}},now:()=>now,config:{rpcPerMinute:600,rpcDailyCap:2},
 fetchFn:async()=>{requests++;return {ok:true,text:async()=>JSON.stringify({id:1,result:123})}}});
 collector.rpcDraining=true;
 assert.equal(collector.canNativeRpc(),false);assert.equal(collector.canHistoryRpc(),true);
 assert.equal((await collector.historyRpc([{method:'getSlot',params:[]}])).status,'OK');
 assert.equal(collector.rpcDraining,true);
 assert.equal((await collector.historyRpc([{method:'getSlot',params:[]}])).status,'DEFERRED');
 now+=100;assert.equal((await collector.historyRpc([{method:'getSlot',params:[]}])).status,'OK');
 now+=100;assert.equal((await collector.historyRpc([{method:'getSlot',params:[]}])).status,'DEFERRED');assert.equal(requests,2);
});
test('adaptive page size responds to success, timeouts and response size without declaring provider unsupported',async()=>{
 let now=NOW;const store=new WalletStore({file:':memory:',now:()=>now}),research=new WalletResearch({store,now:()=>now});
 const h=new WalletHistory({store,research,now:()=>now,autoLimit:0,recoveryOptions:{focusWallet:wallet,pageSize:100,maxPageSize:400,concurrency:8}});
 try{
  const r=h.fastRecovery,range={id:123};const good={status:'OK',results:[{result:{data:Array(100).fill({})}}]};
  r.tunePage(range,good,500,50,true,100);r.tunePage(range,good,500,50,true,100);
  assert.equal(r.tuneFor(123).limit,200);
  r.tunePage(range,{status:'TRANSPORT_ERROR',reason:'TIMEOUT'},30000,0,false,200);
  assert.equal(r.tuneFor(123).limit,100);assert.ok(r.effectiveConcurrency<8);assert.equal(r.fullSupported,true);
  r.noteResponse({status:'TRANSPORT_ERROR',reason:'TIMEOUT'},30000);assert.equal(r.metrics.timeouts,1);
 }finally{await h.close();await research.close();store.close()}
});

function mediatedTx(n,side){
 const x=tx(n,side),buy=side==='buy',quote=buy?1000000000:1200000000;
 const payer=pk(12),executor=pk(13),pool=pk(14),poolOwner=pk(15),authority=pk(16);
 const m=x.meta,msg=x.transaction.message,program=PROGRAMS.pumpfun,tokenProgram='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
 const payload=encode('pumpfun','TradeEvent',{mint,user:wallet,is_buy:buy,quote_mint:zero,quote_amount:quote,token_amount:1000000,fee:1000,timestamp:NOW/1000+n});
 msg.accountKeys=[{pubkey:payer,signer:true},{pubkey:wallet,signer:false},{pubkey:token,signer:false},{pubkey:pool,signer:false},{pubkey:poolOwner,signer:false},{pubkey:mint,signer:false},{pubkey:executor,signer:false},{pubkey:program,signer:false},{pubkey:tokenProgram,signer:false},{pubkey:authority,signer:false}];
 msg.instructions=[{programId:executor,stackHeight:1,accounts:[wallet,mint,token,pool]}];
 m.preBalances=[5000000000,5000000000,2039280,2039280,5000000000,0,0,0,0,0];
 m.postBalances=[5000000000-m.fee,5000000000+(buy?-quote:quote),2039280,2039280,5000000000+(buy?quote:-quote),0,0,0,0,0];
 for(const [rows,amount] of [[m.preTokenBalances,buy?'10000000':'9000000'],[m.postTokenBalances,buy?'9000000':'10000000']]){
  rows[0].accountIndex=2;rows.push({accountIndex:3,mint,owner:poolOwner,uiTokenAmount:{amount,decimals:6}});
 }
 const transfer={programId:tokenProgram,stackHeight:3,parsed:{type:'transferChecked',info:{source:buy?pool:token,destination:buy?token:pool,mint,authority:buy?poolOwner:wallet,tokenAmount:{amount:'1000000',decimals:6}}}};
 const event={programId:program,stackHeight:3,accounts:[authority],data:base58Encode(Buffer.concat([Buffer.from('e445a52e51cb9a1d','hex'),payload]))};
 const sibling={programId:executor,stackHeight:2,accounts:[authority],data:base58Encode(Buffer.from('e445a52e51cb9a1d01','hex'))};
 m.innerInstructions=[{index:0,instructions:[{programId:program,stackHeight:2,accounts:[wallet,mint,token,pool]},transfer,event,sibling]}];
 m.logMessages=['Program '+executor+' invoke [1]','Program '+program+' invoke [2]','Program '+tokenProgram+' invoke [3]','Program '+tokenProgram+' success','Program '+program+' invoke [3]','Program '+program+' success','Program '+program+' success','Program '+executor+' invoke [2]','Program '+executor+' success','Program '+executor+' success'];
 return x;
}
test('DISC.4 exact nested swaps distinguish asset account, signer, executor and fee payer',()=>{
 const a=derive(mediatedTx(1,'buy')),b=derive(mediatedTx(2,'sell'));
 assert.equal(a.status,'MEDIATED_SWAP_CASH_FLOW_CANDIDATE',a.qualificationReason);
 assert.equal(b.status,'MEDIATED_SWAP_CASH_FLOW_CANDIDATE',b.qualificationReason);
 assert.equal(a.execution.assetAccountSigner,false);assert.equal(a.execution.feePayer,pk(12));assert.equal(a.trade.executor,pk(13));
 assert.equal(a.trade.cashLamports,'1000000000');assert.equal(a.trade.feeLamports,'0');assert.equal(a.trade.thirdPartyNetworkFeeLamports,'5000');
 const l=reconstructHistory([a,b]);assert.equal(l.matchedSales,1);assert.equal(l.matchedCashFlowPnlLamports,'200000000');
 assert.equal(l.mediated.candidates,2);assert.equal(l.mediated.matchedSales,1);assert.equal(l.mediated.matchedAfterThirdPartyNetworkFeeSensitivityLamports,'199990000');
 assert.equal(l.networkFeesLamports,'0');assert.equal(l.netProfitVerified,false);assert.equal(l.mediated.commonOwnershipVerified,false);
 const f=historyFingerprint([a,b],l);assert.equal(f.mediatedBuys,1);assert.equal(f.mediatedSells,1);
});
test('DISC.4 ambiguous nested activity and mismatched account cash fail closed',()=>{
 for(const mutate of [
  x=>x.meta.postBalances[1]++,
  x=>x.meta.postBalances[2]++,
  x=>x.meta.innerInstructions[0].instructions[1].parsed.info.authority=pk(17),
  x=>x.meta.innerInstructions[0].instructions.at(-1).accounts.push(wallet),
  x=>x.meta.logMessages.pop(),
  x=>x.meta.innerInstructions[0].instructions[0].stackHeight=3,
  x=>x.transaction.message.instructions.push({programId:pk(18),stackHeight:1,accounts:[wallet]}),
  x=>x.meta.innerInstructions[0].instructions[1].parsed.info.tokenAmount.amount='999999'
 ]){
  const x=mediatedTx(1,'sell');mutate(x);const r=derive(x);assert.ok(r&&!r.trade,JSON.stringify(r?.mediated));
 }
});
test('DISC.4 local migration replays old stored raw records without RPC or cursor resets',async()=>{
 const store=new WalletStore({file:':memory:',now:()=>NOW}),research=new WalletResearch({store,now:()=>NOW});
 let h=new WalletHistory({store,research,now:()=>NOW,autoLimit:0});
 try{
  h.track(wallet);const x=mediatedTx(1,'buy'),signature=x.transaction.signatures[0];h.st.insertSig.run(wallet,signature,x.slot,x.blockTime,null,NOW);
  h.st.putRaw.run(signature,x.slot,JSON.stringify(x),NOW);h.st.evidence.run(wallet,signature,x.slot,'MI4C-HISTORY-2',JSON.stringify({version:'MI4C-HISTORY-2'}));
  store.db.prepare("UPDATE wallet_history_meta SET value='MI4C-HISTORY-2' WHERE key='evidence_version'").run();
  store.db.prepare("UPDATE wallet_history_targets SET back_cursor=?,head=? WHERE wallet=?").run(signature,signature,wallet);
  await h.close();h=new WalletHistory({store,research,now:()=>NOW,autoLimit:0});
  assert.equal(h.reprocessSnapshot().pending,1);assert.equal(h.reprocessLocal(),1);
  const e=store.db.prepare('SELECT version,record FROM wallet_history_evidence WHERE wallet=? AND signature=?').get(wallet,signature);
  assert.equal(e.version,'MI4C-HISTORY-3');assert.equal(JSON.parse(e.record).status,'MEDIATED_SWAP_CASH_FLOW_CANDIDATE');
  assert.equal(h.st.target.get(wallet).back_cursor,signature);assert.equal(h.st.totals.get().rawTransactions,1);
  assert.equal(h.reprocessLocal(),0);assert.equal(h.snapshot().currentEvidenceRecords,1);
 }finally{await h.close();await research.close();store.close()}
});

test('DISC.4 matched mediated ledger and migration evidence survive export verification',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'mi4-mediated-export-')),file=join(dir,'wallet.sqlite'),out=join(dir,'audit.ndjson'),report=join(dir,'verify.json');
 let store,research,h;
 try{
  store=new WalletStore({file,now:()=>NOW});research=new WalletResearch({store,now:()=>NOW});
  h=new WalletHistory({store,research,now:()=>NOW,autoLimit:0,recoveryOptions:{focusWallet:wallet}});
  h.track(wallet);const r=h.fastRecovery;r.st.rangeAdd.run(wallet,101,102,'OBSERVED');
  const range=r.st.rangeReady.all(NOW)[0],buy={...mediatedTx(1,'buy'),transactionIndex:2},sell={...mediatedTx(2,'sell'),transactionIndex:3};
  r.applyFullPage(range,{data:[buy,sell],paginationToken:null});
  store.db.prepare("UPDATE wallet_history_evidence SET version='MI4C-HISTORY-2' WHERE wallet=?").run(wallet);
  store.db.prepare("UPDATE wallet_history_meta SET value='MI4C-HISTORY-2' WHERE key='evidence_version'").run();
  await h.close();h=new WalletHistory({store,research,now:()=>NOW,autoLimit:0,recoveryOptions:{focusWallet:wallet}});
  while(h.reprocessLocal()){}
  assert.equal(h.reprocessSnapshot().reprocessed,2);
  h.analyze();const p=h.profile(wallet);
  assert.equal(p.mediated.matchedSales,1);
  assert.equal(p.mediated.matchedAfterThirdPartyNetworkFeeSensitivityLamports,'199990000');
  const e=spawnSync(process.execPath,['scripts/export-mi4-wallet.mjs','--db',file,'--out',out,'--no-live'],{encoding:'utf8',timeout:30000});assert.equal(e.status,0,e.stderr);
  const v=spawnSync(process.execPath,['scripts/verify-mi4-history.mjs',out,report],{encoding:'utf8',timeout:30000});assert.equal(v.status,0,v.stderr);
  const j=JSON.parse(readFileSync(report,'utf8'));assert.equal(j.acceptance.disc4Status,'MEDIATED_ACCOUNT_CASH_FLOW_REPRODUCED');
  assert.equal(j.historicalEvidence.mediatedReplayed,2);assert.equal(j.historicalEvidence.mediatedMatchedSales,1);assert.equal(j.historicalEvidence.migrationChecks,2);assert.equal(j.acceptance.netProfitVerified,false);
 }finally{await h?.close();await research?.close();store?.close();rmSync(dir,{recursive:true,force:true})}
});

test('opt-in nonce-mediated sell reconciles gross event fees and explicit outer payments',()=>{
 const x=mediatedTx(2,'sell'),msg=x.transaction.message,m=x.meta,nonce=pk(19),sysvar='SysvarRecentB1ockHashes11111111111111111111',recipient=pk(20),program=PROGRAMS.pumpfun;
 // Asset account is the actual signed payer.
 [msg.accountKeys[0],msg.accountKeys[1]]=[{pubkey:wallet,signer:true},{pubkey:pk(12),signer:false}];
 m.preTokenBalances[0].owner=wallet;m.postTokenBalances[0].owner=wallet;
 m.postBalances[0]=m.preBalances[0]+1200000000-1000-2000-m.fee-10000;m.postBalances[1]=m.preBalances[1];
 msg.accountKeys.push({pubkey:nonce,signer:false},{pubkey:sysvar,signer:false},{pubkey:recipient,signer:false});
 m.preBalances.push(1000000,1,1000000);m.postBalances.push(1000000,1,1010000);
 msg.instructions.unshift({programId:zero,stackHeight:1,parsed:{type:'advanceNonce',info:{nonceAccount:nonce,nonceAuthority:wallet,recentBlockhashesSysvar:sysvar}}},{programId:zero,stackHeight:1,parsed:{type:'transfer',info:{source:wallet,destination:recipient,lamports:10000}}});
 m.innerInstructions[0].index=2;m.logMessages.unshift('Program '+zero+' invoke [1]','Program '+zero+' success','Program '+zero+' invoke [1]','Program '+zero+' success');
 const payload=encode('pumpfun','TradeEvent',{mint,user:wallet,is_buy:false,sol_amount:1200000000,quote_mint:zero,quote_amount:1200000000,token_amount:1000000,fee:1000,creator_fee:2000,timestamp:NOW/1000+2});
 m.innerInstructions[0].instructions[2].data=base58Encode(Buffer.concat([Buffer.from('e445a52e51cb9a1d','hex'),payload]));
 const research=()=>deriveHistoryEvidence(x,{wallet,signature:x.transaction.signatures[0],slot:x.slot,nonceResearch:true});
 assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
 const r=research();assert.equal(r.status,'SWAP_WITH_EXTERNAL_TRANSFERS',r.qualificationReason);assert.equal(r.trade.cashLamports,'1199982000');assert.equal(r.externalNativeTransferLamports,'10000');
 msg.instructions.splice(1,1);m.innerInstructions[0].index=1;m.logMessages.splice(2,2);m.postBalances[0]+=10000;m.postBalances[m.postBalances.length-1]-=10000;
 assert.equal(research().status,'MEDIATED_SWAP_CASH_FLOW_CANDIDATE');
 m.postBalances[0]++;assert.equal(research().status,'ACCOUNT_CHANGES_ONLY');m.postBalances[0]--;
 m.postBalances[msg.accountKeys.findIndex(k=>k.pubkey===nonce)]++;assert.equal(research().status,'ACCOUNT_CHANGES_ONLY');
});

test('opt-in nonce exact quote buy needs exact independent nested SOL expenditure',()=>{
 const x=mediatedTx(1,'buy'),msg=x.transaction.message,m=x.meta,nonce=pk(19),sysvar='SysvarRecentB1ockHashes11111111111111111111',recipient=pk(20),program=PROGRAMS.pumpfun;
 [msg.accountKeys[0],msg.accountKeys[1]]=[{pubkey:wallet,signer:true},{pubkey:pk(12),signer:false}];
 m.postBalances[0]=m.preBalances[0]-1000000000-1000-2000-m.fee-10000;m.postBalances[1]=m.preBalances[1];
 msg.accountKeys.push({pubkey:nonce,signer:false},{pubkey:sysvar,signer:false},{pubkey:recipient,signer:false});
 m.preBalances.push(1000000,1,1000000);m.postBalances.push(1000000,1,1010000);
 msg.instructions.unshift({programId:zero,stackHeight:1,parsed:{type:'advanceNonce',info:{nonceAccount:nonce,nonceAuthority:wallet,recentBlockhashesSysvar:sysvar}}},{programId:zero,stackHeight:1,parsed:{type:'transfer',info:{source:wallet,destination:recipient,lamports:10000}}});
 const group=m.innerInstructions[0];group.index=2;
 m.logMessages.unshift('Program '+zero+' invoke [1]','Program '+zero+' success','Program '+zero+' invoke [1]','Program '+zero+' success');
 const payload=encode('pumpfun','TradeEvent',{mint,user:wallet,is_buy:true,ix_name:'buy_exact_quote_in',sol_amount:1000000000,quote_mint:zero,quote_amount:1000000000,token_amount:1000000,fee:1000,creator_fee:2000,timestamp:NOW/1000+1});
 group.instructions[2].data=base58Encode(Buffer.concat([Buffer.from('e445a52e51cb9a1d','hex'),payload]));
 group.instructions[0].accounts.push(pk(15));
 group.instructions.splice(2,0,{programId:zero,stackHeight:3,parsed:{type:'transfer',info:{source:wallet,destination:pk(15),lamports:1000003000}}});
 m.logMessages.splice(8,0,'Program '+zero+' invoke [3]','Program '+zero+' success');
 const research=mode=>deriveHistoryEvidence(x,{wallet,signature:x.transaction.signatures[0],slot:x.slot,nonceResearch:mode});
 assert.equal(research(true).status,'ACCOUNT_CHANGES_ONLY');
 const r=research('buy-sell');assert.equal(r.status,'SWAP_WITH_EXTERNAL_TRANSFERS',r.qualificationReason);
 assert.equal(r.trade.cashLamports,'1000018000');assert.equal(externalPaymentEvidence(r).excludingLamports,'1000008000');
 group.instructions[2].parsed.info.lamports--;assert.equal(research('buy-sell').status,'ACCOUNT_CHANGES_ONLY');
 group.instructions[2].parsed.info.lamports++;m.postBalances[0]++;assert.equal(research('buy-sell').status,'ACCOUNT_CHANGES_ONLY');
});

test('opt-in Lighthouse admits only exact accountless slot upper bound',()=>{
 const x=tx(1,'buy'),msg=x.transaction.message,b=Buffer.alloc(12);b[0]=15;b.writeBigUInt64LE(BigInt(x.slot+1),3);b[11]=5;
 const ix={programId:'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95',stackHeight:1,accounts:[],data:base58Encode(b)};
 msg.instructions.push(ix);x.meta.logMessages.push('Program '+ix.programId+' invoke [1]','Program '+ix.programId+' success');
 const research=()=>deriveHistoryEvidence(x,{wallet,signature:x.transaction.signatures[0],slot:x.slot,nonceResearch:'clock'});
 assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
 assert.equal(research().status,'SINGLE_SWAP_CASH_FLOW_CANDIDATE',research().qualificationReason);
 assert.equal(lighthouseSlotGuard(x,1).maximumSlot,String(x.slot+1));
 ix.accounts.push(wallet);assert.equal(research().status,'ACCOUNT_CHANGES_ONLY');ix.accounts=[];
 b[11]=4;ix.data=base58Encode(b);assert.equal(research().status,'ACCOUNT_CHANGES_ONLY');
 b[11]=5;b.writeBigUInt64LE(BigInt(x.slot-1),3);ix.data=base58Encode(b);assert.equal(research().status,'ACCOUNT_CHANGES_ONLY');
 b.writeBigUInt64LE(BigInt(x.slot+1),3);ix.data=base58Encode(b);x.meta.innerInstructions.push({index:1,instructions:[{programId:zero}]});assert.equal(lighthouseSlotGuard(x,1),null);
});

test('mediated lifecycle proves seeded creation and closing rent without treating rent as trade cost',()=>{
 const tokenProgram='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',seed='fixture',address=base58Encode(createHash('sha256').update(base58Decode(wallet)).update(Buffer.from(seed)).update(base58Decode(tokenProgram)).digest());
 for(const side of ['buy','sell']){
  const buy=side==='buy',x=mediatedTx(buy?1:2,side),msg=x.transaction.message,m=x.meta,nonce=pk(19),sysvar='SysvarRecentB1ockHashes11111111111111111111',quote=buy?1000000000:1200000000,rent=2039280;
  [msg.accountKeys[0],msg.accountKeys[1]]=[{pubkey:wallet,signer:true},{pubkey:pk(12),signer:false}];msg.accountKeys[2].pubkey=address;
  const root=msg.instructions[0],g=m.innerInstructions[0];root.accounts=root.accounts.map(k=>k===token?address:k);g.instructions[0].accounts=g.instructions[0].accounts.map(k=>k===token?address:k);
  const info=g.instructions[1].parsed.info;if(buy)info.destination=address;else info.source=address;
  const rows=buy?m.postTokenBalances:m.preTokenBalances;rows[0].programId=tokenProgram;
  if(buy){m.preTokenBalances.shift();m.preBalances[2]=0}else{m.postTokenBalances.shift();m.postBalances[2]=0}
  m.postBalances[0]=m.preBalances[0]+(buy?-quote-3000-rent:quote-3000+rent)-m.fee;m.postBalances[1]=m.preBalances[1];
  msg.accountKeys.push({pubkey:nonce,signer:false},{pubkey:sysvar,signer:false});m.preBalances.push(1000000,1);m.postBalances.push(1000000,1);
  const ni={programId:zero,stackHeight:1,parsed:{type:'advanceNonce',info:{nonceAccount:nonce,nonceAuthority:wallet,recentBlockhashesSysvar:sysvar}}};
  msg.instructions.unshift(ni);m.logMessages.unshift('Program '+zero+' invoke [1]','Program '+zero+' success');g.index=1;
  const payload=encode('pumpfun','TradeEvent',{mint,user:wallet,is_buy:buy,ix_name:buy?'buy_exact_quote_in':'sell',sol_amount:quote,quote_mint:zero,quote_amount:quote,token_amount:1000000,fee:1000,creator_fee:2000,timestamp:NOW/1000+1});
  g.instructions[2].data=base58Encode(Buffer.concat([Buffer.from('e445a52e51cb9a1d','hex'),payload]));
  if(buy){
   msg.instructions.splice(1,0,{programId:zero,stackHeight:1,parsed:{type:'createAccountWithSeed',info:{base:wallet,source:wallet,newAccount:address,owner:tokenProgram,seed,space:165,lamports:rent}}});g.index=2;
   g.instructions[0].accounts.push(pk(15));
   g.instructions.splice(2,0,{programId:zero,stackHeight:3,parsed:{type:'transfer',info:{source:wallet,destination:pk(15),lamports:quote+3000}}});
   g.instructions.unshift({programId:tokenProgram,stackHeight:2,parsed:{type:'initializeAccount3',info:{account:address,mint,owner:wallet}}});
   m.logMessages.splice(2,0,'Program '+zero+' invoke [1]','Program '+zero+' success');
   m.logMessages.splice(5,0,'Program '+tokenProgram+' invoke [2]','Program '+tokenProgram+' success');
   m.logMessages.splice(10,0,'Program '+zero+' invoke [3]','Program '+zero+' success');
  }else{
   msg.instructions.push({programId:tokenProgram,stackHeight:1,parsed:{type:'closeAccount',info:{account:address,owner:wallet,destination:wallet}}});
   m.logMessages.push('Program '+tokenProgram+' invoke [1]','Program '+tokenProgram+' success');
  }
  const research=mode=>deriveHistoryEvidence(x,{wallet,signature:x.transaction.signatures[0],slot:x.slot,nonceResearch:mode});
  assert.equal(research('clock').status,'ACCOUNT_CHANGES_ONLY');
  const r=research('lifecycle');assert.equal(r.status,'MEDIATED_SWAP_CASH_FLOW_CANDIDATE',r.qualificationReason);
  assert.equal(r.trade.cashLamports,String(buy?quote+3000+m.fee:quote-3000-m.fee));
  assert.equal(r.mediated.lifecycleResearch.rentDeltaLamports,String(buy?rent:-rent));
  m.postBalances[0]++;assert.equal(research('lifecycle').status,'ACCOUNT_CHANGES_ONLY');m.postBalances[0]--;
  if(buy){
   const create=msg.instructions.splice(1,1)[0];create.stackHeight=2;g.index=1;g.instructions.unshift(create);
   m.logMessages.splice(2,2);m.logMessages.splice(3,0,'Program '+zero+' invoke [2]','Program '+zero+' success');
  }else{
   const close=msg.instructions.pop();close.stackHeight=2;g.instructions.push(close);msg.instructions.shift();g.index=0;
   m.logMessages.splice(0,2);m.logMessages.splice(-2,2);m.logMessages.splice(-1,0,'Program '+tokenProgram+' invoke [2]','Program '+tokenProgram+' success');
  }
  assert.equal(research('lifecycle').status,'ACCOUNT_CHANGES_ONLY');
  const nr=research('nested');assert.equal(nr.status,'MEDIATED_SWAP_CASH_FLOW_CANDIDATE',nr.qualificationReason);assert.equal(nr.trade.cashLamports,r.trade.cashLamports);
  assert.equal(nr.mediated.nestedLifecycleResearch.type,buy?'NESTED_SEEDED_CREATE':'NESTED_CLOSE');
  m.postBalances[0]++;assert.equal(research('nested').status,'ACCOUNT_CHANGES_ONLY');
 }
});

test('Lighthouse owned token amount bounds require pre-swap matching balance and no intervening account mutation',()=>{
 const x=tx(1,'buy',{preRaw:'10',postRaw:'1000010'}),m=x.meta,msg=x.transaction.message,program='L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95';
 for(const r of [...m.preTokenBalances,...m.postTokenBalances])r.programId='TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
 const guard=(value,operator)=>{const b=Buffer.alloc(13);b[0]=2;b[2]=64;b[3]=7;b.writeBigUInt64LE(BigInt(value),4);b[12]=operator;return {programId:program,stackHeight:1,accounts:[token],data:base58Encode(b)}};
 const lower=guard(1,4),upper=guard(10,5);msg.instructions.unshift(lower,upper);m.logMessages.unshift('Program '+program+' invoke [1]','Program '+program+' success','Program '+program+' invoke [1]','Program '+program+' success');
 const run=()=>deriveHistoryEvidence(x,{wallet,signature:x.transaction.signatures[0],slot:x.slot,nonceResearch:'amount-guards'});
 const r=run();assert.equal(r.status,'SINGLE_SWAP_CASH_FLOW_CANDIDATE',r.qualificationReason);assert.equal(r.qualifiedAdministrativeInstructions.filter(i=>i.type==='LIGHTHOUSE_OWNED_TOKEN_AMOUNT_BOUND').length,2);
 assert.equal(derive(x).status,'ACCOUNT_CHANGES_ONLY');
 upper.data=guard(9,5).data;assert.equal(run().status,'ACCOUNT_CHANGES_ONLY');upper.data=guard(10,5).data;
 lower.accounts=[wallet];assert.equal(run().status,'ACCOUNT_CHANGES_ONLY');lower.accounts=[token];
 m.innerInstructions.push({index:0,instructions:[{programId:zero}]});assert.equal(run().status,'ACCOUNT_CHANGES_ONLY');
});
