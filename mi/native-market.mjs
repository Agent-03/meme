// MI.3C/D: own native valuation and observed rolling trade flow.
// No DEX aggregator, off-chain pricing API, simulated amounts or order logic.
import {createHash} from 'node:crypto';
import {decodeLogEvents,decodeTransactionEvents} from './native-decoder.mjs';
import {decodeQuoteUsd,oracleFresh,QUOTE_ORACLES} from './native-oracle.mjs';
import {safeHttps,validMint,ACTIVE_DEFAULTS} from './token-intelligence.mjs';
const SOL='So11111111111111111111111111111111111111112',ZERO='1'.repeat(32);
const USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const quoteOf=m=>m===SOL||m===ZERO?'SOL':m===USDC?'USDC':Object.hasOwn(QUOTE_ORACLES,m)?m:null;
const num=x=>{const n=Number(x);return Number.isFinite(n)?n:null};
const positive=x=>num(x)>0;
const WINDOW=300000,MAX_ROWS=10000;
const PRICE_SOURCE='NATIVE_CONFIRMED_PROGRAM_EVENTS';
export class NativeMarket{
 constructor({registry,journal,now=()=>Date.now(),settings={},transport='logs',store=null,walletStore=null}){
  this.registry=registry;this.journal=journal;this.now=now;this.settings={...ACTIVE_DEFAULTS,...settings};
  this.store=store;this.walletStore=walletStore;this.transport=transport;this.oracles=new Map();this.oracleHistory=new Map();this.states=new Map();this.pools=new Map();this.seen=new Map();
  this.startedAt=now();this.windowSince=this.startedAt;this.connected=false;
  this.verifiedQuoteMints=new Set();this.pendingRecovery=new Map();this.recoveredPools=new Map();this.quoteCounts=new Map();this.recovery=null;
  this.counters={launches:0,trades:0,unsupportedQuote:0,unknownMint:0,unknownPool:0,
   decodeRejected:0,emptyTransactions:0,truncatedLogs:0,duplicates:0,latePrice:0,unpricedTrades:0,overflow:0,gaps:0};
  // Recover only factual identities, not prior-session rolling windows.
  for(const t of registry.tokens.values())if(t.nativeIdentity?.supplyRaw&&t.nativeIdentity?.curve){
   const id=t.nativeIdentity;
   if(t.nativeLifecycle?.pool)this.pools.set(t.nativeLifecycle.pool,t.mint);
  }
 }
 setConnected(connected){
  if(this.connected===connected)return;
  this.connected=connected;
  this.walletStore?.setConnected(connected);
  if(!connected){this.counters.gaps++;this.states.clear();this.pendingRecovery.clear();this.store?.rotate();this.windowSince=this.now();
   this.journal.append({type:'mi3_coverage_gap',at:this.now(),source:PRICE_SOURCE,coverageComplete:false});
  }else {this.states.clear();this.windowSince=this.now()}
 }
 // Recover only verified identities; never turn an account read into a historical launch.
 deferRecovery(kind,key,event,ctx){
  if(!validMint(key)||ctx.at<this.now()-WINDOW)return;
  const id=kind+':'+key;
  if(this.store){
   if(this.store.negative(id)){this.counters.negativePoolOrMintHits=(this.counters.negativePoolOrMintHits||0)+1;return}
   if(this.store.append(id,event,ctx))this.recovery?.enqueue(kind,key);
   else this.counters.recoveryOverflow=(this.counters.recoveryOverflow||0)+1;
   return;
  }
  let rows=this.pendingRecovery.get(id);
  if(!rows){
   if(this.pendingRecovery.size>=500){this.pendingRecovery.delete(this.pendingRecovery.keys().next().value);
    this.counters.recoveryEvicted=(this.counters.recoveryEvicted||0)+1}
   rows=[];this.pendingRecovery.set(id,rows);
  }
  if(rows.length<256)rows.push({event,ctx});
  else this.counters.recoveryOverflow=(this.counters.recoveryOverflow||0)+1;
  this.recovery?.enqueue(kind,key);
 }
 discardRecovery(kind,key){const id=kind+':'+key;this.pendingRecovery.delete(id);this.store?.clear(id)}
 replayRecovery(kind,key){
  const id=kind+':'+key,rows=this.store?this.store.take(id,Math.max(this.windowSince,this.now()-WINDOW)):this.pendingRecovery.get(id)||[];
  this.discardRecovery(kind,key);
  for(const {event,ctx} of rows.sort((a,b)=>a.ctx.slot-b.ctx.slot||a.ctx.at-b.ctx.at)){
   if(ctx.at<this.windowSince||ctx.at<this.now()-WINDOW)continue;
   if(this.apply(event,ctx))this.counters.recoveryReplayed=(this.counters.recoveryReplayed||0)+1;
  }
 }
 // Cache entries contain verified identity only, never a restored live window.
 tokenFor(mint){
  let t=this.registry.tokens.get(mint);
  if(!t&&this.store){
   t=this.store.identity(mint);
   if(t?.nativeIdentity&&t.verifiedOnchain){
    t.lastSeenAt=this.now();this.registry.tokens.set(mint,t);this.registry.enforceSize();
    if(t.nativeLifecycle?.pool)this.pools.set(t.nativeLifecycle.pool,mint);
    this.counters.identityCacheHits=(this.counters.identityCacheHits||0)+1;
   }else t=null;
  }
  return t;
 }
 countQuote(mint){
  const q=mint||'UNKNOWN';
  if(this.quoteCounts.size<500||this.quoteCounts.has(q))this.quoteCounts.set(q,(this.quoteCounts.get(q)||0)+1);
  if(validMint(q))this.recovery?.enqueue(QUOTE_ORACLES[q]?.requiresMintVerification?'quote':'quote-discovery',q);
 }
 recoverPool(pool,slot){
  this.recoveredPools.set(pool.pool,{...pool,accountReadSlot:slot});
  if(this.recoveredPools.size>2000)this.recoveredPools.delete(this.recoveredPools.keys().next().value);
  this.store?.putPool({...pool,accountReadSlot:slot});
  const t=this.tokenFor(pool.mint);
  if(t?.nativeIdentity&&t.nativeIdentity.accountReadSlot!==undefined&&
   (t.nativeIdentity.quoteMint===pool.quoteMint||quoteOf(t.nativeIdentity.quoteMint)==='SOL'&&quoteOf(pool.quoteMint)==='SOL')&&
   t.nativeLifecycle?.complete){
   t.nativeLifecycle={complete:true,pool:pool.pool,slot:0,accountReadSlot:slot};
   this.pools.set(pool.pool,pool.mint);this.store?.putIdentity(t);this.registry.persistSoon();
   this.replayRecovery('pool',pool.pool);
  }else if(t?.nativeLifecycle?.pool===pool.pool){
   this.pools.set(pool.pool,pool.mint);this.replayRecovery('pool',pool.pool);
  }else this.recovery?.enqueue('mint',pool.mint);
 }
 recoverIdentity(identity){
  const {mint,curve,creator,quoteMint,supplyRaw,mintSupplyRaw,metadata,slot,complete}=identity;
  if(!validMint(mint)||!validMint(curve)||!positive(supplyRaw)||!Number.isSafeInteger(slot))return false;
  const at=this.now(),existing=this.tokenFor(mint);
  const t=existing||{mint,seenAt:at,lastSeenAt:at,programs:['pumpfun'],watching:false};
  // A current account snapshot proves identity, not the original launch slot.
  if(!t.nativeIdentity)t.nativeIdentity={curve,creator,quoteMint,supplyRaw,decimals:6,slot:0,accountReadSlot:slot};
  else if(t.nativeIdentity.curve!==curve||!(t.nativeIdentity.quoteMint===quoteMint||
   quoteOf(t.nativeIdentity.quoteMint)==='SOL'&&quoteOf(quoteMint)==='SOL'))return false;
  t.nativeIdentity.accountReadSlot=slot;t.nativeIdentity.mintSupplyRaw=mintSupplyRaw;
  t.verifiedOnchain=true;t.identification=t.launchObserved?'NATIVE_PUMP_CREATE_EVENT':'NATIVE_RAW_ACCOUNT_RECOVERY';
  if(metadata){t.name=metadata.name||t.name;t.symbol=metadata.symbol||t.symbol;
   const uri=safeHttps(metadata.uri,{metadata:true});if(uri){if(t.metadataUri!==uri){t.imageUrl=null;t.imageSource=null;t.metadataNextTryAt=0}t.metadataUri=uri;t.reportedMetadataUri=metadata.uri}}
  if(complete&&!t.nativeLifecycle?.complete){
   t.nativeLifecycle={complete:true,pool:null,slot:0,accountReadSlot:slot};
   this.states.delete(mint);
  }
  this.registry.tokens.set(mint,t);this.store?.putIdentity(t);this.registry.enforceSize();this.registry.persistSoon();
  this.journal.append({type:'mi3_identity_recovered',at,mint,curve,quoteMint,supplyRaw,mintSupplyRaw,complete,accountReadSlot:slot,coverageComplete:false});
  this.counters.identitiesRecovered=(this.counters.identitiesRecovered||0)+1;
  this.replayRecovery('mint',mint);
  const poolRecords=this.store?this.store.poolsFor(mint):[...this.recoveredPools.values()].filter(p=>p.mint===mint);
  for(const pool of poolRecords)this.recoverPool(pool,pool.accountReadSlot);
  return true;
 }
 verifyQuote(mint,decimals){
  const q=QUOTE_ORACLES[mint];if(!q?.requiresMintVerification||q.decimals!==decimals)return false;
  this.verifiedQuoteMints.add(mint);return true;
 }
 quoteReady(symbol){return !!symbol&&(!QUOTE_ORACLES[symbol]?.requiresMintVerification||this.verifiedQuoteMints.has(symbol))}
 acceptOracle(account,symbol='SOL'){
  const next=decodeQuoteUsd(account,this.now(),symbol);
  if(!next)return false;
  const old=this.oracles.get(symbol);
  if(old&&next.publishedAt<old.publishedAt)return false;
  if(!old||next.publishedAt!==old.publishedAt||next.price!==old.price){
   this.journal.append({type:'mi3_quote_usd',at:this.now(),...next});
   const history=this.oracleHistory.get(symbol)||[];
   history.push(next);
   this.oracleHistory.set(symbol,history.filter(x=>this.now()-x.publishedAt<=WINDOW+120000).slice(-512));
  }
  this.oracles.set(symbol,next);return true;
 }
 oracleAt(symbol,chainAt,receivedAt){
  return (this.oracleHistory.get(symbol)||[]).filter(x=>x.receivedAt<=receivedAt&&
   x.publishedAt<=chainAt&&chainAt-x.publishedAt<=120000).at(-1)||null;
 }
 ingestLogs(logs,context){return this.ingest(decodeLogEvents(logs),context)}
 ingestTransaction(tx,context){return this.ingest(decodeTransactionEvents(tx),context)}
 ingest(decoded,{signature,slot,at=this.now()}={}){
  if(typeof signature!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature)||!Number.isSafeInteger(slot)||slot<0)return 0;
  this.counters.decodeRejected+=decoded.rejected||0;
  this.counters.nonMarketEvents=(this.counters.nonMarketEvents||0)+(decoded.ignored||0);
  if(decoded.truncated)this.counters.truncatedLogs++;
  if(!decoded.events.length)this.counters.emptyTransactions++;
  // Keep bounded undecoded event bytes for replay against future official IDLs.
  if(decoded.unknown?.length)this.journal.append({type:'mi3_unknown_events',at,signature,slot,
   payloads:decoded.unknown,coverageComplete:false});
  const occurrences=new Map();let accepted=0;
  for(const event of decoded.events){
   const hash=createHash('sha256').update(event.payload,'hex').digest('hex');
   const k=event.program+':'+hash,n=(occurrences.get(k)||0)+1;occurrences.set(k,n);
   const key=signature+':'+k+':'+n;
   if(this.seen.has(key)){this.counters.duplicates++;continue}
   this.seen.set(key,at);
   if(this.seen.size>100000)this.seen.delete(this.seen.keys().next().value);
   this.journal.append({type:'mi3_native_event',at,signature,slot,eventKey:key,
    source:PRICE_SOURCE,program:event.program,event:event.name,schemaBlob:event.schemaBlob,
    payloadHex:event.payload,fields:event.fields,layout:event.layout??null,opaqueTailHex:event.opaqueTailHex??null,coverageComplete:false});
   if(event.layout==='AUDIT_OBSERVED_OPAQUE_TAIL_8')this.counters.ammExtendedLayout=(this.counters.ammExtendedLayout||0)+1;
   if(this.apply(event,{signature,slot,at,key}))accepted++;
  }
  return accepted;
 }
 apply(event,ctx){
  const f=event.fields,at=ctx.at;
  const chainAt=Number(f.timestamp)*1000;
  if(!Number.isSafeInteger(chainAt)||chainAt>at||chainAt<at-WINDOW)return false;
  if(event.program==='pumpfun'&&event.name==='CreateEvent'){
   if(!validMint(f.mint)||!validMint(f.bonding_curve)||!positive(f.token_total_supply))return false;
   const previous=this.tokenFor(f.mint);
   if(previous?.nativeIdentity&&previous.nativeIdentity.slot>ctx.slot)return false;
   const t=previous||{mint:f.mint,seenAt:at,firstSignature:ctx.signature,programs:['pumpfun'],watching:false};
   t.name=f.name;t.symbol=f.symbol;t.metadataUri=safeHttps(f.uri,{metadata:true})||t.metadataUri||null;
   t.reportedMetadataUri=f.uri;t.verifiedOnchain=true;t.launchObserved=true;
   t.lastSeenAt=at;t.identification='NATIVE_PUMP_CREATE_EVENT';
   t.nativeIdentity={curve:f.bonding_curve,creator:f.creator,quoteMint:f.quote_mint,
    supplyRaw:f.token_total_supply,decimals:6,slot:ctx.slot,
    launchEvidence:{source:'NATIVE_CREATE_EVENT',chainAt,receivedAt:at,slot:ctx.slot,signature:ctx.signature}};
   this.registry.tokens.set(f.mint,t);this.store?.putIdentity(t);this.registry.enforceSize();this.registry.persistSoon();
   this.counters.launches++;this.replayRecovery('mint',f.mint);return true;
  }
  if(event.program==='pumpfun'&&['CompleteEvent','CompletePumpAmmMigrationEvent'].includes(event.name)){
   const t=this.tokenFor(f.mint);
   if(!t?.nativeIdentity||t.nativeIdentity.curve!==f.bonding_curve||ctx.slot<t.nativeIdentity.slot||
    !(t.nativeIdentity.quoteMint===f.quote_mint||quoteOf(t.nativeIdentity.quoteMint)==='SOL'&&quoteOf(f.quote_mint)==='SOL'))return false;
   if(t.nativeLifecycle?.slot>ctx.slot)return false;
   t.nativeLifecycle={complete:true,pool:event.name==='CompletePumpAmmMigrationEvent'?f.pool:t.nativeLifecycle?.pool||null,slot:ctx.slot};
   if(t.nativeLifecycle.pool){this.pools.set(t.nativeLifecycle.pool,t.mint);this.store?.putPool({pool:t.nativeLifecycle.pool,mint:t.mint,quoteMint:t.nativeIdentity.quoteMint,accountReadSlot:ctx.slot})}
   this.store?.putIdentity(t);
   this.states.delete(t.mint);this.registry.persistSoon();if(t.nativeLifecycle.pool)this.replayRecovery('pool',t.nativeLifecycle.pool);return true;
  }
  if(event.program==='pumpswap'&&event.name==='CreatePoolEvent'){
   const t=this.tokenFor(f.base_mint);
   // Only the explicit migration event identifies the canonical pool; do not
   // silently choose a random pool sharing the same token mint.
   if(!t?.nativeIdentity||t.nativeLifecycle?.pool!==f.pool||!quoteOf(f.quote_mint)||quoteOf(f.quote_mint)!==quoteOf(t.nativeIdentity.quoteMint)||f.base_mint_decimals!==6||f.quote_mint_decimals!==QUOTE_ORACLES[quoteOf(f.quote_mint)].decimals)return false;
   this.pools.set(f.pool,t.mint);return true;
  }
  let mint,pair,side,user,quoteRaw,baseRaw,priceQuote,quoteSymbol,realQuote=null;
  if(event.program==='pumpfun'&&event.name==='TradeEvent'){
   mint=f.mint;const t=this.tokenFor(mint);
   if(!t?.nativeIdentity){this.counters.unknownMint++;this.deferRecovery('mint',mint,event,ctx);return false}
   if(ctx.slot<t.nativeIdentity.slot)return false
   quoteSymbol=quoteOf(f.quote_mint);
   if(!this.quoteReady(quoteSymbol)||quoteSymbol!==quoteOf(t.nativeIdentity.quoteMint)){this.counters.unsupportedQuote++;
    this.countQuote(f.quote_mint);return false}
   if(t.nativeLifecycle?.complete)return false;
   pair=t.nativeIdentity.curve;side=f.is_buy?'buy':'sell';user=f.user;
   // Current IDL has explicit quote fields. Never treat an arbitrary SPL quote as SOL.
   quoteRaw=f.quote_amount;baseRaw=f.token_amount;
   if(!positive(f.virtual_quote_reserves)||!positive(f.virtual_token_reserves))return false;
   const scale=10**QUOTE_ORACLES[quoteSymbol].decimals;
   priceQuote=(Number(f.virtual_quote_reserves)/scale)/(Number(f.virtual_token_reserves)/1e6);
   realQuote=Number(f.real_quote_reserves)/scale;
  }else if(event.program==='pumpswap'&&['BuyEvent','SellEvent'].includes(event.name)){
   pair=f.pool;mint=this.pools.get(pair);
   if(!mint&&this.store){
    const cached=this.recoveredPools.get(pair)||this.store.pool(pair);
    if(cached){
     this.recoveredPools.set(pair,cached);if(this.recoveredPools.size>2000)this.recoveredPools.delete(this.recoveredPools.keys().next().value);
     const token=this.tokenFor(cached.mint);
     if(token?.nativeLifecycle?.pool===pair){this.pools.set(pair,cached.mint);mint=cached.mint}
     else {this.deferRecovery('pool',pair,event,ctx);this.recovery?.pending?.delete('pool:'+pair);this.recovery?.enqueue('mint',cached.mint);return false}
    }
   }
   if(!mint){this.counters.unknownPool++;this.deferRecovery('pool',pair,event,ctx);return false}
   const t=this.tokenFor(mint);
   quoteSymbol=quoteOf(t?.nativeIdentity?.quoteMint);
   if(!t?.nativeIdentity||t.nativeLifecycle?.pool!==pair||ctx.slot<t.nativeLifecycle.slot)return false;
   if(!this.quoteReady(quoteSymbol)){this.counters.unsupportedQuote++;this.countQuote(t.nativeIdentity.quoteMint);return false}
   side=event.name==='BuyEvent'?'buy':'sell';user=f.user;
   quoteRaw=side==='buy'?f.quote_amount_in:f.quote_amount_out;
   baseRaw=side==='buy'?f.base_amount_out:f.base_amount_in;
   // AMM event reserve fields are pre-trade; use actual gross execution price,
   // not a falsely labeled post-trade reserve mark. Liquidity remains unknown.
   priceQuote=(Number(quoteRaw)/10**QUOTE_ORACLES[quoteSymbol].decimals)/(Number(baseRaw)/1e6);
  }else return false;
  if(!positive(quoteRaw)||!positive(baseRaw)||!positive(priceQuote)||!validMint(user))return false;
  const t=this.registry.tokens.get(mint);
  let s=this.states.get(mint);
  if(!s||s.pair!==pair){s={pair,rows:[],price:null,movement:null,anchor:null,overflowAt:null};this.states.set(mint,s)}
  const oracle=this.oracleAt(quoteSymbol,chainAt,at);
  const usd=oracle?Number(quoteRaw)/10**QUOTE_ORACLES[quoteSymbol].decimals*oracle.price:null;
  if(usd===null)this.counters.unpricedTrades++;
  const row={at:chainAt,receivedAt:at,side,user,quoteRaw,baseRaw,usd,oraclePublishedAt:oracle?.publishedAt??null,quoteSymbol,priceQuote};
  // Same native acceptance boundary as the market engine. Recovery replay
  // retains the original event key/time; SQLite prevents duplicate accounting.
  if(this.walletStore?.connected&&ctx.key&&at>=this.windowSince){
   const feeEvidence={};
   for(const name of ['fee','creator_fee','lp_fee','protocol_fee','coin_creator_fee','cashback','buyback_fee','holder_rewards','quote_transfer_fee','block0_fee','user_quote_amount_in','user_quote_amount_out','quote_amount_in_with_lp_fee','quote_amount_out_without_lp_fee']){
    if(typeof f[name]==='string'&&/^[0-9]{1,20}$/.test(f[name]))feeEvidence[name]=f[name];
   }
   this.walletStore.observe({eventKey:ctx.key,signature:ctx.signature,slot:ctx.slot,chainAt,receivedAt:at,
    segment:this.walletStore.segment,program:event.program,pair,mint,wallet:user,side,baseRaw,quoteRaw,
    quoteMint:t.nativeIdentity.quoteMint,quoteSymbol,baseDecimals:6,quoteDecimals:QUOTE_ORACLES[quoteSymbol].decimals,
    launchEvidence:t.nativeIdentity.launchEvidence??null,
    grossUsd:usd,oraclePublishedAt:oracle?.publishedAt??null,oracleReceivedAt:oracle?.receivedAt??null,
    oraclePrice:oracle?.price??null,schemaBlob:event.schemaBlob??null,layout:event.layout??null,feeEvidence,
    costStatus:'GROSS_ONLY_UNRECONCILED'});
  }
  s.rows.push(row);
  // Trim in the rolling window calculation, not once for every incoming trade.
  if(s.rows.length>MAX_ROWS){s.rows=s.rows.filter(r=>r.at>=at-WINDOW);if(s.rows.length>MAX_ROWS){s.rows.splice(0,s.rows.length-MAX_ROWS);s.overflowAt=at;this.counters.overflow++}}
  s.version=(s.version||0)+1;
  if(!s.price||ctx.slot>s.price.slot||ctx.slot===s.price.slot&&chainAt>=s.price.chainAt){
   const previous=s.price;
   s.price={at:chainAt,receivedAt:at,chainAt,slot:ctx.slot,priceQuote,quoteSymbol,realQuote,kind:event.program==='pumpfun'?'CURVE_RESERVE_MARK':'AMM_EXECUTION_PRICE'};
   if(!s.anchor||chainAt-s.anchor.at>30000)s.anchor=previous&&chainAt-previous.at<=30000?previous:s.price;
   const change=(priceQuote/s.anchor.priceQuote-1)*100;
   if(Math.abs(change)>=this.settings.minMovePct){s.movement={at:chainAt,pair,changePct:change};s.anchor=s.price}
  }else this.counters.latePrice++;
  t.lastSeenAt=Math.max(t.lastSeenAt||0,at);
  if(event.program==='pumpswap'&&!t.programs.includes('pumpswap'))t.programs.push('pumpswap');
  this.counters.trades++;this.registry.persistSoon();return true;
 }
 metrics(t,s,now){
  if(!s?.price)return null;
  const second=Math.floor(now/1000);
  if(s.cached?.second!==second||s.cached.version!==s.version){
   const rows=[],buyers=new Set(),sellers=new Set();
   let buys=0,sells=0,buyVolume=0,sellVolume=0,volume1m=0,missingBuy=false,missingSell=false,missing1m=false,newest=0,oldest=null;
   for(const r of s.rows){
    if(r.at<now-WINDOW||r.at>now)continue;
    rows.push(r);if(r.at>newest)newest=r.at;if(!oldest||r.at<oldest.at)oldest=r;
    if(r.side==='buy'){buys++;buyers.add(r.user);if(r.usd===null)missingBuy=true;else buyVolume+=r.usd}
    else{sells++;sellers.add(r.user);if(r.usd===null)missingSell=true;else sellVolume+=r.usd}
    if(r.at>=now-60000){if(r.usd===null)missing1m=true;else volume1m+=r.usd}
   }
   s.rows=rows;
   s.cached={second,version:s.version,buys,sells,distinctBuyers:buyers.size,distinctSellers:sellers.size,
    volume:missingBuy||missingSell?null:buyVolume+sellVolume,volume1m:missing1m?null:volume1m,
    buyVolume:missingBuy?null:buyVolume,sellVolume:missingSell?null:sellVolume,newest,oldest};
  }
  const c=s.cached;
  const candidate=this.oracles.get(s.price.quoteSymbol);
  const currentOracle=oracleFresh(candidate,now)?candidate:null;
  const priceUsd=currentOracle?s.price.priceQuote*currentOracle.price:null;
  const supply=Number(t.nativeIdentity.supplyRaw)/1e6;
  const fdv=priceUsd!==null&&positive(supply)?priceUsd*supply:null;
  const overflow=s.overflowAt!==null&&now-s.overflowAt<=WINDOW;
  const volume5mUsd=overflow?null:c.volume;
  const market={source:PRICE_SOURCE,at:s.price.at,pair:s.pair,priceUsd,
   marketCapUsd:fdv,fdvUsd:fdv,valuationKind:'LAUNCH_SUPPLY_FDV_ESTIMATE',
   priceKind:s.price.kind,quoteSymbol:s.price.quoteSymbol,lastReceivedAt:s.price.receivedAt,
   liquidityUsd:null,realCurveQuoteUsd:currentOracle&&s.price.realQuote!==null?s.price.realQuote*currentOracle.price:null,
   volume5mUsd,volume1mUsd:overflow?null:c.volume1m,
   buyVolume5mUsd:overflow?null:c.buyVolume,sellVolume5mUsd:overflow?null:c.sellVolume,
   buys5m:c.buys,sells5m:c.sells,
   change5mPct:c.oldest?(s.price.priceQuote/c.oldest.priceQuote-1)*100:null,
   oraclePublishedAt:currentOracle?.publishedAt??null,coverageComplete:false,
   observedOnly:true,windowSince:this.windowSince};
  const buyerSnapshot={source:'NATIVE_OBSERVED_WALLETS',pair:s.pair,at:c.newest||null,buyers5m:c.distinctBuyers,sellers5m:c.distinctSellers,
   coverageComplete:false};
  return {market,buyerSnapshot,movement:s.movement};
 }
 walletMarks(){
  const result=Object.create(null),now=this.now();
  if(!this.connected||!this.walletStore?.connected)return result;
  for(const [mint,state] of this.states){
   const p=state.price;if(!p||now-p.at>this.settings.maxMarketAgeMs)continue;
   const oracle=this.oracles.get(p.quoteSymbol);
   if(oracleFresh(oracle,now))result[mint]={segment:this.walletStore.segment,priceUsd:p.priceQuote*oracle.price,at:p.at};
  }
  return result;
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
  for(const [mint,s] of this.states)if(!this.registry.tokens.has(mint)||now-(s.price?.receivedAt||0)>WINDOW)this.states.delete(mint);
  for(const [pool,mint] of this.pools)if(!this.registry.tokens.has(mint))this.pools.delete(pool);
  return {at:now,source:PRICE_SOURCE,activeOnly,total:all.length,activeTotal:qualified.length,shown:tokens.length,tokens,
   activeSettings:this.settings,filteredCounts:reasons,readOnly:true,counters:{...this.counters},
   pipeline:{withMarket:all.filter(t=>!!t.market).length,withBuyerEvidence:all.filter(t=>t.buyerSnapshot?.buyers5m>0).length},
   imageCoverage:{withImageUrl:all.filter(t=>!!t.imageUrl).length},
   recovery:this.recovery?.status()??null,identityStore:this.store?.status()??null,discoveredQuotes:this.store?.quotes()??[],verifiedCustomQuotes:[...this.verifiedQuoteMints],unsupportedQuotes:[...this.quoteCounts].sort((a,b)=>b[1]-a[1]).slice(0,30).map(([mint,events])=>({mint,events})),
   coverage:{complete:false,transport:this.transport,connected:this.connected,windowSince:this.windowSince,
    oracles:Object.fromEntries([...this.oracles].filter(([,o])=>oracleFresh(o,now))),note:'Observed confirmed events only; no gap backfill; USD cap is launch-supply FDV.'}};
 }
}
