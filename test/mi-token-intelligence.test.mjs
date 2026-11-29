import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PROGRAMS} from '../mi/helius-collector.mjs';
import {DailyUsageBudget} from '../mi/daily-budget.mjs';
import {decodeBase58,decodePumpCreate,extractTokenIdentities,
 parseDexPair,safeHttps,TokenIntelligence} from '../mi/token-intelligence.mjs';

const MINT='5'.repeat(44),OTHER='6'.repeat(44),SIG='3'.repeat(88);
const b58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function encodeBase58(buffer){
 let num=BigInt('0x'+buffer.toString('hex')),out='';
 while(num){out=b58[Number(num%58n)]+out;num/=58n}
 return out||'1';
}
const string=s=>{const b=Buffer.from(s);
 const len=Buffer.alloc(4);len.writeUInt32LE(b.length);return Buffer.concat([len,b])};
function createTx(){
 const data=Buffer.concat([
  createHash('sha256').update('global:create_v2').digest().subarray(0,8),
  string('Research Cat'),string('RCAT'),
  string('https://ipfs.io/ipfs/QmTest')]);
 return {slot:8080,blockTime:1795910000,meta:{
  err:null,logMessages:[
   'Program '+PROGRAMS.pumpfun+' invoke [1]',
   'Program log: Instruction: CreateV2',
   'Program '+PROGRAMS.pumpfun+' success'],
  preTokenBalances:[],postTokenBalances:[],innerInstructions:[]},
  transaction:{message:{instructions:[
   {programId:PROGRAMS.pumpfun,accounts:[MINT],data:encodeBase58(data)}
  ]}}};
}
test('create_v2 discriminator decodes actual mint, symbol, name and URI; a failed tx cannot become a token',()=>{
 const t=createTx();
 assert.deepEqual(decodePumpCreate(t).map(x=>({mint:x.mint,name:x.name,symbol:x.symbol})),
  [{mint:MINT,name:'Research Cat',symbol:'RCAT'}]);
 const tokens=extractTokenIdentities(t,{signature:SIG,program:'pumpfun'});
 assert.equal(tokens.length,1);
 assert.equal(tokens[0].kind,'LAUNCH');
 assert.equal(tokens[0].directionalTradeVerified,false);
 assert.equal(tokens[0].verifiedBuyer,null);
 t.meta.err={InstructionError:[1,{Custom:1}]};
 assert.deepEqual(extractTokenIdentities(t,{signature:SIG,program:'pumpfun'}),[]);
 assert.equal(decodeBase58('0bad'),null);
});
test('RPC mint association requires real program invocation AND changed token balance',()=>{
 const tx={slot:101,blockTime:null,meta:{err:null,
  logMessages:['Program '+PROGRAMS.pumpswap+' invoke [1]'],
  preTokenBalances:[{accountIndex:2,mint:MINT,uiTokenAmount:{amount:'100'}}],
  postTokenBalances:[{accountIndex:2,mint:MINT,uiTokenAmount:{amount:'250'}}],
  innerInstructions:[]},
  transaction:{message:{instructions:[]}}};
 assert.deepEqual(extractTokenIdentities(tx,{signature:SIG,program:'pumpswap'})
  .map(x=>x.mint),[MINT]);
 tx.meta.logMessages=['Program log: mention only'];
 assert.equal(extractTokenIdentities(tx,{signature:SIG,program:'pumpswap'}).length,0);
 tx.meta.logMessages=['Program '+PROGRAMS.pumpswap+' invoke [1]'];
 tx.meta.preTokenBalances[0].uiTokenAmount.amount='250';
 assert.equal(extractTokenIdentities(tx,{signature:SIG,program:'pumpswap'}).length,0);
});
test('market snapshots select exact Solana mint primary pair, do not invent unique buyers',()=>{
 const raw=[
  {chainId:'ethereum',baseToken:{address:MINT},pairAddress:'7'.repeat(44),
   marketCap:9999999},
  {chainId:'solana',baseToken:{address:OTHER},pairAddress:'8'.repeat(44),
   marketCap:8000000},
  {chainId:'solana',baseToken:{address:MINT,name:'Research Cat',symbol:'RCAT'},
   pairAddress:'9'.repeat(44),liquidity:{usd:10},marketCap:999,txns:{m5:{buys:1000,sells:999}}},
  {chainId:'solana',baseToken:{address:MINT,name:'Research Cat',symbol:'RCAT'},
   pairAddress:'A'.repeat(44),liquidity:{usd:12000},marketCap:21000,
   fdv:23000,volume:{m5:1300},txns:{m5:{buys:24,sells:11}},
   priceChange:{m5:-8.1},
   info:{imageUrl:'https://cdn.dexscreener.com/asset/cat.png'}}
 ];
 const pair=parseDexPair(raw,MINT,1800000000000);
 assert.equal(pair.marketCapUsd,21000);
 assert.equal(pair.fdvUsd,23000);
 assert.equal(pair.buys5m,24);
 assert.equal(pair.sells5m,11);
 assert.equal(pair.change5mPct,-8.1);
 assert.equal(pair.pairsObserved,2);
 assert.ok(!('uniqueBuyers' in pair));
 assert.ok(!('wallets' in pair));
 // OTHER actually has an exact Solana base-mint match in this fixture.
 assert.equal(parseDexPair(raw,OTHER).marketCapUsd,8000000);
 assert.equal(parseDexPair(raw,OTHER).pair,'8'.repeat(44));
 assert.equal(parseDexPair(raw,'B'.repeat(44)),null);
 // A mint appearing only on the wrong chain or as a quote is not a match.
 assert.equal(parseDexPair([raw[0]],MINT),null);
 assert.equal(parseDexPair([{...raw[1],quoteToken:{address:MINT}}],MINT),null);
 assert.equal(safeHttps('http://127.0.0.1/private'),null);
 assert.equal(safeHttps('https://127.0.0.1/private'),null);
 assert.equal(safeHttps('https://example.com/x',{metadata:true}),null);
});
test('token registry persists only verified identity, then overlays separately attributed provider snapshots',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2-token-test-'));
 const eventJournal=[],journal={append:e=>eventJournal.push(e)};
 let now=1800000000000;
 const fetchFn=async url=>{
  if(url.startsWith('https://api.dexscreener.com/'))return {
   ok:true,text:async()=>JSON.stringify([{
    chainId:'solana',pairAddress:'A'.repeat(44),
    baseToken:{address:MINT,name:'Research Cat',symbol:'RCAT'},
    liquidity:{usd:11000},marketCap:31000,fdv:32000,
    txns:{m5:{buys:3,sells:2}},volume:{m5:2200},
    info:{imageUrl:'https://cdn.dexscreener.com/cat.png'}}])
  };
  return {ok:true,text:async()=>JSON.stringify({image:'https://ipfs.io/ipfs/my-cat-image'})};
 };
 try{
  const stateFile=join(dir,'tokens.json');
  const t=new TokenIntelligence({journal,fetchFn,now:()=>now,
   stateFile,dexEveryMs:0});
  t.receiveTransaction(createTx(),{signature:SIG,program:'pumpfun',at:now});
  assert.equal(t.view().total,1);
  assert.equal(t.view().tokens[0].name,'Research Cat');
  assert.equal(t.view().tokens[0].market,null);
  assert.equal(t.view().tokens[0].imageUrl,null);
  await t.fetchMarket();
  assert.equal(t.view().tokens[0].market.marketCapUsd,31000);
  assert.equal(t.view().tokens[0].market.buys5m,3);
  assert.equal(t.view().tokens[0].market.source,'DEXSCREENER_PRIMARY_PAIR_SNAPSHOT');
  t.close();
  const restored=new TokenIntelligence({journal,fetchFn,now:()=>now,
   stateFile,dexEnabled:false,metadataEnabled:false});
  assert.equal(restored.view().total,1);
  assert.equal(restored.view().tokens[0].market.liquidityUsd,11000);
  restored.close();
  assert.ok(eventJournal.some(x=>x.type==='mi2_token_identity'));
  assert.ok(eventJournal.some(x=>x.type==='mi2_market_snapshot'));
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('UTC-day Helius byte and RPC caps persist across simulated restarts',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2-quota-'));
 const file=join(dir,'daily-usage.json');
 try{
  const opts={file,now:()=>1800000000000,dailyMb:1,rpcDailyCap:2};
  const first=new DailyUsageBudget(opts);
  assert.equal(first.observeBytes(300000),true);
  assert.equal(first.recordRpc(),true);
  first.close();
  const second=new DailyUsageBudget(opts);
  assert.equal(second.status().receivedBytes,300000);
  assert.equal(second.status().rpcAttempts,1);
  assert.equal(second.recordRpc(),true);
  assert.equal(second.recordRpc(),false);
  assert.equal(second.observeBytes(900000),false);
  second.close();
  const third=new DailyUsageBudget(opts);
  assert.equal(third.canConnect(),false);
  assert.equal(third.canRpc(),false);
 }finally{await rm(dir,{recursive:true,force:true})}
});
