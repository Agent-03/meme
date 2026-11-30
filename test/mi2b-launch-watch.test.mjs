import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LaunchFeed,parseLaunch,parseWatchedTrade} from '../mi/launch-feed.mjs';
import {TokenIntelligence,safeHttps,parseBuyerPool,activeAssessment,movementEvidence,ACTIVE_DEFAULTS} from '../mi/token-intelligence.mjs';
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
 const calls=[];
 const fetchFn=async url=>{
  calls.push(url);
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
  assert.deepEqual(calls,['ipfs.io','pump.mypinata.cloud','ipfs.filebase.io'].map(host=>'https://'+host+'/ipfs/'+'a'.repeat(46)));
  assert.equal(j.entries.filter(e=>e.type==='mi2_image_metadata').length,1);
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

test('metadata supports IPFS paths, trusted redirects and retries exhausted saved records',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2b-image-'));
 const file=join(dir,'tokens.json'),j=journal();
 const cid='b'.repeat(59),url='https://ipfs.io/ipfs/'+cid+'/metadata.json';
 assert.equal(safeHttps('ipfs://ipfs/'+cid+'/metadata.json',{metadata:true}),url);
 assert.equal(safeHttps('https://'+cid+'.ipfs.dweb.link/metadata.json',{metadata:true}),url);
 assert.equal(safeHttps('https://evil.example/metadata',{metadata:true}),null);
 let now=1800000000000,calls=[];
 const fetchFn=async target=>{
  calls.push(target);
  if(target===url)return {status:302,headers:{get:()=> 'https://'+cid+'.ipfs.dweb.link/metadata.json'}};
  // Only the trusted redirect succeeds; other gateways in the race fail.
  if(target!=='https://'+cid+'.ipfs.dweb.link/metadata.json')return {ok:false,status:503};
  return {ok:true,status:200,headers:{get:()=> 'application/json'},
   text:async()=>JSON.stringify({image:'ipfs://'+cid+'/cat.png'})};
 };
 try{
  const first=new TokenIntelligence({journal:j,stateFile:file,now:()=>now,dexEnabled:false});
  first.receiveAnnouncement({...parseLaunch(creation(),now),uri:'ipfs://'+cid+'/metadata.json'});
  const saved=first.tokens.get(MINT);saved.metadataTryCount=4;saved.metadataNextTryAt=now+999999;saved.imageResolverVersion=4;
  first.close();
  const restored=new TokenIntelligence({journal:j,stateFile:file,now:()=>now,dexEnabled:false,fetchFn});
  await restored.fetchMetadata();
  assert.deepEqual(calls,[url,'https://pump.mypinata.cloud/ipfs/'+cid+'/metadata.json','https://ipfs.filebase.io/ipfs/'+cid+'/metadata.json','https://'+cid+'.ipfs.dweb.link/metadata.json']);
  assert.equal(j.entries.filter(e=>e.type==='mi2_image_metadata').length,1);
  assert.equal(restored.view().tokens[0].imageUrl,'https://ipfs.io/ipfs/'+cid+'/cat.png');
  assert.equal(restored.view().imageCoverage.withImageUrl,1);
  restored.close();
 }finally{await rm(dir,{recursive:true,force:true})}
});

