// Controlled provider for the 3K-4K early-cap paper experiment.
const MINT='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAApump';
class EarlyCapProvider{
 constructor(){
  this.readyState=0;this.listeners=new Map();this.created=false;this.streaming=false;
  setTimeout(()=>{this.readyState=1;this.emit('open',{})},15);
 }
 addEventListener(name,cb){
  const arr=this.listeners.get(name)||[];arr.push(cb);this.listeners.set(name,arr);
 }
 emit(name,event){for(const cb of this.listeners.get(name)||[])cb(event)}
 message(data){if(this.readyState===1)this.emit('message',{data:JSON.stringify(data)})}
 send(raw){
  const input=JSON.parse(raw);
  if(input.method==='auth')setTimeout(()=>this.message({type:'auth',status:'ok'}),15);
  if(input.method==='subscribeNewToken'&&!this.created){
   this.created=true;
   setTimeout(()=>this.message({txType:'create',mint:MINT,
    name:'Early Cap Test',symbol:'EARLY',marketCapSol:33,
    solAmount:.1,traderPublicKey:'Developer',
    signature:'early-cap-create'}),30);
  }
  if(input.method==='subscribeTokenTrade'&&input.keys?.includes(MINT)&&!this.streaming){
   this.streaming=true;
   setTimeout(()=>{
    this.message({type:'subscribed',method:'subscribeTokenTrade',keys:[MINT]});
    this.stream();
   },15);
  }
 }
 stream(){
  const caps=[33,34,35,36,37,39,44,59,70,80,82];
  const wallets=['A','B','C','D','A','B','C','D','A','B','C'];
  caps.forEach((cap,i)=>setTimeout(()=>this.message({
   mint:MINT,txType:'buy',traderPublicKey:wallets[i],solAmount:.44,
   tokenAmount:100000-i*100,marketCapSol:cap,
   signature:'early-cap-trade-'+i,
   quoteMint:'So11111111111111111111111111111111111111112',
   quoteContextResolved:true,isCanonicalPool:true,
   canonicalPool:'EARLY_CANONICAL_POOL',poolQuoteReservesUi:15,
   poolBaseReservesUi:1200000
  }),i*220));
 }
 close(){if(this.readyState===3)return;this.readyState=3;this.emit('close',{})}
}
globalThis.WebSocket=EarlyCapProvider;
