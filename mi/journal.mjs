// MI.1 — append-only Helius observation store. No strategies, orders or API keys.
import {mkdir,appendFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const dayOf=at=>new Date(at).toISOString().slice(0,10);
export function safeDay(value){
 return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  !Number.isNaN(Date.parse(value+'T00:00:00Z'))&&
  dayOf(Date.parse(value+'T00:00:00Z'))===value;
}
export class MarketJournal{
 constructor({directory='.data/mi1/journal',maxQueue=25000,batchSize=250,
  flushMs=200,write=appendFile}={}){
  this.directory=directory;this.maxQueue=maxQueue;this.batchSize=batchSize;
  this.write=write;this.queue=[];this.writing=null;this.closed=false;
  this.enqueued=0;this.persisted=0;this.lost=0;this.failedWrites=0;
  this.lastError=null;this.lastPersistedAt=null;this.pendingLoss=0;
  this.timer=setInterval(()=>{void this.flush()},flushMs);
  this.timer.unref?.();
 }
 append(event){
  if(this.closed)return false;
  if(this.queue.length>=this.maxQueue){
   this.lost++;this.pendingLoss++;return false;
  }
  // On recovery, explicitly journal how many observations could NOT be stored.
  if(this.pendingLoss&&this.queue.length<this.maxQueue-1){
   this.queue.push({type:'storage_loss',at:Date.now(),source:'mi1',
    lostEvents:this.pendingLoss,reason:'BOUNDED_QUEUE_OVERFLOW',
    coverageComplete:false});
   this.enqueued++;this.pendingLoss=0;
  }
  this.queue.push(event);this.enqueued++;
  if(this.queue.length>=this.batchSize)void this.flush();
  return true;
 }
 async flush(){
  if(this.writing)return this.writing;
  this.writing=(async()=>{
   while(this.queue.length){
    // Flush one contiguous UTC-day segment at a time. If a later date
    // cannot be written, already confirmed earlier days are never requeued.
    const day=dayOf(Number.isFinite(this.queue[0].at)?
     this.queue[0].at:Date.now());
    let count=0;
    for(const event of this.queue){
     if(count>=this.batchSize||dayOf(Number.isFinite(event.at)?
      event.at:Date.now())!==day)break;
     count++;
    }
    const batch=this.queue.slice(0,count);
    try{
     await mkdir(this.directory,{recursive:true});
     await this.write(join(this.directory,day+'.ndjson'),
      batch.map(x=>JSON.stringify(x)).join('\n')+'\n');
     this.queue.splice(0,batch.length);
     this.persisted+=batch.length;
     this.lastError=null;this.lastPersistedAt=Date.now();
    }catch(error){
     this.failedWrites++;this.lastError=error?.code||'JOURNAL_WRITE_FAILURE';
     // Keep queued receipts for retry; mark incomplete until persisted.
     break;
    }
   }
  })().finally(()=>{this.writing=null});
  return this.writing;
 }
 status(){
  return {source:'LOCAL_APPEND_ONLY_NDJSON',directory:this.directory,
   enqueued:this.enqueued,persisted:this.persisted,pending:this.queue.length,
   lost:this.lost,pendingLoss:this.pendingLoss,failedWrites:this.failedWrites,
   lastError:this.lastError,lastPersistedAt:this.lastPersistedAt,
   complete:this.lost===0&&this.lastError===null&&this.queue.length===0};
 }
 async close(){
  this.closed=true;clearInterval(this.timer);
  if(this.writing)await this.writing;
  await this.flush();
  if(this.pendingLoss&&this.queue.length<this.maxQueue){
   this.queue.push({type:'storage_loss',at:Date.now(),source:'mi1',
    lostEvents:this.pendingLoss,reason:'BOUNDED_QUEUE_OVERFLOW',
    coverageComplete:false});
   this.enqueued++;this.pendingLoss=0;
   await this.flush();
  }
  return this.status();
 }
}
export async function journalDay(directory,day){
 if(!safeDay(day))throw Error('Invalid UTC day');
 return readFile(join(directory,day+'.ndjson'));
}
