import {ResearchWorkers} from './wallet-research-workers.mjs';
import {accountObservedTrades} from './wallet-accounting.mjs';
import {fingerprint} from './wallet-fingerprint.mjs';
import {researchSummary,clusterProfiles} from './wallet-discovery.mjs';
import {reconcileTransaction,compareObservedFlows,RECON_VERSION} from './wallet-reconcile.mjs';
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const sig=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x);
const VERSION='MI4C-DISC-3',MAX=50000;
export class WalletResearch{
 constructor({store,now=()=>Date.now(),workerFile=null,workers}){
  this.store=store;this.db=store.db;this.now=now;this.closed=false;this.busy=false;
  this.db.exec(
   'CREATE TABLE IF NOT EXISTS wallet_forward_cohort(wallet TEXT PRIMARY KEY,selected_at INTEGER NOT NULL,cutoff_slot INTEGER NOT NULL,observations INTEGER NOT NULL);'+
   'CREATE TABLE IF NOT EXISTS wallet_reconcile_raw(signature TEXT PRIMARY KEY,slot INTEGER NOT NULL,record TEXT NOT NULL,at INTEGER NOT NULL);'+
   "CREATE INDEX IF NOT EXISTS wallet_receipts_signature ON wallet_receipts(json_extract(record,'$.signature'));"+
   "CREATE TABLE IF NOT EXISTS wallet_watch(wallet TEXT PRIMARY KEY, added INTEGER NOT NULL);"+
   "CREATE TABLE IF NOT EXISTS wallet_research(wallet TEXT PRIMARY KEY, observations INTEGER NOT NULL, version TEXT NOT NULL, last_seen INTEGER NOT NULL, whale REAL, systematic INTEGER NOT NULL, fast INTEGER NOT NULL, qualified INTEGER NOT NULL, pnl REAL, record TEXT NOT NULL);"+
   "CREATE INDEX IF NOT EXISTS wallet_research_whale ON wallet_research(whale DESC);"+
   "CREATE INDEX IF NOT EXISTS wallet_research_pnl ON wallet_research(qualified,pnl DESC);"+
   "CREATE TABLE IF NOT EXISTS wallet_reconcile_jobs(signature TEXT PRIMARY KEY, slot INTEGER NOT NULL, requested INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, status TEXT NOT NULL, priority INTEGER NOT NULL);"+
   "CREATE INDEX IF NOT EXISTS wallet_reconcile_ready ON wallet_reconcile_jobs(status,next_at,priority);"+
   "CREATE TABLE IF NOT EXISTS wallet_reconciliations(signature TEXT NOT NULL,wallet TEXT NOT NULL,record TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(signature,wallet));"+
   "CREATE INDEX IF NOT EXISTS wallet_reconciliations_wallet ON wallet_reconciliations(wallet,at DESC);"
  );
  const q=s=>this.db.prepare(s);
  const current=" FROM wallet_research r JOIN wallet_profiles p ON p.wallet=r.wallet WHERE r.version='"+VERSION+"' AND r.observations=p.buys+p.sells";
  this.st={
   dirtyRecent:q("SELECT p.wallet,p.buys+p.sells AS n FROM wallet_profiles p LEFT JOIN wallet_research r ON p.wallet=r.wallet WHERE r.wallet IS NULL OR r.observations<>p.buys+p.sells OR r.version<>? ORDER BY p.last_seen DESC,p.wallet LIMIT 8"),
   dirty:q("SELECT p.wallet,p.buys+p.sells AS n FROM wallet_profiles p LEFT JOIN wallet_research r ON p.wallet=r.wallet WHERE r.wallet IS NULL OR r.observations<>p.buys+p.sells OR r.version<>? ORDER BY CASE WHEN r.wallet IS NULL THEN 0 ELSE 1 END,p.last_seen ASC,p.wallet LIMIT 8"),
   cohortCount:q('SELECT COUNT(*) AS n FROM wallet_forward_cohort'),
   addCohort:q('INSERT OR IGNORE INTO wallet_forward_cohort VALUES(?,?,?,?)'),
   cohort:q('SELECT selected_at AS selectedAt,cutoff_slot AS cutoffSlot,observations AS selectedObservations FROM wallet_forward_cohort WHERE wallet=?'),
   save:q('INSERT OR REPLACE INTO wallet_research VALUES(?,?,?,?,?,?,?,?,?,?)'),
   whale:q('SELECT r.record'+current+' AND r.whale IS NOT NULL ORDER BY r.whale DESC,r.wallet LIMIT 50'),
   systematic:q('SELECT r.record'+current+' AND r.systematic=1 ORDER BY r.last_seen DESC,r.wallet LIMIT 50'),
   fast:q('SELECT r.record'+current+' AND r.fast=1 ORDER BY r.last_seen DESC,r.wallet LIMIT 50'),
   leaderboard:q('SELECT r.record'+current+' AND r.qualified=1 ORDER BY r.pnl DESC,r.wallet LIMIT 50'),
   cluster:q('SELECT r.record'+current+' AND r.observations BETWEEN 10 AND 2000 ORDER BY r.last_seen DESC,r.wallet LIMIT 40'),
   count:q('SELECT COUNT(*) AS n'+current),
   indexedEver:q('SELECT COUNT(*) AS n FROM wallet_research'),
   excluded:q("SELECT COUNT(*) AS n"+current+" AND r.observations>50000"),
   qualified:q('SELECT COUNT(*) AS n'+current+' AND r.qualified=1'),
   categoryCounts:q('SELECT COUNT(*) AS currentCount,COALESCE(SUM(r.observations>50000),0) AS excluded,COUNT(r.whale) AS whales,COALESCE(SUM(r.systematic),0) AS systematic,COALESCE(SUM(r.fast),0) AS fast,COALESCE(SUM(r.qualified),0) AS qualified'+current),
   currentRecord:q('SELECT r.record'+current+' AND r.wallet=?'),
   evidenceCounts:q('SELECT (SELECT COUNT(DISTINCT signature) FROM wallet_reconciliations) AS signaturesWithEvidence,(SELECT COUNT(*) FROM wallet_reconcile_raw) AS rawTransactions,(SELECT COUNT(*) FROM wallet_reconciliations) AS participantRecords'),
   watch:q("SELECT w.wallet,w.added,p.last_seen AS lastSeen,p.buys,p.sells,r.record FROM wallet_watch w LEFT JOIN wallet_profiles p ON p.wallet=w.wallet LEFT JOIN wallet_research r ON r.wallet=w.wallet AND r.version='"+VERSION+"' AND r.observations=p.buys+p.sells ORDER BY w.added DESC,w.wallet"),
   watched:q('SELECT wallet FROM wallet_watch WHERE wallet=?'),
   addWatch:q('INSERT OR IGNORE INTO wallet_watch VALUES(?,?)'),
   removeWatch:q('DELETE FROM wallet_watch WHERE wallet=?'),
   watchCount:q('SELECT COUNT(*) AS n FROM wallet_watch'),
   getRecon:q('SELECT record FROM wallet_reconciliations WHERE signature=? AND wallet=?'),
   reconExists:q('SELECT 1 AS present FROM wallet_reconciliations WHERE signature=? AND wallet=?'),
   receipts:q("SELECT record FROM wallet_receipts INDEXED BY wallet_receipts_signature WHERE json_extract(record,'$.signature')=? LIMIT 1001"),
   enqueue:q("INSERT INTO wallet_reconcile_jobs(signature,slot,requested,next_at,status,priority) VALUES(?,?,?,?,'PENDING',?) ON CONFLICT(signature) DO UPDATE SET priority=MAX(priority,excluded.priority)"),
   job:q('SELECT status,priority FROM wallet_reconcile_jobs WHERE signature=?'),
   ready:q("SELECT * FROM wallet_reconcile_jobs WHERE status='PENDING' AND next_at<=? ORDER BY priority DESC,requested LIMIT 1"),
   finish:q("UPDATE wallet_reconcile_jobs SET status=?,attempts=?,next_at=? WHERE signature=?"),
   counts:q('SELECT status,COUNT(*) AS n FROM wallet_reconcile_jobs GROUP BY status'),
   saveRaw:q('INSERT OR REPLACE INTO wallet_reconcile_raw VALUES(?,?,?,?)'),
   saveRecon:q('INSERT OR REPLACE INTO wallet_reconciliations VALUES(?,?,?,?)'),
   recon:q('SELECT record FROM wallet_reconciliations WHERE wallet=? ORDER BY at DESC LIMIT 30'),
   recentJobs:q('SELECT signature,slot,status,attempts,requested FROM wallet_reconcile_jobs ORDER BY requested DESC LIMIT 30')
  };
  this.counters={scanned:0,errors:0,reconciled:0,rpcFailures:0};this.lastScan=0;this.lastRpc=0;
  if(workerFile)this.pool=new ResearchWorkers({file:workerFile,db:this.db,version:VERSION,workers,now,save:(r,options)=>this.saveResearch(r,options)});
 }
 enqueue(signature,slot,priority=1){
  if(!sig(signature)||!Number.isSafeInteger(slot))return false;
  this.st.enqueue.run(signature,slot,this.now(),this.now(),priority);return true;
 }
 onReceipt(r){
  if(this.closed)return;
  try{
   const known=this.st.getRecon.get(r.signature,r.wallet);
   if(known){const record=JSON.parse(known.record);if(record.version===RECON_VERSION&&record.slot===r.slot){
    const all=this.st.receipts.all(r.signature).map(x=>JSON.parse(x.record));
    const rows=all.filter(x=>x.wallet===r.wallet&&x.slot===record.slot);
    record.observedFlowComparison=compareObservedFlows(record,rows,{receiptLimitExceeded:all.length>1000});this.st.saveRecon.run(r.signature,r.wallet,JSON.stringify(record),this.now());
    if(all.length>1000||record.observedFlowComparison.issues.length||record.observedFlowComparison.flows.some(f=>f.status==='UNKNOWN'))this.st.finish.run('PARTIAL',0,this.now(),r.signature);
    return
   }}
   const job=this.st.job.get(r.signature);
   const priority=Math.max(job?.status==='CONFIRMED'?job.priority:0,this.st.watched.get(r.wallet)?3:r.side==='buy'&&r.grossUsd>=1000?2:0);
   if(priority){
    this.enqueue(r.signature,r.slot,priority);
    this.db.prepare("UPDATE wallet_reconcile_jobs SET status='PENDING',attempts=0,next_at=? WHERE signature=? AND status='CONFIRMED'").run(this.now(),r.signature);
   }
  }catch{this.counters.errors++}
 }
 saveResearch(r,{current=true}={}){
  if(r.status==='HISTORY_QUERY_LIMIT'){this.st.save.run(r.wallet,r.observations,VERSION,0,null,0,0,0,null,JSON.stringify(r));return}
  if(current&&r.qualification.status==='DESCRIPTIVE_RESEARCH_ELIGIBLE'&&Number.isSafeInteger(r.maxObservedSlot)){
   this.st.addCohort.run(r.wallet,this.now(),r.maxObservedSlot,r.observations);
   if(!r.forward){const c=this.st.cohort.get(r.wallet);r.forward={...c,status:'COLLECTING_FORWARD_OBSERVATIONS',futureReceipts:0,first20MintOutcomes:0,netProfitVerified:false,statisticalEdgeVerified:false}}
  }
  this.st.save.run(r.wallet,r.observations,VERSION,r.lastSeen,r.whale?.usd??null,Number(r.systematic),Number(r.fast),Number(r.qualification.status==='DESCRIPTIVE_RESEARCH_ELIGIBLE'),r.qualification.grossPnlUsd,JSON.stringify(r));
  if(r.whale&&!this.st.reconExists.get(r.whale.signature,r.wallet))this.enqueue(r.whale.signature,r.whale.slot,2);
  this.counters.scanned++;
 }
 scan(){
  if(this.pool){this.pool.tick();return}
  if(this.closed||this.now()-this.lastScan<1000)return;
  this.lastScan=this.now();
  try{
   const started=performance.now();let processed=0;
   const recent=this.st.dirtyRecent.all(VERSION),backlog=this.st.dirty.all(VERSION);
   this.scanFlip=!this.scanFlip;
   const batches=this.scanFlip?[recent,backlog]:[backlog,recent];
   for(const p of new Map(batches.flat().map(p=>[p.wallet,p])).values()){
    if(processed&&performance.now()-started>25)break;processed++;
    if(p.n>MAX){this.st.save.run(p.wallet,p.n,VERSION,0,null,0,0,0,null,JSON.stringify({wallet:p.wallet,observations:p.n,status:'HISTORY_QUERY_LIMIT'}));continue}
    const rows=this.store.st.rows.all(p.wallet,MAX+1).map(r=>JSON.parse(r.record));
    if(!rows.length||rows.length>MAX)continue;
    const a=accountObservedTrades(rows),b=fingerprint(rows,a),r=researchSummary(p.wallet,rows,b,a);
    this.st.save.run(p.wallet,p.n,VERSION,r.lastSeen,r.whale?.usd??null,Number(r.systematic),Number(r.fast),
     Number(r.qualification.status==='DESCRIPTIVE_RESEARCH_ELIGIBLE'),r.qualification.grossPnlUsd,JSON.stringify(r));
    if(r.whale&&!this.st.reconExists.get(r.whale.signature,p.wallet))this.enqueue(r.whale.signature,r.whale.slot,2);
    this.counters.scanned++;
   }
  }catch{this.counters.errors++}
 }
 watch(wallet,enabled){
  if(!key(wallet)||typeof enabled!=='boolean')return null;
  if(enabled){
   if(!this.st.watched.get(wallet)&&this.st.watchCount.get().n>=2000)return {error:'WATCHLIST_LIMIT'};
   this.st.addWatch.run(wallet,this.now());
   // Recent stored receipts also become candidates; future observed receipts
   // are automatically queued. No claim of full wallet account subscription.
   if(this.store.st.profile.get(wallet)){
    const recent=this.db.prepare('SELECT record FROM wallet_receipts WHERE wallet=? ORDER BY slot DESC,received_at DESC LIMIT 10').all(wallet);
    for(const x of recent){const r=JSON.parse(x.record);if(!this.st.reconExists.get(r.signature,wallet))this.enqueue(r.signature,r.slot,3)}
   }
  }else this.st.removeWatch.run(wallet);
  return {wallet,watching:enabled,mode:'OBSERVED_NATIVE_PARTICIPANT_WATCH'};
 }
 request(wallet,signature){
  if(!key(wallet)||!sig(signature))return null;
  const row=this.st.receipts.all(signature).map(x=>JSON.parse(x.record)).find(x=>x.wallet===wallet);
  if(!row)return null;
  const existing=this.st.getRecon.get(signature,wallet);
  if(existing){const r=JSON.parse(existing.record);if(r.version===RECON_VERSION&&!r.tokenEvidencePartial&&!r.observedFlowComparison?.receiptLimitExceeded&&!r.observedFlowComparison?.issues.length&&!r.observedFlowComparison?.flows.some(f=>f.status==='UNKNOWN')&&r.walletNativeLamportDelta!==null)return {wallet,signature,queued:false,alreadyReconciled:true}}
  this.enqueue(signature,row.slot,4);
  // Explicit retry on a previously unavailable transaction.
  this.db.prepare("UPDATE wallet_reconcile_jobs SET status='PENDING',attempts=0,next_at=? WHERE signature=? AND status IN ('UNAVAILABLE','PARTIAL','CONFIRMED')").run(this.now(),signature);
  return {wallet,signature,queued:true};
 }
 acceptTransaction(tx,ctx,{scheduled=false}={}){
  if(this.closed||!sig(ctx?.signature))return false;
  try{
   const rows=this.st.receipts.all(ctx.signature).map(x=>JSON.parse(x.record));
   if(!rows.length)return false;
   const wallets=new Set(rows.filter(x=>x.slot===ctx.slot).map(x=>x.wallet));
   let accepted=0,partialEvidence=0;
   for(const wallet of wallets){
    const r=reconcileTransaction(tx,{...ctx,wallet});if(!r)continue;
    r.observedFlowComparison=compareObservedFlows(r,rows.filter(x=>x.wallet===wallet&&x.slot===ctx.slot),{receiptLimitExceeded:rows.length>1000});
    if(r.tokenEvidencePartial||r.walletNativeLamportDelta===null||r.observedFlowComparison.issues.length||r.observedFlowComparison.flows.some(f=>f.status==='UNKNOWN'))partialEvidence++;
    this.st.saveRecon.run(ctx.signature,wallet,JSON.stringify(r),this.now());accepted++;
   }
   if(accepted){
    this.st.saveRaw.run(ctx.signature,ctx.slot,JSON.stringify(tx),this.now());
    const complete=accepted===wallets.size&&partialEvidence===0&&rows.length<=1000&&rows.every(x=>x.slot===ctx.slot);
    if(complete)this.st.finish.run('CONFIRMED',0,this.now(),ctx.signature);
    else if(scheduled||this.st.job.get(ctx.signature)?.status!=='PENDING')this.st.finish.run('PARTIAL',0,this.now(),ctx.signature);
    this.counters.reconciled+=accepted;return true;
   }
  }catch{this.counters.errors++}
  return false;
 }
 async tickRpc(collector){
  if(this.closed||this.busy||!collector.canNativeRpc())return false;
  const task=this.st.ready.get(this.now());if(!task)return false;
  this.busy=true;this.lastRpc=this.now();
  try{
   const tx=await collector.nativeTransaction(task.signature);
   if(this.closed||collector.stopped)return true;
   if(tx&&this.acceptTransaction(tx,{signature:task.signature,slot:task.slot},{scheduled:true})){
    const state=this.st.job.get(task.signature)?.status;
    if(state==='PARTIAL'){const n=task.attempts+1;this.st.finish.run(n>=3?'PARTIAL':'PENDING',n,this.now()+30000*n,task.signature)}
    return true;
   }
   this.counters.rpcFailures++;
   const n=task.attempts+1;this.st.finish.run(n>=3?'UNAVAILABLE':'PENDING',n,this.now()+30000*n,task.signature);
   return true;
  }catch{this.counters.errors++;return true}finally{this.busy=false}
 }
 reconciliation(wallet){
  if(!key(wallet))return null;
  return {wallet,coverageComplete:false,tradeSpendVerified:false,records:this.st.recon.all(wallet).map(x=>{const r=JSON.parse(x.record);if(r.version!==RECON_VERSION){r.observedFlowComparison=null;r.legacyEvidence=true;r.note+=' Older comparison version; request transaction verification again.'}return r})};
 }
 snapshot(){
  const read=s=>s.all().map(x=>JSON.parse(x.record));
  const strip=r=>{const {behavior,...rest}=r;return {...rest,
   fixedSize:behavior?.fixedSizing?.byQuote?.find(x=>x.quote===r.systematicQuote&&x.fixedSizeEvidence)??null,rate:behavior?.frequency?.transactionsPerMinute??null,
   mints:behavior?.diversification?.distinctMints??null}};
  const watch=this.st.watch.all().map(({record,...w})=>({...w,research:record?strip(JSON.parse(record)):null}));
  const clusterRows=this.pool?[]:read(this.st.cluster).filter(x=>x.behavior);
  const clusterKey=JSON.stringify(clusterRows.map(x=>[x.wallet,x.observations]));
  if(this.clusterKey!==clusterKey){this.clusterKey=clusterKey;this.clusterCache=clusterProfiles(clusterRows)}
  const {currentCount,excluded,...categories}=this.st.categoryCounts.get(),total=this.store.st.count.get().n;
  const cluster=this.pool?.cluster;
  // Drop groups whose member receipt counts changed since the worker snapshot.
  const liveGroups=cluster?cluster.clusters.slice(0,100).filter(g=>g.members.every((w,i)=>{const p=this.store.st.profile.get(w);return p&&p.buys+p.sells===g.memberObservations[i]})):this.clusterCache;
  return {version:VERSION,performanceVersion:'MI4C-DISC-PERF-1',coverageComplete:false,scannedWallets:currentCount,totalWallets:total,
   progress:{current:currentCount,total,pending:Math.max(0,total-currentCount),percent:total?100*currentCount/total:0},
   performance:this.pool?.status()??{mode:'SYNCHRONOUS_TEST_MODE'},observedHistoryCoverage:cluster?.coverage??null,clustering:cluster?{eligibleProfiles:cluster.eligibleProfiles,comparisons:cluster.comparisons,limited:cluster.limited,method:cluster.method,groupsAtSnapshot:cluster.clusters.length,returned:liveGroups.length,computedAt:this.pool.clusterAt}:null,
   indexedEver:this.st.indexedEver.get().n,historyLimitExcluded:excluded,categoryCounts:categories,forwardCohorts:this.st.cohortCount.get().n,qualifiedWallets:categories.qualified,whales:read(this.st.whale).map(strip),systematic:read(this.st.systematic).map(strip),
   fast:read(this.st.fast).map(strip),leaderboard:read(this.st.leaderboard).map(strip),clusters:liveGroups.slice(0,100),watch,
   reconciliation:{jobs:this.st.counts.all(),recent:this.st.recentJobs.all(),evidence:this.st.evidenceCounts.get()},counters:this.counters,
   note:'Incremental observed-wallet research. Whale threshold $1,000 gross per transaction; rapid activity ≥20 transactions/min over ≥10s and ≥10 rate transactions. Leaderboard is gross, gates are descriptive, and clusters are not ownership.'};
 }
 currentProfile(wallet){const x=this.st.currentRecord.get(wallet);return x?JSON.parse(x.record):null}
 latestProfile(wallet){const x=this.db.prepare('SELECT record,observations,version FROM wallet_research WHERE wallet=?').get(wallet);return x?{...JSON.parse(x.record),indexVersion:x.version,indexCurrent:!!this.st.currentRecord.get(wallet)}:null}
 close(){this.closed=true;return this.pool?.close()}
}
