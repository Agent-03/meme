// DISC.3R: native full-history pages + standard RPC batch fallback.
import {OwnedAccountRecovery} from './wallet-history-owned-recovery.mjs';
import {HistoryScheduler} from './wallet-history-scheduler.mjs';
import {SCHEDULER_SQL} from './wallet-history-scheduler-queries.mjs';
const sig=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x);
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const validTx=(tx,signature,slot)=>tx&&tx.slot===slot&&tx.transaction?.signatures?.[0]===signature&&tx.meta&&Object.hasOwn(tx.meta,'err')&&Array.isArray(tx.transaction?.message?.accountKeys);
const txCall=signature=>({method:'getTransaction',params:[signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:1}]});
export const RECOVERY_VERSION='MI4C-DISC3R-2';
export const FOCUS_WALLET='BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s';
// Inclusive, disjoint slot ranges. Never split a slot.
export function partitionSlots(lo,hi,parts){
 if(!integer(lo)||!integer(hi)||hi<lo||!Number.isSafeInteger(parts)||parts<1)throw Error('INVALID_PARTITION');
 const n=Math.min(parts,hi-lo+1),length=hi-lo+1;
 return Array.from({length:n},(_,i)=>({lo:lo+Math.floor(i*length/n),hi:lo+Math.floor((i+1)*length/n)-1}));
}
export class HistoryRecovery{
 constructor({history,focusWallet=FOCUS_WALLET,concurrency=8,batchSize=10,pageSize=100,maxPageSize=1000,adaptive=true,focusPartitions=8,backlogLimit=5000,fullPages=true}){
  this.h=history;this.db=history.db;this.now=history.now;this.focus=key(focusWallet)?focusWallet:null;
  this.concurrency=concurrency;this.adaptive=adaptive;this.focusPartitions=focusPartitions;this.effectiveConcurrency=adaptive?Math.min(4,concurrency):concurrency;this.batchSize=batchSize;this.pageSize=Math.min(pageSize,maxPageSize);this.maxPageSize=maxPageSize;this.rangeTuning=new Map();this.ingestPageHint=history.workerFile&&adaptive?Math.min(this.pageSize,25):this.maxPageSize;this.lastDecrease=0;this.goodPages=0;this.recentTransfers=[];this.lastMeasured=0;this.backlogLimit=backlogLimit;this.fullPages=fullPages;this.batchSupported=true;this.fullSupported=true;this.active=new Map();this.started=this.now();this.seq=0;this.turn=0;this.lastHead=0;this.finalizedSlot=null;this.closed=false;
  this.metrics={dispatches:0,fullPages:0,fullTransactions:0,batches:0,batchTransactions:0,cacheHits:0,orderedBlocks:0,errors:0,rateLimits:0,batchFallbacks:0,fullFallbacks:0,invalidPages:0,conflicts:0,lastIssue:null,lastErrorReason:null,partitionsCreated:0,splitParents:0,peakInflight:0,peakFocusInflight:0,networkMs:0,networkSamples:0,ingestMs:0,ingestSamples:0,lastNetworkMs:0,lastIngestMs:0,responseBytes:0,transportErrors:0,timeouts:0,parseErrors:0,oversizeResponses:0,successfulResponses:0,rateAdjustments:0};
  this.db.exec(
   "CREATE TABLE IF NOT EXISTS wallet_history_ranges(id INTEGER PRIMARY KEY,wallet TEXT NOT NULL,lo INTEGER NOT NULL,hi INTEGER NOT NULL,kind TEXT NOT NULL,cursor TEXT,done INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,pages INTEGER NOT NULL DEFAULT 0,transactions INTEGER NOT NULL DEFAULT 0,UNIQUE(wallet,lo,hi));"+
   "CREATE INDEX IF NOT EXISTS wallet_history_ranges_ready ON wallet_history_ranges(done,next_at,wallet);"+
   "CREATE TABLE IF NOT EXISTS wallet_history_range_receipts(range_id INTEGER NOT NULL,signature TEXT NOT NULL,slot INTEGER NOT NULL,transaction_index INTEGER NOT NULL,PRIMARY KEY(range_id,signature));"+
   "CREATE TABLE IF NOT EXISTS wallet_history_order(signature TEXT PRIMARY KEY,slot INTEGER NOT NULL,transaction_index INTEGER NOT NULL,source TEXT NOT NULL,UNIQUE(slot,transaction_index));"+
   "CREATE TABLE IF NOT EXISTS wallet_history_block_order(slot INTEGER PRIMARY KEY,record TEXT NOT NULL,at INTEGER NOT NULL);"+
   "CREATE TABLE IF NOT EXISTS wallet_history_block_jobs(slot INTEGER PRIMARY KEY,next_at INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'PENDING');"+
   "CREATE TABLE IF NOT EXISTS wallet_history_owned_accounts(wallet TEXT NOT NULL,account TEXT NOT NULL,mint TEXT NOT NULL,first_slot INTEGER NOT NULL,last_slot INTEGER NOT NULL,PRIMARY KEY(wallet,account,mint));"+
   "CREATE INDEX IF NOT EXISTS wallet_history_signature_slot ON wallet_history_signatures(slot,signature);"+
   "CREATE INDEX IF NOT EXISTS wallet_history_range_position ON wallet_history_range_receipts(range_id,slot DESC,transaction_index DESC);"+
   "CREATE INDEX IF NOT EXISTS wallet_history_jobs_slot ON wallet_history_jobs(priority DESC,slot,signature);"+
   "CREATE INDEX IF NOT EXISTS wallet_history_order_slot ON wallet_history_order(slot,transaction_index);"+
   "UPDATE wallet_history_jobs SET status='PENDING' WHERE status='INFLIGHT'; UPDATE wallet_history_block_jobs SET status='PENDING' WHERE status='INFLIGHT';"
  );
  this.ownedRecovery=new OwnedAccountRecovery(this);
  const q=s=>this.db.prepare(s);
  this.st={
   focus:q("UPDATE wallet_history_targets SET priority=1000,reason='FOCUS_RESEARCH_WALLET' WHERE wallet=? AND enabled=1 AND priority<1000"),
   promote:q("UPDATE wallet_history_jobs SET priority=1000 WHERE priority<1000 AND signature IN (SELECT signature FROM wallet_history_signatures WHERE wallet=?)"),
   targets:q("SELECT t.*, (SELECT MIN(slot) FROM wallet_history_signatures s WHERE s.wallet=t.wallet) AS min_slot,(SELECT MAX(slot) FROM wallet_history_signatures s WHERE s.wallet=t.wallet) AS max_slot FROM wallet_history_targets t WHERE enabled=1 ORDER BY priority DESC,added"),
   rangeBounds:q('SELECT MIN(lo) AS lo,MAX(hi) AS hi,SUM(CASE WHEN done=0 THEN 1 ELSE 0 END) AS active FROM wallet_history_ranges WHERE wallet=?'),
   rangeAdd:q('INSERT OR IGNORE INTO wallet_history_ranges(wallet,lo,hi,kind) VALUES(?,?,?,?)'),
   rangeReady:q("SELECT r.*,t.priority FROM wallet_history_ranges r JOIN wallet_history_targets t ON t.wallet=r.wallet LEFT JOIN wallet_history_range_splits p ON p.parent_id=r.id WHERE p.parent_id IS NULL AND r.done=0 AND r.next_at<=? AND t.enabled=1 ORDER BY t.priority DESC,CASE r.kind WHEN 'OBSERVED' THEN 0 WHEN 'RECENT' THEN 1 ELSE 2 END,r.id LIMIT 32"),
   splitCandidates:q("SELECT r.* FROM wallet_history_ranges r LEFT JOIN wallet_history_range_splits p ON p.parent_id=r.id LEFT JOIN wallet_history_range_children c ON c.child_id=r.id WHERE r.wallet=? AND r.done=0 AND r.kind IN ('OBSERVED','RECENT') AND p.parent_id IS NULL AND c.child_id IS NULL ORDER BY r.id"),
   splitPut:q('INSERT INTO wallet_history_range_splits VALUES(?,?,?,?)'),
   childPut:q('INSERT INTO wallet_history_range_children VALUES(?,?)'),
   childAdd:q('INSERT INTO wallet_history_ranges(wallet,lo,hi,kind) VALUES(?,?,?,?)'),
   signatureTime:q('UPDATE wallet_history_signatures SET block_time=? WHERE wallet=? AND signature=? AND slot=? AND block_time IS NULL AND ? IS NOT NULL'),
   rangeRead:q('SELECT * FROM wallet_history_ranges WHERE id=?'),
   rangeUpdate:q('UPDATE wallet_history_ranges SET cursor=?,done=?,next_at=?,attempts=0,pages=pages+1,transactions=transactions+? WHERE id=?'),
   rangeRetry:q('UPDATE wallet_history_ranges SET next_at=?,attempts=attempts+1 WHERE id=?'),
   rangeLast:q('SELECT slot,transaction_index FROM wallet_history_range_receipts WHERE range_id=? ORDER BY slot DESC,transaction_index DESC LIMIT 1'),
   rangeReceipt:q('INSERT OR IGNORE INTO wallet_history_range_receipts VALUES(?,?,?,?)'),
   orderGet:q('SELECT * FROM wallet_history_order WHERE signature=?'),
   orderPut:q('INSERT OR IGNORE INTO wallet_history_order VALUES(?,?,?,?)'),
   orderPosition:q('SELECT signature FROM wallet_history_order WHERE slot=? AND transaction_index=?'),
   bump:q('UPDATE wallet_history_revision SET revision=revision+1 WHERE wallet IN (SELECT wallet FROM wallet_history_signatures WHERE signature=?)'),
   owned:q('INSERT INTO wallet_history_owned_accounts VALUES(?,?,?,?,?) ON CONFLICT(wallet,account,mint) DO UPDATE SET first_slot=MIN(first_slot,excluded.first_slot),last_slot=MAX(last_slot,excluded.last_slot)'),
   jobs:q(SCHEDULER_SQL.jobs),
   jobsFallback:q(SCHEDULER_SQL.jobsFallback),
   eligibleJob:q(SCHEDULER_SQL.jobs.replace("WHERE j.status=", "WHERE j.signature=? AND j.status=")),
   eligibleFallback:q(SCHEDULER_SQL.jobsFallback.replace("WHERE j.status=", "WHERE j.signature=? AND j.status=")),
   state:q('SELECT status,attempts FROM wallet_history_jobs WHERE signature=?'),
   claim:q("UPDATE wallet_history_jobs SET status='INFLIGHT' WHERE signature=? AND status='PENDING'"),
   missing:q("SELECT COUNT(*) AS n FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? WHERE s.signature=? AND t.enabled=1 AND e.signature IS NULL"),
   pending:q("SELECT COUNT(*) AS n FROM wallet_history_jobs WHERE status IN ('PENDING','INFLIGHT')"),
   blockCandidates:q(SCHEDULER_SQL.blockCandidates),
   blockAdd:q('INSERT OR IGNORE INTO wallet_history_block_jobs(slot) VALUES(?)'),
   blockReady:q("SELECT * FROM wallet_history_block_jobs WHERE status='PENDING' AND next_at<=? ORDER BY slot LIMIT ?"),
   blockClaim:q("UPDATE wallet_history_block_jobs SET status='INFLIGHT' WHERE slot=? AND status='PENDING'"),
   blockFinish:q('UPDATE wallet_history_block_jobs SET status=?,attempts=?,next_at=? WHERE slot=?'),
   blockPut:q('INSERT OR REPLACE INTO wallet_history_block_order VALUES(?,?,?)'),
   blockGet:q('SELECT record FROM wallet_history_block_order WHERE slot=?'),
   blockSigs:q('SELECT DISTINCT signature FROM wallet_history_signatures WHERE slot=?'),
   totals:q("SELECT (SELECT COUNT(*) FROM wallet_history_effective_ranges) AS ranges,(SELECT COUNT(*) FROM wallet_history_effective_ranges WHERE done=1) AS completedRanges,(SELECT COUNT(*) FROM wallet_history_order) AS orderedSignatures,(SELECT COUNT(*) FROM wallet_history_owned_accounts) AS ownedAccountObservations,(SELECT COUNT(*) FROM wallet_history_block_order) AS blocks"),
   currentCounts:q("SELECT (SELECT COUNT(*) FROM wallet_history_evidence WHERE version=?) AS currentEvidenceRecords,(SELECT COUNT(DISTINCT signature) FROM wallet_history_signatures) AS distinctListedSignatures"),
   focusCounts:q("SELECT (SELECT COUNT(*) FROM wallet_history_signatures WHERE wallet=?) AS listed,(SELECT COUNT(*) FROM wallet_history_evidence WHERE wallet=? AND version=?) AS evidence,(SELECT COUNT(*) FROM wallet_history_signatures s JOIN wallet_history_order o ON o.signature=s.signature AND o.slot=s.slot WHERE s.wallet=?) AS ordered"),
   rangeList:q("SELECT r.id,r.wallet,r.lo,r.hi,r.kind,r.done,r.pages,r.transactions,r.attempts,r.next_at,p.resume_slot AS superseded_at_slot,c.parent_id FROM wallet_history_ranges r JOIN wallet_history_targets t ON t.wallet=r.wallet LEFT JOIN wallet_history_range_splits p ON p.parent_id=r.id LEFT JOIN wallet_history_range_children c ON c.child_id=r.id ORDER BY t.priority DESC,r.done,r.id LIMIT 100")
  };
  // Re-evaluate old evidence under the new derivation version, using local raw
  // transactions first. Do not discard historical data or restart cursors.
  // Versioned local migration is handled independently of RPC scheduling.
  this.repairKey='job-repair:'+history.version;
  this.repairMeta=this.db.prepare('INSERT OR REPLACE INTO wallet_history_meta VALUES(?,?)');
  const checkpoint=this.db.prepare('SELECT value FROM wallet_history_meta WHERE key=?').get(this.repairKey)?.value;
  this.repairDone=checkpoint==='DONE';this.repairCursor=this.repairDone?0:Number(checkpoint||0);
  this.repairRows=this.db.prepare('SELECT rowid AS cursor,wallet,signature,slot FROM wallet_history_signatures WHERE rowid>? ORDER BY rowid LIMIT 256');
  this.repairOne=this.db.prepare("INSERT OR IGNORE INTO wallet_history_jobs(signature,slot,priority,next_at,status) SELECT ?,?,t.priority,0,'PENDING' FROM wallet_history_targets t WHERE t.wallet=? AND t.enabled=1 AND NOT EXISTS(SELECT 1 FROM wallet_history_jobs j WHERE j.signature=?) AND NOT EXISTS(SELECT 1 FROM wallet_history_raw r WHERE r.signature=? AND r.slot=?) AND NOT EXISTS(SELECT 1 FROM wallet_history_evidence e WHERE e.wallet=? AND e.signature=? AND e.version=?)");
  this.promoteFocus();this.lastPlan=0;this.lastStatus=0;this.lastBlockScan=0;this.statusCache=null;
  this.scheduler=history.workerFile?new HistoryScheduler(history.workerFile,{now:this.now}):null;
 }
 repairJobs(){
  if(this.closed||this.repairDone)return;
  let cursor=this.repairCursor,processed=0,done=false;const start=performance.now();
  try{const rows=this.repairRows.all(this.repairCursor);this.h.atomic(()=>{for(const r of rows){this.repairOne.run(r.signature,r.slot,r.wallet,r.signature,r.signature,r.slot,r.wallet,r.signature,this.h.version);cursor=r.cursor;processed++;if(this.h.workerFile&&performance.now()-start>=15)break}done=processed===rows.length&&rows.length<256;this.repairMeta.run(this.repairKey,done?'DONE':String(cursor))});this.repairCursor=cursor;this.repairDone=done}catch{this.metrics.errors++}
 }
 promoteFocus(){
  if(!this.focus)return;
  if(!this.h.st.target.get(this.focus)&&this.h.store.st.profile.get(this.focus))this.h.track(this.focus,{manual:true});
  if(this.st.focus.run(this.focus).changes)this.st.promote.run(this.focus);
 }
 plan(){
  const now=this.now();if(now-this.lastPlan<2000)return;this.lastPlan=now;
  this.promoteFocus();
  if(!this.fullPages||!this.fullSupported)return;
  for(const t of this.st.targets.all()){
   const b=this.st.rangeBounds.get(t.wallet);
   if(b.lo===null){
    if(integer(t.min_slot)&&integer(t.max_slot))this.st.rangeAdd.run(t.wallet,t.min_slot,t.max_slot,'OBSERVED');
    else if(integer(this.finalizedSlot))this.st.rangeAdd.run(t.wallet,Math.max(0,this.finalizedSlot-20000),this.finalizedSlot,'OBSERVED');
   }else{
    if(this.db.prepare("SELECT 1 AS present FROM wallet_history_effective_ranges WHERE wallet=? AND kind='OBSERVED' AND done=0").get(t.wallet))continue;
    // Fixed slot windows prevent a high-frequency head from moving while
    // pagination is in progress. Prioritize the known captured interval.
    if(integer(this.finalizedSlot)&&this.finalizedSlot-b.hi>=1000&&!this.db.prepare("SELECT 1 AS present FROM wallet_history_effective_ranges WHERE wallet=? AND kind='RECENT' AND done=0").get(t.wallet))this.st.rangeAdd.run(t.wallet,b.hi+1,this.finalizedSlot,'RECENT');
    // Backfill earlier activity after the first observed interval.
    if(b.lo>0&&!this.db.prepare("SELECT 1 AS present FROM wallet_history_effective_ranges WHERE wallet=? AND kind='OLDER' AND done=0").get(t.wallet))this.st.rangeAdd.run(t.wallet,0,b.lo-1,'OLDER');
   }
  }
  this.splitFocusRanges();
 }
 splitFocusRanges(){
  if(!this.focus||this.focusPartitions<2||!this.h.st.target.get(this.focus)?.enabled)return;
  const active=new Set([...this.active.values()].map(x=>x.kind));
  for(const parent of this.st.splitCandidates.all(this.focus)){
   if(active.has('range:'+parent.id))continue;
   const last=this.st.rangeLast.get(parent.id);
   // Partial parent retains every receipt and its original cursor. Only the
   // prefix BEFORE the last observed slot is treated as enumerated; fetch the
   // entire boundary slot again so a page ending mid-slot cannot lose data.
   if(parent.pages>0&&(!parent.cursor||!last))continue;
   const resume=last?.slot??parent.lo;
   const parts=partitionSlots(resume,parent.hi,this.focusPartitions);
   if(parts.length<2)continue;
   this.h.atomic(()=>{
    this.st.splitPut.run(parent.id,resume,parts.length,this.now());
    for(const part of parts){
     const child=this.st.childAdd.run(parent.wallet,part.lo,part.hi,parent.kind);
     this.st.childPut.run(parent.id,Number(child.lastInsertRowid));
    }
    this.db.prepare('UPDATE wallet_history_revision SET revision=revision+1 WHERE wallet=?').run(parent.wallet);
   });
   this.metrics.splitParents++;this.metrics.partitionsCreated+=parts.length;
  }
 }
 recordTransfer(n,focus){const now=this.now();this.recentTransfers.push({at:now,n,focus});if(now-this.lastMeasured>=1000){this.lastMeasured=now;this.recentTransfers=this.recentTransfers.filter(x=>x.at>=now-60000)}}
 tuneFor(id){
  if(!this.rangeTuning.has(id))this.rangeTuning.set(id,{limit:Math.min(this.pageSize,this.ingestPageHint),good:0});
  return this.rangeTuning.get(id);
 }
 noteResponse(response,elapsed){
  this.metrics.networkMs+=elapsed;this.metrics.networkSamples++;this.metrics.lastNetworkMs=elapsed;
  this.metrics.responseBytes+=response.bytes||0;this.metrics.headerMs=(this.metrics.headerMs||0)+(response.headersMs||0);this.metrics.bodyMs=(this.metrics.bodyMs||0)+(response.bodyMs||0);this.metrics.parseMs=(this.metrics.parseMs||0)+(response.parseMs||0);
  if(response.status==='OK')this.metrics.successfulResponses++;
  if(response.status==='TRANSPORT_ERROR'){this.metrics.transportErrors++;if(response.reason==='TIMEOUT')this.metrics.timeouts++}
  if(response.status==='INVALID_JSON')this.metrics.parseErrors++;
  if(response.status==='RESPONSE_TOO_LARGE')this.metrics.oversizeResponses++;
  if(response.reason)this.metrics.lastErrorReason=response.reason;
 }
 tunePage(range,response,elapsed,ingestMs,ok,requested){
  if(!this.adaptive)return;
  const t=this.tuneFor(range.id),now=this.now();
  if(ok){
   if(ingestMs>200){t.limit=Math.max(10,Math.min(t.limit,Math.floor(requested*100/ingestMs)));t.good=0;this.metrics.ingestBackpressure=(this.metrics.ingestBackpressure||0)+1;if(this.h.workerFile){this.ingestPageHint=Math.min(this.ingestPageHint,t.limit);this.goodPages=0;if(ingestMs>=500&&now-this.lastDecrease>=5000){this.effectiveConcurrency=Math.max(1,Math.floor(this.effectiveConcurrency*.75));this.lastDecrease=now;this.metrics.rateAdjustments++}}}
   else if(response.results?.[0]?.result?.data?.length===requested&&elapsed<10000&&ingestMs<100){
    if(++t.good>=2){t.limit=Math.min(this.maxPageSize,Math.max(t.limit+25,t.limit*2));if(this.h.workerFile)this.ingestPageHint=Math.min(this.maxPageSize,Math.max(this.ingestPageHint,t.limit));t.good=0}
   }else t.good=0;
   if(++this.goodPages>=4){this.effectiveConcurrency=Math.min(this.concurrency,this.effectiveConcurrency+1);this.goodPages=0}
  }else{
   t.good=0;this.goodPages=0;
   if(['TRANSPORT_ERROR','RESPONSE_TOO_LARGE','INVALID_JSON','HTTP_ERROR'].includes(response.status)){
    t.limit=Math.max(10,Math.floor(t.limit/2));
   }
   if(['TRANSPORT_ERROR','RATE_LIMIT','HTTP_ERROR','RESPONSE_TOO_LARGE'].includes(response.status)&&now-this.lastDecrease>=5000){
    this.effectiveConcurrency=Math.max(1,Math.floor(this.effectiveConcurrency*.75));this.lastDecrease=now;this.metrics.rateAdjustments++;
   }
  }
 }
 order(signature,slot,index,source){
  if(!sig(signature)||!integer(slot)||!integer(index))throw Error('INVALID_ORDER');
  const a=this.st.orderGet.get(signature),b=this.st.orderPosition.get(slot,index);
  if(a&&(a.slot!==slot||a.transaction_index!==index)||b&&b.signature!==signature){this.metrics.conflicts++;throw Error('CANONICAL_ORDER_CONFLICT')}
  if(!a){this.st.orderPut.run(signature,slot,index,source);this.st.bump.run(signature)}
 }
 storeTx(tx,signature,slot,{wallet=null,index=null}={}){
  if(!validTx(tx,signature,slot))return false;
  if(wallet){
   const t=this.h.st.target.get(wallet);if(!t)return false;
   this.h.st.insertSig.run(wallet,signature,integer(slot)?slot:0,integer(tx.blockTime)?tx.blockTime:null,tx.meta.err===null?null:JSON.stringify(tx.meta.err),this.now());
   this.h.st.insertJob.run(signature,slot,t.priority,this.now());
   if(integer(tx.blockTime))this.st.signatureTime.run(tx.blockTime,wallet,signature,slot,tx.blockTime);
  }
  // Keep the original indexed full-page receipt if a later plain RPC copy
  // lacks its canonical transaction index.
  const prev=this.h.st.raw.get(signature);
  // Use exactly the retained raw payload when deriving evidence. Preserve a
  // finalized full-page index if a later plain transaction response lacks it.
  if(index===null&&prev?.slot===slot){const stored=JSON.parse(prev.record);if(integer(stored.transactionIndex)&&validTx(stored,signature,slot))tx=stored}
  this.h.st.putRaw.run(signature,slot,JSON.stringify(tx),this.now());
  if(index!==null)this.order(signature,slot,index,'HELIUS_FINALIZED_FULL_PAGE');
  else{
   const b=this.st.blockGet.get(slot);
   if(b){const block=JSON.parse(b.record),i=block.signatures.indexOf(signature);if(i>=0)this.order(signature,slot,i,'FINALIZED_BLOCK_SIGNATURES')}
  }
  let partial=this.ownedRecovery.prove(tx,signature,slot);
  for(const p of this.h.st.participants.all(signature)){
   if(p.slot!==slot||!this.h.addEvidence(tx,p.wallet,signature,slot)){partial=true;continue}
   for(const side of [tx.meta.preTokenBalances,tx.meta.postTokenBalances])for(const b of side||[]){
    const account=tx.transaction.message.accountKeys[b.accountIndex];const address=typeof account==='string'?account:account?.pubkey;
    if(b.owner===p.wallet&&key(address)&&key(b.mint))this.st.owned.run(p.wallet,address,b.mint,slot,slot);
   }
  }
  const current=this.st.state.get(signature),attempts=current?.attempts??0;
  if(current)this.h.st.finish.run(partial?(attempts>=5?'PARTIAL':'PENDING'):'RECOVERED',attempts,partial?this.now()+30000: this.now(),signature);
  // Native receipts remain separate; this only reconciles already accepted live rows.
  this.h.research.acceptTransaction(tx,{signature,slot});
  return true;
 }
 applyFullPage(range,result,requested=this.pageSize){
  const data=result?.data,cursor=result?.paginationToken??null;
  if(!result||!Object.hasOwn(result,'paginationToken')||!Array.isArray(data)||data.length>requested||cursor!==null&&(typeof cursor!=='string'||!/^\d+:\d+$/.test(cursor)||cursor===range.cursor)||!data.length&&cursor!==null)throw Error('INVALID_FULL_PAGE');
  const seen=new Set(),last=this.st.rangeLast.get(range.id);let previous=last?[last.slot,last.transaction_index]:null;
  for(const tx of data){
   const signature=tx?.transaction?.signatures?.[0],slot=tx?.slot,index=tx?.transactionIndex;
   if(!sig(signature)||!integer(slot)||!integer(index)||slot<range.lo||slot>range.hi||!validTx(tx,signature,slot)||seen.has(signature)||previous&&(slot<previous[0]||slot===previous[0]&&index<=previous[1]))throw Error('INVALID_FULL_TRANSACTION_ORDER');
   seen.add(signature);previous=[slot,index];
  }
  this.h.atomic(()=>{
   const current=this.st.rangeRead.get(range.id);if(!current||current.done||current.cursor!==range.cursor||this.db.prepare('SELECT 1 AS present FROM wallet_history_range_splits WHERE parent_id=?').get(range.id))throw Error('STALE_RANGE');
   for(const tx of data){
    const signature=tx.transaction.signatures[0];
    if(!this.storeTx(tx,signature,tx.slot,{wallet:range.wallet,index:tx.transactionIndex}))throw Error('INVALID_RANGE_TRANSACTION');
    if(!this.st.rangeReceipt.run(range.id,signature,tx.slot,tx.transactionIndex).changes)throw Error('REPEATED_RANGE_SIGNATURE');
   }
   this.st.rangeUpdate.run(cursor,cursor===null?1:0,this.now(),data.length,range.id);
   this.db.prepare('UPDATE wallet_history_revision SET revision=revision+1 WHERE wallet=?').run(range.wallet);
  });
  this.metrics.fullPages++;this.metrics.fullTransactions+=data.length;this.h.counters.transactions+=data.length;this.recordTransfer(data.length,range.wallet===this.focus?data.length:0);
 }
 retry(task,status,submitted=true){
  const state=this.st.state.get(task.signature);if(!state||state.status!=='INFLIGHT')return;
  const attempts=state.attempts+(submitted?1:0);
  this.h.st.finish.run(attempts>=5?'UNAVAILABLE':'PENDING',attempts,this.now()+Math.min(300000,1000*2**Math.min(attempts,8)),task.signature);
  if(attempts>=5)this.h.counters.unavailable++;
  this.metrics.lastIssue=status;
 }
 launch(kind,collector,calls,handler,cleanup=()=>{},wallet=null){
  const id=++this.seq;this.metrics.dispatches++;this.active.set(id,{kind,started:this.now(),wallet});this.metrics.peakInflight=Math.max(this.metrics.peakInflight,this.active.size);this.metrics.peakFocusInflight=Math.max(this.metrics.peakFocusInflight,[...this.active.values()].filter(x=>x.wallet&&x.wallet===this.focus).length);
  const promise=collector.historyRpc(calls).then(response=>{if(this.closed)return;const elapsed=Math.max(0,this.now()-this.active.get(id).started);this.noteResponse(response,elapsed);try{this.timed(kind.startsWith('range:')?'history full-page commit':'history '+kind+' result',()=>handler(response,elapsed))}catch(e){this.metrics.errors++;this.metrics.lastIssue=String(e.message).slice(0,120)}}).catch(()=>{this.metrics.errors++;this.metrics.lastIssue='RECOVERY_DISPATCH_FAILURE'}).finally(()=>{this.active.delete(id);if(!this.closed)try{cleanup()}catch{this.metrics.errors++}});
  this.active.get(id).promise=promise;return true;
 }
 timed(label,fn){return this.h.timed?this.h.timed(label,fn):fn()}
 dispatch(collector){try{return this.timed('history scheduler dispatch',()=>this.dispatchReady(collector))}catch(e){this.metrics.errors++;this.metrics.lastIssue=String(e.message).slice(0,120);return false}}
 dispatchReady(collector){
  if(this.closed||this.active.size>=this.effectiveConcurrency||!(collector.canHistoryRpc?collector.canHistoryRpc():collector.canNativeRpc()))return false;
  const now=this.now();this.timed('history range planning',()=>this.plan());
  const kinds=[...this.active.values()].map(x=>x.kind);
  const turn=++this.turn;
  if(this.fullPages&&this.fullSupported&&now-this.lastHead>=15000&&!kinds.includes('head')){
   this.lastHead=now;
   return this.launch('head',collector,[{method:'getSlot',params:[{commitment:'finalized'}]}],r=>{if(r.results?.[0]?.status==='OK'&&integer(r.results[0].result))this.finalizedSlot=r.results[0].result});
  }
  // Most opportunities go to full pages and backlog recovery. Only one
  // request per range can be in flight; independent ranges can overlap.
  if(this.fullPages&&this.fullSupported&&turn%4!==0){
   const range=this.st.rangeReady.all(now).find(r=>!kinds.includes('range:'+r.id));
   if(range){
    const requested=Math.min(this.tuneFor(range.id).limit,this.ingestPageHint);
    const options={transactionDetails:'full',sortOrder:'asc',limit:requested,encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'finalized',filters:{slot:{gte:range.lo,lte:range.hi},status:'any',tokenAccounts:'balanceChanged'},...(range.cursor?{paginationToken:range.cursor}:{})};
    return this.launch('range:'+range.id,collector,[{method:'getTransactionsForAddress',params:[range.wallet,options]}],(r,elapsed)=>{
     const x=r.results?.[0];if(r.status==='OK'&&x?.status==='OK'){
      try{const begin=performance.now();this.applyFullPage(range,x.result,requested);const ms=performance.now()-begin;this.metrics.ingestMs+=ms;this.metrics.ingestSamples++;this.metrics.lastIngestMs=ms;this.tunePage(range,r,elapsed,ms,true,requested);return}catch(e){this.metrics.invalidPages++;this.metrics.lastIssue=String(e.message).slice(0,120)}
     }else if(r.status==='DENIED'||x?.status==='RPC_ERROR'&&[-32600,-32601,-32602].includes(x.code)){
      this.fullSupported=false;this.metrics.fullFallbacks++;this.metrics.lastIssue='FULL_HISTORY_METHOD_UNAVAILABLE';
     }else{this.metrics.errors++;this.metrics.lastIssue=r.status==='OK'?'FULL_HISTORY_RPC_ERROR':r.status;}
     if(r.status==='RATE_LIMIT')this.metrics.rateLimits++;
     this.tunePage(range,r,elapsed,0,false,requested);
     this.st.rangeRetry.run(this.now()+Math.min(60000,1000*2**Math.min(range.attempts+1,6)),range.id);
    },()=>{},range.wallet);
   }
  }
  const batch=Math.min(this.batchSupported?this.batchSize:1,Math.max(1,Math.floor(collector.config.rpcPerMinute/60)));
  // Resolve only slots with actual same-slot ambiguity and available raw data.
  if(turn%8===0){
   if(this.scheduler){const rows=this.scheduler.poll('blockCandidates',[],{emptyMs:30000,successMs:5000});if(rows)for(const x of rows)this.st.blockAdd.run(x.slot)}
   else if(now-this.lastBlockScan>=5000){this.lastBlockScan=now;for(const x of this.st.blockCandidates.all())this.st.blockAdd.run(x.slot)}
   const blocks=this.st.blockReady.all(now,batch).filter(x=>this.st.blockClaim.run(x.slot).changes);
   if(blocks.length)return this.launch('blocks',collector,blocks.map(x=>({method:'getBlock',params:[x.slot,{commitment:'finalized',transactionDetails:'signatures',rewards:false,maxSupportedTransactionVersion:1}]})),r=>{
    if(r.status==='BATCH_UNSUPPORTED'){this.batchSupported=false;this.metrics.batchFallbacks++}
    for(const [i,b] of blocks.entries()){
     const x=r.results?.[i],data=x?.result,signatures=data?.signatures;
     if(x?.status==='OK'&&key(data?.blockhash)&&Array.isArray(signatures)&&signatures.length&&signatures.every(sig)&&new Set(signatures).size===signatures.length){
      try{this.h.atomic(()=>{this.st.blockPut.run(b.slot,JSON.stringify({blockhash:data.blockhash??null,signatures}),this.now());
       const positions=new Map(signatures.map((s,i)=>[s,i]));
       for(const s of this.st.blockSigs.all(b.slot)){const index=positions.get(s.signature);if(index!==undefined)this.order(s.signature,b.slot,index,'FINALIZED_BLOCK_SIGNATURES')}
       this.st.blockFinish.run('RECOVERED',b.attempts+1,this.now(),b.slot)});this.metrics.orderedBlocks++;continue}catch{this.metrics.errors++}
     }
     const attempts=b.attempts+(r.status==='DEFERRED'||r.status==='BATCH_UNSUPPORTED'||r.status==='RATE_LIMIT'?0:1);
     this.st.blockFinish.run(attempts>=5?'UNAVAILABLE':'PENDING',attempts,this.now()+30000,b.slot);
    }
   },()=>{for(const b of blocks)this.db.prepare("UPDATE wallet_history_block_jobs SET status='PENDING',next_at=? WHERE slot=? AND status='INFLIGHT'").run(this.now()+30000,b.slot)});
  }
  if((!this.fullPages||!this.fullSupported)&&turn%8===0&&this.st.pending.get().n<this.backlogLimit&&this.ownedRecovery.dispatch(collector,kinds))return true;
  const useFull=this.fullPages&&this.fullSupported;
  const jobs=this.scheduler?this.scheduler.poll(useFull?'jobs':'jobsFallback',useFull?[now,now,batch]:[now,batch]):useFull?this.st.jobs.all(now,now,batch):this.st.jobsFallback.all(now,batch);
  if(jobs===null)return false;
  const fetch=[];
  for(const selected of jobs){
   const task=this.scheduler?(useFull?this.st.eligibleJob.get(selected.signature,now,now,1):this.st.eligibleFallback.get(selected.signature,now,1)):selected;
   if(!task)continue;
   if(!this.st.claim.run(task.signature).changes)continue;
   const raw=this.h.st.raw.get(task.signature);
   if(raw&&raw.slot===task.slot){
    try{this.h.atomic(()=>{if(!this.storeTx(JSON.parse(raw.record),task.signature,task.slot))throw Error('INVALID_CACHED_TRANSACTION');const state=this.st.state.get(task.signature);if(state?.status==='PENDING'){const n=task.attempts+1;this.h.st.finish.run(n>=5?'PARTIAL':'PENDING',n,this.now()+30000*n,task.signature)}});this.metrics.cacheHits++;continue}catch{this.metrics.errors++}
   }
   fetch.push(task);
  }
  if(fetch.length)return this.launch('transactions',collector,fetch.map(x=>txCall(x.signature)),r=>{
   this.metrics.batches++;
   if(r.status==='BATCH_UNSUPPORTED'){this.batchSupported=false;this.metrics.batchFallbacks++}
   if(r.status==='RATE_LIMIT')this.metrics.rateLimits++;
   for(const [i,t] of fetch.entries()){
    if(this.st.state.get(t.signature)?.status!=='INFLIGHT')continue;
    const x=r.results?.[i],tx=x?.result;
    if(x?.status==='OK'&&validTx(tx,t.signature,t.slot)){
     try{this.h.atomic(()=>{this.storeTx(tx,t.signature,t.slot);const state=this.st.state.get(t.signature);if(state?.status==='PENDING'){const n=t.attempts+1;this.h.st.finish.run(n>=5?'PARTIAL':'PENDING',n,this.now()+30000*n,t.signature)}});
      this.metrics.batchTransactions++;this.h.counters.transactions++;this.recordTransfer(1,this.h.st.participants.all(t.signature).some(p=>p.wallet===this.focus)?1:0);continue}catch{this.metrics.errors++}
    }
    this.retry(t,r.status==='OK'?x?.status||'INVALID_TX':r.status,i<(r.submitted||0)&&!['BATCH_UNSUPPORTED','RATE_LIMIT','DEFERRED'].includes(r.status));
   }
  },()=>{for(const t of fetch)this.retry(t,'UNCOMMITTED_BATCH_RESULT',false)});
  if(jobs.length)return true; // local cache work, no additional RPC
  // Standard signature-only discovery is a fallback, never grow the queue
  // faster than it can be drained. Existing cursor is preserved.
  if(!kinds.includes('legacy')&&(!this.fullPages||!this.fullSupported||!this.st.rangeReady.all(now).length)&&this.st.pending.get().n<this.backlogLimit){
   if((!this.fullPages||!this.fullSupported)&&this.ownedRecovery.dispatch(collector,kinds))return true;
   const t=this.h.st.pageRefresh.get(now)||this.h.st.pageBack.get(now);
   if(t&&collector.canNativeRpc()){const id=++this.seq;this.active.set(id,{kind:'legacy',started:now});const p=this.h.tick(collector,{discoverOnly:true}).catch(()=>{this.metrics.errors++}).finally(()=>this.active.delete(id));this.active.get(id).promise=p;return true}
  }
  return false;
 }
 snapshot(){
  const now=this.now();
  if(!this.statusCache||now-this.lastStatus>=1000){
   this.lastStatus=now;this.statusCache={...this.st.totals.get(),...this.st.currentCounts.get(this.h.version),pending:this.st.pending.get().n,rangesDetail:this.st.rangeList.all(),ownedFallback:this.ownedRecovery.snapshot(),focus:this.focus?{wallet:this.focus,...this.st.focusCounts.get(this.focus,this.focus,this.h.version,this.focus)}:null};
  }
  const elapsed=Math.max(1,now-this.started);
  this.recentTransfers=this.recentTransfers.filter(x=>x.at>=now-60000);
  const seconds=Math.max(1,Math.min(60,elapsed/1000));
  const ready=this.recentTransfers.reduce((a,x)=>a+x.n,0),focusReady=this.recentTransfers.reduce((a,x)=>a+x.focus,0);
  return {version:RECOVERY_VERSION,...this.statusCache,scheduler:this.scheduler?.snapshot()??{mode:'SYNCHRONOUS_TEST_MODE'},startupJobRepairComplete:this.repairDone,startupJobRepairCursor:this.repairCursor,concurrency:this.concurrency,effectiveConcurrency:this.effectiveConcurrency,inflight:this.active.size,focusInflight:[...this.active.values()].filter(x=>x.wallet&&x.wallet===this.focus).length,rollingTransactionsPerSecond:ready/seconds,rollingFocusTransactionsPerSecond:focusReady/seconds,avgNetworkMs:this.metrics.networkSamples?this.metrics.networkMs/this.metrics.networkSamples:null,avgHeadersMs:this.metrics.networkSamples?(this.metrics.headerMs||0)/this.metrics.networkSamples:null,avgBodyMs:this.metrics.networkSamples?(this.metrics.bodyMs||0)/this.metrics.networkSamples:null,avgParseMs:this.metrics.networkSamples?(this.metrics.parseMs||0)/this.metrics.networkSamples:null,avgIngestMs:this.metrics.ingestSamples?this.metrics.ingestMs/this.metrics.ingestSamples:null,adaptivePageLimits:[...new Set([...this.rangeTuning.values()].map(t=>t.limit))].sort((a,b)=>a-b),maxPageSize:this.maxPageSize,ingestPageHint:this.ingestPageHint,batchSize:this.batchSize,fullPageSize:this.pageSize,fullSupported:this.fullPages&&this.fullSupported,batchSupported:this.batchSupported,finalizedSlot:this.finalizedSlot,backlogLimit:this.backlogLimit,discoveryPaused:this.statusCache.pending>=this.backlogLimit,elapsedMs:elapsed,transactionsPerSecond:1000*(this.metrics.fullTransactions+this.metrics.batchTransactions)/elapsed,...this.metrics};
 }
 async close(){this.closed=true;await Promise.allSettled([...this.active.values()].map(x=>x.promise).concat(this.scheduler?[this.scheduler.close()]:[]))}
}
