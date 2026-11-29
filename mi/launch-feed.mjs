// MI.2B — free PumpDev NEW TOKEN discovery ONLY.
// No subscribeTokenTrade / wallet / paid streams. Provider announcements
// remain labeled unverified until separately corroborated by Helius RPC.
const MINT=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIG=/^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const clamp=(v,lo,hi,d)=>Number.isFinite(Number(v))?
 Math.max(lo,Math.min(hi,Math.floor(Number(v)))):d;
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
  // Native SOL launch capitalization only, never invent USD conversion.
  launchMarketCapSol:event.quoteMint==='So11111111111111111111111111111111111111112'&&
   event.quoteContextResolved!==false&&
   typeof event.marketCapSol==='number'&&
   Number.isFinite(event.marketCapSol)&&event.marketCapSol>=0?
    event.marketCapSol:null};
}
export class LaunchFeed{
 constructor({journal,onLaunch=()=>{},wsFactory=url=>new WebSocket(url),
  now=()=>Date.now(),enabled=true,maxMessages=60000}={}){
  if(!journal?.append)throw Error('journal is required');
  this.journal=journal;this.onLaunch=onLaunch;this.wsFactory=wsFactory;
  this.now=now;this.enabled=enabled;this.maxMessages=clamp(maxMessages,100,1000000,60000);
  this.running=false;this.socket=null;this.retry=null;this.attempt=0;
  this.state='STOPPED';this.lastEventAt=null;
  this.counters={messages:0,launches:0,duplicates:0,errors:0,reconnects:0};
  this.seen=new Set();
 }
 start(){if(this.running||!this.enabled)return;this.running=true;this.connect()}
 connect(){
  if(!this.running)return;
  this.state='CONNECTING';
  let ws;
  try{ws=this.wsFactory('wss://pumpdev.io/ws')}
  catch{this.counters.errors++;this.reconnect();return}
  this.socket=ws;
  ws.addEventListener('open',()=>{
   if(this.socket!==ws||!this.running)return;
   try{ws.send(JSON.stringify({method:'subscribeNewToken'}));
    this.state='SUBSCRIBED';this.attempt=0}
   catch{this.state='ERROR';try{ws.close()}catch{}this.reconnect()}
  });
  ws.addEventListener('message',ev=>{
   if(this.socket!==ws||!this.running)return;
   this.counters.messages++;
   if(this.counters.messages>this.maxMessages){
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
   const launch=parseLaunch(event,this.now());if(!launch)return;
   if(this.seen.has(launch.signature)){this.counters.duplicates++;return}
   this.seen.add(launch.signature);
   if(this.seen.size>4000)this.seen.delete(this.seen.values().next().value);
   this.lastEventAt=launch.at;this.counters.launches++;
   this.journal.append({type:'mi2b_launch_announcement',at:launch.at,
    source:launch.source,mint:launch.mint,signature:launch.signature,
    name:launch.name,symbol:launch.symbol,uri:launch.uri,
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
   this.state='DISCONNECTED';
   this.journal.append({type:'launch_feed_gap',at:this.now(),source:'PUMPDEV',
    reason:'WEBSOCKET_DISCONNECTED',coverageComplete:false});
   this.reconnect();
  });
 }
 reconnect(){
  if(!this.running||this.retry)return;
  this.counters.reconnects++;
  const delay=Math.min(60000,1000*(2**Math.min(this.attempt++,6)));
  this.retry=setTimeout(()=>{this.retry=null;
   const old=this.socket;this.socket=null;
   try{old?.close()}catch{}this.connect()
  },delay);
  this.retry.unref?.();
 }
 status(){return {state:this.state,enabled:this.enabled,
  counters:{...this.counters},lastEventAt:this.lastEventAt,
  source:'PUMPDEV_FREE_NEW_TOKEN_ONLY',
  note:'Source-reported launches, not independently verified on-chain until Helius confirmation.'}}
 stop(){this.running=false;clearTimeout(this.retry);
  try{this.socket?.close()}catch{}this.state='STOPPED'}
}
