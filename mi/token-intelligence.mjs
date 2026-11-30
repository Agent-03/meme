// MI.2 — token identity and attributed market snapshots.
// Only successful, targeted Pump.fun/PumpSwap transactions with a decoded
// mint enter the visible registry. Provider aggregates never become on-chain
// wallet identities, executable quotes, or claimed trade profit.
import {createHash} from 'node:crypto';
import {request as httpsRequest} from 'node:https';
import {resolve4} from 'node:dns/promises';
import {readFileSync,mkdirSync,writeFileSync,renameSync,createReadStream} from 'node:fs';
import {readdir,stat} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {dirname,join} from 'node:path';
import {PROGRAMS} from './helius-collector.mjs';
const SOL='So11111111111111111111111111111111111111112';
const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const USDT='Es9vMFrzaCERk1F1CbRmKefU8bcg3RoVLDN5gHGW6';
const EXCLUDED=new Set([SOL,USDC,USDT]);
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const nonneg=x=>finite(x)&&x>=0?x:null;
const tiny=x=>typeof x==='string'?x.slice(0,150):'';
export const validMint=x=>typeof x==='string'&&MINT.test(x);
const b58='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function decodeBase58(value){
 if(typeof value!=='string'||value.length>5000||!value)return null;
 let bytes=[0];
 for(const char of value){
  const n=b58.indexOf(char);if(n<0)return null;
  let carry=n;
  for(let i=0;i<bytes.length;i++){
   const num=bytes[i]*58+carry;bytes[i]=num&255;carry=num>>8;
  }
  while(carry){bytes.push(carry&255);carry>>=8}
 }
 for(const c of value){if(c==='1')bytes.push(0);else break}
 return Buffer.from(bytes.reverse());
}
function disco(name){return createHash('sha256').update('global:'+name).digest().subarray(0,8)}
function borshString(buf,offset,limit){
 if(offset+4>buf.length)return null;
 const n=buf.readUInt32LE(offset);offset+=4;
 if(n>limit||offset+n>buf.length)return null;
 return {value:buf.subarray(offset,offset+n).toString('utf8').replace(/\0/g,'').trim(),
  offset:offset+n};
}
export function decodePumpCreate(transaction){
 if(transaction?.meta?.err!==null)return [];
 const instructions=transaction?.transaction?.message?.instructions||[];
 const found=[];
 for(const ix of instructions){
  if(ix?.programId!==PROGRAMS.pumpfun||!Array.isArray(ix.accounts)||
   !validMint(ix.accounts[0]))continue;
  const data=decodeBase58(ix.data);
  if(!data||data.length<20)continue;
  const method=['create_v2','create'].find(name=>
   data.subarray(0,8).equals(disco(name)));
  if(!method)continue;
  let off=8;
  const name=borshString(data,off,64);if(!name)continue;off=name.offset;
  const symbol=borshString(data,off,24);if(!symbol)continue;off=symbol.offset;
  const uri=borshString(data,off,400);if(!uri)continue;
  found.push({mint:ix.accounts[0],name:tiny(name.value),
   symbol:tiny(symbol.value),metadataUri:uri.value.slice(0,650),
   method,source:'VERIFIED_PUMP_CREATE_INSTRUCTION',kind:'LAUNCH'});
 }
 return found;
}
function normalizedBalances(list){
 const m=new Map();
 for(const b of Array.isArray(list)?list:[]){
  if(!validMint(b?.mint)||EXCLUDED.has(b.mint)||
   !Number.isInteger(b.accountIndex))continue;
  const amount=b.uiTokenAmount?.amount;
  if(typeof amount!=='string'||!/^\d+$/.test(amount))continue;
  m.set(b.accountIndex+':'+b.mint,BigInt(amount));
 }
 return m;
}
export function extractTokenIdentities(transaction,{signature,program,at=Date.now()}={}){
 if(transaction?.meta?.err!==null||!Object.hasOwn(PROGRAMS,program))return [];
 const logs=transaction.meta?.logMessages||[];
 const invoked=logs.some(x=>typeof x==='string'&&
  x.startsWith('Program '+PROGRAMS[program]+' invoke ['));
 const instructions=[
  ...(transaction?.transaction?.message?.instructions||[]),
  ...(transaction.meta?.innerInstructions||[]).flatMap(group=>group.instructions||[])
 ];
 // Actual decoded RPC instruction for this program is mandatory,
 // not merely the fact that logsSubscribe matched a mentioned address.
 const actual=invoked||instructions.some(x=>x?.programId===PROGRAMS[program]);
 if(!actual)return [];
 const creates=program==='pumpfun'?decodePumpCreate(transaction):[];
 const launchMints=new Set(creates.map(x=>x.mint));
 const before=normalizedBalances(transaction.meta?.preTokenBalances);
 const after=normalizedBalances(transaction.meta?.postTokenBalances);
 const mints=new Set();
 for(const [key,amount] of before)if(after.get(key)!==amount)mints.add(key.split(':')[1]);
 for(const [key,amount] of after)if(before.get(key)!==amount)mints.add(key.split(':')[1]);
 for(const x of creates)mints.add(x.mint);
 return [...mints].slice(0,8).map(mint=>{
  const create=creates.find(x=>x.mint===mint);
  return {mint,program,signature,at,slot:transaction.slot,
   blockTime:finite(transaction.blockTime)?transaction.blockTime:null,
   association:create?'VERIFIED_PUMP_CREATE_INSTRUCTION':
    'SUCCESSFUL_TARGET_PROGRAM_AND_TOKEN_BALANCE_CHANGE',
   kind:create?'LAUNCH':'ACTIVITY',name:create?.name||null,
   symbol:create?.symbol||null,metadataUri:create?.metadataUri||null,
   creationMethod:create?.method||null,
   directionalTradeVerified:false,verifiedBuyer:null,verifiedSeller:null};
 });
}
const IPFS_HOSTS=new Set(['ipfs.io','gateway.pinata.cloud','pump.mypinata.cloud',
 'nftstorage.link','cf-ipfs.com','ipfs.filebase.io','dweb.link','w3s.link']);
