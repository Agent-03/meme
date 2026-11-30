import test from 'node:test';
import assert from 'node:assert/strict';
import {PROGRAMS,HeliusCollector} from '../mi/helius-collector.mjs';
import {NATIVE_SCHEMAS} from '../mi/native-schema.mjs';
import {base58Encode,base58Decode} from '../mi/native-decoder.mjs';
import {deriveHistoryEvidence,reconstructHistory,historyFingerprint} from '../mi/wallet-history-accounting.mjs';
import {selectHistoryCohort,evaluateHistoryCohort} from '../mi/wallet-history-validation.mjs';
import {WalletStore} from '../mi/wallet-store.mjs';
import {WalletResearch} from '../mi/wallet-research.mjs';
import {WalletHistory} from '../mi/wallet-history.mjs';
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
