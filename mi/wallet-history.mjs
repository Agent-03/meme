import {deriveHistoryEvidence,reconstructHistory,HISTORY_VERSION} from './wallet-history-accounting.mjs';
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const sig=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x);
export class WalletHistory{
 constructor({store,research,now=Date.now,autoLimit=25}){
  this.store=store;this.research=research;this.db=store.db;this.now=now;this.autoLimit=autoLimit;this.lastRpc=0;this.closed=false;this.busy=false;this.turn=0;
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
  const q=s=>this.db.prepare(s);
  this.st={
   target:q('SELECT * FROM wallet_history_targets WHERE wallet=?'),
   track:q("INSERT INTO wallet_history_targets(wallet,reason,priority,added,enabled) VALUES(?,?,?,?,1) ON CONFLICT(wallet) DO UPDATE SET enabled=1,priority=MAX(priority,excluded.priority),reason=CASE WHEN priority>excluded.priority THEN reason ELSE excluded.reason END"),
   disable:q('UPDATE wallet_history_targets SET enabled=0 WHERE wallet=?'),
   autoCount:q("SELECT COUNT(*) AS n FROM wallet_history_targets WHERE enabled=1 AND priority<100"),
   auto:q("SELECT p.wallet FROM wallet_profiles p LEFT JOIN wallet_history_targets t ON t.wallet=p.wallet WHERE t.wallet IS NULL AND p.buys+p.sells>=30 AND (p.buys+p.sells>=200 OR p.gross_usd>=1000) ORDER BY p.buys+p.sells DESC,p.gross_usd DESC,p.wallet LIMIT ?"),
   watched:q('SELECT wallet FROM wallet_watch'),
   pageRefresh:q('SELECT * FROM wallet_history_targets WHERE enabled=1 AND head IS NOT NULL AND next_refresh<=? ORDER BY next_refresh,priority DESC,added LIMIT 1'),
   pageBack:q('SELECT * FROM wallet_history_targets WHERE enabled=1 AND back_done=0 AND next_back<=? ORDER BY next_back,priority DESC,added LIMIT 1'),
   insertSig:q('INSERT OR IGNORE INTO wallet_history_signatures VALUES(?,?,?,?,?,?)'),
   insertJob:q("INSERT INTO wallet_history_jobs(signature,slot,priority,next_at,status) VALUES(?,?,?,?,'PENDING') ON CONFLICT(signature) DO UPDATE SET priority=MAX(priority,excluded.priority)"),
   raw:q('SELECT * FROM wallet_history_raw WHERE signature=?'),
   priorRaw:q('SELECT signature,slot,record FROM wallet_reconcile_raw WHERE signature=?'),
   putRaw:q('INSERT OR REPLACE INTO wallet_history_raw VALUES(?,?,?,?)'),
   evidence:q('INSERT OR REPLACE INTO wallet_history_evidence VALUES(?,?,?,?,?)'),
   participants:q('SELECT wallet,slot FROM wallet_history_signatures WHERE signature=?'),
   observed:q("SELECT record FROM wallet_receipts WHERE wallet=? AND json_extract(record,'$.signature')=? LIMIT 1001"),
   job:q("SELECT * FROM wallet_history_jobs WHERE status='PENDING' AND next_at<=? ORDER BY priority DESC,next_at,signature LIMIT 1"),
   finish:q('UPDATE wallet_history_jobs SET status=?,attempts=?,next_at=? WHERE signature=?'),
   targetList:q('SELECT t.*,(SELECT COUNT(*) FROM wallet_history_signatures s WHERE s.wallet=t.wallet) AS signatures,(SELECT COUNT(*) FROM wallet_history_evidence e WHERE e.wallet=t.wallet) AS evidence FROM wallet_history_targets t ORDER BY enabled DESC,priority DESC,added LIMIT 100'),
   counts:q('SELECT status,COUNT(*) AS n FROM wallet_history_jobs GROUP BY status'),
   totals:q('SELECT (SELECT COUNT(*) FROM wallet_history_targets WHERE enabled=1) AS tracked,(SELECT COUNT(*) FROM wallet_history_signatures) AS addressSignatures,(SELECT COUNT(*) FROM wallet_history_raw) AS rawTransactions,(SELECT COUNT(*) FROM wallet_history_evidence) AS evidenceRecords'),
   ledger:q('SELECT s.signature,s.slot,e.record FROM wallet_history_signatures s LEFT JOIN wallet_history_evidence e ON e.wallet=s.wallet AND e.signature=s.signature AND e.version=? WHERE s.wallet=? ORDER BY s.slot,s.signature LIMIT 20001')
  };
  this.counters={pages:0,signatureRows:0,transactions:0,errors:0,unavailable:0};this.lastAuto=0;
 }
 atomic(fn){this.db.exec('BEGIN IMMEDIATE');try{const x=fn();this.db.exec('COMMIT');return x}catch(e){this.db.exec('ROLLBACK');throw e}}
 track(wallet,{enabled=true,manual=true,reason='HIGH_ACTIVITY_OR_VOLUME'}={}){
  if(!key(wallet))return null;
  if(enabled)this.st.track.run(wallet,manual?'MANUAL_OR_WATCHLIST':reason,manual?100:10,this.now());
  else this.st.disable.run(wallet);
  return {wallet,enabled,scope:'FINALIZED_WALLET_ADDRESS_HISTORY'};
 }
 auto(){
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
  const e=deriveHistoryEvidence(tx,{wallet,signature,slot,observed:observed.length<=1000?observed:[]});
  if(!e)return false;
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
    if(cached&&cached.slot===r.slot&&this.addEvidence(JSON.parse(cached.record),t.wallet,r.signature,r.slot)){
     if(!this.st.raw.get(r.signature))this.st.putRaw.run(r.signature,r.slot,cached.record,now);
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
    this.db.prepare('UPDATE wallet_history_targets SET head=?,refresh_cursor=?,refresh_head=?,refresh_anchor=?,next_refresh=?,gaps=gaps+?,pages=pages+1 WHERE wallet=?').run(ix>=0?newHead:t.head,finished?null:rows.at(-1).signature,finished?null:newHead,finished?null:anchor,now+(finished?60000:1000),finished&&ix<0?1:0,t.wallet);
   }
  });
  this.counters.pages++;this.counters.signatureRows+=selected.length;
 }
 async tick(collector){
  if(this.closed||this.busy||!collector.canNativeRpc())return false;
  this.auto();
  const now=this.now(),task=this.st.job.get(now);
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
     this.st.finish.run(partial?'PARTIAL':'RECOVERED',task.attempts,this.now(),task.signature);
    });
    // Existing live receipts receive independent transaction reconciliation;
    // historical evidence never enters the live token/price pipeline.
    this.research.acceptTransaction(tx,{signature:task.signature,slot:task.slot});
    this.counters.transactions++;return true;
   }
   const n=task.attempts+1;this.st.finish.run(n>=5?'UNAVAILABLE':'PENDING',n,this.now()+30000*n,task.signature);if(n>=5)this.counters.unavailable++;
   return true;
  }catch{this.counters.errors++;return true}finally{this.busy=false}
 }
 profile(wallet){
  if(!key(wallet))return null;const target=this.st.target.get(wallet);if(!target)return null;
  const rows=this.st.ledger.all(HISTORY_VERSION,wallet);
  if(rows.length>20000)return {target,status:'HISTORY_ANALYSIS_LIMIT',coverageComplete:false};
  const records=rows.map(r=>r.record?JSON.parse(r.record):{signature:r.signature,slot:r.slot,status:'MISSING_TRANSACTION'});
  const ledger=reconstructHistory(records);
  const {outcomes,positions,...summary}=ledger;
  return {target,coverageComplete:false,historyScope:'WALLET_ADDRESS_ONLY',listedSignatures:rows.length,recoveredRecords:rows.filter(x=>x.record).length,
   ...summary,positions:positions.slice(0,100),positionsTotal:positions.length,recentOutcomes:outcomes.slice(-30),rawHistoryComplete:false};
 }
 snapshot(){return {version:HISTORY_VERSION,scope:'FINALIZED_WALLET_ADDRESS_ONLY',coverageComplete:false,autoLimit:this.autoLimit,...this.st.totals.get(),jobs:this.st.counts.all(),targets:this.st.targetList.all(),counters:this.counters,netProfitVerified:false}}
 close(){this.closed=true}
}