test('actual lego inu metadata URI resolves its JSON image and recovers previously discarded URI',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2b-inbrowser-'));
 const cid='bafkreifb7spjwloeiymaenz7dpmf3vz4twf24d7ksskorqtqego37wrnhu';
 const uri='https://'+cid+'.ipfs.inbrowser.link/';
 const normalized='https://ipfs.io/ipfs/'+cid;
 const image='https://ipfs.io/ipfs/bafkreidp5tdj5iuhqhslocbbwueafzv5twgcwlii5znrkj4gv7nnjhpp2u';
 assert.equal(safeHttps(uri,{metadata:true}),normalized);
 assert.equal(safeHttps('https://'+cid+'.ipfs.inbrowser.link.evil.example/',{metadata:true}),null);
 const j=journal(),calls=[];
 const db=new TokenIntelligence({journal:j,stateFile:join(dir,'tokens.json'),dexEnabled:false,
  fetchFn:async url=>{
   calls.push(url);
   if(url!==normalized)return {ok:false,status:503};
   return {ok:true,status:200,headers:{get:()=> 'application/json'},
    text:async()=>JSON.stringify({name:'lego inu',symbol:'linu',image})};
  }});
 try{
  db.receiveAnnouncement({...parseLaunch(creation()),uri,name:'lego inu',symbol:'linu'});
  assert.equal(db.view().tokens[0].metadataUri,normalized);
  // Reproduce state left by the old gateway allowlist.
  const token=db.tokens.get(MINT);token.metadataUri=null;delete token.reportedMetadataUri;
  await writeFile(join(dir,'2026-11-29.ndjson'),JSON.stringify({
   type:'mi2b_launch_announcement',source:'PUMPDEV_NEW_TOKEN_FEED',mint:MINT,uri
  })+'\n');
  assert.equal(await db.recoverMetadataUris(dir),1);
  await db.fetchMetadata();
  assert.deepEqual(calls,[normalized,'https://pump.mypinata.cloud/ipfs/'+cid,'https://ipfs.filebase.io/ipfs/'+cid]);
  assert.equal(j.entries.filter(e=>e.type==='mi2_image_metadata').length,1);
  assert.equal(db.view().tokens[0].imageUrl,image);
  assert.equal(db.view().tokens[0].imageSource,'PUMP_TOKEN_METADATA');
  assert.equal(db.view().tokens[0].verifiedOnchain,false);
 }finally{db.close();await rm(dir,{recursive:true,force:true})}
});

test('active radar requires fresh movement, USD cap, volume, real image URL and distinct buyer evidence',()=>{
 const now=1800000000000,pair='A'.repeat(44),settings=ACTIVE_DEFAULTS;
 const market={at:now,pair,priceUsd:0.00001,marketCapUsd:10000,volume5mUsd:900,buys5m:18};
 const prev={...market,at:now-4000,priceUsd:0.000009};
 const raw={data:[{id:'solana_'+pair,attributes:{address:pair,transactions:{m5:{buys:18,sells:9,buyers:6,sellers:4}}},
  relationships:{base_token:{data:{id:'solana_'+MINT}}}}]};
 const buyers=parseBuyerPool(raw,MINT,pair,now);
 assert.equal(buyers.buyers5m,6);
 assert.equal(parseBuyerPool(raw,'6'.repeat(44),pair,now),null);
 assert.equal(parseBuyerPool({data:[{...raw.data[0],attributes:{address:pair,transactions:{m5:{buys:18,sells:9}}}}]},MINT,pair,now),null);
 const t={market,imageUrl:'https://ipfs.io/ipfs/cat',movement:movementEvidence(prev,market,null),buyerSnapshot:buyers};
 assert.equal(activeAssessment(t,now).eligible,true);
 assert.equal(activeAssessment({...t,imageUrl:null},now).eligible,false);
 assert.equal(activeAssessment({...t,buyerSnapshot:{...buyers,buyers5m:1}},now).eligible,false);
 assert.equal(activeAssessment({...t,market:{...market,marketCapUsd:null}},now).eligible,false);
 assert.equal(activeAssessment({...t,market:{...market,volume5mUsd:0}},now).eligible,false);
 assert.equal(activeAssessment({...t,movement:null},now).eligible,false);
 assert.equal(activeAssessment(t,now+settings.maxMarketAgeMs+1).eligible,false);
 assert.equal(movementEvidence(market,{...market,at:now+4000},null),null);
 assert.equal(movementEvidence(prev,{...market,pair:'B'.repeat(44)},null),null);
});

