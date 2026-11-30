// DISC.3R: native full-history pages + standard RPC batch fallback.
import {OwnedAccountRecovery} from './wallet-history-owned-recovery.mjs';
const sig=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x);
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const validTx=(tx,signature,slot)=>tx&&tx.slot===slot&&tx.transaction?.signatures?.[0]===signature&&tx.meta&&Object.hasOwn(tx.meta,'err')&&Array.isArray(tx.transaction?.message?.accountKeys);
const txCall=signature=>({method:'getTransaction',params:[signature,{encoding:'jsonParsed',commitment:'finalized',maxSupportedTransactionVersion:1}]});
export const RECOVERY_VERSION='MI4C-DISC3R-1';
export const FOCUS_WALLET='BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s';
export class HistoryRecovery{
 constructor({history,focusWallet=FOCUS_WALLET,concurrency=8,batchSize=10,pageSize=100,backlogLimit=5000,fullPages=true}){
  this.h=history;this.db=history.db;this.now=history.now;this.focus=key(focusWallet)?focusWallet:null;
  this.concurrency=concurrency;this.batchSize=batchSize;this.pageSize=pageSize;this.backlogLimit=backlogLimit;this.fullPages=fullPages;this.batchSupported=true;this.fullSupported=true;this.active=new Map();this.started=this.now();this.seq=0;this.turn=0;this.lastHead=0;this.finalizedSlot=null;this.closed=false;
  this.metrics={dispatches:0,fullPages:0,fullTransactions:0,batches:0,batchTransactions:0,cacheHits:0,orderedBlocks:0,errors:0,rateLimits:0,batchFallbacks:0,fullFallbacks:0,invalidPages:0,conflicts:0,lastIssue:null};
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
   rangeReady:q("SELECT r.*,t.priority FROM wallet_history_ranges r JOIN wallet_history_targets t ON t.wallet=r.wallet WHERE r.done=0 AND r.next_at<=? AND t.enabled=1 ORDER BY t.priority DESC,CASE r.kind WHEN 'OBSERVED' THEN 0 WHEN 'RECENT' THEN 1 ELSE 2 END,r.id LIMIT 32"),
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
   jobs:q("SELECT j.* FROM wallet_history_jobs j WHERE j.status='PENDING' AND j.next_at<=? AND EXISTS(SELECT 1 FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet WHERE s.signature=j.signature AND t.enabled=1) AND NOT EXISTS(SELECT 1 FROM wallet_history_signatures s JOIN wallet_history_ranges r ON r.wallet=s.wallet AND r.done=0 AND r.next_at<=? AND j.slot BETWEEN r.lo AND r.hi WHERE s.signature=j.signature) ORDER BY j.priority DESC,j.slot,j.signature LIMIT ?"),
   jobsFallback:q("SELECT j.* FROM wallet_history_jobs j WHERE j.status='PENDING' AND j.next_at<=? AND (EXISTS(SELECT 1 FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet WHERE s.signature=j.signature AND t.enabled=1) OR EXISTS(SELECT 1 FROM wallet_history_account_candidates c JOIN wallet_history_targets t ON t.wallet=c.wallet WHERE c.signature=j.signature AND t.enabled=1 AND c.status IN ('PENDING_OWNER_PROOF','UNRESOLVED_OWNER'))) ORDER BY j.priority DESC,j.slot,j.signature LIMIT ?"),
   state:q('SELECT status,attempts FROM wallet_history_jobs WHERE signature=?'),
   claim:q("UPDATE wallet_history_jobs SET status='INFLIGHT' WHERE signature=? AND status='PENDING'"),
   missing:q("SELECT COUNT(*) AS n FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? WHERE s.signature=? AND t.enabled=1 AND e.signature IS NULL"),
   pending:q("SELECT COUNT(*) AS n FROM wallet_history_jobs WHERE status IN ('PENDING','INFLIGHT')"),
   blockCandidates:q("SELECT s.slot FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet JOIN wallet_history_raw r ON r.signature=s.signature LEFT JOIN wallet_history_order o ON o.signature=s.signature LEFT JOIN wallet_history_block_jobs b ON b.slot=s.slot WHERE t.enabled=1 AND b.slot IS NULL AND o.signature IS NULL AND EXISTS(SELECT 1 FROM wallet_history_signatures z WHERE z.wallet=s.wallet AND z.slot=s.slot AND z.signature<>s.signature) GROUP BY s.slot ORDER BY MAX(t.priority) DESC,s.slot LIMIT 128"),
   blockAdd:q('INSERT OR IGNORE INTO wallet_history_block_jobs(slot) VALUES(?)'),
   blockReady:q("SELECT * FROM wallet_history_block_jobs WHERE status='PENDING' AND next_at<=? ORDER BY slot LIMIT ?"),
   blockClaim:q("UPDATE wallet_history_block_jobs SET status='INFLIGHT' WHERE slot=? AND status='PENDING'"),
   blockFinish:q('UPDATE wallet_history_block_jobs SET status=?,attempts=?,next_at=? WHERE slot=?'),
   blockPut:q('INSERT OR REPLACE INTO wallet_history_block_order VALUES(?,?,?)'),
   blockGet:q('SELECT record FROM wallet_history_block_order WHERE slot=?'),
   blockSigs:q('SELECT DISTINCT signature FROM wallet_history_signatures WHERE slot=?'),
   totals:q("SELECT (SELECT COUNT(*) FROM wallet_history_ranges) AS ranges,(SELECT COUNT(*) FROM wallet_history_ranges WHERE done=1) AS completedRanges,(SELECT COUNT(*) FROM wallet_history_order) AS orderedSignatures,(SELECT COUNT(*) FROM wallet_history_owned_accounts) AS ownedAccountObservations,(SELECT COUNT(*) FROM wallet_history_block_order) AS blocks"),
   currentCounts:q("SELECT (SELECT COUNT(*) FROM wallet_history_evidence WHERE version=?) AS currentEvidenceRecords,(SELECT COUNT(DISTINCT signature) FROM wallet_history_signatures) AS distinctListedSignatures"),
   focusCounts:q("SELECT (SELECT COUNT(*) FROM wallet_history_signatures WHERE wallet=?) AS listed,(SELECT COUNT(*) FROM wallet_history_evidence WHERE wallet=? AND version=?) AS evidence,(SELECT COUNT(*) FROM wallet_history_signatures s JOIN wallet_history_order o ON o.signature=s.signature AND o.slot=s.slot WHERE s.wallet=?) AS ordered"),
   rangeList:q("SELECT r.id,r.wallet,r.lo,r.hi,r.kind,r.done,r.pages,r.transactions,r.attempts,r.next_at FROM wallet_history_ranges r JOIN wallet_history_targets t ON t.wallet=r.wallet ORDER BY t.priority DESC,r.done,r.id LIMIT 50")
  };
  // Re-evaluate old evidence under the new derivation version, using local raw
  // transactions first. Do not discard historical data or restart cursors.
  this.db.prepare("UPDATE wallet_history_jobs SET status='PENDING',next_at=0 WHERE signature IN (SELECT signature FROM wallet_history_raw) AND EXISTS(SELECT 1 FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? WHERE s.signature=wallet_history_jobs.signature AND t.enabled=1 AND e.signature IS NULL)").run(history.version);
  this.db.prepare("INSERT OR IGNORE INTO wallet_history_jobs(signature,slot,priority,next_at,status) SELECT s.signature,s.slot,MAX(t.priority),0,'PENDING' FROM wallet_history_signatures s JOIN wallet_history_targets t ON t.wallet=s.wallet LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? WHERE t.enabled=1 AND e.signature IS NULL GROUP BY s.signature,s.slot").run(history.version);
  this.promoteFocus();this.lastPlan=0;this.lastStatus=0;this.lastBlockScan=0;this.statusCache=null;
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
    if(this.db.prepare("SELECT 1 AS present FROM wallet_history_ranges WHERE wallet=? AND kind='OBSERVED' AND done=0").get(t.wallet))continue;
    // Fixed slot windows prevent a high-frequency head from moving while
    // pagination is in progress. Prioritize the known captured interval.
    if(integer(this.finalizedSlot)&&this.finalizedSlot-b.hi>=1000&&!this.db.prepare("SELECT 1 AS present FROM wallet_history_ranges WHERE wallet=? AND kind='RECENT' AND done=0").get(t.wallet))this.st.rangeAdd.run(t.wallet,b.hi+1,this.finalizedSlot,'RECENT');
    // Backfill earlier activity after the first observed interval.
    if(b.lo>0&&!this.db.prepare("SELECT 1 AS present FROM wallet_history_ranges WHERE wallet=? AND kind='OLDER' AND done=0").get(t.wallet))this.st.rangeAdd.run(t.wallet,0,b.lo-1,'OLDER');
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
   this.db.prepare('UPDATE wallet_history_signatures SET block_time=? WHERE wallet=? AND signature=? AND slot=? AND block_time IS NULL').run(integer(tx.blockTime)?tx.blockTime:null,wallet,signature,slot);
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
 applyFullPage(range,result){
  const data=result?.data,cursor=result?.paginationToken??null;
  if(!result||!Object.hasOwn(result,'paginationToken')||!Array.isArray(data)||data.length>this.pageSize||cursor!==null&&(typeof cursor!=='string'||!/^\d+:\d+$/.test(cursor)||cursor===range.cursor)||!data.length&&cursor!==null)throw Error('INVALID_FULL_PAGE');
  const seen=new Set(),last=this.st.rangeLast.get(range.id);let previous=last?[last.slot,last.transaction_index]:null;
  for(const tx of data){
   const signature=tx?.transaction?.signatures?.[0],slot=tx?.slot,index=tx?.transactionIndex;
   if(!sig(signature)||!integer(slot)||!integer(index)||slot<range.lo||slot>range.hi||!validTx(tx,signature,slot)||seen.has(signature)||previous&&(slot<previous[0]||slot===previous[0]&&index<=previous[1]))throw Error('INVALID_FULL_TRANSACTION_ORDER');
   seen.add(signature);previous=[slot,index];
  }
  this.h.atomic(()=>{
   const current=this.st.rangeRead.get(range.id);if(!current||current.done||current.cursor!==range.cursor)throw Error('STALE_RANGE');
   for(const tx of data){
    const signature=tx.transaction.signatures[0];
    if(!this.storeTx(tx,signature,tx.slot,{wallet:range.wallet,index:tx.transactionIndex}))throw Error('INVALID_RANGE_TRANSACTION');
    if(!this.st.rangeReceipt.run(range.id,signature,tx.slot,tx.transactionIndex).changes)throw Error('REPEATED_RANGE_SIGNATURE');
   }
   this.st.rangeUpdate.run(cursor,cursor===null?1:0,this.now(),data.length,range.id);
   this.db.prepare('UPDATE wallet_history_revision SET revision=revision+1 WHERE wallet=?').run(range.wallet);
  });
  this.metrics.fullPages++;this.metrics.fullTransactions+=data.length;this.h.counters.transactions+=data.length;
 }
 retry(task,status,submitted=true){
  const state=this.st.state.get(task.signature);if(!state||state.status!=='INFLIGHT')return;
  const attempts=state.attempts+(submitted?1:0);
  this.h.st.finish.run(attempts>=5?'UNAVAILABLE':'PENDING',attempts,this.now()+Math.min(300000,1000*2**Math.min(attempts,8)),task.signature);
  if(attempts>=5)this.h.counters.unavailable++;
  this.metrics.lastIssue=status;
 }
 launch(kind,collector,calls,handler,cleanup=()=>{}){
  const id=++this.seq;this.metrics.dispatches++;this.active.set(id,{kind,started:this.now()});
  const promise=collector.historyRpc(calls).then(response=>{if(this.closed)return;try{handler(response)}catch(e){this.metrics.errors++;this.metrics.lastIssue=String(e.message).slice(0,120)}}).catch(()=>{this.metrics.errors++;this.metrics.lastIssue='RECOVERY_DISPATCH_FAILURE'}).finally(()=>{this.active.delete(id);if(!this.closed)try{cleanup()}catch{this.metrics.errors++}});
  this.active.get(id).promise=promise;return true;
 }
 dispatch(collector){try{return this.dispatchReady(collector)}catch(e){this.metrics.errors++;this.metrics.lastIssue=String(e.message).slice(0,120);return false}}
 dispatchReady(collector){
  if(this.closed||this.active.size>=this.concurrency||!collector.canNativeRpc())return false;
  const now=this.now();this.plan();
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
    const options={transactionDetails:'full',sortOrder:'asc',limit:this.pageSize,encoding:'jsonParsed',maxSupportedTransactionVersion:1,commitment:'finalized',filters:{slot:{gte:range.lo,lte:range.hi},status:'any',tokenAccounts:'balanceChanged'},...(range.cursor?{paginationToken:range.cursor}:{})};
    return this.launch('range:'+range.id,collector,[{method:'getTransactionsForAddress',params:[range.wallet,options]}],r=>{
     const x=r.results?.[0];if(r.status==='OK'&&x?.status==='OK'){
      try{this.applyFullPage(range,x.result);return}catch(e){this.metrics.invalidPages++;this.metrics.lastIssue=String(e.message).slice(0,120);if(range.attempts>=4){this.fullSupported=false;this.metrics.fullFallbacks++}}
     }else if(r.status==='DENIED'||x?.status==='RPC_ERROR'&&[-32600,-32601,-32602].includes(x.code)){
      this.fullSupported=false;this.metrics.fullFallbacks++;this.metrics.lastIssue='FULL_HISTORY_METHOD_UNAVAILABLE';
     }else{this.metrics.errors++;this.metrics.lastIssue=r.status==='OK'?'FULL_HISTORY_RPC_ERROR':r.status;if(range.attempts>=4&&!['RATE_LIMIT','DEFERRED','RESPONSE_TOO_LARGE'].includes(r.status)){this.fullSupported=false;this.metrics.fullFallbacks++}}
     if(r.status==='RATE_LIMIT')this.metrics.rateLimits++;
     if(range.attempts>=2&&this.metrics.lastIssue==='RESPONSE_TOO_LARGE'&&this.pageSize>10)this.pageSize=Math.max(10,Math.floor(this.pageSize/2));
     this.st.rangeRetry.run(this.now()+Math.min(300000,1000*2**Math.min(range.attempts+1,8)),range.id);
    });
   }
  }
  const batch=Math.min(this.batchSupported?this.batchSize:1,Math.max(1,Math.floor(collector.config.rpcPerMinute/60)));
  // Resolve only slots with actual same-slot ambiguity and available raw data.
  if(turn%8===0){
   if(now-this.lastBlockScan>=5000){this.lastBlockScan=now;for(const x of this.st.blockCandidates.all())this.st.blockAdd.run(x.slot)}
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
  const jobs=this.fullPages&&this.fullSupported?this.st.jobs.all(now,now,batch):this.st.jobsFallback.all(now,batch);
  const fetch=[];
  for(const task of jobs){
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
      this.metrics.batchTransactions++;this.h.counters.transactions++;continue}catch{this.metrics.errors++}
    }
    this.retry(t,r.status==='OK'?x?.status||'INVALID_TX':r.status,i<(r.submitted||0)&&!['BATCH_UNSUPPORTED','RATE_LIMIT','DEFERRED'].includes(r.status));
   }
  },()=>{for(const t of fetch)this.retry(t,'UNCOMMITTED_BATCH_RESULT',false)});
  if(jobs.length)return true; // local cache work, no additional RPC
  // Standard signature-only discovery is a fallback, never grow the queue
  // faster than it can be drained. Existing cursor is preserved.
  if(this.st.pending.get().n<this.backlogLimit&&!kinds.includes('legacy')&&(!this.fullPages||!this.fullSupported||!this.st.rangeReady.all(now).length)){
   if((!this.fullPages||!this.fullSupported)&&this.ownedRecovery.dispatch(collector,kinds))return true;
   const t=this.h.st.pageRefresh.get(now)||this.h.st.pageBack.get(now);
   if(t){const id=++this.seq;this.active.set(id,{kind:'legacy',started:now});const p=this.h.tick(collector,{discoverOnly:true}).catch(()=>{this.metrics.errors++}).finally(()=>this.active.delete(id));this.active.get(id).promise=p;return true}
  }
  return false;
 }
 snapshot(){
  const now=this.now();
  if(!this.statusCache||now-this.lastStatus>=1000){
   this.lastStatus=now;this.statusCache={...this.st.totals.get(),...this.st.currentCounts.get(this.h.version),pending:this.st.pending.get().n,rangesDetail:this.st.rangeList.all(),ownedFallback:this.ownedRecovery.snapshot(),focus:this.focus?{wallet:this.focus,...this.st.focusCounts.get(this.focus,this.focus,this.h.version,this.focus)}:null};
  }
  const elapsed=Math.max(1,now-this.started);
  return {version:RECOVERY_VERSION,...this.statusCache,concurrency:this.concurrency,inflight:this.active.size,batchSize:this.batchSize,fullPageSize:this.pageSize,fullSupported:this.fullPages&&this.fullSupported,batchSupported:this.batchSupported,finalizedSlot:this.finalizedSlot,backlogLimit:this.backlogLimit,discoveryPaused:this.statusCache.pending>=this.backlogLimit,elapsedMs:elapsed,transactionsPerSecond:1000*(this.metrics.fullTransactions+this.metrics.batchTransactions)/elapsed,...this.metrics};
 }
 async close(){this.closed=true;await Promise.allSettled([...this.active.values()].map(x=>x.promise))}
}
