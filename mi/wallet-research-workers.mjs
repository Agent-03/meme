import {Worker} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
export class ResearchWorkers{
 constructor({file,db,version,save,workers=Math.max(1,Math.min(4,availableParallelism()-1)),now=Date.now}){
  this.file=file;this.db=db;this.version=version;this.save=save;this.now=now;this.closed=false;this.seq=0;this.slots=[];this.inflight=new Set();this.retry=new Map();this.cluster=null;this.clusterAt=0;this.nextCluster=0;this.startedAt=this.now();
  this.metrics={hotSnapshots:0,completed:0,stale:0,errors:0,incrementalReads:0,receiptsRead:0,restarts:0,batches:0,lastBatchMs:null};
  db.exec("CREATE TABLE IF NOT EXISTS wallet_research_dirty(wallet TEXT PRIMARY KEY,queued INTEGER NOT NULL);"+
   "CREATE INDEX IF NOT EXISTS wallet_research_dirty_age ON wallet_research_dirty(queued,wallet);"+
   "CREATE TRIGGER IF NOT EXISTS wallet_research_dirty_insert AFTER INSERT ON wallet_receipts BEGIN INSERT OR IGNORE INTO wallet_research_dirty VALUES(NEW.wallet,NEW.received_at); END;");
  db.exec('CREATE TABLE IF NOT EXISTS wallet_research_cluster_snapshot(id INTEGER PRIMARY KEY CHECK(id=1),at INTEGER NOT NULL,record TEXT NOT NULL); CREATE TABLE IF NOT EXISTS wallet_research_maintenance(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  this.saveCluster=db.prepare('INSERT OR REPLACE INTO wallet_research_cluster_snapshot VALUES(1,?,?)');
  this.seedRead=db.prepare('SELECT rowid AS cursor,wallet,first_seen FROM wallet_profiles WHERE rowid>? ORDER BY rowid LIMIT 256');
  this.seedMeta=db.prepare('INSERT OR REPLACE INTO wallet_research_maintenance VALUES(?,?)');
  this.seedKey='dirty-seed:'+version;const checkpoint=db.prepare('SELECT value FROM wallet_research_maintenance WHERE key=?').get(this.seedKey)?.value;
  this.seedDone=checkpoint==='DONE';this.seedCursor=this.seedDone?0:Number(checkpoint||0);
  this.seedCheck=db.prepare('SELECT 1 AS current FROM wallet_profiles p JOIN wallet_research r ON r.wallet=p.wallet WHERE p.wallet=? AND r.version=? AND r.observations=p.buys+p.sells');
  this.seedAdd=db.prepare('INSERT OR IGNORE INTO wallet_research_dirty VALUES(?,?)');
  this.seedRemove=db.prepare('DELETE FROM wallet_research_dirty WHERE wallet=?');
  this.indexed=db.prepare('SELECT observations FROM wallet_research WHERE wallet=? AND version=?');
  this.pending=db.prepare('SELECT wallet FROM wallet_research_dirty ORDER BY queued,wallet LIMIT 512');
  this.recent=db.prepare('SELECT wallet FROM wallet_research_dirty ORDER BY queued DESC,wallet LIMIT 512');
  this.remove=db.prepare('DELETE FROM wallet_research_dirty WHERE wallet=?');
  this.count=db.prepare('SELECT COUNT(*) AS n FROM wallet_research_dirty');
  this.profile=db.prepare('SELECT buys+sells AS n FROM wallet_profiles WHERE wallet=?');
  this.workerCount=Math.max(1,Math.min(8,workers));
  for(let i=0;i<this.workerCount;i++)this.spawn(i);
 }
 spawn(i){
  if(this.closed)return;
  const w=new Worker(new URL('./wallet-research-worker.mjs',import.meta.url),{workerData:{file:this.file}});
  const slot={w,task:null,started:0};this.slots[i]=slot;
  w.on('message',m=>{if(this.closed||this.slots[i]!==slot||m.id!==slot.task?.id||slot.publishing)return;
   slot.publishing=true;void this.publish(slot,i,m).catch(()=>{this.metrics.errors++;for(const wallet of slot.task?.wallets||[]){this.inflight.delete(wallet);this.retry.set(wallet,this.now()+5000)}}).finally(()=>{slot.publishing=false;slot.task=null});
  });
  w.on('error',()=>{this.metrics.errors++});
  w.on('exit',()=>{if(this.closed||this.slots[i]!==slot)return;
   for(const wallet of slot.task?.wallets||[])this.inflight.delete(wallet);
   this.slots[i]=null;this.metrics.restarts++;const timer=setTimeout(()=>this.spawn(i),2000);timer.unref?.();
  });
 }
 timed(label,fn){return this.performanceTimer?this.performanceTimer(label,fn):fn()}
 async publish(slot,i,m){
   const task=slot.task;if(!task)return;
   if(task.type==='cluster'){
    if(m.cluster){this.cluster=m.cluster;this.clusterAt=this.now();try{this.timed('research cluster commit',()=>this.saveCluster.run(this.clusterAt,JSON.stringify(m.cluster)))}catch{this.metrics.errors++}}else this.metrics.errors++;
    return;
   }
   this.metrics.lastBatchMs=this.now()-slot.started;this.metrics.batches++;
   const completed=new Set();let sliceStart=performance.now();
   for(const x of m.results||[]){
    if(performance.now()-sliceStart>=15){await new Promise(resolve=>setImmediate(resolve));sliceStart=performance.now()}
    if(this.closed||this.slots[i]!==slot)return;
    completed.add(x.wallet);
    if(x.error||!x.result){this.metrics.errors++;this.retry.set(x.wallet,this.now()+5000);continue}
    try{this.timed('research profile commit',()=>{
     const current=this.profile.get(x.wallet)?.n;
     if(current<x.result.observations||current===undefined)throw Error('RECEIPT_COUNT_REGRESSION');
     const isCurrent=current===x.result.observations;
     const indexed=this.indexed.get(x.wallet,this.version)?.observations??-1;
     this.db.exec('BEGIN IMMEDIATE');
     try{
      if(isCurrent||x.result.observations>indexed)this.save(x.result,{current:isCurrent});
      if(isCurrent)this.remove.run(x.wallet);
      this.db.exec('COMMIT');
     }catch(e){this.db.exec('ROLLBACK');throw e}
     if(!isCurrent){this.metrics.stale++;this.metrics.hotSnapshots++;this.retry.set(x.wallet,this.now()+250);return}
     this.metrics.completed++;
     this.metrics.incrementalReads+=Number(!!x.result.compute?.incrementalRead);this.metrics.receiptsRead+=x.result.compute?.receiptsRead||0;
     this.retry.delete(x.wallet);
    })}catch{this.metrics.errors++;this.retry.set(x.wallet,this.now()+5000)}
   }
   for(const wallet of task.wallets){this.inflight.delete(wallet);if(!completed.has(wallet)){this.metrics.errors++;this.retry.set(wallet,this.now()+5000)}}
 }
 seedStep(){
  if(this.seedDone||this.closed)return;
  let cursor=this.seedCursor,opened=false,processed=0;const started=performance.now();
  try{const rows=this.seedRead.all(this.seedCursor);this.db.exec('BEGIN IMMEDIATE');opened=true;for(const row of rows){if(this.seedCheck.get(row.wallet,this.version))this.seedRemove.run(row.wallet);else this.seedAdd.run(row.wallet,row.first_seen);cursor=row.cursor;processed++;if(performance.now()-started>=15)break}const done=processed===rows.length&&rows.length<256;this.seedMeta.run(this.seedKey,done?'DONE':String(cursor));this.db.exec('COMMIT');this.seedCursor=cursor;this.seedDone=done}catch{if(opened)try{this.db.exec('ROLLBACK')}catch{}this.metrics.errors++}
 }
 tick(){
  if(this.closed)return;
  this.timed('research startup seed',()=>this.seedStep());
  const now=this.now();
  for(const [k,v] of this.retry)if(v<=now)this.retry.delete(k);
  const free=this.slots.filter(s=>s&&!s.task);
  if(!free.length)return;
  if(now>=this.nextCluster&&(this.metrics.completed>0||this.count.get().n===0)){
   const slot=free.pop();this.nextCluster=now+30000;this.dispatch(slot,{type:'cluster',version:this.version});
  }
  if(!free.length)return;
  const old=this.timed('research pending selection',()=>this.pending.all()),recent=this.timed('research recent selection',()=>this.recent.all());const ordered=[];for(let i=0;i<Math.max(old.length,recent.length);i++){if(old[i])ordered.push(old[i].wallet);if(recent[i])ordered.push(recent[i].wallet)}
  const candidates=[...new Set(ordered)].filter(w=>!this.inflight.has(w)&&!this.retry.has(w));
  for(const slot of free){
   const wallets=candidates.splice(0,slot===free[0]&&candidates.length>0&&this.profile.get(candidates[0])?.n>=1000?1:8);if(!wallets.length)break;
   for(const w of wallets)this.inflight.add(w);
   this.dispatch(slot,{type:'analyze',wallets});
  }
 }
 dispatch(slot,task){slot.task={...task,id:++this.seq};slot.started=this.now();slot.w.postMessage(slot.task)}
 status(){return {mode:'WORKER_THREADS',workers:this.workerCount,activeWorkers:this.slots.filter(s=>s?.task).length,pending:this.count.get().n,startupSeedComplete:this.seedDone,startupSeedCursor:this.seedCursor,inflight:this.inflight.size,clusterAt:this.clusterAt||null,elapsedMs:Math.max(0,this.now()-this.startedAt),completedPerSecond:this.now()>this.startedAt?this.metrics.completed*1000/(this.now()-this.startedAt):null,...this.metrics}}
 close(){if(this.closed)return this.closing;this.closed=true;this.inflight.clear();this.closing=Promise.allSettled(this.slots.filter(Boolean).map(s=>s.w.terminate()));return this.closing}
}