test('active radar prioritizes repeated market updates, qualifies with separate buyer evidence, and retires stale tokens',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2c-active-'));
 const pair='A'.repeat(44);let now=1800000000000,price=0.00001,queries=0;
 const db=new TokenIntelligence({journal:journal(),stateFile:join(dir,'tokens.json'),now:()=>now,
  dexEveryMs:2000,metadataEnabled:false,fetchFn:async url=>{
   if(url.startsWith('https://api.dexscreener.com/')){
    queries++;
    return {ok:true,text:async()=>JSON.stringify([{chainId:'solana',pairAddress:pair,
     baseToken:{address:MINT},priceUsd:String(price),marketCap:price*1000000000,
     liquidity:{usd:3000},volume:{m5:500},txns:{m5:{buys:12,sells:6}},
     info:{imageUrl:'https://cdn.dexscreener.com/cat.png'}}])};
   }
   assert.ok(url.startsWith('https://api.geckoterminal.com/'));
   return {ok:true,text:async()=>JSON.stringify({data:[{id:'solana_'+pair,
    attributes:{address:pair,transactions:{m5:{buys:12,sells:6,buyers:5,sellers:4}}},
    relationships:{base_token:{data:{id:'solana_'+MINT}}}}]})};
  }});
 try{
  db.receiveAnnouncement(parseLaunch(creation(),now));
  await db.fetchMarket();
  assert.equal(db.view({activeOnly:true}).activeTotal,0);
  now+=4000;price*=1.1;
  await db.fetchMarket();
  assert.equal(queries,2);
  assert.equal(db.view({activeOnly:true}).activeTotal,0,'buyers cannot be inferred from buy count');
  await db.fetchBuyerActivity();
  assert.equal(db.view({activeOnly:true}).tokens[0].buyerSnapshot.buyers5m,5);
  now+=31000;
  assert.equal(db.view({activeOnly:true}).tokens.length,0);
  assert.equal(db.view().total,1,'filtering does not delete retained data');
 }finally{db.close();await rm(dir,{recursive:true,force:true})}
});

test('faster market scheduler allows disjoint concurrent batches without exceeding three',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'mi2e-throughput-'));
 let now=1800000000000;
 const requests=[],releases=[];
 const db=new TokenIntelligence({journal:journal(),stateFile:join(dir,'tokens.json'),
  now:()=>now,dexEveryMs:500,metadataEnabled:false,fetchFn:async url=>{
   requests.push(url.split('/').at(-1).split(','));
   await new Promise(resolve=>releases.push(resolve));
   return {ok:true,text:async()=> '[]'};
  }});
 try{
  const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  for(let i=0;i<100;i++){
   const mint='5'.repeat(42)+alphabet[Math.floor(i/58)]+alphabet[i%58];
   db.receiveAnnouncement({...parseLaunch(creation(),now),mint});
  }
  const a=db.fetchMarket();now+=500;
  const b=db.fetchMarket();now+=500;
  const c=db.fetchMarket();now+=500;
  await db.fetchMarket();
  assert.equal(requests.length,3);
  assert.equal(new Set(requests.flat()).size,90);
  assert.equal(db.view().pipeline.marketBatchesInFlight,3);
  for(const release of releases)release();
  await Promise.all([a,b,c]);
  assert.equal(db.view().pipeline.marketInFlight,0);
 }finally{for(const release of releases)release();db.close();await rm(dir,{recursive:true,force:true})}
});
test('free launches continue by default and rejected launch frames are counted',()=>{
 const j=journal(),ws=new FakeSocket();
 const feed=new LaunchFeed({journal:j,wsFactory:()=>ws});
 feed.start();ws.emit('open');
 ws.emit('message',{txType:'create',mint:'bad'});
 assert.equal(feed.status().counters.launchDecodeRejected,1);
 assert.equal(feed.status().launchMessageLimit,null);
 feed.stop();
});