const METADATA_HOSTS=new Set([...IPFS_HOSTS,'arweave.net','gateway.irys.xyz','j7m.io','meta.uxento.io','cdn.tokencdn.xyz','turbo-gateway.com']);
export function safeHttps(input,{metadata=false,preserveGateway=false}={}){
 if(typeof input!=='string'||input.length>1024)return null;
 input=input.trim();
 if(/^[A-Za-z0-9]{46,110}$/.test(input))input='ipfs://'+input;
 if(input.startsWith('https://')&&/^https:\/\/[A-Za-z0-9]{46,110}\/?$/.test(input))input='ipfs://'+input.slice(8).replace(/\/$/,'');
 if(input.startsWith('ipfs://')){
  const key=input.slice(7).replace(/^ipfs\//,'');
  if(!/^[A-Za-z0-9]{40,110}(?:\/[A-Za-z0-9._~%/-]+)?$/.test(key))return null;
  input='https://ipfs.io/ipfs/'+key;
 }
 if(input.startsWith('ar://')){
  const key=input.slice(5);
  if(!/^[A-Za-z0-9_-]{43}$/.test(key))return null;
  input='https://arweave.net/'+key;
 }
 try{
  const u=new URL(input);if(u.protocol!=='https:'||u.username||u.password||
   u.port||u.hash||!u.hostname.includes('.')||/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)||
   /(^|\.)localhost$/i.test(u.hostname))return null;
  // Convert content-addressed gateway subdomains to an allowlisted path.
  const sub=u.hostname.match(/^([a-z0-9]{40,110})\.ipfs\.(dweb\.link|w3s\.link|nftstorage\.link|ipfs\.io|inbrowser\.link)$/);
  if(sub)return preserveGateway?u.href:'https://ipfs.io/ipfs/'+sub[1]+(u.pathname==='/'?'':u.pathname)+u.search;
  if(metadata&&!METADATA_HOSTS.has(u.hostname.toLowerCase())){
   // Provider-owned Pinata subdomains with an explicit CID path only.
   if(!/^[a-z0-9-]+\.mypinata\.cloud$/.test(u.hostname)||!/^\/ipfs\/[A-Za-z0-9]{40,110}(?:\/|$)/.test(u.pathname))return null;
   return preserveGateway?u.href:'https://pump.mypinata.cloud'+u.pathname+u.search;
  }
  return u.href;
 }catch{return null}
}
function metadataAlternates(uri){
 const safe=safeHttps(uri,{metadata:true});if(!safe)return [];
 const u=new URL(safe),urls=[safe];
 if(IPFS_HOSTS.has(u.hostname)&&/^\/ipfs\/[A-Za-z0-9]{40,110}(?:\/|$)/.test(u.pathname)){
  for(const host of ['pump.mypinata.cloud','ipfs.filebase.io','gateway.pinata.cloud','dweb.link']){
   if(host!==u.hostname){const alt=new URL(safe);alt.hostname=host;urls.push(alt.href)}
  }
 }
 return [...new Set(urls)].slice(0,5);
}
// Production metadata fetch pins an independently resolved public IPv4 address
// for each HTTPS hop. TLS still verifies the original hostname. No cookies,
// credentials, automatic redirects, localhost or private-network requests.
export function publicMetadataAddress(ip){
 const p=String(ip).split('.').map(Number);if(p.length!==4||p.some(x=>!Number.isInteger(x)||x<0||x>255))return false;
 const [a,b,c]=p;return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&[0,168].includes(b)||a===100&&b>=64&&b<=127||a===198&&[18,19].includes(b)||a===198&&b===51&&c===100||a===203&&b===0&&c===113);
}
async function pinnedMetadataFetch(url,{signal}={}){
 const u=new URL(url);
 const addresses=await Promise.race([resolve4(u.hostname),new Promise((_,reject)=>{if(signal?.aborted)return reject(Error('METADATA_ABORTED'));signal?.addEventListener('abort',()=>reject(Error('METADATA_ABORTED')),{once:true})})]);
 if(!addresses.length||addresses.some(x=>!publicMetadataAddress(x)))throw Error('METADATA_NONPUBLIC_DNS');
 return new Promise((resolve,reject)=>{
  const req=httpsRequest(u,{method:'GET',family:4,autoSelectFamily:false,
   lookup:(_host,_opts,cb)=>cb(null,addresses[0],4),signal,
   headers:{Accept:'application/json','Accept-Encoding':'identity'}},res=>{
    const status=res.statusCode||0,headers={get:k=>res.headers[String(k).toLowerCase()]||null};
    if(status<200||status>=300){res.destroy();resolve({status,ok:false,headers,text:async()=>''});return}
    const parts=[];let size=0;
    res.on('data',chunk=>{size+=chunk.length;if(size>90000){res.destroy(Error('METADATA_TOO_LARGE'));return}parts.push(chunk)});
    res.on('error',reject);res.on('end',()=>resolve({status,ok:true,headers,text:async()=>Buffer.concat(parts).toString('utf8')}));
   });
  req.on('error',reject);req.end();
 });
}
async function fetchMetadataResponse(fetchFn,url,signal){
 for(let hop=0;hop<=2;hop++){
  const transport=fetchFn===globalThis.fetch?pinnedMetadataFetch:fetchFn;
  const response=await transport(url,{headers:{Accept:'application/json'},
   signal:signal?AbortSignal.any([signal,AbortSignal.timeout(5000)]):AbortSignal.timeout(5000),redirect:'manual'});
  if(![301,302,303,307,308].includes(response.status))return response;
  const location=response.headers?.get?.('location');
  if(!location)throw Error('METADATA_REDIRECT_MISSING');
  url=safeHttps(new URL(location,url).href,{metadata:true,preserveGateway:true});
  if(!url)throw Error('METADATA_REDIRECT_BLOCKED');
 }
 throw Error('METADATA_REDIRECT_LIMIT');
}
export function parseDexPair(raw,mint,at=Date.now()){
 if(!Array.isArray(raw)||!validMint(mint))return null;
 const list=raw.filter(p=>p?.chainId==='solana'&&
  p.baseToken?.address===mint&&
  typeof p.pairAddress==='string'&&validMint(p.pairAddress));
 if(!list.length)return null;
 // Primary pair is chosen by observed USD liquidity. Do not sum per-pair
 // count fields unless a separately validated unique-trade aggregation exists.
 list.sort((a,b)=>(nonneg(b.liquidity?.usd)||0)-(nonneg(a.liquidity?.usd)||0));
 const p=list[0],tx=p.txns?.m5||{};
 const price=Number(p.priceUsd);
 const pct=finite(p.priceChange?.m5)?p.priceChange.m5:null;
 return {
  source:'DEXSCREENER_PRIMARY_PAIR_SNAPSHOT',at,pair:p.pairAddress,
  dexId:tiny(p.dexId),name:tiny(p.baseToken?.name)||null,
  symbol:tiny(p.baseToken?.symbol)||null,
  imageUrl:safeHttps(p.info?.imageUrl),
  priceUsd:Number.isFinite(price)&&price>0?price:null,
  marketCapUsd:nonneg(p.marketCap),
  fdvUsd:nonneg(p.fdv),
  liquidityUsd:nonneg(p.liquidity?.usd),
  volume5mUsd:nonneg(p.volume?.m5),
  buys5m:Number.isSafeInteger(tx.buys)&&tx.buys>=0?tx.buys:null,
  sells5m:Number.isSafeInteger(tx.sells)&&tx.sells>=0?tx.sells:null,
  change5mPct:pct,
  pairCreatedAt:nonneg(p.pairCreatedAt),
  pairsObserved:list.length,
  caveat:'Buys/sells are primary-pair transaction counts, NOT distinct buyer/seller wallets. Market cap and FDV are provider reports, not on-chain independent verifications.'
 };
}
export const ACTIVE_DEFAULTS=Object.freeze({minMarketCapUsd:1000,minVolume5mUsd:250,
 minBuys5m:3,minBuyers5m:3,minMovePct:0.2,maxMarketAgeMs:30000,
 maxMovementAgeMs:90000,maxBuyerAgeMs:120000});
