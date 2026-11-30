// MI.1R — restart-resistant LOCAL daily observation budget.
// This is NOT an invoice or billing balance from Helius.
import {mkdirSync,existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {dirname} from 'node:path';
const utcDay=x=>new Date(x).toISOString().slice(0,10);
export class DailyUsageBudget{
 constructor({file='.data/mi2/daily-usage.json',now=()=>Date.now(),
  dailyMb=256,rpcDailyCap=400,tradeDailyCap=120}={}){
  this.file=file;this.now=now;this.dailyMb=Math.max(1,Math.min(20000,Number(dailyMb)||256));
  this.rpcDailyCap=rpcDailyCap;
  this.tradeDailyCap=Math.max(0,Math.min(10000,Number(tradeDailyCap)||0));
  this.day=utcDay(now());
  this.bytes=0;this.rpcAttempts=0;this.tradeMessages=0;
  this.lastWriteAt=0;this.dirty=false;
  this.problem=null;
  if(existsSync(file)){
   try{
    const data=JSON.parse(readFileSync(file,'utf8'));
    if(data?.version!==1||typeof data.day!=='string'||
     !Number.isFinite(data.bytes)||data.bytes<0||
     !Number.isSafeInteger(data.rpcAttempts)||data.rpcAttempts<0)
     throw Error('BAD_USAGE_LEDGER');
    if(data.day===this.day){
     this.bytes=data.bytes;this.rpcAttempts=data.rpcAttempts;
     this.tradeMessages=Number.isSafeInteger(data.tradeMessages)&&
      data.tradeMessages>=0?data.tradeMessages:0;
    }
   }catch{
    this.problem='DAILY_USAGE_LEDGER_UNREADABLE';
   }
  }
 }
 rollover(){
  const today=utcDay(this.now());
  if(today!==this.day){
   // Do not roll into a fresh budget before persisting the old accounting.
   this.persist();
   this.day=today;this.bytes=0;this.rpcAttempts=0;this.tradeMessages=0;
   this.persist();
  }
 }
 canConnect(){
  this.rollover();
  return this.problem===null&&this.bytes<this.dailyMb*1048576;
 }
 observeBytes(size){
  this.rollover();
  if(this.problem)return false;
  this.bytes+=size;this.dirty=true;
  // Synchronous atomic checkpoint ~every 256KiB or 2s.
  if(this.bytes%262144<size||this.now()-this.lastWriteAt>=2000)
   this.persist();
  return this.problem===null&&this.bytes<this.dailyMb*1048576;
 }
 canRpc(){
  this.rollover();return this.problem===null&&this.rpcAttempts<this.rpcDailyCap;
 }
 recordRpc(){
  this.rollover();if(!this.canRpc())return false;
  this.rpcAttempts++;this.dirty=true;
  this.persist();
  return this.problem===null;
 }
 canTrade(){
  this.rollover();
  return this.problem===null&&this.tradeDailyCap>0&&
   this.tradeMessages<this.tradeDailyCap;
 }
 recordTradeMessage(){
  this.rollover();
  if(!this.canTrade())return false;
  this.tradeMessages++;this.dirty=true;this.persist();
  return this.problem===null;
 }
 persist(){
  if(!this.dirty&&!this.problem)return true;
  try{
   mkdirSync(dirname(this.file),{recursive:true});
   const tmp=this.file+'.tmp';
   writeFileSync(tmp,JSON.stringify({version:1,day:this.day,
    bytes:this.bytes,rpcAttempts:this.rpcAttempts,tradeMessages:this.tradeMessages,
    savedAt:this.now()}),'utf8');
   renameSync(tmp,this.file);
   this.lastWriteAt=this.now();this.dirty=false;
   this.problem=null;return true;
  }catch{
   this.problem='DAILY_USAGE_LEDGER_WRITE_FAILURE';return false;
  }
 }
 status(){
  return {day:this.day,receivedBytes:this.bytes,
   receivedBytesCap:Math.floor(this.dailyMb*1048576),
   rpcAttempts:this.rpcAttempts,rpcDailyCap:this.rpcDailyCap,
   tradeMessages:this.tradeMessages,tradeDailyCap:this.tradeDailyCap,
   paused:!this.canConnect(),problem:this.problem,
   note:'Local input-byte and RPC-attempt budget. Not actual provider billing. Persists across app restarts for the same UTC day.'};
 }
 close(){this.persist()}
}