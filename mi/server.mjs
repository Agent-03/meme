// MI.1 fresh read-only application. No imports from the old strategy server.
import {createServer} from 'node:http';
import {RuntimePerformance,SnapshotCache} from './runtime-performance.mjs';
import {createReadStream,existsSync,readFileSync} from 'node:fs';
import {readdir,stat} from 'node:fs/promises';
import {createGunzip} from 'node:zlib';
import {pipeline} from 'node:stream/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MarketJournal,safeDay} from './journal.mjs';
import {HeliusCollector} from './helius-collector.mjs';
import {DailyUsageBudget} from './daily-budget.mjs';
import {TokenIntelligence} from './token-intelligence.mjs';
import {NativeMarket} from './native-market.mjs';
import {NativeStore} from './native-store.mjs';
import {WalletStore} from './wallet-store.mjs';
import {WalletResearch} from './wallet-research.mjs';
import {WalletHistory} from './wallet-history.mjs';
import {NativeIdentityRecovery} from './native-identity.mjs';
import {decodeLogEvents} from './native-decoder.mjs';
import {configureQuoteOracles,QUOTE_ORACLES} from './native-oracle.mjs';

export function readLocalEnv(path='.env',prior=process.env){
 const result={...prior};
 try{
  for(const line of readFileSync(path,'utf8').split(/\r?\n/)){
   const m=line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
   if(!m)continue;
   let value=m[2].trim();
   if((value.startsWith('"')&&value.endsWith('"'))||
      (value.startsWith("'")&&value.endsWith("'")))value=value.slice(1,-1);
   else value=value.replace(/\s+#.*$/,'');
   if(result[m[1]]===undefined||result[m[1]]==='')result[m[1]]=value;
  }
 }catch{}
 return result;
}
const int=(x,min,max,d)=>Number.isInteger(Number(x))?
 Math.max(min,Math.min(max,Number(x))):d;
const root=fileURLToPath(new URL('../',import.meta.url));
const webRoot=fileURLToPath(new URL('./web/',import.meta.url));
const env=readLocalEnv(join(root,'.env'));
const port=env.PORT==='0'?0:int(env.PORT,1025,65535,8788);
const perf=new RuntimePerformance();
const journalFolder=resolve(root,env.MI_JOURNAL_DIR||'.data/mi1/journal');
const journal=new MarketJournal({
 directory:journalFolder,
 maxQueue:int(env.MI_JOURNAL_QUEUE_LIMIT,250,100000,25000)
});
const usage=new DailyUsageBudget({
 file:resolve(root,env.MI_USAGE_LEDGER||'.data/mi2/daily-usage.json'),
 dailyMb:int(env.MI_WSS_DAILY_MB_CAP,1,20000,256),
 rpcDailyCap:int(env.MI_RPC_DAILY_CAP,0,10000000,400),
 tradeDailyCap:int(env.MI_WATCH_TRADE_DAILY_CAP,0,10000,120)
});
perf.mark('journal and usage ledger');
const tokenRegistry=new TokenIntelligence({
 journal,stateFile:resolve(root,env.MI_NATIVE_TOKEN_STATE||(env.MI_OFFLINE==='1'?env.MI_TOKEN_STATE:null)||'.data/mi3/tokens.json'),
 dexEnabled:false,buyerEnabled:false,metadataEnabled:env.MI_METADATA_ENABLED!=='0'
});
perf.mark('token state loaded');
const nativeFile=env.MI_OFFLINE==='1'?':memory:':resolve(root,env.MI_NATIVE_DB||'.data/mi3/native.sqlite');
const nativeStore=new NativeStore({file:nativeFile,
 maxPending:int(env.MI_NATIVE_PENDING_ROWS,10000,1000000,250000)});
perf.mark('native database opened');
for(const t of tokenRegistry.tokens.values())if(t.nativeIdentity&&t.verifiedOnchain){
 const saved=nativeStore.identity(t.mint);
 if(!saved)nativeStore.putIdentity(t);
 else if(saved.nativeIdentity&&saved.verifiedOnchain){
  // SQLite may be newer than the last JSON checkpoint after a crash.
  const lifeSlot=x=>Math.max(x.nativeLifecycle?.slot||0,x.nativeLifecycle?.accountReadSlot||0);
  const identitySlot=x=>Math.max(x.nativeIdentity?.slot||0,x.nativeIdentity?.accountReadSlot||0);
  const preferred=identitySlot(saved)>=identitySlot(t)?saved:t;
  const lifecycle=lifeSlot(saved)>=lifeSlot(t)?saved.nativeLifecycle:t.nativeLifecycle;
  const merged={...t,...preferred,nativeLifecycle:lifecycle,watching:!!t.watching,
   lastSeenAt:Math.max(t.lastSeenAt||0,saved.lastSeenAt||0)};
  tokenRegistry.tokens.set(t.mint,merged);
  // Do not rewrite identical durable identities on every restart.
  if(JSON.stringify(merged)!==JSON.stringify(saved))nativeStore.putIdentity(merged);
 }
}
perf.mark('native identity checkpoint reconciliation');
tokenRegistry.onEvict=t=>nativeStore.putIdentity(t);
tokenRegistry.onMetadataResolved=t=>nativeStore.putIdentity(t);
const oracleAccounts=configureQuoteOracles(env.MI_NATIVE_QUOTE_ORACLES||'[]');
const fullStream=env.MI_NATIVE_FULL_STREAM==='1';
const walletFile=env.MI_OFFLINE==='1'?':memory:':resolve(root,env.MI_WALLET_DB||'.data/mi4/wallets.sqlite');
const walletStore=new WalletStore({file:walletFile});
perf.mark('wallet database opened');
const walletResearch=new WalletResearch({store:walletStore,workerFile:walletFile===':memory:'?null:walletFile,workers:env.MI_RESEARCH_WORKERS===undefined?undefined:int(env.MI_RESEARCH_WORKERS,1,8,4)});
perf.mark('wallet research initialized');
const walletHistory=new WalletHistory({store:walletStore,research:walletResearch,autoLimit:int(env.MI_HISTORY_AUTO_TARGETS,0,1000,25),replayWorkers:int(env.MI_HISTORY_REPLAY_WORKERS,1,4,2),replayBatch:int(env.MI_HISTORY_REPLAY_BATCH,1,16,16),replayTimeoutMs:int(env.MI_HISTORY_REPLAY_TIMEOUT_MS,5000,120000,30000),workerFile:walletFile===':memory:'?null:walletFile,recoveryOptions:walletFile===':memory:'?null:{focusWallet:env.MI_HISTORY_FOCUS_WALLET,concurrency:int(env.MI_HISTORY_CONCURRENCY,1,32,8),batchSize:int(env.MI_HISTORY_BATCH_SIZE,1,100,10),pageSize:int(env.MI_HISTORY_PAGE_SIZE,1,1000,100),maxPageSize:int(env.MI_HISTORY_MAX_PAGE_SIZE,10,1000,1000),adaptive:env.MI_HISTORY_ADAPTIVE!=='0',focusPartitions:int(env.MI_HISTORY_FOCUS_PARTITIONS,1,32,8),backlogLimit:int(env.MI_HISTORY_BACKLOG_LIMIT,1000,1000000,5000),fullPages:env.MI_HISTORY_FULL_PAGES!=='0'}});
perf.mark('wallet history initialized');
const measure=(label,fn)=>perf.time(label,fn);
walletHistory.performanceTimer=measure;
if(walletResearch.pool)walletResearch.pool.performanceTimer=measure;
walletStore.onReceipt=r=>measure('live wallet receipt reconciliation',()=>walletResearch.onReceipt(r));
const native=new NativeMarket({registry:tokenRegistry,journal,store:nativeStore,walletStore,transport:fullStream?'FULL_TRANSACTION':'STANDARD_LOGS_WITH_BOUNDED_RPC',
 settings:{minMarketCapUsd:int(env.MI_ACTIVE_MIN_CAP_USD,1,1000000000,1000),
  minVolume5mUsd:int(env.MI_ACTIVE_MIN_VOL_USD,1,1000000000,250),
  minBuys5m:int(env.MI_ACTIVE_MIN_BUYS,1,100000,3),
  minBuyers5m:int(env.MI_ACTIVE_MIN_BUYERS,1,100000,3)}});
const collector=new HeliusCollector({
 apiKey:env.MI_OFFLINE==='1'?'':env.HELIUS_API_KEY||'',journal,budget:usage,
 programStreamEnabled:true,fullStream,oracleAccounts,
 onConnection:connected=>native.setConnected(connected),
 onOracle:(account,symbol)=>native.acceptOracle(account,symbol),
 onProgramLogs:(logs,ctx)=>measure('live program log ingestion',()=>{
  const decoded=decodeLogEvents(logs);
  native.ingest(decoded,ctx);return decoded.events.length>0&&!decoded.truncated;
 }),
 onFullTransaction:(tx,ctx)=>measure('live full transaction ingestion',()=>{native.ingestTransaction(tx,ctx);walletResearch.acceptTransaction(tx,ctx)}),
 config:{
  sampleEvery:env.MI_TX_SAMPLE_EVERY??512,
  createSampleEvery:env.MI_CREATE_SAMPLE_EVERY??16,
  rpcPerMinute:env.MI_RPC_PER_MINUTE??5,
  rpcDailyCap:env.MI_RPC_DAILY_CAP??400,
  rpcQueueCap:env.MI_RPC_QUEUE_CAP??30,
  wssSessionMbCap:env.MI_WSS_SESSION_MB_CAP??512
 }
});
collector.performanceTimer=measure;
const recovery=new NativeIdentityRecovery({market:native,collector,journal,store:nativeStore,maxPending:int(env.MI_NATIVE_RECOVERY_TARGETS,500,20000,4000)});
native.recovery=recovery;collector.nativeRecovery=recovery;collector.walletResearch=walletResearch;collector.walletHistory=walletHistory;
for(const [mint,q] of Object.entries(QUOTE_ORACLES))if(q.requiresMintVerification)recovery.enqueue('quote',mint);
const startTime=Date.now();
perf.mark('native collector initialized');
const researchCache=new SnapshotCache({ttlMs:15000}),historyCache=new SnapshotCache({ttlMs:5000});
let marketTimer=null,researchTimer=null,historyTimer=null,liveTimer=null,perfTimer=null;
const liveClients=new Set();
let liveSequence=0,lastLiveKey='',lastLiveHeartbeat=0;
// One shared local sampler, independent of upstream API request budgets.
function liveFrame(){
 const tokens=native.view({activeOnly:true,limit:150});
 const status=collector.status();
 return {tokens,status:{connectionState:status.connectionState,nativeConnected:native.connected,
  quota:{dailyBudget:{paused:!!status.quota?.dailyBudget?.paused}}}};
}
function sendLive(client,frame){
 if(client.destroyed||client.writableEnded||client.writableLength>512*1024){
  liveClients.delete(client);client.destroy();return;
 }
 client.write('id: '+(++liveSequence)+'\n'+'data: '+JSON.stringify(frame)+'\n\n');
}
function publishLive(){
 if(!liveClients.size)return;
 const frame=liveFrame();
 // The registry's view clock changes even when market observations don't.
 // Ignore that clock; never pretend unchanged upstream values are new ticks.
 const {at,...stable}=frame.tokens;
 const key=JSON.stringify({tokens:{...stable,tokens:stable.tokens.map(t=>{
  if(!t.watchFlow5m)return t;
  const {at,...flow}=t.watchFlow5m;
  return {...t,watchFlow5m:flow};
 })},status:frame.status});
 const now=Date.now();
 if(key!==lastLiveKey){
  lastLiveKey=key;lastLiveHeartbeat=now;
  for(const client of liveClients)sendLive(client,frame);
 }else if(now-lastLiveHeartbeat>=15000){
  lastLiveHeartbeat=now;
  for(const client of liveClients){
   if(client.destroyed||client.writableEnded||client.writableLength>512*1024){liveClients.delete(client);client.destroy()}
   else client.write(': heartbeat\n\n');
  }
 }
}

journal.append({type:'mi3_session_started',at:startTime,
 source:'LOCAL_COLLECTOR',coverageComplete:false,
 note:'Previous process stop time may be unknown; no historical gap is backfilled.'});
const json=(res,code,value)=>{
 const buffer=JSON.stringify(value);
 res.writeHead(code,{'Content-Type':'application/json; charset=utf-8',
  'Content-Length':Buffer.byteLength(buffer),
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 res.end(buffer);
};
const staticFiles=new Map([
 ['/',['token-index.html','text/html; charset=utf-8']],
 ['/app.js',['token-app.js','text/javascript; charset=utf-8']],
 ['/style.css',['token-style.css','text/css; charset=utf-8']],
 ['/wallets',['wallet-index.html','text/html; charset=utf-8']],
 ['/wallets.js',['wallet-app.js','text/javascript; charset=utf-8']],
 ['/wallets.css',['wallet-style.css','text/css; charset=utf-8']]
]);
async function archiveIndex(){
 try{
  const files=await readdir(journalFolder);
  const days=new Map();
  for(const file of files){
   const compressed=file.endsWith('.ndjson.gz'),day=compressed?file.slice(0,-10):file.endsWith('.ndjson')?file.slice(0,-7):null;
   if(!safeDay(day))continue;
   const info=await stat(join(journalFolder,file));if(!info.isFile())continue;
   const row=days.get(day)||{day,bytes:0,rawBytes:null,compressedBytes:null};
   if(compressed)row.compressedBytes=info.size;else row.rawBytes=info.size;
   row.bytes=row.rawBytes??row.compressedBytes??0;days.set(day,row);
  }
  return [...days.values()].sort((a,b)=>b.day.localeCompare(a.day)).slice(0,180);
 }catch{return []}
}
const server=createServer(async(req,res)=>{
 try{
  const u=new URL(req.url||'/', 'http://localhost');
  perf.request(u.pathname.startsWith('/api/mi/')?u.pathname.slice(0,80):'static',res);
  if(req.method==='POST'&&['/api/mi/wallet-watch','/api/mi/wallet-reconcile','/api/mi/wallet-history-track'].includes(u.pathname)){
   const origin=req.headers.origin;
   if(origin&&origin!==('http://127.0.0.1:'+server.address().port))return json(res,403,{error:'CROSS_ORIGIN_BLOCKED'});
   if(!String(req.headers['content-type']||'').startsWith('application/json'))return json(res,415,{error:'JSON_REQUIRED'});
   let body='';for await(const piece of req){body+=piece.toString();if(body.length>1024)return json(res,413,{error:'REQUEST_TOO_LARGE'})}
   let d;try{d=JSON.parse(body)}catch{return json(res,400,{error:'INVALID_JSON'})}
   const result=u.pathname==='/api/mi/wallet-history-track'?(typeof d?.enabled==='boolean'?walletHistory.track(d.wallet,{enabled:d.enabled}):null):u.pathname==='/api/mi/wallet-watch'?walletResearch.watch(d?.wallet,d?.watching):walletResearch.request(d?.wallet,d?.signature);
   historyCache.invalidate();researchCache.invalidate();
   return json(res,result&&!result.error?200:400,result||{error:'INVALID_OR_UNOBSERVED_REQUEST'});
  }
  if(req.method==='POST'&&u.pathname==='/api/mi/watch'){
   // Loopback-only. Reject browser cross-origin posts; no trading action exists.
   const origin=req.headers.origin;
   if(origin&&origin!==('http://127.0.0.1:'+server.address().port))
    return json(res,403,{error:'CROSS_ORIGIN_BLOCKED'});
   if(!String(req.headers['content-type']||'').startsWith('application/json'))
    return json(res,415,{error:'JSON_REQUIRED'});
   let body='',tooLarge=false;
   for await(const piece of req){
    body+=piece.toString();if(body.length>1024){tooLarge=true;break}
   }
   if(tooLarge)return json(res,413,{error:'REQUEST_TOO_LARGE'});
   let data;
   try{data=JSON.parse(body)}catch{return json(res,400,{error:'INVALID_JSON'})}
   if(typeof data?.mint!=='string'||typeof data?.watching!=='boolean')
    return json(res,400,{error:'BAD_WATCH_REQUEST'});
   if(!tokenRegistry.tokens.get(data.mint)?.nativeIdentity||!tokenRegistry.setWatching(data.mint,data.watching))
    return json(res,404,{error:'TOKEN_NOT_FOUND'});
   return json(res,200,{ok:true,mint:data.mint,watching:data.watching,
    mode:'LOCAL_NATIVE_WATCH_PREFERENCE',tradeSubscriptionRequested:false,
    tradeStreamEnabled:false,tradeProviderAcknowledged:false});
  }
  if(req.method!=='GET')return json(res,405,{error:'READ_ONLY_EXCEPT_LOCAL_WATCH_PREFERENCES'});
  if(u.pathname==='/api/mi/performance')return json(res,200,perf.snapshot());
  if(u.pathname==='/api/mi/status'){
   const view=native.view({limit:1});
   return json(res,200,{...collector.status(),transactionsDecoded:native.counters.trades>0||native.counters.launches>0,
    native:view.coverage,
    tokens:view.counters,identityRecovery:recovery.status(),identityStore:nativeStore.status(),walletIntelligence:walletStore.status(),activeTotal:view.activeTotal,
    liveDelivery:{intervalMs:100,transport:'SSE_CHANGED_SNAPSHOTS',clients:liveClients.size,
     note:'Native event-driven observations; local delivery at 100ms.'},
    serverUptimeSeconds:Math.floor((Date.now()-startTime)/1000)});}
  if(u.pathname==='/api/mi/live'){
   if(liveClients.size>=8)return json(res,503,{error:'LIVE_CLIENT_LIMIT'});
   res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8',
    'Cache-Control':'no-cache, no-transform','Connection':'keep-alive',
    'X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'});
   res.flushHeaders();res.write('retry: 1000\n\n');
   liveClients.add(res);res.once('close',()=>liveClients.delete(res));
   sendLive(res,liveFrame());return;
  }
  if(u.pathname==='/api/mi/tokens'){
   return json(res,200,native.view({
    query:u.searchParams.get('q')||'',
    activeOnly:u.searchParams.get('active')==='1',
    sort:['recent','marketcap','volume'].includes(u.searchParams.get('sort'))?
     u.searchParams.get('sort'):'recent',
    limit:int(u.searchParams.get('limit')??NaN,1,150,100)
   }));
  }
  if(u.pathname==='/api/mi/wallet-research')return json(res,200,researchCache.get(()=>perf.time('wallet research snapshot',()=>({...walletResearch.snapshot(),history:historyCache.get(()=>walletHistory.snapshot())}))));
  if(u.pathname==='/api/mi/wallet-history'){
   const wallet=u.searchParams.get('address');if(!wallet)return json(res,200,historyCache.get(()=>perf.time('wallet history snapshot',()=>walletHistory.snapshot())));
   const profile=walletHistory.profile(wallet);return json(res,profile?200:404,profile||{error:'HISTORY_NOT_TRACKED'});
  }
  if(u.pathname==='/api/mi/wallet-reconciliation'){
   const result=walletResearch.reconciliation(u.searchParams.get('address')||'');
   return json(res,result?200:400,result||{error:'INVALID_WALLET'});
  }
  if(u.pathname==='/api/mi/wallets')
   return json(res,200,walletStore.list({sort:u.searchParams.get('sort'),limit:int(u.searchParams.get('limit')??NaN,1,100,50),offset:int(u.searchParams.get('offset')??NaN,0,100000,0)}));
  if(u.pathname==='/api/mi/wallet'){
   const wallet=u.searchParams.get('address')||'';
   if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet))return json(res,400,{error:'INVALID_WALLET'});
   const profile=walletStore.profile(wallet,{marks:native.walletMarks()});
   if(profile){const indexed=walletResearch.currentProfile(wallet),latest=walletResearch.latestProfile(wallet);profile.forward=indexed?.forward??null;profile.researchIndexCurrent=!!indexed;profile.researchSnapshot=latest?{observations:latest.observations,indexCurrent:latest.indexCurrent,indexVersion:latest.indexVersion}:null;}
   return json(res,profile?200:404,profile||{error:'WALLET_NOT_OBSERVED'});
  }
  if(u.pathname==='/api/mi/wallet-similar'){
   const address=u.searchParams.get('address')||'';
   if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address))return json(res,400,{error:'INVALID_WALLET'});
   const result=walletStore.similar(address);
   return json(res,result?200:404,result||{error:'WALLET_NOT_OBSERVED'});
  }
  if(u.pathname==='/api/mi/wallet-participants'){
   const result=walletStore.tokenParticipants(u.searchParams.get('mint')||'',int(u.searchParams.get('limit')??NaN,1,100,50));
   return json(res,result?200:400,result||{error:'INVALID_MINT'});
  }
  if(u.pathname==='/api/mi/health'){
   const s=collector.status();
   return json(res,200,{ok:true,provider:s.connectionState,
    recentReceiptAt:s.lastEventAt,
    storageLost:s.journal.lost,storageError:s.journal.lastError,
    tradingEnabled:false});
  }
  if(u.pathname==='/api/mi/archives')
   return json(res,200,{days:await archiveIndex(),
    note:'Local retained observations only; not full Solana history.'});
  if(u.pathname==='/api/mi/export'){
   const day=u.searchParams.get('day');
   if(!safeDay(day))return json(res,400,{error:'EXPECTED_UTC_DAY_YYYY_MM_DD'});
   const p=join(journalFolder,day+'.ndjson');
   const rawExists=existsSync(p),compressed=!rawExists&&existsSync(p+'.gz');
   if(!rawExists&&!compressed)return json(res,404,{error:'NO_RETAINED_JOURNAL_FOR_DAY'});
   res.writeHead(200,{'Content-Type':'application/x-ndjson',
    'Content-Disposition':'attachment; filename="mi1-helius-'+day+'.ndjson"',
    'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
   const stream=createReadStream(compressed?p+'.gz':p);
   if(compressed){await pipeline(stream,createGunzip(),res).catch(()=>res.destroy());return}
   stream.on('error',()=>{res.destroy()});
   stream.pipe(res);return;
  }
  const asset=staticFiles.get(u.pathname);
  if(!asset)return json(res,404,{error:'NOT_FOUND'});
  const [file,type]=asset;
  res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store',
   'X-Content-Type-Options':'nosniff','Content-Security-Policy':
    "default-src 'self'; connect-src 'self'; img-src 'self' data: https:; "+
    "style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'"});
  createReadStream(join(webRoot,file)).pipe(res);
 }catch{
  if(!res.headersSent)json(res,500,{error:'MI1_LOCAL_SERVER_ERROR'});
  else res.destroy();
 }
});
server.listen(port,'127.0.0.1',()=>{
 perf.ready=true;perf.mark('HTTP listening');
 console.log('Meme Radar PERF native token console: http://127.0.0.1:'+server.address().port);
 console.log('Native Solana transport: '+(fullStream?'full transactions (plan entitlement required)':'standard logs + bounded RPC')+'; no third-party market APIs or orders.');
 console.log(env.HELIUS_API_KEY&&env.MI_OFFLINE!=='1'?
  'Helius credentials loaded locally (never displayed).':
  env.MI_OFFLINE==='1'?'Offline mode enabled.':'HELIUS_API_KEY missing: native feed unavailable.');
 collector.start();
 const sample=()=>{perf.sample();void perf.sampleStorage({walletFile,nativeFile,journalFolder})};
 void sample();perfTimer=setInterval(sample,15000);perfTimer.unref?.();
 liveTimer=setInterval(()=>{if(liveClients.size)measure('live snapshot publication',publishLive)},100);liveTimer.unref?.();
 if(env.MI_OFFLINE!=='1'){
  marketTimer=setInterval(()=>{
   void tokenRegistry.fetchMetadata();perf.time('native prune',()=>nativeStore.prune());
  },500);
  researchTimer=setInterval(()=>measure('wallet research dispatch',()=>walletResearch.scan()),750);
  historyTimer=setInterval(()=>measure('history maintenance',()=>walletHistory.auto()),500);
  marketTimer.unref?.();researchTimer.unref?.();historyTimer.unref?.();
 }
});
let stopping=false;
async function shutdown(){
 if(stopping)return;stopping=true;
 clearInterval(marketTimer);clearInterval(researchTimer);clearInterval(historyTimer);clearInterval(liveTimer);clearInterval(perfTimer);perf.close();
 for(const client of liveClients)client.end();liveClients.clear();

 tokenRegistry.close();
 for(const t of tokenRegistry.tokens.values())nativeStore.putIdentity(t);
 journal.append({type:'mi3_session_stopped',at:Date.now(),
  source:'LOCAL_COLLECTOR',coverageComplete:false});
 await walletHistory.close();await collector.stop();
 await walletResearch.close();walletStore.close();nativeStore.close();
 server.close(()=>process.exit(0));
 setTimeout(()=>process.exit(1),4000).unref?.();
}
process.on('SIGINT',()=>void shutdown());
process.on('SIGTERM',()=>void shutdown());
