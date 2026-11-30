import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PROGRAMS,HeliusCollector} from '../mi/helius-collector.mjs';
import {NATIVE_SCHEMAS,NATIVE_VARIANTS} from '../mi/native-schema.mjs';
import {base58Encode,base58Decode,decodeNativeEvent,decodeLogEvents,decodeTransactionEvents} from '../mi/native-decoder.mjs';
import {decodeSolUsd,decodeQuoteUsd,QUOTE_ORACLES,PYTH_RECEIVER} from '../mi/native-oracle.mjs';
import {NativeMarket} from '../mi/native-market.mjs';
import {WalletStore} from '../mi/wallet-store.mjs';

// Deterministic protocol-byte regression fixtures only. Not market research,
// real transaction receipts, historical coverage or profit evidence.
const pk=n=>base58Encode(Buffer.alloc(32,n));
const MINT=pk(3),CURVE=pk(4),POOL=pk(5),SOL='1'.repeat(32);
const REAL_USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const sig=n=>base58Encode(Buffer.alloc(64,n));
const NOW=1800000000000;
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
const launch=(time=NOW,quote=SOL)=>encode('pumpfun','CreateEvent',{
 name:'Native fixture',symbol:'NF',uri:'ipfs://'+'b'.repeat(59),mint:MINT,
 bonding_curve:CURVE,user:pk(6),creator:pk(6),timestamp:time/1000,
 token_total_supply:'1000000000000000',quote_mint:quote,virtual_token_reserves:'1000000000000000',
 virtual_quote_reserves:'30000000000'
});
const trade=(time,who=7,reserve=30000000000n,quote=SOL,amount=1000000000n,buy=true)=>encode('pumpfun','TradeEvent',{
 mint:MINT,user:pk(who),timestamp:time/1000,is_buy:buy,quote_mint:quote,quote_amount:amount,
 token_amount:10000000000000n,virtual_quote_reserves:reserve,virtual_token_reserves:1000000000000000n,
 real_quote_reserves:reserve/2n,ix_name:buy?'buy':'sell'
});
const logs=(program,...payloads)=>['Program '+PROGRAMS[program]+' invoke [1]',...payloads.map(p=>'Program data: '+p.toString('base64')),'Program '+PROGRAMS[program]+' success'];
function oracle(time=NOW,symbol='SOL',price=symbol==='SOL'?100:0.99){
 const b=Buffer.alloc(134);
 createHash('sha256').update('account:PriceUpdateV2').digest().copy(b,0,0,8);
 b[40]=1;Buffer.from(QUOTE_ORACLES[symbol].feed,'hex').copy(b,41);
 b.writeBigInt64LE(BigInt(Math.round(price*1e8)),73);b.writeBigUInt64LE(10000n,81);
 b.writeInt32LE(-8,89);b.writeBigInt64LE(BigInt(time/1000-1),93);
 return {owner:PYTH_RECEIVER,data:[b.toString('base64'),'base64']};
}
function setup(walletStore=null){
 let now=NOW;const receipts=[];
 const registry={tokens:new Map(),enforceSize(){},persistSoon(){}};
 const market=new NativeMarket({registry,journal:{append:e=>receipts.push(e)},now:()=>now,walletStore});
 market.setConnected(true);
 return {market,registry,receipts,setNow:v=>{now=v},now:()=>now};
}
test('official layouts, scoped logs and CPI duplicate occurrence handling',()=>{
 const raw=launch();
 assert.equal(decodeNativeEvent('pumpfun',raw).fields.mint,MINT);
 assert.equal(decodeNativeEvent('pumpswap',raw),null);
 assert.equal(decodeNativeEvent('pumpfun',Buffer.concat([raw,Buffer.from([9])])),null);
 assert.equal(decodeLogEvents(['Program data: '+raw.toString('base64')]).events.length,0);
 const failed=logs('pumpfun',raw);failed[2]='Program '+PROGRAMS.pumpfun+' failed: custom program error';
 assert.equal(decodeLogEvents(failed).events.length,0);
 assert.equal(decodeLogEvents(logs('pumpfun',raw).slice(0,-1)).events.length,0);
 const inner={programId:PROGRAMS.pumpfun,data:base58Encode(Buffer.concat([Buffer.from('e445a52e51cb9a1d','hex'),raw]))};
 const tx={meta:{err:null,logMessages:logs('pumpfun',raw,raw),innerInstructions:[{instructions:[inner,inner]}]}};
 assert.equal(decodeTransactionEvents(tx).events.length,2);
 assert.equal(decodeTransactionEvents({meta:{...tx.meta,err:{InstructionError:[0,1]}}}).events.length,0);
 const old=NATIVE_VARIANTS.pumpfun.at(-1).schemas.TradeEvent;
 const prior=encode('pumpfun','TradeEvent',{mint:MINT,quote_mint:SOL},old);
 assert.equal(decodeNativeEvent('pumpfun',prior).fields.mint,MINT);
});
test('oracle rejects wrong owner, wrong feed, stale price and partial verification',()=>{
 const good=oracle();
 assert.equal(decodeSolUsd(good,NOW).price,100);
 assert.equal(decodeSolUsd({...good,owner:pk(9)},NOW),null);
 assert.equal(decodeSolUsd(oracle(NOW,'USDC'),NOW),null);
 assert.ok(Math.abs(decodeQuoteUsd(oracle(NOW,'USDC'),NOW,'USDC').price-0.99)<1e-12);
 assert.equal(decodeSolUsd(good,NOW+121000),null);
 const b=Buffer.from(good.data[0],'base64');b[40]=0;
 assert.equal(decodeSolUsd({...good,data:[b.toString('base64'),'base64']},NOW),null);
});
test('native launch, real reserve formula, exact observed wallets and rolling volumes',()=>{
 const {market,registry,receipts,setNow}=setup();
 assert.equal(market.acceptOracle(oracle()),true);
 market.ingestLogs(logs('pumpfun',launch()),{signature:sig(1),slot:10});
 const token=registry.tokens.get(MINT);
 token.imageUrl='https://ipfs.io/ipfs/'+ 'b'.repeat(59);token.imageSource='PUMP_TOKEN_METADATA';
 for(let i=0;i<3;i++){
  const time=NOW+i*1000;setNow(time);
  const payload=trade(time,7+i,30000000000n+BigInt(i)*1000000000n);
  const ctx={signature:sig(10+i),slot:11+i,at:time};
  assert.equal(market.ingestLogs(logs('pumpfun',payload),ctx),1);
  assert.equal(market.ingestLogs(logs('pumpfun',payload),ctx),0);
 }
 const t=market.view({activeOnly:true}).tokens[0];
 assert.ok(t);assert.equal(t.market.valuationKind,'LAUNCH_SUPPLY_FDV_ESTIMATE');
 assert.ok(Math.abs(t.market.marketCapUsd-3200)<1e-8);
 assert.equal(t.market.volume5mUsd,300);assert.equal(t.market.volume1mUsd,300);
 assert.equal(t.buyerSnapshot.buyers5m,3);assert.equal(t.market.buys5m,3);
 assert.equal(t.market.coverageComplete,false);
 assert.equal(receipts.filter(r=>r.type==='mi3_native_event').length,4);
 setNow(NOW+63000);assert.equal(market.view().tokens[0].market.volume1mUsd,0);
 assert.equal(market.view({activeOnly:true}).activeTotal,0);
 setNow(NOW+301001);assert.equal(market.view().tokens[0].market.volume5mUsd,100);
 setNow(NOW+304000);assert.equal(market.view().tokens[0].market.volume5mUsd,0);
 market.setConnected(false);assert.equal(market.view().tokens[0].market,null);
});
test('USDC uses its own decimals and oracle, unsupported quotes and missing USD never become qualifying volume',()=>{
 const {market,registry,setNow}=setup();
 market.acceptOracle(oracle(NOW,'USDC',0.99),'USDC');
 market.ingestLogs(logs('pumpfun',launch(NOW,REAL_USDC)),{signature:sig(1),slot:1});
 const t=registry.tokens.get(MINT);t.imageUrl='https://ipfs.io/ipfs/a';t.imageSource='PUMP_TOKEN_METADATA';
 market.ingestLogs(logs('pumpfun',trade(NOW,7,3000000000n,REAL_USDC,100000000n)),{signature:sig(2),slot:2});
 assert.ok(Math.abs(market.view().tokens[0].market.volume5mUsd-99)<1e-9);
 assert.equal(market.view().tokens[0].market.quoteSymbol,'USDC');
 setNow(NOW+1000);
 assert.equal(market.ingestLogs(logs('pumpfun',trade(NOW+1000,8,3000000000n,pk(9))),{signature:sig(3),slot:3}),0);
 const other=setup();other.market.ingestLogs(logs('pumpfun',launch()),{signature:sig(1),slot:1});
 other.market.ingestLogs(logs('pumpfun',trade(NOW)),{signature:sig(2),slot:2});
 assert.equal(other.market.view().tokens[0].market.volume5mUsd,null);
 assert.equal(other.market.view().tokens[0].market.marketCapUsd,null);
});
test('canonical migrated PumpSwap trades use execution price and do not mix old curve volume',()=>{
 const {market,registry,setNow}=setup();market.acceptOracle(oracle());
 market.ingestLogs(logs('pumpfun',launch()),{signature:sig(1),slot:1});
 market.ingestLogs(logs('pumpfun',trade(NOW)),{signature:sig(2),slot:2});
 setNow(NOW+1000);
 const migration=encode('pumpfun','CompletePumpAmmMigrationEvent',{mint:MINT,bonding_curve:CURVE,pool:POOL,timestamp:(NOW+1000)/1000,quote_mint:SOL});
 market.ingestLogs(logs('pumpfun',migration),{signature:sig(3),slot:3});
 assert.equal(market.view().tokens[0].market,null);
 const swap=encode('pumpswap','BuyEvent',{timestamp:(NOW+1000)/1000,pool:POOL,user:pk(8),base_amount_out:1000000000000n,quote_amount_in:1000000000n});
 market.ingestLogs(logs('pumpswap',swap),{signature:sig(4),slot:4});
 const t=market.view().tokens[0];assert.equal(t.market.priceKind,'AMM_EXECUTION_PRICE');
 assert.equal(t.market.volume5mUsd,100);assert.equal(t.market.liquidityUsd,null);
 assert.ok(registry.tokens.get(MINT).programs.includes('pumpswap'));
});
class FakeSocket{
 constructor(){this.handlers={};this.sent=[]}
 addEventListener(type,fn){(this.handlers[type]??=[]).push(fn)}
 emit(type,value){for(const fn of this.handlers[type]||[])fn(type==='message'?{data:JSON.stringify(value)}:{})}
 send(msg){this.sent.push(JSON.parse(msg))}
 close(){this.emit('close')}
}
test('native full transport uses one raw transaction subscription and two account subscriptions; dispatches by ACK',async()=>{
 const ws=new FakeSocket(),seen=[],oracleSeen=[],journal={append(){},status(){return {}},async close(){}};
 const c=new HeliusCollector({apiKey:'test',journal,wsFactory:()=>ws,fullStream:true,oracleAccounts:{SOL:QUOTE_ORACLES.SOL.account,USDC:QUOTE_ORACLES.USDC.account},
  onFullTransaction:(tx,ctx)=>seen.push(ctx),onOracle:(value,symbol)=>oracleSeen.push(symbol),
  config:{rpcPerMinute:0}});
 try{
  c.start();ws.emit('open');assert.equal(ws.sent.length,3);
  assert.equal(ws.sent[0].method,'transactionSubscribe');
  assert.equal(ws.sent[0].params[1].encoding,'jsonParsed');
  for(let i=0;i<3;i++)ws.emit('message',{id:ws.sent[i].id,result:901+i});
  assert.equal(c.status().connectionState,'ACTIVE');
  ws.emit('message',{method:'transactionNotification',params:{subscription:901,result:{signature:sig(1),slot:12,transaction:{meta:{err:null}}}}});
  assert.equal(seen.length,1);
  ws.emit('message',{method:'accountNotification',params:{subscription:903,result:{value:oracle(NOW,'USDC')}}});
  assert.deepEqual(oracleSeen,['USDC']);
 }finally{await c.stop()}
});

