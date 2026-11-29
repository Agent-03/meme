// MI.1 fresh read-only application. No imports from the old strategy server.
import {createServer} from 'node:http';
import {createReadStream,existsSync,readFileSync} from 'node:fs';
import {readdir,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MarketJournal,safeDay} from './journal.mjs';
import {HeliusCollector} from './helius-collector.mjs';
import {DailyUsageBudget} from './daily-budget.mjs';
import {TokenIntelligence} from './token-intelligence.mjs';
import {LaunchFeed} from './launch-feed.mjs';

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
const journalFolder=resolve(root,env.MI_JOURNAL_DIR||'.data/mi1/journal');
const journal=new MarketJournal({
 directory:journalFolder,
 maxQueue:int(env.MI_JOURNAL_QUEUE_LIMIT,250,100000,25000)
});
const usage=new DailyUsageBudget({
 file:resolve(root,env.MI_USAGE_LEDGER||'.data/mi2/daily-usage.json'),
 dailyMb:int(env.MI_WSS_DAILY_MB_CAP,1,20000,256),
 rpcDailyCap:int(env.MI_RPC_DAILY_CAP,0,10000,400),
 tradeDailyCap:int(env.MI_WATCH_TRADE_DAILY_CAP,0,10000,120)
});
const tokenRegistry=new TokenIntelligence({
 journal,stateFile:resolve(root,env.MI_TOKEN_STATE||'.data/mi2/tokens.json'),
 dexEnabled:env.MI_DEX_ENABLED!=='0',
 metadataEnabled:env.MI_METADATA_ENABLED!=='0',
 dexEveryMs:int(env.MI_DEX_REFRESH_MS,500,12000,500),
 buyerEnabled:env.MI_BUYER_ENABLED!=='0',
 activeSettings:{minMarketCapUsd:int(env.MI_ACTIVE_MIN_CAP_USD,1,1000000000,1000),
  minVolume5mUsd:int(env.MI_ACTIVE_MIN_VOL_USD,1,1000000000,250),
  minBuys5m:int(env.MI_ACTIVE_MIN_BUYS,1,100000,3),
  minBuyers5m:int(env.MI_ACTIVE_MIN_BUYERS,1,100000,3)}
});
const collector=new HeliusCollector({
 apiKey:env.MI_OFFLINE==='1'?'':env.HELIUS_API_KEY||'',
 journal,budget:usage,
 programStreamEnabled:env.MI_HELIUS_PROGRAM_STREAM==='1',
 onTransaction:(tx,ctx)=>tokenRegistry.receiveTransaction(tx,ctx),
 config:{
  sampleEvery:env.MI_TX_SAMPLE_EVERY??512,
  createSampleEvery:env.MI_CREATE_SAMPLE_EVERY??16,
  rpcPerMinute:env.MI_RPC_PER_MINUTE??5,
  rpcDailyCap:env.MI_RPC_DAILY_CAP??400,
  rpcQueueCap:env.MI_RPC_QUEUE_CAP??30,
  wssSessionMbCap:env.MI_WSS_SESSION_MB_CAP??512
 }
});
const launchFeed=new LaunchFeed({
 journal,enabled:env.MI_OFFLINE!=='1'&&env.MI_LAUNCH_FEED_ENABLED!=='0',
 budget:usage,apiKey:env.PUMPDEV_API_KEY||'',
 tradeEnabled:env.MI_WATCH_TRADE_STREAM_ENABLED==='1',
 maxTradeSubscriptions:int(env.MI_WATCH_TRADE_SLOTS,0,5,3),
 tradeSessionLimit:int(env.MI_WATCH_TRADE_SESSION_CAP,1,10000,120),
 onTrade:trade=>tokenRegistry.receiveWatchedTrade(trade),
 onLaunch:launch=>{
  tokenRegistry.receiveAnnouncement(launch);
  // Verify reported launch signatures within the existing Helius RPC budget.
  collector.requestVerification({signature:launch.signature,
   program:'pumpfun',at:launch.at});
 }
});
const startTime=Date.now();
let marketTimer=null,liveTimer=null;
const liveClients=new Set();
let liveSequence=0,lastLiveKey='',lastLiveHeartbeat=0;
// One shared local sampler, independent of upstream API request budgets.
function liveFrame(){
 const tokens=tokenRegistry.view({activeOnly:true,limit:150});
 const status=collector.status(),launch=launchFeed.status();
 return {tokens,status:{launchFeed:{state:launch.state},connectionState:status.connectionState,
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

journal.append({type:'mi2_session_started',at:startTime,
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
 ['/style.css',['token-style.css','text/css; charset=utf-8']]
]);
async function archiveIndex(){
 try{
  const files=await readdir(journalFolder);
  const days=[];
  for(const file of files){
   const day=file.endsWith('.ndjson')?file.slice(0,-7):null;
   if(!safeDay(day))continue;
   const info=await stat(join(journalFolder,file));
   days.push({day,bytes:info.size});
  }
  return days.sort((a,b)=>b.day.localeCompare(a.day)).slice(0,180);
 }catch{return []}
}
const server=createServer(async(req,res)=>{
 try{
  const u=new URL(req.url||'/', 'http://localhost');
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
   if(!tokenRegistry.setWatching(data.mint,data.watching))
    return json(res,404,{error:'TOKEN_NOT_FOUND'});
   const watch=launchFeed.setWatching(data.mint,data.watching);
   return json(res,200,{ok:true,mint:data.mint,watching:data.watching,
    mode:'BATCHED_MARKET_SNAPSHOT_MONITORING',
    tradeSubscriptionRequested:watch.tradeRequested,
    tradeStreamEnabled:watch.tradeStreamEnabled,
    tradeProviderAcknowledged:watch.providerAcknowledged});
  }
  if(req.method!=='GET')return json(res,405,{error:'READ_ONLY_EXCEPT_LOCAL_WATCH_PREFERENCES'});
  if(u.pathname==='/api/mi/status')
   return json(res,200,{...collector.status(),launchFeed:launchFeed.status(),
    tokens:tokenRegistry.view({limit:1}).counters,
    activeTotal:tokenRegistry.view({limit:1}).activeTotal,
    liveDelivery:{intervalMs:100,transport:'SSE_CHANGED_SNAPSHOTS',clients:liveClients.size,
     marketRequestIntervalMs:tokenRegistry.dexEveryMs,buyerRequestIntervalMs:8000,
     maxParallelMarketBatches:3,marketBatchSize:30,buyerBatchSize:30,
     note:'Local delivery cadence; upstream observations have separate timestamps.'},
    serverUptimeSeconds:Math.floor((Date.now()-startTime)/1000)});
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
   return json(res,200,tokenRegistry.view({
    query:u.searchParams.get('q')||'',
    activeOnly:u.searchParams.get('active')==='1',
    sort:['recent','marketcap','volume'].includes(u.searchParams.get('sort'))?
     u.searchParams.get('sort'):'recent',
    limit:int(u.searchParams.get('limit')??NaN,1,150,100)
   }));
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
   if(!existsSync(p))return json(res,404,{error:'NO_RETAINED_JOURNAL_FOR_DAY'});
   res.writeHead(200,{'Content-Type':'application/x-ndjson',
    'Content-Disposition':'attachment; filename="mi1-helius-'+day+'.ndjson"',
    'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
   const stream=createReadStream(p);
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
 console.log('Meme Radar MI.2E active token console: http://127.0.0.1:'+server.address().port);
 console.log('Launch discovery: '+(env.MI_OFFLINE==='1'||env.MI_LAUNCH_FEED_ENABLED==='0'?'disabled':'PumpDev (connecting)')+'; Helius program stream: '+(env.MI_OFFLINE!=='1'&&env.MI_HELIUS_PROGRAM_STREAM==='1'?'enabled':'disabled')+'; no trading or strategy processes.');
 console.log(env.HELIUS_API_KEY&&env.MI_OFFLINE!=='1'?
  'Helius credentials loaded locally (never displayed).':
  env.MI_OFFLINE==='1'?'Offline mode enabled.':'HELIUS_API_KEY missing: on-chain verification unavailable; launch discovery is independent.');
 collector.start();
 liveTimer=setInterval(publishLive,100);liveTimer.unref?.();
 // Preserve user-selected watch windows across restarts; source acknowledgments
 // are still required before counting any live token-trade activity.
 for(const token of tokenRegistry.tokens.values()){
  if(token.watching)launchFeed.setWatching(token.mint,true);
 }
 launchFeed.start();
 if(env.MI_OFFLINE!=='1'){
  void tokenRegistry.recoverMetadataUris(journalFolder).catch(()=>{});
  marketTimer=setInterval(()=>{
   void tokenRegistry.fetchMarket();
   void tokenRegistry.fetchMetadata();
   void tokenRegistry.fetchBuyerActivity();
  },500);
  marketTimer.unref?.();
 }
});
let stopping=false;
async function shutdown(){
 if(stopping)return;stopping=true;
 clearInterval(marketTimer);clearInterval(liveTimer);
 for(const client of liveClients)client.end();liveClients.clear();
 launchFeed.stop();
 tokenRegistry.close();
 journal.append({type:'mi2_session_stopped',at:Date.now(),
  source:'LOCAL_COLLECTOR',coverageComplete:false});
 await collector.stop();
 server.close(()=>process.exit(0));
 setTimeout(()=>process.exit(1),4000).unref?.();
}
process.on('SIGINT',()=>void shutdown());
process.on('SIGTERM',()=>void shutdown());
