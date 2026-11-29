// MI.1 fresh read-only application. No imports from the old strategy server.
import {createServer} from 'node:http';
import {createReadStream,existsSync,readFileSync} from 'node:fs';
import {readdir,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MarketJournal,safeDay} from './journal.mjs';
import {HeliusCollector} from './helius-collector.mjs';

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
const collector=new HeliusCollector({
 apiKey:env.MI_OFFLINE==='1'?'':env.HELIUS_API_KEY||'',
 journal,config:{
  sampleEvery:env.MI_TX_SAMPLE_EVERY??64,
  rpcPerMinute:env.MI_RPC_PER_MINUTE??5,
  rpcDailyCap:env.MI_RPC_DAILY_CAP??400,
  wssSessionMbCap:env.MI_WSS_SESSION_MB_CAP??512
 }
});
const startTime=Date.now();
const json=(res,code,value)=>{
 const buffer=JSON.stringify(value);
 res.writeHead(code,{'Content-Type':'application/json; charset=utf-8',
  'Content-Length':Buffer.byteLength(buffer),
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 res.end(buffer);
};
const staticFiles=new Map([
 ['/',['index.html','text/html; charset=utf-8']],
 ['/app.js',['app.js','text/javascript; charset=utf-8']],
 ['/style.css',['style.css','text/css; charset=utf-8']]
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
  if(req.method!=='GET')return json(res,405,{error:'READ_ONLY_GET_ONLY'});
  if(u.pathname==='/api/mi/status')
   return json(res,200,{...collector.status(),serverUptimeSeconds:
    Math.floor((Date.now()-startTime)/1000)});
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
 console.log('Meme Radar MI.1 intelligence console: http://127.0.0.1:'+server.address().port);
 console.log('Provider: Helius standard program logs; no trading or strategy processes.');
 console.log(env.HELIUS_API_KEY&&env.MI_OFFLINE!=='1'?
  'Helius credentials loaded locally (never displayed).':
  'HELIUS_API_KEY missing: console is offline; set it in the local .env.');
 collector.start();
});
let stopping=false;
async function shutdown(){
 if(stopping)return;stopping=true;
 await collector.stop();
 server.close(()=>process.exit(0));
 setTimeout(()=>process.exit(1),4000).unref?.();
}
process.on('SIGINT',()=>void shutdown());
process.on('SIGTERM',()=>void shutdown());
