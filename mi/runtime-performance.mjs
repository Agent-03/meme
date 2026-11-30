// PERF.1/7: bounded telemetry, no account identifiers, secrets or journal reads.
import {monitorEventLoopDelay,performance} from 'node:perf_hooks';
import {stat,statfs,readdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
export class RuntimePerformance{
 constructor({now=Date.now,log=console.log}={}){
  this.now=now;this.log=log;this.started=performance.now();this.last=this.started;
  this.startup=[];this.routes=new Map();this.tasks=new Map();this.storage=null;this.storageBusy=false;
  this.hist=monitorEventLoopDelay({resolution:20});this.hist.enable();this.previousELU=performance.eventLoopUtilization();
  this.lastSample=0;this.loop=null;this.ready=false;
 }
 mark(stage){const t=performance.now();const row={stage,ms:Math.round(t-this.last),elapsedMs:Math.round(t-this.started)};this.last=t;this.startup.push(row);this.log('[PERF] '+stage+' '+row.ms+' ms (total '+row.elapsedMs+' ms)');return row}
 record(map,key,ms){let r=map.get(key);if(!r){if(map.size>=64)return;r={count:0,total:0,max:0,last:0,over200ms:0};map.set(key,r)}r.count++;r.total+=ms;r.max=Math.max(r.max,ms);r.last=ms;if(ms>=200)r.over200ms++}
 time(name,fn){const t=performance.now();try{return fn()}finally{this.record(this.tasks,name,performance.now()-t)}}
 request(name,res){const start=performance.now();res.once('finish',()=>this.record(this.routes,name,performance.now()-start))}
 async sampleStorage({walletFile,nativeFile,journalFolder}){
  if(this.storageBusy)return;this.storageBusy=true;
  try{
   const file=async p=>{if(!p||p===':memory:')return null;const sizes=await Promise.all(['','-wal','-shm'].map(async suffix=>{try{return (await stat(p+suffix)).size}catch(e){if(e.code==='ENOENT')return 0;throw e}}));return {databaseBytes:sizes[0],walBytes:sizes[1],shmBytes:sizes[2]}};
   let entries=[];try{entries=await readdir(journalFolder)}catch(e){if(e.code!=='ENOENT')throw e}
   let journalBytes=0,compressedBytes=0,files=0;
   for(const name of entries){if(!/^\d{4}-\d{2}-\d{2}\.ndjson(?:\.gz)?$/.test(name))continue;const x=await stat(join(journalFolder,name)).catch(()=>null);if(!x?.isFile())continue;files++;if(name.endsWith('.gz'))compressedBytes+=x.size;else journalBytes+=x.size}
   let disk=null;try{const p=walletFile&&walletFile!==':memory:'?dirname(walletFile):journalFolder;const x=await statfs(p,{bigint:true});disk={availableBytes:Number(x.bavail*x.bsize),totalBytes:Number(x.blocks*x.bsize)}}catch{}
   this.storage={at:this.now(),wallet:await file(walletFile),native:await file(nativeFile),journalBytes,compressedBytes,journalFiles:files,disk};
  }catch(e){this.storage={...this.storage,error:e.code||'STORAGE_SAMPLE_FAILED',errorAt:this.now()}}finally{this.storageBusy=false}
 }
 sample(){const now=this.now();if(!this.loop||now-this.lastSample>=5000){this.lastSample=now;const current=performance.eventLoopUtilization();const delta=performance.eventLoopUtilization(current,this.previousELU);this.previousELU=current;const ms=n=>Number.isFinite(n)?Math.round(n/1e6*100)/100:null;this.loop={at:now,p50Ms:ms(this.hist.percentile(50)),p95Ms:ms(this.hist.percentile(95)),p99Ms:ms(this.hist.percentile(99)),maxMs:ms(this.hist.max),utilization:delta.utilization};this.hist.reset()}}
 snapshot(){this.sample();const summarize=map=>Object.fromEntries([...map].map(([k,r])=>[k,{count:r.count,totalMs:Math.round(r.total*100)/100,meanMs:Math.round(r.total/r.count*100)/100,maxMs:Math.round(r.max*100)/100,lastMs:Math.round(r.last*100)/100,over200ms:r.over200ms}]));const mem=process.memoryUsage();return {version:'PERF-2',ready:this.ready,uptimeSeconds:process.uptime(),startup:this.startup,loop:this.loop,memory:{rssBytes:mem.rss,heapUsedBytes:mem.heapUsed,heapTotalBytes:mem.heapTotal,externalBytes:mem.external},storage:this.storage,tasks:summarize(this.tasks),routes:summarize(this.routes),tradingEnabled:false}}
 close(){this.hist.disable()}
}
// TTL caches expose their age and never represent stale values as new observations.
export class SnapshotCache{
 constructor({ttlMs=5000,now=Date.now}={}){this.ttlMs=ttlMs;this.now=now;this.value=null;this.at=null;this.refreshing=false;this.error=null}
 get(build){const now=this.now();if(this.value===null||now-this.at>=this.ttlMs){try{const value=build();this.value=value;this.at=this.now();this.error=null}catch(e){this.error='SNAPSHOT_REFRESH_FAILED';if(this.value===null)throw e}}return {...this.value,snapshotAt:this.at,snapshotAgeMs:Math.max(0,this.now()-this.at),snapshotError:this.error}}
 invalidate(){this.at=-Infinity}
}
