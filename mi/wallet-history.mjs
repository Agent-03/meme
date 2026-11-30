import {HistoryRecovery} from './wallet-history-recovery.mjs';
import {Worker} from 'node:worker_threads';
import {deriveLocalReplay,REPLAY_RAW_SQL,REPLAY_OBSERVED_SQL,REPLAY_KEYS_SQL} from './wallet-history-local-replay.mjs';
import {analyzeHistory} from './wallet-history-analysis.mjs';
import {deriveHistoryEvidence,HISTORY_VERSION} from './wallet-history-accounting.mjs';
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const sig=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x);
export class WalletHistory{
 constructor({store,research,now=Date.now,autoLimit=25,workerFile=null,recoveryOptions=null,replayWorkers=2,replayBatch=16,replayTimeoutMs=30000}){
  this.version=HISTORY_VERSION;this.store=store;this.research=research;this.db=store.db;this.now=now;this.autoLimit=autoLimit;this.lastRpc=0;this.closed=false;this.busy=false;this.turn=0;this.workerFile=workerFile;this.analysisBusy=null;this.analysisRetryAt=0;
  this.db.exec(
   'CREATE TABLE IF NOT EXISTS wallet_history_targets(wallet TEXT PRIMARY KEY,reason TEXT NOT NULL,priority INTEGER NOT NULL,added INTEGER NOT NULL,enabled INTEGER NOT NULL,head TEXT,back_cursor TEXT,back_done INTEGER NOT NULL DEFAULT 0,refresh_cursor TEXT,refresh_head TEXT,refresh_anchor TEXT,next_refresh INTEGER NOT NULL DEFAULT 0,next_back INTEGER NOT NULL DEFAULT 0,gaps INTEGER NOT NULL DEFAULT 0,pages INTEGER NOT NULL DEFAULT 0);'+
   'CREATE TABLE IF NOT EXISTS wallet_history_signatures(wallet TEXT NOT NULL,signature TEXT NOT NULL,slot INTEGER NOT NULL,block_time INTEGER,err TEXT,seen_at INTEGER NOT NULL,PRIMARY KEY(wallet,signature));'+
   'CREATE INDEX IF NOT EXISTS wallet_history_wallet_slot ON wallet_history_signatures(wallet,slot,signature);'+
   'CREATE INDEX IF NOT EXISTS wallet_history_signature ON wallet_history_signatures(signature);'+
   'CREATE TABLE IF NOT EXISTS wallet_history_jobs(signature TEXT PRIMARY KEY,slot INTEGER NOT NULL,priority INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL,status TEXT NOT NULL);'+
   'CREATE INDEX IF NOT EXISTS wallet_history_jobs_ready ON wallet_history_jobs(status,next_at,priority);'+
   'CREATE TABLE IF NOT EXISTS wallet_history_raw(signature TEXT PRIMARY KEY,slot INTEGER NOT NULL,record TEXT NOT NULL,fetched_at INTEGER NOT NULL);'+
   'CREATE TABLE IF NOT EXISTS wallet_history_evidence(wallet TEXT NOT NULL,signature TEXT NOT NULL,slot INTEGER NOT NULL,version TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(wallet,signature));'+
   'CREATE INDEX IF NOT EXISTS wallet_history_evidence_slot ON wallet_history_evidence(wallet,slot);'
  );
  if(!this.db.prepare('PRAGMA table_info(wallet_history_targets)').all().some(x=>x.name==='last_refresh_success'))this.db.exec('ALTER TABLE wallet_history_targets ADD COLUMN last_refresh_success INTEGER NOT NULL DEFAULT 0');
  this.db.exec(
   'CREATE TABLE IF NOT EXISTS wallet_history_revision(wallet TEXT PRIMARY KEY,revision INTEGER NOT NULL);'+
   'CREATE TABLE IF NOT EXISTS wallet_history_analysis(wallet TEXT PRIMARY KEY,revision INTEGER NOT NULL,record TEXT NOT NULL,computed_at INTEGER NOT NULL);'+
   'CREATE TABLE IF NOT EXISTS wallet_history_cohort(wallet TEXT PRIMARY KEY,ordinal INTEGER NOT NULL UNIQUE,record TEXT NOT NULL);'
  );
  for(const [table,op] of [['wallet_history_targets','INSERT'],['wallet_history_targets','UPDATE'],['wallet_history_signatures','INSERT'],['wallet_history_signatures','UPDATE'],['wallet_history_evidence','INSERT']]){
   this.db.exec('CREATE TRIGGER IF NOT EXISTS disc3_revision_'+table+'_'+op+' AFTER '+op+' ON '+table+' BEGIN INSERT INTO wallet_history_revision VALUES(NEW.wallet,1) ON CONFLICT(wallet) DO UPDATE SET revision=revision+1; END;');
  }
  this.db.exec('INSERT OR IGNORE INTO wallet_history_revision SELECT wallet,1 FROM wallet_history_targets');
  // Build the exact signature lookup before preparing the forced-index statement.
  this.db.exec("CREATE INDEX IF NOT EXISTS wallet_receipts_wallet_signature ON wallet_receipts(wallet,json_extract(record,'$.signature'))");
  const q=s=>this.db.prepare(s);
  this.st={
   dirtyAnalysis:q('SELECT v.wallet,v.revision FROM wallet_history_revision v JOIN wallet_history_targets t ON t.wallet=v.wallet LEFT JOIN wallet_history_analysis a ON a.wallet=v.wallet WHERE t.enabled=1 AND (a.wallet IS NULL OR a.revision<>v.revision) ORDER BY COALESCE(a.computed_at,0),t.priority DESC,t.added LIMIT 1'),
   revision:q('SELECT revision FROM wallet_history_revision WHERE wallet=?'),
   saveAnalysis:q('INSERT OR REPLACE INTO wallet_history_analysis VALUES(?,?,?,?)'),
   readAnalysis:q('SELECT revision,record,computed_at FROM wallet_history_analysis WHERE wallet=?'),
   cohort:q('SELECT record FROM wallet_history_cohort WHERE wallet=?'),
   ordinal:q('SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM wallet_history_cohort'),
   saveCohort:q('INSERT OR IGNORE INTO wallet_history_cohort VALUES(?,?,?)'),
   target:q('SELECT * FROM wallet_history_targets WHERE wallet=?'),
   track:q("INSERT INTO wallet_history_targets(wallet,reason,priority,added,enabled) VALUES(?,?,?,?,1) ON CONFLICT(wallet) DO UPDATE SET enabled=1,priority=MAX(priority,excluded.priority),reason=CASE WHEN priority>excluded.priority THEN reason ELSE excluded.reason END"),
   disable:q('UPDATE wallet_history_targets SET enabled=0 WHERE wallet=?'),
   autoCount:q("SELECT COUNT(*) AS n FROM wallet_history_targets WHERE enabled=1 AND priority<100"),
   auto:q("SELECT p.wallet FROM wallet_profiles p LEFT JOIN wallet_history_targets t ON t.wallet=p.wallet WHERE t.wallet IS NULL AND p.buys+p.sells>=30 AND (p.buys+p.sells>=200 OR p.gross_usd>=1000) ORDER BY p.buys+p.sells DESC,p.gross_usd DESC,p.wallet LIMIT ?"),
   watched:q('SELECT wallet FROM wallet_watch'),
   pageRefresh:q('SELECT * FROM wallet_history_targets WHERE enabled=1 AND head IS NOT NULL AND next_refresh<=? ORDER BY next_refresh,priority DESC,added LIMIT 1'),
   pageBack:q('SELECT * FROM wallet_history_targets WHERE enabled=1 AND back_done=0 AND next_back<=? ORDER BY next_back,priority DESC,added LIMIT 1'),
   insertSig:q('INSERT OR IGNORE INTO wallet_history_signatures VALUES(?,?,?,?,?,?)'),
   insertJob:q("INSERT INTO wallet_history_jobs(signature,slot,priority,next_at,status) VALUES(?,?,?,?,'PENDING') ON CONFLICT(signature) DO UPDATE SET priority=MAX(priority,excluded.priority),status=CASE WHEN status='RECOVERED' THEN 'PENDING' ELSE status END,next_at=CASE WHEN status='RECOVERED' THEN excluded.next_at ELSE next_at END"),
   raw:q('SELECT * FROM wallet_history_raw WHERE signature=?'),
   priorRaw:q('SELECT signature,slot,record FROM wallet_reconcile_raw WHERE signature=?'),
   putRaw:q('INSERT OR REPLACE INTO wallet_history_raw VALUES(?,?,?,?)'),
   evidence:q('INSERT OR REPLACE INTO wallet_history_evidence VALUES(?,?,?,?,?)'),
   participants:q('SELECT wallet,slot FROM wallet_history_signatures WHERE signature=?'),
   observed:q("SELECT record FROM wallet_receipts INDEXED BY wallet_receipts_wallet_signature WHERE wallet=? AND json_extract(record,'$.signature')=? LIMIT 1001"),
   job:q("SELECT j.* FROM wallet_history_jobs j WHERE j.status='PENDING' AND j.next_at<=? AND EXISTS(SELECT 1 FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet WHERE s.signature=j.signature AND t.enabled=1) ORDER BY j.priority DESC,j.next_at,j.signature LIMIT 1"),
   finish:q('UPDATE wallet_history_jobs SET status=?,attempts=?,next_at=? WHERE signature=?'),
   targetList:q('SELECT t.*,(SELECT COUNT(*) FROM wallet_history_signatures s WHERE s.wallet=t.wallet) AS signatures,(SELECT COUNT(*) FROM wallet_history_evidence e WHERE e.wallet=t.wallet) AS evidence FROM wallet_history_targets t ORDER BY enabled DESC,priority DESC,added LIMIT 100'),
   counts:q('SELECT status,COUNT(*) AS n FROM wallet_history_jobs GROUP BY status'),
   totals:q('SELECT (SELECT COUNT(*) FROM wallet_history_targets WHERE enabled=1) AS tracked,(SELECT COUNT(*) FROM wallet_history_signatures) AS addressSignatures,(SELECT COUNT(*) FROM wallet_history_raw) AS rawTransactions,(SELECT COUNT(*) FROM wallet_history_evidence) AS evidenceRecords'),
   currentEvidence:q('SELECT COUNT(*) AS n FROM wallet_history_evidence WHERE version=?')
  };
  this.counters={pages:0,signatureRows:0,transactions:0,errors:0,unavailable:0};this.lastAuto=0;this.maintenanceTurn=0;
  // Order evidence tables also exist in offline tests; native recovery is only
  // enabled when the server supplies recoveryOptions.
  this.db.exec('CREATE TABLE IF NOT EXISTS wallet_history_order(signature TEXT PRIMARY KEY,slot INTEGER NOT NULL,transaction_index INTEGER NOT NULL,source TEXT NOT NULL,UNIQUE(slot,transaction_index)); CREATE TABLE IF NOT EXISTS wallet_history_ranges(id INTEGER PRIMARY KEY,wallet TEXT NOT NULL,lo INTEGER NOT NULL,hi INTEGER NOT NULL,kind TEXT NOT NULL,cursor TEXT,done INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,pages INTEGER NOT NULL DEFAULT 0,transactions INTEGER NOT NULL DEFAULT 0,UNIQUE(wallet,lo,hi))');
  // A superseded range remains immutable for audit. Its completed prefix
  // ends strictly before the last observed slot; children re-fetch that slot.
  this.db.exec("CREATE TABLE IF NOT EXISTS wallet_history_range_splits(parent_id INTEGER PRIMARY KEY,resume_slot INTEGER NOT NULL,parts INTEGER NOT NULL,at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS wallet_history_range_children(parent_id INTEGER NOT NULL,child_id INTEGER PRIMARY KEY); CREATE VIEW IF NOT EXISTS wallet_history_effective_ranges AS SELECT r.id,r.wallet,r.lo,CASE WHEN s.parent_id IS NULL THEN r.hi ELSE s.resume_slot-1 END AS hi,CASE WHEN s.parent_id IS NULL THEN r.done ELSE 1 END AS done,r.kind FROM wallet_history_ranges r LEFT JOIN wallet_history_range_splits s ON s.parent_id=r.id WHERE s.parent_id IS NULL OR s.resume_slot>r.lo");
  this.db.exec('CREATE TABLE IF NOT EXISTS wallet_history_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const ver=this.db.prepare("SELECT value FROM wallet_history_meta WHERE key='evidence_version'").get()?.value;
  this.db.exec("CREATE TABLE IF NOT EXISTS wallet_history_reprocess(wallet TEXT NOT NULL,signature TEXT NOT NULL,slot INTEGER NOT NULL,version TEXT NOT NULL,priority INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'PENDING',PRIMARY KEY(wallet,signature,version)); CREATE INDEX IF NOT EXISTS wallet_history_reprocess_ready ON wallet_history_reprocess(version,status,priority DESC,slot,signature)");
  // DISC.4R.1: durable, version-scoped local replay; existing evidence and
  // downloaded transaction history remain untouched until a replacement is valid.
  this.db.exec("CREATE TABLE IF NOT EXISTS wallet_history_reprocess_failures(wallet TEXT NOT NULL,signature TEXT NOT NULL,version TEXT NOT NULL,slot INTEGER NOT NULL,reason TEXT NOT NULL,attempted_at INTEGER NOT NULL,PRIMARY KEY(wallet,signature,version))");
  this.reprocessSt={
   ready:q("SELECT * FROM wallet_history_reprocess WHERE version=? AND status='PENDING' ORDER BY priority DESC,slot,signature LIMIT 128"),
   job:q('SELECT slot,status FROM wallet_history_reprocess WHERE wallet=? AND signature=? AND version=?'),
   finish:q('UPDATE wallet_history_reprocess SET status=? WHERE wallet=? AND signature=? AND version=?'),
   counts:q('SELECT status,COUNT(*) AS n FROM wallet_history_reprocess WHERE version=? GROUP BY status'),
   current:q('SELECT 1 AS present FROM wallet_history_evidence WHERE wallet=? AND signature=? AND version=? AND slot=?'),
   failure:q('INSERT OR REPLACE INTO wallet_history_reprocess_failures VALUES(?,?,?,?,?,?)'),
   clearFailure:q('DELETE FROM wallet_history_reprocess_failures WHERE wallet=? AND signature=? AND version=?'),
   failureCounts:q('SELECT f.reason,COUNT(*) AS n FROM wallet_history_reprocess_failures f JOIN wallet_history_reprocess j ON j.wallet=f.wallet AND j.signature=f.signature AND j.version=f.version WHERE f.version=? AND j.status=\'UNRESOLVED_LOCAL_EVIDENCE\' GROUP BY f.reason')
  };
  this.reprocessStatus=null;this.reprocessLast=0;this.replaySeq=0;this.replayPool=new Map();
  const bounded=(v,min,max,d)=>Number.isInteger(v)?Math.max(min,Math.min(max,v)):d;
  this.replayWorkerCount=bounded(replayWorkers,1,4,2);this.replayBatch=bounded(replayBatch,1,16,16);this.replayTimeoutMs=bounded(replayTimeoutMs,5000,120000,30000);
  this.replayMetrics={batches:0,records:0,errors:0,staleInputs:0,lastBatchMs:null,failedRecords:0,timeouts:0,workerRestarts:0,lastProgressAt:null};
  this.replaySamples=[];this.replayStartedAt=null;this.replayRaw=q(REPLAY_RAW_SQL);this.replayStamp=q('SELECT rowid AS rawRowid,slot,fetched_at FROM wallet_history_raw WHERE signature=?');this.replayObserved=q(REPLAY_OBSERVED_SQL);this.replayObservedKeys=q(REPLAY_KEYS_SQL);
  // One idempotent repair sweep under a NEW checkpoint. The former migration
  // marker and all provider history cursors are preserved for audit.
  this.migrationSeedKey='local-seed:'+HISTORY_VERSION+':DISC4R1';
  this.migrationSeedMeta=q('INSERT OR REPLACE INTO wallet_history_meta VALUES(?,?)');
  const oldCheckpoint=q('SELECT value FROM wallet_history_meta WHERE key=?').get(this.migrationSeedKey)?.value;
  const requeue=" ON CONFLICT(wallet,signature,version) DO UPDATE SET slot=excluded.slot,priority=MAX(wallet_history_reprocess.priority,excluded.priority),status='PENDING' WHERE wallet_history_reprocess.slot<>excluded.slot OR (wallet_history_reprocess.status='PENDING' AND wallet_history_reprocess.priority<excluded.priority) OR wallet_history_reprocess.status IN ('REPROCESSED','ALREADY_CURRENT') OR (wallet_history_reprocess.status='UNRESOLVED_LOCAL_EVIDENCE' AND NOT EXISTS(SELECT 1 FROM wallet_history_reprocess_failures f WHERE f.wallet=excluded.wallet AND f.signature=excluded.signature AND f.version=excluded.version))";
  if(ver!==HISTORY_VERSION||oldCheckpoint===undefined){this.atomic(()=>{
   if(workerFile)this.migrationSeedMeta.run(this.migrationSeedKey,'0');
   else{q("INSERT INTO wallet_history_reprocess(wallet,signature,slot,version,priority) SELECT s.wallet,s.signature,s.slot,?,t.priority FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet JOIN wallet_history_raw r ON r.signature=s.signature AND r.slot=s.slot LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? AND e.slot=s.slot WHERE e.signature IS NULL"+requeue).run(HISTORY_VERSION,HISTORY_VERSION);this.migrationSeedMeta.run(this.migrationSeedKey,'DONE')}
   if(ver!==HISTORY_VERSION){this.db.exec('UPDATE wallet_history_revision SET revision=revision+1');this.migrationSeedMeta.run('evidence_version',HISTORY_VERSION)}
  })}
  const migrationCheckpoint=q('SELECT value FROM wallet_history_meta WHERE key=?').get(this.migrationSeedKey)?.value;
  this.migrationSeedDone=migrationCheckpoint==='DONE';this.migrationSeedCursor=this.migrationSeedDone?0:Math.max(0,Number(migrationCheckpoint)||0);
  this.migrationSeedRows=q('SELECT rowid AS cursor,wallet,signature,slot FROM wallet_history_signatures WHERE rowid>? ORDER BY rowid LIMIT 512');
  this.migrationSeedAdd=q("INSERT INTO wallet_history_reprocess(wallet,signature,slot,version,priority) SELECT ?,?,?,?,t.priority FROM wallet_history_targets t WHERE t.wallet=? AND EXISTS(SELECT 1 FROM wallet_history_raw r WHERE r.signature=? AND r.slot=?) AND NOT EXISTS(SELECT 1 FROM wallet_history_evidence e WHERE e.wallet=? AND e.signature=? AND e.version=? AND e.slot=?)"+requeue);
  if(recoveryOptions)this.fastRecovery=new HistoryRecovery({history:this,...recoveryOptions});
  if(workerFile){this.startAnalysisWorker();for(let i=0;i<this.replayWorkerCount;i++)this.startReplayWorker(i)}
 }
 atomic(fn){this.db.exec('BEGIN IMMEDIATE');try{const x=fn();this.db.exec('COMMIT');return x}catch(e){this.db.exec('ROLLBACK');throw e}}
 track(wallet,{enabled=true,manual=true,reason='HIGH_ACTIVITY_OR_VOLUME'}={}){
  if(!key(wallet))return null;
  if(enabled){this.st.track.run(wallet,manual?'MANUAL_OR_WATCHLIST':reason,manual?100:10,this.now());if(this.fastRecovery?.focus===wallet)this.fastRecovery.promoteFocus()}
  else this.st.disable.run(wallet);
  return {wallet,enabled,scope:'FINALIZED_WALLET_ADDRESS_HISTORY'};
 }
 startAnalysisWorker(){
  if(this.closed||!this.workerFile)return;
  const worker=new Worker(new URL('./wallet-history-worker.mjs',import.meta.url),{workerData:{file:this.workerFile}});this.analysisWorker=worker;
  worker.on('message',m=>{if(this.closed||this.analysisWorker!==worker||m.wallet!==this.analysisBusy)return;this.analysisBusy=null;
   if(m.error||!m.result){this.counters.errors++;this.analysisRetryAt=this.now()+5000;return}
   try{this.timed('history analysis commit',()=>this.saveAnalysis(m.result))}catch{this.counters.errors++;this.analysisRetryAt=this.now()+5000}
  });
  worker.on('error',()=>{this.counters.errors++});
  worker.on('exit',()=>{if(this.closed||this.analysisWorker!==worker)return;this.analysisWorker=null;this.analysisBusy=null;const timer=setTimeout(()=>this.startAnalysisWorker(),2000);timer.unref?.()});
 }
 saveAnalysis(result){
  this.atomic(()=>{
   const revision=this.st.revision.get(result.wallet)?.revision;
   if(revision===undefined)return;
   const previous=this.st.readAnalysis.get(result.wallet);
   if(previous&&previous.revision>result.revision)return;
   if(revision===result.revision&&result.candidate&&!this.st.cohort.get(result.wallet)){
    const ordinal=this.st.ordinal.get().n,selectedAt=this.now();
    const cohort={...result.candidate,ordinal,alpha:.05/(ordinal*(ordinal+1)),selectedAt,deadlineAt:selectedAt+7*86400000};
    this.st.saveCohort.run(result.wallet,ordinal,JSON.stringify(cohort));
    this.db.prepare('UPDATE wallet_history_revision SET revision=revision+1 WHERE wallet=?').run(result.wallet);
   }
   this.st.saveAnalysis.run(result.wallet,result.revision,JSON.stringify(result.summary),this.now());
  });
 }
 analyze(){
  if(this.closed||this.analysisBusy||this.now()<this.analysisRetryAt)return;
  const task=this.st.dirtyAnalysis.get();if(!task)return;
  if(this.workerFile){if(!this.analysisWorker)return;this.analysisBusy=task.wallet;this.analysisWorker.postMessage({wallet:task.wallet,now:this.now()});return}
  // Synchronous mode is reserved for in-memory offline tests.
  try{const result=analyzeHistory(this.db,task.wallet,this.now());if(result)this.saveAnalysis(result)}catch{this.counters.errors++;this.analysisRetryAt=this.now()+5000}
 }
 seedMigrationStep(){
  if(this.closed||this.migrationSeedDone)return;
  let cursor=this.migrationSeedCursor,done=false,processed=0;const started=performance.now();
  try{const rows=this.migrationSeedRows.all(cursor);this.atomic(()=>{for(const r of rows){this.migrationSeedAdd.run(r.wallet,r.signature,r.slot,HISTORY_VERSION,r.wallet,r.signature,r.slot,r.wallet,r.signature,HISTORY_VERSION,r.slot);cursor=r.cursor;processed++;if(this.workerFile&&performance.now()-started>=15)break}done=processed===rows.length&&rows.length<512;this.migrationSeedMeta.run(this.migrationSeedKey,done?'DONE':String(cursor))});this.migrationSeedCursor=cursor;this.migrationSeedDone=done;this.reprocessStatus=null}catch{this.counters.errors++}
 }
 startReplayWorker(index){
  if(this.closed||!this.workerFile)return;
  const worker=new Worker(new URL('./wallet-history-reprocess-worker.mjs',import.meta.url),{workerData:{file:this.workerFile}});
  const state={worker,batch:null,retryAt:0};this.replayPool.set(index,state);
  worker.on('message',m=>{
   const batch=state.batch;if(this.closed||this.replayPool.get(index)!==state||m.id!==batch?.id)return;
   clearTimeout(batch.timer);state.batch=null;
   if(m.error||m.version!==HISTORY_VERSION||!Array.isArray(m.results)||m.results.length!==batch.tasks.length){this.replayMetrics.errors++;state.retryAt=this.now()+5000;return}
   try{this.commitReplay(batch,m.results)}catch{this.replayMetrics.errors++;state.retryAt=this.now()+5000}
  });
  worker.on('error',()=>{this.replayMetrics.errors++});
  worker.on('exit',()=>{if(this.closed||this.replayPool.get(index)!==state)return;clearTimeout(state.batch?.timer);this.replayPool.delete(index);this.replayMetrics.workerRestarts++;const timer=setTimeout(()=>this.startReplayWorker(index),2000);timer.unref?.()});
 }
 commitReplay(batch,results){
  let processed=0,stale=0,failed=0;
  this.timed('history replay commit',()=>this.atomic(()=>{for(const [i,result] of results.entries()){
   const task=batch.tasks[i];if(result.task?.wallet!==task.wallet||result.task?.signature!==task.signature||result.task?.slot!==task.slot||task.version!==HISTORY_VERSION)throw Error('REPLAY_TASK_MISMATCH');
   const job=this.reprocessSt.job.get(task.wallet,task.signature,HISTORY_VERSION);
   if(!job||job.status!=='PENDING'||job.slot!==task.slot){stale++;continue}
   let status='UNRESOLVED_LOCAL_EVIDENCE',reason=result.reason;
   if(this.reprocessSt.current.get(task.wallet,task.signature,HISTORY_VERSION,task.slot))status='ALREADY_CURRENT';
   else{
    const raw=this.replayStamp.get(task.signature),stamp=result.stamp;
    if(!!raw!==!!stamp||raw&&(raw.rawRowid!==stamp.rawRowid||raw.fetched_at!==stamp.fetchedAt||raw.slot!==stamp.slot)){stale++;continue}
    if(raw?.slot===task.slot){
     const keys=this.replayObservedKeys.all(task.wallet,task.signature).map(x=>x.event_key);
     if(!Array.isArray(result.observedKeys)||keys.length!==result.observedKeys.length||keys.some((k,i)=>k!==result.observedKeys[i])){stale++;continue}
    }
    const e=result.evidence;
    if(e){if(e.wallet!==task.wallet||e.signature!==task.signature||e.slot!==task.slot||e.version!==HISTORY_VERSION)throw Error('REPLAY_EVIDENCE_MISMATCH');this.st.evidence.run(task.wallet,task.signature,task.slot,HISTORY_VERSION,JSON.stringify(e));status='REPROCESSED'}
   }
   if(status==='UNRESOLVED_LOCAL_EVIDENCE'){this.reprocessSt.failure.run(task.wallet,task.signature,HISTORY_VERSION,task.slot,reason||'DERIVATION_REJECTED',this.now());failed++}
   else this.reprocessSt.clearFailure.run(task.wallet,task.signature,HISTORY_VERSION);
   this.reprocessSt.finish.run(status,task.wallet,task.signature,HISTORY_VERSION);processed++;
  }}));
  this.replayMetrics.batches++;this.replayMetrics.records+=processed;this.replayMetrics.staleInputs+=stale;this.replayMetrics.failedRecords+=failed;this.replayMetrics.lastBatchMs=Math.max(0,this.now()-batch.started);
  if(processed){const at=this.now();this.replayMetrics.lastProgressAt=at;const bucket=Math.floor(at/1000)*1000,last=this.replaySamples.at(-1);if(last?.at===bucket)last.records+=processed;else this.replaySamples.push({at:bucket,records:processed});this.replaySamples=this.replaySamples.filter(x=>at-x.at<60000).slice(-60)}
  this.reprocessStatus=null;return processed;
 }
 dispatchReplay(){
  const now=this.now();
  const idle=[...this.replayPool.values()].filter(s=>!s.batch&&now>=s.retryAt);if(!idle.length)return 0;
  const key=t=>t.wallet+'|'+t.signature;
  const reserved=new Set([...this.replayPool.values()].flatMap(s=>s.batch?.tasks.map(key)||[]));
  const available=this.reprocessSt.ready.all(HISTORY_VERSION).filter(t=>!reserved.has(key(t)));let dispatched=0;
  for(const state of idle){
   const tasks=available.splice(0,this.replayBatch);if(!tasks.length)break;
   const id=++this.replaySeq,batch={id,tasks,started:now};state.batch=batch;this.replayStartedAt??=now;
   batch.timer=setTimeout(()=>{if(this.closed||state.batch!==batch)return;this.replayMetrics.timeouts++;state.retryAt=Infinity;void state.worker.terminate().catch(()=>{})},this.replayTimeoutMs);batch.timer.unref?.();
   try{state.worker.postMessage({id,tasks});dispatched+=tasks.length}catch{clearTimeout(batch.timer);state.batch=null;state.retryAt=now+5000;this.replayMetrics.errors++}
  }
  return dispatched;
 }
 reprocessLocal(){
  if(this.closed)return 0;
  if(this.workerFile)return this.dispatchReplay();
  const pending=this.reprocessSt.ready.all(HISTORY_VERSION).slice(0,50);if(!pending.length)return 0;
  const start=performance.now(),started=this.now(),tasks=[],results=[];this.replayStartedAt??=started;
  try{for(const task of pending){const raw=this.replayRaw.get(task.signature);const rows=raw?.slot===task.slot?this.replayObserved.all(task.wallet,task.signature):[];tasks.push(task);results.push(deriveLocalReplay(task,raw,rows));if(performance.now()-start>=25)break}
   return this.commitReplay({tasks,started},results)
  }catch{this.replayMetrics.errors++;return 0}
 }
 reprocessSnapshot(){
  const now=this.now();
  if(!this.reprocessStatus||now-this.reprocessLast>=1000){
   this.reprocessLast=now;
   const counts=Object.fromEntries(this.reprocessSt.counts.all(HISTORY_VERSION).map(x=>[x.status,x.n]));
   this.reprocessStatus={version:HISTORY_VERSION,pending:counts.PENDING||0,reprocessed:counts.REPROCESSED||0,alreadyCurrent:counts.ALREADY_CURRENT||0,unresolved:counts.UNRESOLVED_LOCAL_EVIDENCE||0,localOnly:true};
  }
  const s=this.reprocessStatus,active=[...this.replayPool.values()].filter(x=>x.batch),total=s.pending+s.reprocessed+s.alreadyCurrent+s.unresolved,finished=total-s.pending;
  const records60s=this.replaySamples.filter(x=>now-x.at<60000).reduce((n,x)=>n+x.records,0);
  const seconds=this.replayStartedAt===null?60:Math.max(1,Math.min(60,(now-this.replayStartedAt)/1000));
  const rate=records60s/seconds,stalled=s.pending>0&&this.replayStartedAt!==null&&now-(this.replayMetrics.lastProgressAt??this.replayStartedAt)>this.replayTimeoutMs;
  return {...s,mode:this.workerFile?'READ_ONLY_WORKER':'SYNCHRONOUS_TEST_MODE',state:!this.migrationSeedDone?'SEEDING':s.pending?(stalled?'STALLED':'RUNNING'):s.unresolved?'QUEUE_DRAINED_WITH_UNRESOLVED':'QUEUE_DRAINED',workerActive:active.length>0,workers:this.workerFile?this.replayWorkerCount:0,onlineWorkers:this.replayPool.size,activeWorkers:active.length,inFlight:active.reduce((n,x)=>n+x.batch.tasks.length,0),batchSize:this.replayBatch,seedingComplete:this.migrationSeedDone,seedCursor:this.migrationSeedCursor,seedCheckpointKey:this.migrationSeedKey,totalQueued:total,finished,percent:total?100*finished/total:null,rollingRecordsPerSecond:rate,estimatedRemainingSeconds:this.migrationSeedDone&&s.pending>0&&rate>0?s.pending/rate:null,stalled,...this.replayMetrics};
 }
 timed(label,fn){return this.performanceTimer?this.performanceTimer(label,fn):fn()}
 auto(){
  if(this.closed)return;
  if(this.workerFile){const now=this.now();if(this.lastMaintenanceAt!==undefined&&now-this.lastMaintenanceAt<500)return;this.lastMaintenanceAt=now;
   // Alternate repair and migration when both need work; never stack two long scans in a tick.
   const repair=this.fastRecovery&&!this.fastRecovery.repairDone,seed=!this.migrationSeedDone;
   if(repair&&(!seed||!(this.maintenanceTurn++%2)))this.timed('history job repair',()=>this.fastRecovery.repairJobs());
   else if(seed)this.timed('history migration seed',()=>this.seedMigrationStep());
  }else{this.fastRecovery?.repairJobs();this.seedMigrationStep()}
  this.timed('history replay dispatch',()=>this.reprocessLocal());
  this.timed('history analysis dispatch',()=>this.analyze());
  if(this.closed||this.now()-this.lastAuto<10000)return;
  this.lastAuto=this.now();
  try{
   for(const w of this.st.watched.all())if(!this.st.target.get(w.wallet))this.track(w.wallet);
   const remaining=Math.max(0,this.autoLimit-this.st.autoCount.get().n);
   if(remaining)for(const w of this.st.auto.all(remaining))this.track(w.wallet,{manual:false});
  }catch{this.counters.errors++}
 }
 addEvidence(tx,wallet,signature,slot){
  const observed=this.st.observed.all(wallet,signature).map(x=>JSON.parse(x.record));
  const inputs=observed.length<=1000?observed:[];
  let e;try{e=deriveHistoryEvidence(tx,{wallet,signature,slot,observed:inputs})}catch{this.counters.errors++;return false}
  if(!e)return false;
  e.observedReceiptKeys=inputs.map(x=>x.eventKey).sort();e.observedReceiptLimitExceeded=observed.length>1000;
  this.st.evidence.run(wallet,signature,slot,HISTORY_VERSION,JSON.stringify(e));return true;
 }
 // A page's receipts and cursor advance commit together. Refresh keeps its
 // old anchor until found, so a busy address cannot silently skip pages.
 applyPage(t,mode,rows){
  if(!Array.isArray(rows)||rows.length>1000||rows.some((r,i)=>!sig(r.signature)||!Number.isSafeInteger(r.slot)||r.slot<0||!Object.hasOwn(r,'err')||i&&r.slot>rows[i-1].slot)||new Set(rows.map(r=>r.signature)).size!==rows.length)throw Error('INVALID_HISTORY_PAGE');
  const before=mode==='refresh'?t.refresh_cursor:t.back_cursor;
  if(before&&rows.some(r=>r.signature===before))throw Error('REPEATED_CURSOR');
  const anchor=mode==='refresh'?(t.refresh_anchor||t.head):null;
  const ix=anchor?rows.findIndex(r=>r.signature===anchor):-1;
  const selected=ix>=0?rows.slice(0,ix):rows,now=this.now();
  this.atomic(()=>{
   for(const r of selected){
    this.st.insertSig.run(t.wallet,r.signature,r.slot,Number.isSafeInteger(r.blockTime)?r.blockTime:null,r.err===null?null:JSON.stringify(r.err),now);
    const cached=this.st.raw.get(r.signature)||this.st.priorRaw.get(r.signature);
    if(cached&&cached.slot===r.slot&&this.fastRecovery){this.st.insertJob.run(r.signature,r.slot,t.priority,now);if(this.fastRecovery.storeTx(JSON.parse(cached.record),r.signature,r.slot))continue}
    if(cached&&cached.slot===r.slot&&this.addEvidence(JSON.parse(cached.record),t.wallet,r.signature,r.slot)){
     if(!this.st.raw.get(r.signature))this.st.putRaw.run(r.signature,r.slot,cached.record,now);
     // The address page provides finalized signature/slot provenance; reuse
     // the matching transaction rather than fetching it again.
     continue;
    }
    this.st.insertJob.run(r.signature,r.slot,t.priority,now);
   }
   if(mode==='back'){
    const head=t.head||rows[0]?.signature||null;
    this.db.prepare('UPDATE wallet_history_targets SET head=?,back_cursor=?,back_done=?,next_back=?,pages=pages+1 WHERE wallet=?').run(head,rows.at(-1)?.signature||t.back_cursor,rows.length<1000&&head?1:0,now+(head?1000:60000),t.wallet);
   }else{
    const newHead=t.refresh_head||rows[0]?.signature||t.head;
    const finished=ix>=0||rows.length<1000;
    // Keep the last established head if a provider cannot find its anchor.
    // Explicitly record the gap and retry instead of advancing past it.
    this.db.prepare('UPDATE wallet_history_targets SET head=?,refresh_cursor=?,refresh_head=?,refresh_anchor=?,next_refresh=?,gaps=gaps+?,last_refresh_success=CASE WHEN ?=1 THEN ? ELSE last_refresh_success END,pages=pages+1 WHERE wallet=?').run(ix>=0?newHead:t.head,finished?null:rows.at(-1).signature,finished?null:newHead,finished?null:anchor,now+(finished?60000:1000),finished&&ix<0?1:0,ix>=0?1:0,now,t.wallet);
   }
  });
  this.counters.pages++;this.counters.signatureRows+=selected.length;
 }
 async tick(collector,{discoverOnly=false}={}){
  if(this.closed||this.busy||!collector.canNativeRpc())return false;
  this.auto();
  const now=this.now(),task=discoverOnly?null:this.st.job.get(now);
  const refresh=this.st.pageRefresh.get(now),back=this.st.pageBack.get(now);
  let mode=null,t=null;
  // Interleave page discovery and transaction recovery. Continue draining
  // available history even if a target is quiet or an RPC call fails.
  const turn=this.turn++%4;
  if(!task||turn===0||turn===2){if(refresh&&(turn===0||!back)){mode='refresh';t=refresh}else if(back){mode='back';t=back}else if(refresh){mode='refresh';t=refresh}}
  if(!t&&!task)return false;
  this.busy=true;this.lastRpc=now;
  try{
   if(t){
    const rows=await collector.nativeSignatures(t.wallet,mode==='refresh'?t.refresh_cursor:t.back_cursor);
    if(this.closed||collector.stopped)return true;
    if(rows===null){this.counters.errors++;this.db.prepare('UPDATE wallet_history_targets SET '+(mode==='refresh'?'next_refresh':'next_back')+'=? WHERE wallet=?').run(now+30000,t.wallet)}
    else this.applyPage(t,mode,rows);
    return true;
   }
   const tx=await collector.nativeTransaction(task.signature,'finalized');
   if(this.closed||collector.stopped)return true;
   if(tx&&tx.slot===task.slot&&tx.transaction?.signatures?.[0]===task.signature&&tx.meta&&Object.hasOwn(tx.meta,'err')){
    let partial=false;
    this.atomic(()=>{
     this.st.putRaw.run(task.signature,task.slot,JSON.stringify(tx),this.now());
     for(const p of this.st.participants.all(task.signature)){if(p.slot!==task.slot||!this.addEvidence(tx,p.wallet,task.signature,task.slot))partial=true}
     const attempts=task.attempts+1;
     this.st.finish.run(partial?(attempts>=5?'PARTIAL':'PENDING'):'RECOVERED',attempts,partial?this.now()+30000*attempts:this.now(),task.signature);
    });
    // Existing live receipts receive independent transaction reconciliation;
    // historical evidence never enters the live token/price pipeline.
    this.research.acceptTransaction(tx,{signature:task.signature,slot:task.slot});
    this.counters.transactions++;return true;
   }
   const n=task.attempts+1;this.st.finish.run(n>=5?'UNAVAILABLE':'PENDING',n,this.now()+30000*n,task.signature);if(n>=5)this.counters.unavailable++;
   return true;
  }catch{this.counters.errors++;
   if(!this.closed){if(t)this.db.prepare('UPDATE wallet_history_targets SET '+(mode==='refresh'?'next_refresh':'next_back')+'=? WHERE wallet=?').run(this.now()+30000,t.wallet);
    else if(task){const attempts=task.attempts+1;this.st.finish.run(attempts>=5?'UNAVAILABLE':'PENDING',attempts,this.now()+30000*attempts,task.signature)}}
   return true}finally{this.busy=false}
 }
 profile(wallet){
  if(!key(wallet))return null;const target=this.st.target.get(wallet);if(!target)return null;
  const saved=this.st.readAnalysis.get(wallet),revision=this.st.revision.get(wallet)?.revision;
  return saved?{...JSON.parse(saved.record),target,analysisCurrent:saved.revision===revision,computedAt:saved.computed_at,coverageComplete:false,netProfitVerified:false,...(saved.revision!==revision?{validation:null,staleValidationWithheld:true}:{})}
   :{target,status:'AWAITING_HISTORY_ANALYSIS',analysisCurrent:false,coverageComplete:false,netProfitVerified:false};
 }
 snapshot(){return {version:HISTORY_VERSION,scope:this.fastRecovery?'FINALIZED_WALLET_AND_INDEXED_TOKEN_ACCOUNTS':'FINALIZED_WALLET_ADDRESS_ONLY',coverageComplete:false,autoLimit:this.autoLimit,...this.st.totals.get(),currentEvidenceRecords:this.st.currentEvidence.get(HISTORY_VERSION).n,jobs:this.st.counts.all(),targets:this.st.targetList.all(),analysis:{worker:!!this.analysisWorker,active:this.analysisBusy!==null,indexed:this.db.prepare('SELECT COUNT(*) AS n FROM wallet_history_analysis').get().n,cohorts:this.db.prepare('SELECT COUNT(*) AS n FROM wallet_history_cohort').get().n},counters:this.counters,reprocessing:this.reprocessSnapshot(),recovery:this.fastRecovery?.snapshot()??null,netProfitVerified:false}}
 async close(){this.closed=true;await Promise.allSettled([this.fastRecovery?.close(),this.analysisWorker?.terminate(),...[...this.replayPool.values()].map(s=>{clearTimeout(s.batch?.timer);return s.worker.terminate()})])}
}
