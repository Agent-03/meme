import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LaunchFeed,parseLaunch,parseWatchedTrade} from '../mi/launch-feed.mjs';
import {TokenIntelligence} from '../mi/token-intelligence.mjs';
import {DailyUsageBudget} from '../mi/daily-budget.mjs';

const MINT='5'.repeat(44),SIGN='3'.repeat(88);
const SOL='So11111111111111111111111111111111111111112';
function creation(sig=SIGN){
 return {txType:'create',signature:sig,mint:MINT,name:'New Cat',
  symbol:'CAT',uri:'https://ipfs.io/ipfs/'+'a'.repeat(46),
  quoteMint:SOL,marketCapSol:37.5};
}
class FakeSocket{
 constructor(){this.handlers=new Map();this.sent=[]}
 addEventListener(name,listener){
  if(!this.handlers.has(name))this.handlers.set(name,[]);
  this.handlers.get(name).push(listener);
 }
 emit(type,payload){
  for(const fn of this.handlers.get(type)||[])fn(type==='message'?
   {data:JSON.stringify(payload)}:{})
 }
 send(message){this.sent.push(JSON.parse(message))}
 close(){this.emit('close')}
}
const journal=()=>{const entries=[];return {entries,append:x=>entries.push(x)}};

test('free launch feed retains provider provenance and native SOL cap',()=>{
 const launch=parseLaunch(creation());
 assert.equal(launch.mint,MINT);
 assert.equal(launch.onchainVerified,false);
 assert.equal(launch.launchMarketCapSol,37.5);
 const bad={...creation(),quoteContextResolved:false};
 assert.equal(parseLaunch(bad).launchMarketCapSol,null);
 const trade=parseWatchedTrade({txType:'buy',signature:SIGN,mint:MINT,
  quoteMint:SOL,marketCapSol:44.2});
 assert.equal(trade.marketCapSol,44.2);
 assert.equal(parseWatchedTrade({txType:'sell',mint:MINT}),null);
});

test('source announcement appears immediately while remaining NOT verified',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2b-launch-'));
 const j=journal();
 let called=0;
 const fetchFn=async url=>{
  called++;
  assert.match(url,/^https:\/\/(ipfs\.io|gateway\.pinata\.cloud)/);
  return {ok:true,headers:{get:()=> 'application/json'},
   text:async()=>JSON.stringify({image:'ipfs://'+'b'.repeat(59)})};
 };
 try{
  const db=new TokenIntelligence({journal:j,fetchFn,
   stateFile:join(dir,'tokens.json'),dexEnabled:false});
  assert.equal(db.receiveAnnouncement(parseLaunch(creation())),true);
  assert.equal(db.view().total,1);
  assert.equal(db.view().tokens[0].verifiedOnchain,false);
  assert.equal(db.view().tokens[0].launchMarketCapSol,37.5);
  await db.fetchMetadata();
  assert.equal(called,1);
  assert.match(db.view().tokens[0].imageUrl,/^https:\/\/ipfs\.io\/ipfs\//);
  assert.equal(db.view().tokens[0].imageSource,'PUMP_TOKEN_METADATA');
  db.setWatching(MINT,true);
  assert.equal(db.view().tokens[0].watching,true);
  assert.equal(db.receiveWatchedTrade({
   mint:MINT,signature:'6'.repeat(88),txType:'buy',at:Date.now(),
   traderPublicKey:'7'.repeat(44),marketCapSol:40}),true);
  assert.equal(db.view().tokens[0].watchFlow5m.buys5m,1);
  assert.equal(db.view().tokens[0].watchFlow5m.sells5m,0);
  assert.equal(db.view().tokens[0].watchFlow5m.distinctObservedBuyingWallets,1);
  assert.equal(db.view().tokens[0].verifiedOnchain,false);
  db.close();
  const saved=JSON.parse(await readFile(join(dir,'tokens.json'),'utf8'));
  assert.equal(saved.tokens[0].watching,true);
  assert.ok(j.entries.some(e=>e.type==='mi2_image_metadata'));
 }finally{await rm(dir,{recursive:true,force:true})}
});

