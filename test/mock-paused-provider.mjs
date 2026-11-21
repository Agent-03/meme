// Deterministic, trade-silent provider for restart/dismissal integration tests.
class PausedSocket{
 constructor(){
  this.readyState=0;this.handlers=new Map();
  setTimeout(()=>{this.readyState=1;this.emit('open',{})},10);
 }
 addEventListener(name,fn){
  if(!this.handlers.has(name))this.handlers.set(name,[]);
  this.handlers.get(name).push(fn);
 }
 emit(name,v){for(const cb of this.handlers.get(name)||[])cb(v)}
 message(value){if(this.readyState===1)
  this.emit('message',{data:JSON.stringify(value)})}
 send(raw){
  let cmd;try{cmd=JSON.parse(raw)}catch{return}
  if(cmd.method==='auth')setTimeout(()=>this.message({type:'auth',status:'ok'}),10);
  else if(cmd.method==='subscribeTokenTrade')
   setTimeout(()=>this.message({type:'subscribed',
    method:'subscribeTokenTrade',keys:cmd.keys||[]}),12);
 }
 close(){
  if(this.readyState===3)return;
  this.readyState=3;this.emit('close',{});
 }
}
globalThis.WebSocket=PausedSocket;