export function parseBuyerPool(raw,mint,pair,at=Date.now()){
 if(!Array.isArray(raw?.data)||!validMint(mint)||!validMint(pair))return null;
 const matches=raw.data.filter(p=>p?.id==='solana_'+pair&&
  p.attributes?.address===pair&&p.relationships?.base_token?.data?.id==='solana_'+mint);
 if(matches.length!==1)return null;
 const tx=matches[0].attributes?.transactions?.m5;
 if(!tx||!Number.isSafeInteger(tx.buyers)||tx.buyers<0||
  !Number.isSafeInteger(tx.sellers)||tx.sellers<0||
  !Number.isSafeInteger(tx.buys)||tx.buys<tx.buyers||
  !Number.isSafeInteger(tx.sells)||tx.sells<tx.sellers)return null;
 return {source:'GECKOTERMINAL_POOL_PARTICIPANTS',pair,at,buyers5m:tx.buyers,
  sellers5m:tx.sellers,buys5m:tx.buys,sells5m:tx.sells,
  caveat:'Provider-reported distinct participants; not proof of independent humans or absence of wash trading.'};
}
export function movementEvidence(previous,current,existing,settings=ACTIVE_DEFAULTS){
 if(!previous||previous.pair!==current.pair||current.at<=previous.at||
  current.at-previous.at>settings.maxMarketAgeMs)return null;
 const old=previous.priceUsd??previous.marketCapUsd;
 const value=previous.priceUsd!=null?current.priceUsd:current.marketCapUsd;
 if(!finite(old)||old<=0||!finite(value)||value<=0)return existing?.pair===current.pair?existing:null;
 const change=(value-old)/old*100;
 if(Math.abs(change)>=settings.minMovePct)return {at:current.at,pair:current.pair,changePct:change};
 return existing?.pair===current.pair?existing:null;
}
export function activeAssessment(t,now,settings=ACTIVE_DEFAULTS,{requireBuyers=true}={}){
 const m=t.market,b=t.buyerSnapshot,move=t.movement;
 const fresh=(at,age)=>finite(at)&&at<=now&&now-at<=age;
 const reasons=[];
 if(!m||!fresh(m.at,settings.maxMarketAgeMs))reasons.push('STALE_MARKET');
 if(!finite(m?.marketCapUsd)||m.marketCapUsd<settings.minMarketCapUsd)reasons.push('USD_CAP');
 if(!finite(m?.volume5mUsd)||m.volume5mUsd<settings.minVolume5mUsd)reasons.push('LOW_VOLUME');
 if(!Number.isSafeInteger(m?.buys5m)||m.buys5m<settings.minBuys5m)reasons.push('LOW_BUYS');
 if(!move||move.pair!==m?.pair||!fresh(move.at,settings.maxMovementAgeMs))reasons.push('NO_RECENT_MOVEMENT');
 if(!t.imageUrl&&!t.marketImageUrl&&!m?.imageUrl)reasons.push('NO_IMAGE_URL');
 if(requireBuyers&&(!b||b.source!=='GECKOTERMINAL_POOL_PARTICIPANTS'||b.pair!==m?.pair||!fresh(b.at,settings.maxBuyerAgeMs)||
  !Number.isSafeInteger(b.buyers5m)||b.buyers5m<settings.minBuyers5m))reasons.push('INSUFFICIENT_BUYER_EVIDENCE');
 return {eligible:reasons.length===0,reasons,lastMovementAt:move?.at??null};
}
export class TokenIntelligence{
 constructor({journal,fetchFn=fetch,now=()=>Date.now(),
  stateFile='.data/mi2/tokens.json',dexEnabled=true,dexEveryMs=12000,
  maxTokens=1500,metadataEnabled=true,activeSettings={},buyerEnabled=true}={}){
  if(!journal?.append)throw Error('journal required');
  this.journal=journal;this.fetchFn=fetchFn;this.now=now;
  this.stateFile=stateFile;this.dexEnabled=dexEnabled;
  this.metadataEnabled=metadataEnabled;
  this.activeSettings={...ACTIVE_DEFAULTS,...activeSettings};this.buyerEnabled=buyerEnabled;
  this.lastBuyerQuery=0;this.buyerBusy=false;
  this.maxTokens=maxTokens;this.dexEveryMs=dexEveryMs;
  this.tokens=new Map();this.pending=new Set();this.marketInFlight=new Set();this.marketRequestsInFlight=0;
  this.lastDex=0;this.lastPersist=0;this.persistTimer=null;
  this.counters={decodedTransactions:0,uniqueTokens:0,updates:0,
   dexRequests:0,dexFailures:0,dexMissing:0,launchAnnouncements:0,metadataRequests:0,
   metadataFailures:0,metadataResolved:0,unknownMarketCap:0};
  this.restore();
 }
 restore(){
  try{
   const data=JSON.parse(readFileSync(this.stateFile,'utf8'));
   if(data?.version!==2||!Array.isArray(data.tokens))return;
   for(const token of data.tokens.slice(0,this.maxTokens)){
    if(!validMint(token?.mint))continue;
    // Migration from MI.2: tokens obtained via verified RPC predate the
    // explicit verifiedOnchain flag. Do not downgrade those saved identities.
    if(typeof token.verifiedOnchain!=='boolean')
     token.verifiedOnchain=(token.observedRpcTransactions||0)>0&&
      ['VERIFIED_PUMP_CREATE_INSTRUCTION',
       'SUCCESSFUL_TARGET_PROGRAM_AND_TOKEN_BALANCE_CHANGE']
       .includes(token.identification);
    // One-time retry migration for records exhausted by the old resolver.
    if(token.imageResolverVersion!==5){
     token.metadataTryCount=0;token.metadataNextTryAt=0;
     token.imageResolverVersion=5;
    }
    if(token.reportedMetadataUri&&(!token.metadataUri||!token.imageUrl))
     token.metadataUri=safeHttps(token.reportedMetadataUri,{metadata:true});
    this.tokens.set(token.mint,token);
   }
   this.counters.uniqueTokens=this.tokens.size;
  }catch{}
 }
 persist(){
  try{
   mkdirSync(dirname(this.stateFile),{recursive:true});
   const tmp=this.stateFile+'.tmp';
   writeFileSync(tmp,JSON.stringify({version:2,at:this.now(),
    tokens:[...this.tokens.values()].slice(-this.maxTokens)}),'utf8');
   renameSync(tmp,this.stateFile);this.lastPersist=this.now();
  }catch{this.counters.persistErrors=(this.counters.persistErrors||0)+1}
 }
 // Provider-announced launches are observable tokens, but not yet
 // independently verified against a successful Solana transaction.
 receiveAnnouncement(launch){
  if(!validMint(launch?.mint)||typeof launch.signature!=='string')return false;
  const existing=this.tokens.get(launch.mint);
  if(existing){
   if(!existing.name&&launch.name)existing.name=launch.name;
   if(!existing.symbol&&launch.symbol)existing.symbol=launch.symbol;
   if(typeof launch.uri==='string'&&!existing.reportedMetadataUri){
    existing.reportedMetadataUri=launch.uri.slice(0,650);this.persistSoon();
   }
   if(!existing.metadataUri){
    existing.metadataUri=safeHttps(launch.uri,{metadata:true});
    if(existing.metadataUri){existing.metadataTryCount=0;existing.metadataNextTryAt=0;this.persistSoon()}
   }
   if(existing.launchMarketCapSol==null)existing.launchMarketCapSol=launch.launchMarketCapSol??null;
   return false;
  }
  const token={mint:launch.mint,seenAt:launch.at,lastSeenAt:launch.at,
   firstSignature:launch.signature,lastSignature:launch.signature,
   firstBlockTime:null,name:launch.name||null,symbol:launch.symbol||null,
   imageUrl:null,metadataSource:'PUMPDEV_REPORTED',
   launchMarketCapSol:launch.launchMarketCapSol??null,
   market:null,marketUpdatedAt:null,programs:['pumpfun'],
   observedRpcTransactions:0,launchObserved:false,launchAnnounced:true,
   verifiedOnchain:false,creationMethod:null,
   reportedMetadataUri:typeof launch.uri==='string'?launch.uri.slice(0,650):null,
   metadataUri:safeHttps(launch.uri,{metadata:true}),
   identification:'PUMPDEV_NEW_TOKEN_UNVERIFIED',watching:false};
  this.tokens.set(token.mint,token);this.pending.add(token.mint);
  this.counters.launchAnnouncements++;this.counters.uniqueTokens++;
  this.enforceSize();this.persistSoon();return true;
 }
 receiveWatchedTrade(trade){
  if(!validMint(trade?.mint)||!['buy','sell'].includes(trade.txType))return false;
  const token=this.tokens.get(trade.mint);
  if(!token||!token.watching)return false;
  token.observedWatchTrades??=[];
  if(token.lastObservedTradeSignature===trade.signature)return false;
  token.lastObservedTradeSignature=trade.signature;
  token.lastObservedTradeAt=trade.at;
  const cutoff=this.now()-300000;
  token.observedWatchTrades=token.observedWatchTrades.filter(x=>x.at>=cutoff);
  token.observedWatchTrades.push({
   at:trade.at,side:trade.txType,
   wallet:trade.traderPublicKey||null,
   signature:trade.signature
  });
  if(token.observedWatchTrades.length>400)
   token.observedWatchTrades=token.observedWatchTrades.slice(-400);
  if(Number.isFinite(trade.marketCapSol))
   token.lastObservedMarketCapSol=trade.marketCapSol;
  this.counters.observedWatchedTrades=(this.counters.observedWatchedTrades||0)+1;
  this.persistSoon();return true;
 }

