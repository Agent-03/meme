import {Worker} from 'node:worker_threads';
export class HistoryScheduler{
 constructor(file,{now=Date.now}={}){
  this.file=file;this.now=now;this.seq=0;this.closed=false;this.pending=new Map();this.ready=new Map();this.next=new Map();this.stats={};this.start();
 }
 start(){
  if(this.closed)return;
  const worker=new Worker(new URL('./wallet-history-scheduler-worker.mjs',import.meta.url),{workerData:{file:this.file}});this.worker=worker;
  worker.on('message',m=>{
   if(this.closed||this.worker!==worker||this.pending.get(m.name)!==m.id)return;
   this.pending.delete(m.name);const r=this.stats[m.name]??={count:0,errors:0,maxMs:0,lastMs:0};r.count++;r.lastMs=m.ms;r.maxMs=Math.max(r.maxMs,m.ms||0);
   if(m.error||!Array.isArray(m.rows)){r.errors++;this.next.set(m.name,this.now()+5000);return}
   this.ready.set(m.name,{rows:m.rows,at:this.now()});
  });
  worker.on('error',()=>{});
  worker.on('exit',()=>{if(this.closed||this.worker!==worker)return;this.worker=null;this.pending.clear();this.ready.clear();const timer=setTimeout(()=>this.start(),2000);timer.unref?.()});
 }
 // null means no fresh result. [] means a completed query with no work.
 // Each query has at most one in-flight request and one bounded result.
 poll(name,params,{emptyMs=3000,successMs=250,maxAgeMs=10000}={}){
  if(this.closed)return null;
  const now=this.now(),result=this.ready.get(name);
  if(result){this.ready.delete(name);if(now-result.at<=maxAgeMs){this.next.set(name,now+(result.rows.length?successMs:emptyMs));return result.rows}}
  if(!this.worker||this.pending.has(name)||now<(this.next.get(name)||0))return null;
  const id=++this.seq;this.pending.set(name,id);
  try{this.worker.postMessage({id,name,params})}catch{this.pending.delete(name);this.next.set(name,now+5000)}
  return null;
 }
 snapshot(){return {mode:'READ_ONLY_SCHEDULER_WORKER',pending:[...this.pending.keys()],ready:[...this.ready.keys()],queries:this.stats}}
 async close(){this.closed=true;this.pending.clear();this.ready.clear();await this.worker?.terminate()}
}