test('same launch signature can upgrade unverified announcement to verified Helius token',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2b-verify-'));
 const db=new TokenIntelligence({journal:journal(),
  stateFile:join(dir,'tokens.json'),dexEnabled:false,metadataEnabled:false});
 try{
  const launch=parseLaunch(creation());
  db.receiveAnnouncement(launch);
  assert.equal(db.view().tokens[0].verifiedOnchain,false);
  const tx={slot:222,blockTime:1795900000,
   meta:{err:null,logMessages:[
    'Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [1]'],
    preTokenBalances:[{accountIndex:2,mint:MINT,uiTokenAmount:{amount:'0'}}],
    postTokenBalances:[{accountIndex:2,mint:MINT,uiTokenAmount:{amount:'1'}}],
    innerInstructions:[]},
   transaction:{message:{instructions:[]}}};
  db.receiveTransaction(tx,{signature:SIGN,program:'pumpfun',at:Date.now()});
  const token=db.view().tokens[0];
  assert.equal(token.verifiedOnchain,true);
  assert.equal(token.observedRpcTransactions,1);
  assert.equal(db.view().total,1,'Same mint must not be duplicated');
 }finally{db.close();await rm(dir,{recursive:true,force:true})}
});

test('free discovery and explicit trade monitoring use same connection with ack and cap',async()=>{
 const j=journal(),ws=new FakeSocket(),launches=[],trades=[];
 const budget={tradeDailyCap:2,tradeMessages:0,
  canTrade(){return this.tradeMessages<2},
  recordTradeMessage(){if(!this.canTrade())return false;
   this.tradeMessages++;return true}
 };
 const feed=new LaunchFeed({journal:j,wsFactory:()=>ws,
  onLaunch:x=>launches.push(x),onTrade:x=>trades.push(x),
  budget,tradeEnabled:true,maxTradeSubscriptions:2,tradeSessionLimit:2});
 feed.start();ws.emit('open');
 assert.equal(ws.sent.filter(x=>x.method==='subscribeNewToken').length,1);
 assert.equal(ws.sent.filter(x=>x.method==='subscribeTokenTrade').length,0);
 ws.emit('message',{type:'subscribed',method:'subscribeNewToken'});
 assert.equal(feed.status().state,'SUBSCRIBED');
 ws.emit('message',creation());
 assert.equal(launches.length,1);
 assert.equal(feed.setWatching(MINT,true).tradeRequested,true);
 assert.equal(ws.sent.filter(x=>x.method==='subscribeTokenTrade').length,1);
 // Do not treat trades as observed until actual provider ack.
 ws.emit('message',{txType:'buy',mint:MINT,signature:'6'.repeat(88)});
 assert.equal(trades.length,0);
 ws.emit('message',{type:'subscribed',method:'subscribeTokenTrade',keys:[MINT]});
 ws.emit('message',{txType:'buy',mint:MINT,signature:'6'.repeat(88)});
 assert.equal(trades.length,1);
 assert.equal(budget.tradeMessages,1);
 ws.emit('message',{txType:'sell',mint:MINT,signature:'7'.repeat(88)});
 assert.equal(trades.length,2);
 assert.equal(feed.status().tradePaused,true);
 assert.ok(ws.sent.some(x=>x.method==='unsubscribeTokenTrade'));
 assert.equal(feed.status().tradeAcknowledgedMints.length,0);
 // Launch discovery remains active when trade budget is exhausted.
 ws.emit('message',creation('8'.repeat(88)));
 assert.equal(launches.length,2);
 feed.stop();
});

test('daily watched-trade cap persists after restart and does not reset',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2b-budget-'));
 const file=join(dir,'budget.json');
 const opts={file,dailyMb:10,rpcDailyCap:5,tradeDailyCap:2,
  now:()=>1800000000000};
 try{
  const first=new DailyUsageBudget(opts);
  assert.equal(first.recordTradeMessage(),true);
  first.close();
  const second=new DailyUsageBudget(opts);
  assert.equal(second.tradeMessages,1);
  assert.equal(second.recordTradeMessage(),true);
  assert.equal(second.canTrade(),false);
  second.close();
  const third=new DailyUsageBudget(opts);
  assert.equal(third.tradeMessages,2);
  assert.equal(third.recordTradeMessage(),false);
 }finally{await rm(dir,{recursive:true,force:true})}
});