 setWatching(mint,watching){
  if(!validMint(mint)||typeof watching!=='boolean')return false;
  const token=this.tokens.get(mint);if(!token)return false;
  if(!!token.watching===watching)return true;
  token.watching=watching;token.lastDexQueryAt=0;this.pending.add(mint);
  this.journal.append({type:'mi2b_watch_changed',at:this.now(),
   source:'LOCAL_PREFERENCE',mint,watching,
   note:'Batched market snapshot monitoring, NOT metered token trades.'});
  this.persist();return true;
 }
 enforceSize(){
  if(this.tokens.size<=this.maxTokens)return;
  let evict=null;
  for(const t of this.tokens.values())if(!t.watching&&(!evict||(t.lastSeenAt||0)<(evict.lastSeenAt||0)))evict=t;
  if(evict){this.onEvict?.(evict);this.tokens.delete(evict.mint);this.pending.delete(evict.mint)}
 }
 persistSoon(){
  if(this.persistTimer)return;
  this.persistTimer=setTimeout(()=>{this.persistTimer=null;this.persist()},3000);
  this.persistTimer.unref?.();
 }

 receiveTransaction(transaction,context){
  const decoded=extractTokenIdentities(transaction,context);
  if(!decoded.length)return [];
  this.counters.decodedTransactions++;
  for(const evidence of decoded){
   const existing=this.tokens.get(evidence.mint);
   // A launch announcement and its later Helius verification legitimately
   // share a signature. Deduplicate only ALREADY verified RPC receipts.
   if(existing?.lastSignature===evidence.signature&&
    existing.verifiedOnchain)continue;
   const record=existing||{
    mint:evidence.mint,seenAt:evidence.at,firstSignature:evidence.signature,
    firstBlockTime:evidence.blockTime,
    name:null,symbol:null,imageUrl:null,
    metadataSource:null,market:null,marketUpdatedAt:null,
    programs:[],observedRpcTransactions:0,
    launchObserved:false,creationMethod:null,metadataUri:null
   };
   record.verifiedOnchain=true;
   record.lastSeenAt=evidence.at;
   record.lastSignature=evidence.signature;
   record.observedRpcTransactions++;
   if(!record.programs.includes(evidence.program))record.programs.push(evidence.program);
   if(evidence.kind==='LAUNCH'){
    record.launchObserved=true;
    record.creationMethod=evidence.creationMethod;
    const metadataUri=safeHttps(evidence.metadataUri,{metadata:true});
    if(metadataUri&&metadataUri!==record.metadataUri){
     record.metadataUri=metadataUri;record.metadataTryCount=0;record.metadataNextTryAt=0;
    }
    record.name=evidence.name||record.name;
    record.symbol=evidence.symbol||record.symbol;
    record.metadataSource='ONCHAIN_CREATE_INSTRUCTION';
   }
   record.identification=evidence.association;
   this.tokens.set(record.mint,record);
   this.pending.add(record.mint);
   this.counters.updates++;
   this.journal.append({type:'mi2_token_identity',at:evidence.at,
    source:'HELIUS_VERIFIED_RPC',mint:evidence.mint,
    program:evidence.program,signature:evidence.signature,
    slot:evidence.slot,association:evidence.association,
    name:evidence.name,symbol:evidence.symbol,
    directionalTradeVerified:false});
   if(!existing)this.counters.uniqueTokens++;
   this.enforceSize();
  }
  this.persistSoon();
  return decoded;
 }
 async fetchMarket(){
  if(!this.dexEnabled||this.marketRequestsInFlight>=3)return;
  if(this.now()-this.lastDex<this.dexEveryMs)return;
  // Revisit candidates promptly without letting an influx of new launches
  // monopolize the 30-address batches. Avoid duplicate in-flight mints.
  const now=this.now(),all=[...this.tokens.values()].filter(t=>!this.marketInFlight.has(t.mint));
  const byQuery=(a,b)=>(a.lastDexQueryAt||0)-(b.lastDexQueryAt||0);
  const isHot=t=>t.watching||(finite(t.market?.volume5mUsd)&&
   t.market.volume5mUsd>=this.activeSettings.minVolume5mUsd&&now-t.market.at<120000);
  const hot=all.filter(t=>isHot(t)&&now-(t.lastDexQueryAt||0)>=2000).sort(byQuery);
  const cold=all.filter(t=>!isHot(t)&&(
   this.pending.has(t.mint)||now-(t.lastDexQueryAt||0)>=(now-(t.seenAt||0)<600000?4000:45000)
  )).sort((a,b)=>Number(this.pending.has(b.mint))-Number(this.pending.has(a.mint))||byQuery(a,b));
  const mints=[...new Set([...hot.slice(0,20),...cold.slice(0,10),...hot,...cold].map(t=>t.mint))].slice(0,30);
  if(!mints.length)return;
  this.marketRequestsInFlight++;this.lastDex=now;
  for(const mint of mints){
   this.marketInFlight.add(mint);this.pending.delete(mint);
   const t=this.tokens.get(mint);if(t)t.lastDexQueryAt=now;
  }
  this.counters.dexRequests++;
  try{
   const url='https://api.dexscreener.com/tokens/v1/solana/'+mints.join(',');
   const response=await this.fetchFn(url,{signal:AbortSignal.timeout(8000),
    headers:{Accept:'application/json'}});
   if(!response.ok)throw Error('DEX_HTTP_'+response.status);
   const body=await response.text();
   if(Buffer.byteLength(body)>1800000)throw Error('DEX_RESPONSE_TOO_LARGE');
   const all=JSON.parse(body);
   if(!Array.isArray(all))throw Error('DEX_RESPONSE_SCHEMA');
   for(const mint of mints){
    const entry=this.tokens.get(mint);if(!entry)continue;
    const market=parseDexPair(all,mint,this.now());
    if(!market){this.counters.dexMissing++;entry.market=null;entry.movement=null;entry.movementAnchor=null;entry.buyerSnapshot=null;continue}
    // Preserve cumulative small price moves across faster polling. A new
    // pair or observation gap resets the reference, never invents movement.
    const prior=entry.market;
    if(!prior||prior.pair!==market.pair||market.at-prior.at>this.activeSettings.maxMarketAgeMs){
     entry.movement=null;entry.movementAnchor=market;
    }else{
     const anchor=entry.movementAnchor;
     const reference=anchor?.pair===market.pair&&market.at-anchor.at<=this.activeSettings.maxMarketAgeMs?anchor:prior;
     const evidence=movementEvidence(reference,market,null,this.activeSettings);
     if(evidence){entry.movement=evidence;entry.movementAnchor=market}
     else entry.movementAnchor=reference;
    }
    if(entry.market?.pair!==market.pair)entry.buyerSnapshot=null;
    entry.market=market;entry.marketUpdatedAt=this.now();
    if(!entry.name&&market.name)entry.name=market.name;
    if(!entry.symbol&&market.symbol)entry.symbol=market.symbol;
    if(market.imageUrl){
     entry.marketImageUrl=market.imageUrl;
     if(!entry.imageUrl)entry.imageUrl=market.imageUrl;
    }
    if(!entry.metadataSource)entry.metadataSource='DEXSCREENER_TOKEN_BASE';
    this.journal.append({type:'mi2_market_snapshot',at:this.now(),
     source:'DEXSCREENER',mint,market});
   }
   this.persistSoon();
  }catch(e){
   this.counters.dexFailures++;this.counters.lastDexError=String(e.message||'DEX_ERROR').slice(0,100);
   for(const mint of mints)this.pending.add(mint);
   if(String(e.message||'').includes('429'))this.lastDex=Math.max(this.lastDex,this.now()+60000);
  }finally{this.marketRequestsInFlight--;for(const mint of mints)this.marketInFlight.delete(mint)}
 }
 async fetchBuyerActivity(){
  if(!this.buyerEnabled||this.buyerBusy||this.now()-this.lastBuyerQuery<8000)return;
  const now=this.now();
  const candidates=[...this.tokens.values()].filter(t=>
   t.market&&now-t.market.at<=this.activeSettings.maxMarketAgeMs&&
   t.market.marketCapUsd>=this.activeSettings.minMarketCapUsd&&
   t.market.volume5mUsd>=this.activeSettings.minVolume5mUsd&&
   t.market.buys5m>=this.activeSettings.minBuys5m&&
   now-(t.lastBuyerQueryAt||0)>=20000)
   .sort((a,b)=>(a.lastBuyerQueryAt||0)-(b.lastBuyerQueryAt||0)).slice(0,30);
  if(!candidates.length)return;
  this.buyerBusy=true;this.lastBuyerQuery=now;
  const requested=candidates.map(t=>({mint:t.mint,pair:t.market.pair}));
  for(const t of candidates)t.lastBuyerQueryAt=now;
  this.counters.buyerRequests=(this.counters.buyerRequests||0)+1;
  try{
   const url='https://api.geckoterminal.com/api/v2/networks/solana/pools/multi/'+
    [...new Set(requested.map(t=>t.pair))].join(',');
   const response=await this.fetchFn(url,{signal:AbortSignal.timeout(7000),headers:{Accept:'application/json'}});
   if(!response.ok)throw Error('BUYER_HTTP_'+response.status);
   const body=await response.text();if(Buffer.byteLength(body)>1800000)throw Error('BUYER_RESPONSE_TOO_LARGE');
   const raw=JSON.parse(body);if(!Array.isArray(raw?.data))throw Error('BUYER_RESPONSE_SCHEMA');
   for(const item of requested){
    const token=this.tokens.get(item.mint);
    if(!token||token.market?.pair!==item.pair)continue;
    const buyers=parseBuyerPool(raw,item.mint,item.pair,this.now());
    if(!buyers){this.counters.buyerMissing=(this.counters.buyerMissing||0)+1;token.buyerSnapshot=null;continue}
    token.buyerSnapshot=buyers;
    this.journal.append({type:'mi2c_buyer_snapshot',at:buyers.at,mint:item.mint,...buyers});
   }
   this.persistSoon();
  }catch(e){
   this.counters.buyerFailures=(this.counters.buyerFailures||0)+1;
   this.counters.lastBuyerError=String(e.message||'BUYER_ERROR').slice(0,100);
   if(String(e.message).includes('429'))this.lastBuyerQuery=this.now()+60000;
  }finally{this.buyerBusy=false}
 }
 // Recover launch URIs that older versions discarded from retained local
 // receipts. No external API calls, no token recreation, no full-history claim.
 async recoverMetadataUris(directory){
  if(!this.metadataEnabled)return 0;
  const missing=new Set([...this.tokens.values()].filter(t=>!t.metadataUri&&!t.imageUrl).map(t=>t.mint));
  if(!missing.size)return 0;
  let recovered=0;
  try{
   const files=(await readdir(directory)).filter(x=>/^\d{4}-\d{2}-\d{2}\.ndjson$/.test(x))
    .sort().reverse().slice(0,7);
   for(const file of files){
    if(!missing.size)break;
    const path=join(directory,file);
    const size=(await stat(path)).size;
    if(!size)continue;
    // Bound reads to the last 32 MiB per retained day.
    const start=Math.max(0,size-32*1024*1024);
    const stream=createReadStream(path,{encoding:'utf8',start,end:size-1});
    const lines=createInterface({input:stream,crlfDelay:Infinity});
    try{
     for await(const line of lines){
      if(!line.includes('"mi2b_launch_announcement"')||line.length>20000)continue;
      let event;try{event=JSON.parse(line)}catch{continue}
      if(event.type!=='mi2b_launch_announcement'||event.source!=='PUMPDEV_NEW_TOKEN_FEED'||!missing.has(event.mint))continue;
      const token=this.tokens.get(event.mint);
      const uri=safeHttps(event.uri,{metadata:true});
      if(!token||token.metadataUri||!uri)continue;
      token.reportedMetadataUri=event.uri;
      token.metadataUri=uri;token.metadataTryCount=0;token.metadataNextTryAt=0;
      missing.delete(event.mint);recovered++;
      if(!missing.size)break;
     }
    }finally{lines.close();stream.destroy()}
   }
  }catch{this.counters.metadataRecoveryErrors=(this.counters.metadataRecoveryErrors||0)+1}
  this.counters.recoveredMetadataUris=(this.counters.recoveredMetadataUris||0)+recovered;
  if(recovered)this.persist();
  return recovered;
 }
 async fetchMetadata(){
  if(!this.metadataEnabled)return;
  // PumpDev launches are metadata-eligible *before* a Helius sampled
  // transaction confirms them. Never mistake metadata for verification.
  const now=this.now();
  this.metadataInFlight??=new Set();
  const slots=12-this.metadataInFlight.size;if(slots<=0)return;
  const candidates=[...this.tokens.values()].filter(x=>
   x.metadataUri&&(!x.imageUrl||x.imageSource!=='PUMP_TOKEN_METADATA')&&
   (x.metadataNextTryAt||0)<=now&&
   !this.metadataInFlight?.has(x.mint))
   .sort((a,b)=>Number(!!b.watching)-Number(!!a.watching)||
    (a.metadataNextTryAt||0)-(b.metadataNextTryAt||0)||
    (a.seenAt||0)-(b.seenAt||0))
   .slice(0,slots);
  if(!candidates.length)return;
  await Promise.all(candidates.map(async token=>{
   this.metadataInFlight.add(token.mint);
   this.counters.metadataRequests++;
   const attempt=(token.metadataTryCount||0)+1;
   token.metadataTryCount=attempt;token.imageResolverVersion=5;
   const uri=token.metadataUri,urls=metadataAlternates(uri);
   const errors=[];let resolved=false;
   try{
    const controller=new AbortController();
    // Race independent gateways with bounded concurrency (two waves).
    for(let i=0;i<urls.length&&!resolved;i+=3){
     try{
      const result=await Promise.any(urls.slice(i,i+3).map(async url=>{
       try{
        const response=await fetchMetadataResponse(this.fetchFn,url,controller.signal);
        if(!response.ok)throw Error('METADATA_HTTP_'+response.status);
        const contentType=response.headers?.get?.('content-type')||'';
        if(contentType&&!/json|text\/plain|octet-stream/i.test(contentType))throw Error('NOT_JSON_CONTENT');
        let raw='';
        if(response.body?.getReader){
         const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0;
         try{while(true){const r=await reader.read();if(r.done)break;bytes+=r.value.byteLength;
          if(bytes>90000){await reader.cancel();throw Error('METADATA_TOO_LARGE')}raw+=decoder.decode(r.value,{stream:true})}raw+=decoder.decode()}
         finally{reader.releaseLock()}
        }else raw=await response.text();
        if(Buffer.byteLength(raw)>90000)throw Error('METADATA_TOO_LARGE');
        const info=JSON.parse(raw);
        const image=safeHttps(info?.image||info?.image_uri||info?.imageUrl);
        if(!image)throw Error('IMAGE_URL_MISSING');
        return {url,image};
       }catch(e){errors.push({host:new URL(url).hostname,reason:String(e?.message||'FETCH_FAILED').slice(0,100)});throw e}
      }));
      controller.abort();
      if(this.tokens.get(token.mint)!==token||token.metadataUri!==uri)return;
      token.imageUrl=result.image;token.imageSource='PUMP_TOKEN_METADATA';
      token.metadataResolvedAt=this.now();token.metadataNextTryAt=0;
      token.metadataLastErrors=[];this.counters.metadataResolved++;this.onMetadataResolved?.(token);
      this.journal.append({type:'mi2_image_metadata',at:this.now(),source:'PUMP_URI_JSON',mint:token.mint,
       imageUrl:result.image,metadataUri:result.url});resolved=true;
     }catch{}
    }
    if(!resolved){
     this.counters.metadataFailures++;token.metadataLastErrors=errors.slice(0,5);
     token.metadataNextTryAt=this.now()+Math.min(300000,5000*2**Math.min(attempt-1,6));
     this.journal.append({type:'mi2_metadata_unavailable',at:this.now(),mint:token.mint,source:'PUMP_URI_JSON',
      attempt,errors:token.metadataLastErrors,note:'Bounded alternate gateways failed.'});
    }
   }finally{this.metadataInFlight.delete(token.mint)}
  }));
  this.persist();
 }
 view({query='',limit=100,sort='recent',activeOnly=false}={}){
  const q=String(query).toLowerCase().trim().slice(0,70);
  const now=this.now();
  const assessments=new Map([...this.tokens.values()].map(t=>[t.mint,activeAssessment(t,now,this.activeSettings)]));
  const selected=[...this.tokens.values()].filter(x=>
   (!activeOnly||assessments.get(x.mint).eligible)&&(!q||[x.name,x.symbol,x.mint].some(y=>String(y||'').toLowerCase().includes(q))));
  selected.sort((a,b)=>sort==='marketcap'?
   (b.market?.marketCapUsd??-1)-(a.market?.marketCapUsd??-1):
   sort==='volume'?
   (b.market?.volume5mUsd??-1)-(a.market?.volume5mUsd??-1):
   (b.lastSeenAt||0)-(a.lastSeenAt||0));
  const output=selected.slice(0,Math.min(150,Math.max(1,limit)));
  const tokenViews=output.map(token=>{
   const rows=Array.isArray(token.observedWatchTrades)?
    token.observedWatchTrades.filter(x=>x.at>=now-300000):[];
   const active=token.watching&&rows.length>0&&
    now-(token.lastObservedTradeAt||0)<60000;
   const flow=active?{
    source:'PUMPDEV_WATCHED_TOKEN_FEED',at:now,
    buys5m:rows.filter(x=>x.side==='buy').length,
    sells5m:rows.filter(x=>x.side==='sell').length,
    distinctObservedBuyingWallets:new Set(rows.filter(x=>x.side==='buy'&&
     x.wallet).map(x=>x.wallet)).size,
    distinctObservedSellingWallets:new Set(rows.filter(x=>x.side==='sell'&&
     x.wallet).map(x=>x.wallet)).size,
    coverage:'ONLY_ACKNOWLEDGED_WATCH_INTERVALS; NOT FULL MARKET'
   }:null;
   const {observedWatchTrades,lastObservedTradeSignature,...publicToken}=token;
   return {...publicToken,watchFlow5m:flow,activity:assessments.get(token.mint)};
  });
  return {at:now,source:'PROVIDER_LAUNCHES_WITH_SEPARATE_HELIUS_VERIFICATION',
   total:this.tokens.size,shown:output.length,activeTotal:[...assessments.values()].filter(x=>x.eligible).length,
   activeOnly,activeSettings:this.activeSettings,
   pipeline:{marketInFlight:this.marketInFlight.size,marketBatchesInFlight:this.marketRequestsInFlight,
    pendingDiscovery:this.pending.size,withMarket:[...this.tokens.values()].filter(t=>!!t.market).length,
    withBuyerEvidence:[...this.tokens.values()].filter(t=>!!t.buyerSnapshot).length,
    withRecentMovement:[...this.tokens.values()].filter(t=>t.movement&&now-t.movement.at<=this.activeSettings.maxMovementAgeMs).length},
   filteredCounts:[...assessments.values()].reduce((counts,x)=>{
    for(const reason of x.reasons)counts[reason]=(counts[reason]||0)+1;return counts;
   },{}),
   tokens:tokenViews,
   imageCoverage:{total:this.tokens.size,
    withImageUrl:[...this.tokens.values()].filter(x=>!!(x.imageUrl||x.marketImageUrl)).length,
    withMetadataUri:[...this.tokens.values()].filter(x=>!!x.metadataUri).length,
    pendingMetadata:this.metadataInFlight?.size||0},counters:{...this.counters},readOnly:true,
   caveat:'PumpDev launch announcements are not independently on-chain verified. Helius confirms a sampled subset; DEX market data is third-party and buy/sell counts are not distinct wallets.'};
 }
 close(){clearTimeout(this.persistTimer);this.persist()}
}