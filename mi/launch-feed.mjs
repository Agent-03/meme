// MI.2B — free launch announcements + optional, explicitly watched
// PumpDev token trade subscriptions. One WS, bounded quota, no orders.
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIG=/^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const SOL='So11111111111111111111111111111111111111112';
const cap=(v,a,b,d)=>Number.isFinite(Number(v))?
 Math.max(a,Math.min(b,Math.floor(Number(v)))):d;
export function parseLaunch(event,at=Date.now()){
 if(!event||event.txType!=='create'||!MINT.test(event.mint||'')||
  !SIG.test(event.signature||''))return null;
 return {mint:event.mint,signature:event.signature,at,
  name:typeof event.name==='string'?event.name.slice(0,80):null,
  symbol:typeof event.symbol==='string'?event.symbol.slice(0,30):null,
  uri:typeof event.uri==='string'?event.uri.slice(0,600):null,
  source:'PUMPDEV_NEW_TOKEN_FEED',onchainVerified:false,
  quoteMint:typeof event.quoteMint==='string'&&MINT.test(event.quoteMint)?
   event.quoteMint:null,
  launchMarketCapSol:event.quoteMint===SOL&&event.quoteContextResolved!==false&&
   typeof event.marketCapSol==='number'&&Number.isFinite(event.marketCapSol)&&
   event.marketCapSol>=0?event.marketCapSol:null};
}
export function parseWatchedTrade(event,at=Date.now()){
 if(!['buy','sell'].includes(event?.txType)||!MINT.test(event.mint||'')||
  !SIG.test(event.signature||''))return null;
 const quoteMint=MINT.test(event.quoteMint||'')?event.quoteMint:null;
 return {mint:event.mint,signature:event.signature,at,txType:event.txType,
  traderPublicKey:MINT.test(event.traderPublicKey||'')?event.traderPublicKey:null,
  quoteMint,source:'PUMPDEV_WATCHED_TOKEN_TRADE',
  quoteContextResolved:event.quoteContextResolved===false?false:
   event.quoteContextResolved===true?true:null,
  quoteAmount:typeof event.quoteAmount==='number'&&Number.isFinite(event.quoteAmount)&&
   event.quoteAmount>=0&&event.quoteContextResolved!==false?
    event.quoteAmount:null,
  marketCapSol:quoteMint===SOL&&event.quoteContextResolved!==false&&
   typeof event.marketCapSol==='number'&&Number.isFinite(event.marketCapSol)&&
   event.marketCapSol>=0?event.marketCapSol:null};
}
export class LaunchFeed{
 constructor({journal,onLaunch=()=>{},onTrade=()=>{},
  wsFactory=url=>new WebSocket(url),now=()=>Date.now(),enabled=true,
  maxMessages=0,apiKey='',budget=null,
  tradeEnabled=false,maxTradeSubscriptions=3,tradeSessionLimit=120}={}){
  if(!journal?.append)throw Error('journal is required');
  this.journal=journal;this.onLaunch=onLaunch;this.onTrade=onTrade;
  this.wsFactory=wsFactory;this.now=now;this.enabled=enabled;
  this.maxMessages=Number(maxMessages)===0?0:cap(maxMessages,100,1000000,60000);
  this.apiKey=apiKey;this.budget=budget;this.tradeEnabled=tradeEnabled;
  this.maxTradeSubscriptions=cap(maxTradeSubscriptions,0,5,3);
  this.tradeSessionLimit=cap(tradeSessionLimit,1,10000,120);
  this.running=false;this.socket=null;this.retry=null;this.attempt=0;
  this.authTimer=null;this.authPending=false;this.activated=false;
  this.state='STOPPED';this.lastEventAt=null;this.tradePaused=false;
  this.desired=new Set();this.active=new Set();this.requested=new Set();
  this.counters={messages:0,launches:0,duplicates:0,errors:0,
   reconnects:0,tradeMessages:0,tradeRejected:0,tradeSubscriptions:0};
  this.seen=new Set();this.tradeSeen=new Set();
 }
 start(){if(this.running||!this.enabled)return;this.running=true;this.connect()}
 send(msg){if(!this.socket||!this.running)return false;
  try{this.socket.send(JSON.stringify(msg));return true}
  catch{this.counters.errors++;return false}}
 activate(){
  if(this.activated||!this.running)return;
  this.activated=true;this.authPending=false;clearTimeout(this.authTimer);
  this.state=this.send({method:'subscribeNewToken'})?
   'SUBSCRIBING':'SOURCE_SUBSCRIBE_FAILED';
  this.attempt=0;
  if(this.tradeEnabled&&!this.tradePaused&&this.canTrade()){
   for(const mint of [...this.desired].slice(0,this.maxTradeSubscriptions))
    this.subscribeMint(mint);
  }
 }
 canTrade(){
  return !this.tradePaused&&this.counters.tradeMessages<this.tradeSessionLimit&&
   (!this.budget||this.budget.canTrade());
 }
 subscribeMint(mint){
  if(!this.tradeEnabled||!this.activated||!this.canTrade()||
   this.requested.has(mint)||this.active.has(mint)||
   !this.desired.has(mint))return false;
  if(this.requested.size+this.active.size>=this.maxTradeSubscriptions)return false;
  if(this.send({method:'subscribeTokenTrade',keys:[mint]})){
   this.requested.add(mint);return true
  }return false;
 }
 setWatching(mint,watching){
  if(!MINT.test(mint||''))return {eligible:false,tradeRequested:false};
  if(watching)this.desired.add(mint);
  else{
   this.desired.delete(mint);
   if(this.active.has(mint)||this.requested.has(mint))
    this.send({method:'unsubscribeTokenTrade',keys:[mint]});
   this.active.delete(mint);this.requested.delete(mint);
  }
  if(watching)this.subscribeMint(mint);
  return {eligible:true,tradeRequested:this.active.has(mint)||
   this.requested.has(mint),tradeStreamEnabled:this.tradeEnabled,
   providerAcknowledged:this.active.has(mint)};
 }
 pauseTrade(reason){
  if(this.tradePaused)return;
  this.tradePaused=true;
  const keys=[...new Set([...this.active,...this.requested])];
  if(keys.length)this.send({method:'unsubscribeTokenTrade',keys});
  this.active.clear();this.requested.clear();
  this.journal.append({type:'mi2b_trade_monitor_paused',at:this.now(),
   source:'PUMPDEV',reason,coverageComplete:false});
 }
 connect(){
  if(!this.running)return;
  this.state='CONNECTING';this.activated=false;
  this.active.clear();this.requested.clear();
  let ws;
  try{ws=this.wsFactory('wss://pumpdev.io/ws')}
  catch{this.counters.errors++;this.reconnect();return}
  this.socket=ws;
  ws.addEventListener('open',()=>{
   if(this.socket!==ws||!this.running)return;
   if(this.apiKey){
    this.authPending=true;
    this.send({method:'auth',key:this.apiKey}); // Never logged or returned.
    this.authTimer=setTimeout(()=>{
     if(this.socket===ws&&!this.activated)this.activate()
    },5000);
    this.authTimer.unref?.();
   }else this.activate();
  });
  ws.addEventListener('message',ev=>{
   if(this.socket!==ws||!this.running)return;
   this.counters.messages++;
   if(this.maxMessages>0&&this.counters.messages>this.maxMessages){
    this.state='SESSION_LIMIT_REACHED';this.running=false;
    this.journal.append({type:'launch_feed_pause',at:this.now(),
     source:'PUMPDEV',reason:'SESSION_MESSAGE_LIMIT_REACHED',coverageComplete:false});
    try{ws.close()}catch{}return;
   }
   let event;
   try{
    const wire=typeof ev.data==='string'?ev.data:String(ev.data);
    if(wire.length>16384)throw Error('oversized');
    event=JSON.parse(wire);
   }catch{this.counters.errors++;return}
   if(event?.type==='connectionStatus'){
    this.upstreamConnected=event.connected===true;return;
   }
   if(event?.type==='auth'){
    if(this.authPending)this.activate();
    return;
   }
   if(event?.type==='subscribed'&&event.method==='subscribeNewToken'){
    this.state='SUBSCRIBED';return;
   }
   if(event?.type==='subscribed'&&event.method==='subscribeTokenTrade'){
    for(const mint of Array.isArray(event.keys)?event.keys:[]){
     if(!this.desired.has(mint)){
      this.send({method:'unsubscribeTokenTrade',keys:[mint]});continue
     }
     this.requested.delete(mint);this.active.add(mint);
     this.counters.tradeSubscriptions++;
     this.journal.append({type:'mi2b_token_subscription_ack',
      at:this.now(),source:'PUMPDEV',mint,
      providerAccepted:true,coverageComplete:false});
    }
    return;
   }
   if(event?.type==='error'){
    this.counters.errors++;
    this.counters.tradeRejected++;
    this.journal.append({type:'mi2b_provider_control_error',
     at:this.now(),source:'PUMPDEV',
     code:typeof event.code==='string'?event.code.slice(0,70):null,
     coverageComplete:false});
    return;
   }
   if(event?.txType==='buy'||event?.txType==='sell'){
    const trade=parseWatchedTrade(event,this.now());
    if(!trade||!this.active.has(trade.mint))return;
    if(this.tradeSeen.has(trade.signature))return;
    this.tradeSeen.add(trade.signature);
    if(this.tradeSeen.size>2000)
     this.tradeSeen.delete(this.tradeSeen.values().next().value);
    if(!this.canTrade()||
     this.budget&&!this.budget.recordTradeMessage()){
     this.pauseTrade('TRADE_MESSAGE_BUDGET_REACHED');return;
    }
    this.counters.tradeMessages++;
    this.lastEventAt=trade.at;
    this.journal.append({type:'mi2b_watched_trade',
     ...trade,coverageComplete:false,
     note:'Observed only during acknowledged watch window; does not represent full market activity.'});
    try{this.onTrade(trade)}catch{this.counters.errors++}
    if(!this.canTrade())this.pauseTrade('TRADE_MESSAGE_BUDGET_REACHED');
    return;
   }
   const launch=parseLaunch(event,this.now());
   if(!launch){if(event?.txType==='create')this.counters.launchDecodeRejected=(this.counters.launchDecodeRejected||0)+1;return;}
   if(this.seen.has(launch.signature)){this.counters.duplicates++;return}
   this.seen.add(launch.signature);
   if(this.seen.size>4000)this.seen.delete(this.seen.values().next().value);
   this.lastEventAt=launch.at;this.counters.launches++;
   this.journal.append({type:'mi2b_launch_announcement',at:launch.at,
    source:launch.source,mint:launch.mint,signature:launch.signature,
    name:launch.name,symbol:launch.symbol,uri:launch.uri,
    launchMarketCapSol:launch.launchMarketCapSol,
    onchainVerified:false,coverageComplete:false});
   try{this.onLaunch(launch)}catch{this.counters.errors++}
  });
  ws.addEventListener('error',()=>{
   if(this.socket!==ws||!this.running)return;
   this.counters.errors++;this.state='ERROR';
   try{ws.close()}catch{}this.reconnect();
  });
  ws.addEventListener('close',()=>{
   if(this.socket!==ws||!this.running)return;
   clearTimeout(this.authTimer);
   this.state='DISCONNECTED';this.activated=false;
   this.active.clear();this.requested.clear();
   this.journal.append({type:'launch_feed_gap',at:this.now(),
    source:'PUMPDEV',reason:'WEBSOCKET_DISCONNECTED',
    coverageComplete:false});
   this.reconnect();
  });
 }
 reconnect(){
  if(!this.running||this.retry)return;
  this.counters.reconnects++;
  const delay=Math.min(60000,1000*(2**Math.min(this.attempt++,6)));
  this.retry=setTimeout(()=>{
   this.retry=null;const old=this.socket;this.socket=null;
   try{old?.close()}catch{}this.connect()
  },delay);
  this.retry.unref?.();
 }
 status(){
  return {state:this.state,enabled:this.enabled,
   counters:{...this.counters},lastEventAt:this.lastEventAt,
   upstreamConnected:this.upstreamConnected??null,launchMessageLimit:this.maxMessages||null,
   source:this.tradeEnabled?'PUMPDEV_LAUNCH_AND_BOUNDED_WATCHED_TRADES':
    'PUMPDEV_FREE_NEW_TOKEN_ONLY',
   tradeStreamEnabled:this.tradeEnabled,tradePaused:this.tradePaused,
   tradeSubscriptionCap:this.maxTradeSubscriptions,
   tradeAcknowledgedMints:[...this.active],
   desiredWatchCount:this.desired.size,
   tradeDayRemaining:this.budget?Math.max(0,
    (this.budget.tradeDailyCap||0)-(this.budget.tradeMessages||0)):null,
   note:'Launches are unverified provider reports; watched trade coverage begins only after provider ACK. Trade events consume quota.'};
 }
 stop(){
  this.running=false;clearTimeout(this.retry);clearTimeout(this.authTimer);
  try{this.socket?.close()}catch{}this.state='STOPPED';
 }
}
