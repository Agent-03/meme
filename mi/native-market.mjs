// MI.3C/D: own native valuation and observed rolling trade flow.
// No DEX aggregator, off-chain pricing API, simulated amounts or order logic.
import {createHash} from 'node:crypto';
import {decodeLogEvents,decodeTransactionEvents} from './native-decoder.mjs';
import {decodeSolUsd,oracleFresh} from './native-oracle.mjs';
import {safeHttps,validMint,ACTIVE_DEFAULTS} from './token-intelligence.mjs';
const SOL='So11111111111111111111111111111111111111112',ZERO='1'.repeat(32);
const isSol=m=>m===SOL||m===ZERO;
const num=x=>{const n=Number(x);return Number.isFinite(n)?n:null};
const positive=x=>num(x)>0;
const WINDOW=300000,MAX_ROWS=10000;
const PRICE_SOURCE='NATIVE_CONFIRMED_PROGRAM_EVENTS';
export class NativeMarket{
 constructor({registry,journal,now=()=>Date.now(),settings={},transport='logs'}){
  this.registry=registry;this.journal=journal;this.now=now;this.settings={...ACTIVE_DEFAULTS,...settings};
  this.transport=transport;this.oracle=null;this.states=new Map();this.pools=new Map();this.seen=new Map();
  this.startedAt=now();this.windowSince=this.startedAt;this.connected=false;
  this.counters={launches:0,trades:0,unsupportedQuote:0,unknownMint:0,unknownPool:0,
   decodeRejected:0,emptyTransactions:0,truncatedLogs:0,duplicates:0,latePrice:0,unpricedTrades:0,overflow:0,gaps:0};
  // Recover only factual identities, not prior-session rolling windows.
  for(const t of registry.tokens.values())if(t.nativeIdentity?.supplyRaw&&t.nativeIdentity?.curve){
   const id=t.nativeIdentity;
   if(t.nativeLifecycle?.pool&&isSol(id.quoteMint))this.pools.set(t.nativeLifecycle.pool,t.mint);
  }
 }
 setConnected(connected){
  if(this.connected===connected)return;
  this.connected=connected;
  if(!connected){this.counters.gaps++;this.states.clear();this.windowSince=this.now();
   this.journal.append({type:'mi3_coverage_gap',at:this.now(),source:PRICE_SOURCE,coverageComplete:false});
  }else this.windowSince=this.now();
 }
 acceptOracle(account){
  const next=decodeSolUsd(account,this.now());
  if(!next)return false;
  if(this.oracle&&next.publishedAt<this.oracle.publishedAt)return false;
  if(!this.oracle||next.publishedAt!==this.oracle.publishedAt||next.price!==this.oracle.price)
   this.journal.append({type:'mi3_sol_usd',at:this.now(),...next});
  this.oracle=next;return true;
 }
 ingestLogs(logs,context){return this.ingest(decodeLogEvents(logs),context)}
 ingestTransaction(tx,context){return this.ingest(decodeTransactionEvents(tx),context)}
 ingest(decoded,{signature,slot,at=this.now()}={}){
  if(typeof signature!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)||!Number.isSafeInteger(slot)||slot<0)return 0;
  this.counters.decodeRejected+=decoded.rejected||0;
  if(decoded.truncated)this.counters.truncatedLogs++;
  if(!decoded.events.length)this.counters.emptyTransactions++;
  const occurrences=new Map();let accepted=0;
  for(const event of decoded.events){
   const hash=createHash('sha256').update(event.payload,'hex').digest('hex');
   const k=event.program+':'+hash,n=(occurrences.get(k)||0)+1;occurrences.set(k,n);
   const key=signature+':'+k+':'+n;
   if(this.seen.has(key)){this.counters.duplicates++;continue}
   this.seen.set(key,at);
   if(this.seen.size>100000)this.seen.delete(this.seen.keys().next().value);
   this.journal.append({type:'mi3_native_event',at,signature,slot,eventKey:key,
    source:PRICE_SOURCE,program:event.program,event:event.name,fields:event.fields,coverageComplete:false});
   if(this.apply(event,{signature,slot,at,key}))accepted++;
  }
  return accepted;
 }
 apply(event,ctx){
  const f=event.fields,at=ctx.at;
  const chainAt=Number(f.timestamp)*1000;
  if(!Number.isSafeInteger(chainAt)||chainAt>at+5000||chainAt<at-WINDOW)return false;
  if(event.program==='pumpfun'&&event.name==='CreateEvent'){
   if(!validMint(f.mint)||!validMint(f.bonding_curve)||!positive(f.token_total_supply))return false;
   const previous=this.registry.tokens.get(f.mint);
   if(previous?.nativeIdentity&&previous.nativeIdentity.slot>ctx.slot)return false;
   const t=previous||{mint:f.mint,seenAt:at,firstSignature:ctx.signature,programs:['pumpfun'],watching:false};
   t.name=f.name;t.symbol=f.symbol;t.metadataUri=safeHttps(f.uri,{metadata:true})||t.metadataUri||null;
   t.reportedMetadataUri=f.uri;t.verifiedOnchain=true;t.launchObserved=true;
   t.lastSeenAt=at;t.identification='NATIVE_PUMP_CREATE_EVENT';
   t.nativeIdentity={curve:f.bonding_curve,creator:f.creator,quoteMint:f.quote_mint,
    supplyRaw:f.token_total_supply,decimals:6,slot:ctx.slot};
   this.registry.tokens.set(f.mint,t);this.registry.enforceSize();this.registry.persistSoon();
   this.counters.launches++;return true;
  }
  if(event.program==='pumpfun'&&['CompleteEvent','CompletePumpAmmMigrationEvent'].includes(event.name)){
   const t=this.registry.tokens.get(f.mint);
   if(!t?.nativeIdentity||t.nativeIdentity.curve!==f.bonding_curve||ctx.slot<t.nativeIdentity.slot)return false;
   if(t.nativeLifecycle?.slot>ctx.slot)return false;
   t.nativeLifecycle={complete:true,pool:event.name==='CompletePumpAmmMigrationEvent'?f.pool:t.nativeLifecycle?.pool||null,slot:ctx.slot};
   if(t.nativeLifecycle.pool)this.pools.set(t.nativeLifecycle.pool,t.mint);
   this.states.delete(t.mint);this.registry.persistSoon();return true;
  }
  if(event.program==='pumpswap'&&event.name==='CreatePoolEvent'){
   const t=this.registry.tokens.get(f.base_mint);
   // Only the explicit migration event identifies the canonical pool; do not
   // silently choose a random pool sharing the same token mint.
   if(t?.nativeLifecycle?.pool!==f.pool||!isSol(f.quote_mint)||f.base_mint_decimals!==6||f.quote_mint_decimals!==9)return false;
   this.pools.set(f.pool,t.mint);return true;
  }
  let mint,pair,side,user,quoteRaw,baseRaw,priceSol,realQuoteSol=null;
  if(event.program==='pumpfun'&&event.name==='TradeEvent'){
   mint=f.mint;const t=this.registry.tokens.get(mint);
   if(!t?.nativeIdentity){this.counters.unknownMint++;return false}
   if(!isSol(f.quote_mint)||!isSol(t.nativeIdentity.quoteMint)){this.counters.unsupportedQuote++;return false}
   if(t.nativeLifecycle?.complete)return false;
   pair=t.nativeIdentity.curve;side=f.is_buy?'buy':'sell';user=f.user;
   // Current IDL has explicit quote fields. Never treat an arbitrary SPL quote as SOL.
   quoteRaw=f.quote_amount;baseRaw=f.token_amount;
   if(!positive(f.virtual_quote_reserves)||!positive(f.virtual_token_reserves))return false;
   priceSol=(Number(f.virtual_quote_reserves)/1e9)/(Number(f.virtual_token_reserves)/1e6);
   realQuoteSol=Number(f.real_quote_reserves)/1e9;
  }else if(event.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(event.name)){
   pair=f.pool;mint=this.pools.get(pair);
   if(!mint){this.counters.unknownPool++;return false}
   const t=this.registry.tokens.get(mint);
   if(!t?.nativeIdentity||!isSol(t.nativeIdentity.quoteMint)||t.nativeLifecycle?.pool!==pair)return false;
   side=event.name==='BuyEvent'?'buy':'sell';user=f.user;
   quoteRaw=side==='buy'?f.quote_amount_in:f.quote_amount_out;
   baseRaw=side==='buy'?f.base_amount_out:f.base_amount_in;
   // AMM event reserve fields are pre-trade; use actual gross execution price,
   // not a falsely labeled post-trade reserve mark. Liquidity remains unknown.
   priceSol=(Number(quoteRaw)/1e9)/(Number(baseRaw)/1e6);
  }else return false;
  if(!positive(quoteRaw)||!positive(baseRaw)||!positive(priceSol)||!validMint(user))return false;
  const t=this.registry.tokens.get(mint);
  let s=this.states.get(mint);
  if(!s||s.pair!==pair){s={pair,rows:[],price:null,movement:null,anchor:null,overflowAt:null};this.states.set(mint,s)}
  const oracle=oracleFresh(this.oracle,at)&&this.oracle.publishedAt<=chainAt?this.oracle:null;
  const usd=oracle?Number(quoteRaw)/1e9*oracle.price:null;
  if(usd===null)this.counters.unpricedTrades++;
  const row={at:chainAt,receivedAt:at,side,user,quoteRaw,baseRaw,usd,oraclePublishedAt:oracle?.publishedAt??null,priceSol};
  s.rows.push(row);
  s.rows=s.rows.filter(r=>r.at>=at-WINDOW);
  if(s.rows.length>MAX_ROWS){s.rows.splice(0,s.rows.length-MAX_ROWS);s.overflowAt=at;this.counters.overflow++}
  if(!s.price||ctx.slot>=s.price.slot){
   const previous=s.price;
   s.price={at,chainAt,slot:ctx.slot,priceSol,realQuoteSol,kind:event.program==='pumpfun'?'CURVE_RESERVE_MARK':'AMM_EXECUTION_PRICE'};
   if(!s.anchor||at-s.anchor.at>30000)s.anchor=previous&&at-previous.at<=30000?previous:s.price;
   const change=(priceSol/s.anchor.priceSol-1)*100;
   if(Math.abs(change)>=this.settings.minMovePct){s.movement={at,pair,changePct:change};s.anchor=s.price}
  }else this.counters.latePrice++;
  t.lastSeenAt=Math.max(t.lastSeenAt||0,at);
  if(event.program==='pumpswap'&&!t.programs.includes('pumpswap'))t.programs.push('pumpswap');
  this.counters.trades++;this.registry.persistSoon();return true;
 }
 metrics(t,s,now){
  if(!s?.price)return null;
  const rows=s.rows.filter(r=>r.at>=now-WINDOW&&r.at<=now);
  const buys=rows.filter(r=>r.side==='buy'),sells=rows.filter(r=>r.side==='sell');
  const distinct=r=>new Set(r.map(x=>x.user)).size;
  const currentOracle=oracleFresh(this.oracle,now)?this.oracle:null;
  const priceUsd=currentOracle?s.price.priceSol*currentOracle.price:null;
  const supply=Number(t.nativeIdentity.supplyRaw)/1e6;
  const fdv=priceUsd!==null&&positive(supply)?priceUsd*supply:null;
  const volume=rs=>rs.every(r=>r.usd!==null)?rs.reduce((n,r)=>n+r.usd,0):null;
  const overflow=s.overflowAt!==null&&now-s.overflowAt<=WINDOW;
  const volume5mUsd=overflow?null:volume(rows);
  const newest=rows.reduce((n,r)=>Math.max(n,r.receivedAt),0);
  const oldest=rows.reduce((a,r)=>!a||r.at<a.at?r:a,null);
  const market={source:PRICE_SOURCE,at:s.price.at,pair:s.pair,priceUsd,
   marketCapUsd:fdv,fdvUsd:fdv,valuationKind:'LAUNCH_SUPPLY_FDV_ESTIMATE',
   priceKind:s.price.kind,liquidityUsd:null,realCurveQuoteUsd:currentOracle&&s.price.realQuoteSol!==null?s.price.realQuoteSol*currentOracle.price:null,
   volume5mUsd,volume1mUsd:overflow?null:volume(rows.filter(r=>r.at>=now-60000)),
   buyVolume5mUsd:overflow?null:volume(buys),sellVolume5mUsd:overflow?null:volume(sells),
   buys5m:buys.length,sells5m:sells.length,
   change5mPct:oldest?(s.price.priceSol/oldest.priceSol-1)*100:null,
   oraclePublishedAt:currentOracle?.publishedAt??null,coverageComplete:false,
   observedOnly:true,windowSince:this.windowSince};
  const buyerSnapshot={source:'NATIVE_OBSERVED_WALLETS',pair:s.pair,at:newest||null,buyers5m:distinct(buys),sellers5m:distinct(sells),
   coverageComplete:false};
  return {market,buyerSnapshot,movement:s.movement};
 }
 view({activeOnly=false,limit=150,query='',sort='recent'}={}){
  const now=this.now(),reasons={},qualified=[],all=[];
  const q=String(query).toLowerCase().slice(0,70);
  for(const t of this.registry.tokens.values()){
   if(!t.nativeIdentity)continue;
   const s=this.states.get(t.mint),m=this.metrics(t,s,now);
   const market=m?.market??null,buyerSnapshot=m?.buyerSnapshot??null,movement=m?.movement??null;
   const fail=[];
   if(!this.connected)fail.push('SOURCE_NOT_CONNECTED');
   if(!market||now-market.at>this.settings.maxMarketAgeMs)fail.push('STALE_MARKET');
   if(!market||market.marketCapUsd===null||market.marketCapUsd<this.settings.minMarketCapUsd)fail.push('USD_CAP');
   if(!market||market.volume5mUsd===null||market.volume5mUsd<this.settings.minVolume5mUsd)fail.push('LOW_OR_UNKNOWN_VOLUME');
   if(!market||market.buys5m<this.settings.minBuys5m)fail.push('LOW_BUYS');
   if(!buyerSnapshot||buyerSnapshot.buyers5m<this.settings.minBuyers5m)fail.push('LOW_OBSERVED_BUYERS');
   if(!movement||now-movement.at>this.settings.maxMovementAgeMs)fail.push('NO_RECENT_MOVEMENT');
   if(!t.imageUrl||t.imageSource!=='PUMP_TOKEN_METADATA')fail.push('NO_NATIVE_ART');
   for(const r of fail)reasons[r]=(reasons[r]||0)+1;
   const item={mint:t.mint,name:t.name,symbol:t.symbol,imageUrl:t.imageSource==='PUMP_TOKEN_METADATA'?t.imageUrl:null,
    seenAt:t.seenAt,lastSeenAt:t.lastSeenAt,verifiedOnchain:true,programs:t.programs,watching:!!t.watching,
    market,buyerSnapshot,movement,activity:{eligible:fail.length===0,reasons:fail}};
   all.push(item);if(!fail.length)qualified.push(item);
  }
  const selected=(activeOnly?qualified:all).filter(t=>!q||[t.mint,t.name,t.symbol].some(v=>String(v||'').toLowerCase().includes(q)));
  selected.sort((a,b)=>sort==='marketcap'?(b.market?.marketCapUsd??-1)-(a.market?.marketCapUsd??-1):
   sort==='volume'?(b.market?.volume5mUsd??-1)-(a.market?.volume5mUsd??-1):(b.lastSeenAt||0)-(a.lastSeenAt||0));
  const tokens=selected.slice(0,Math.min(150,Math.max(1,limit)));
  // Bound transient market state to retained identities.
  for(const mint of this.states.keys())if(!this.registry.tokens.has(mint))this.states.delete(mint);
  for(const [pool,mint] of this.pools)if(!this.registry.tokens.has(mint))this.pools.delete(pool);
  return {at:now,source:PRICE_SOURCE,activeOnly,total:all.length,activeTotal:qualified.length,shown:tokens.length,tokens,
   activeSettings:this.settings,filteredCounts:reasons,readOnly:true,counters:{...this.counters},
   pipeline:{withMarket:all.filter(t=>!!t.market).length,withBuyerEvidence:all.filter(t=>t.buyerSnapshot?.buyers5m>0).length},
   imageCoverage:{withImageUrl:all.filter(t=>!!t.imageUrl).length},
   coverage:{complete:false,transport:this.transport,connected:this.connected,windowSince:this.windowSince,
    oracle:oracleFresh(this.oracle,now)?this.oracle:null,note:'Observed confirmed events only; no gap backfill; USD cap is launch-supply FDV.'}};
 }
}