test('accepted native trade hooks populate the durable wallet ledger, not just token cards',()=>{
 const ledger=new WalletStore({file:':memory:',now:()=>NOW});
 try{
  const {market,setNow}=setup(ledger);
  market.acceptOracle(oracle());
  market.ingestLogs(logs('pumpfun',launch()),{signature:sig(1),slot:1});
  const buy=trade(NOW,7,30000000000n,SOL,1000000000n,true);
  const context={signature:sig(2),slot:2,at:NOW};
  assert.equal(market.ingestLogs(logs('pumpfun',buy),context),1);
  assert.equal(market.ingestLogs(logs('pumpfun',buy),context),0);
  setNow(NOW+1000);
  const sell=trade(NOW+1000,7,31000000000n,SOL,1200000000n,false);
  assert.equal(market.ingestLogs(logs('pumpfun',sell),{signature:sig(3),slot:3,at:NOW+1000}),1);
  const p=ledger.profile(pk(7));
  assert.equal(p.observations,2);assert.equal(p.pricedMatchedSells,1);
  assert.ok(Math.abs(p.observedGrossPnlUsd-20)<1e-6);
  assert.equal(p.recentReceipts[0].costStatus,'GROSS_ONLY_UNRECONCILED');
  assert.equal(p.recentReceipts[0].quoteRaw,'1200000000');
  assert.equal(p.behavior.entryTiming.samples,1);
  assert.equal(p.behavior.entryTiming.median,0);
  assert.equal(p.behavior.holding.median,1);
  assert.equal(p.netProfitVerified,false);
  market.setConnected(false);assert.equal(ledger.status().connected,false);
 }finally{ledger.close()}
});
