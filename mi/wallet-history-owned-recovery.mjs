// Standard Solana fallback for token accounts when indexed full pages
// are unavailable. Account candidates never become wallet receipts until
// their individual raw transaction proves wallet participation/ownership.
const TOKEN_PROGRAMS=['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const key=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const sig=x=>typeof x==='string'&&/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
export class OwnedAccountRecovery{
 constructor(recovery){
  this.r=recovery;this.h=recovery.h;this.db=recovery.db;this.now=recovery.now;
  this.db.exec(
   "CREATE TABLE IF NOT EXISTS wallet_history_owned_snapshots(wallet TEXT NOT NULL,program TEXT NOT NULL,slot INTEGER,record TEXT,next_at INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(wallet,program));"+
   "CREATE TABLE IF NOT EXISTS wallet_history_owned_snapshot_receipts(wallet TEXT NOT NULL,program TEXT NOT NULL,slot INTEGER NOT NULL,record TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(wallet,program,slot));"+
   "CREATE TABLE IF NOT EXISTS wallet_history_account_scan(wallet TEXT NOT NULL,account TEXT NOT NULL,mint TEXT NOT NULL,head TEXT,back_cursor TEXT,back_done INTEGER NOT NULL DEFAULT 0,refresh_cursor TEXT,refresh_head TEXT,refresh_anchor TEXT,next_at INTEGER NOT NULL DEFAULT 0,gaps INTEGER NOT NULL DEFAULT 0,pages INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(wallet,account,mint));"+
   "CREATE TABLE IF NOT EXISTS wallet_history_account_candidates(wallet TEXT NOT NULL,account TEXT NOT NULL,mint TEXT NOT NULL,signature TEXT NOT NULL,slot INTEGER NOT NULL,block_time INTEGER,err TEXT,status TEXT NOT NULL,PRIMARY KEY(wallet,account,mint,signature));"+
   "CREATE INDEX IF NOT EXISTS wallet_history_account_candidate_signature ON wallet_history_account_candidates(signature,status);"+
   "CREATE INDEX IF NOT EXISTS wallet_history_account_scan_ready ON wallet_history_account_scan(next_at,wallet);"
  );
  const q=s=>this.db.prepare(s);
  this.st={
   snapshotAdd:q('INSERT OR IGNORE INTO wallet_history_owned_snapshots(wallet,program) VALUES(?,?)'),
   snapshotReady:q("SELECT s.*,t.priority FROM wallet_history_owned_snapshots s JOIN wallet_history_targets t ON t.wallet=s.wallet WHERE t.enabled=1 AND s.next_at<=? ORDER BY t.priority DESC,s.next_at LIMIT 32"),
   snapshotReceipt:q('INSERT OR IGNORE INTO wallet_history_owned_snapshot_receipts VALUES(?,?,?,?,?)'),
   snapshotPut:q('UPDATE wallet_history_owned_snapshots SET slot=?,record=?,next_at=? WHERE wallet=? AND program=?'),
   snapshotRetry:q('UPDATE wallet_history_owned_snapshots SET next_at=? WHERE wallet=? AND program=?'),
   scanSeed:q('INSERT OR IGNORE INTO wallet_history_account_scan(wallet,account,mint) SELECT wallet,account,mint FROM wallet_history_owned_accounts'),
   scanReady:q("SELECT s.*,t.priority FROM wallet_history_account_scan s JOIN wallet_history_targets t ON t.wallet=s.wallet WHERE t.enabled=1 AND s.next_at<=? ORDER BY t.priority DESC,s.next_at,s.account LIMIT 32"),
   scanGet:q('SELECT * FROM wallet_history_account_scan WHERE wallet=? AND account=? AND mint=?'),
   back:q('UPDATE wallet_history_account_scan SET head=?,back_cursor=?,back_done=?,next_at=?,pages=pages+1 WHERE wallet=? AND account=? AND mint=?'),
   refresh:q('UPDATE wallet_history_account_scan SET head=?,refresh_cursor=?,refresh_head=?,refresh_anchor=?,next_at=?,gaps=gaps+?,pages=pages+1 WHERE wallet=? AND account=? AND mint=?'),
   retry:q('UPDATE wallet_history_account_scan SET next_at=? WHERE wallet=? AND account=? AND mint=?'),
   candidate:q("INSERT OR IGNORE INTO wallet_history_account_candidates VALUES(?,?,?,?,?,?,?,'PENDING_OWNER_PROOF')"),
   candidates:q("SELECT * FROM wallet_history_account_candidates WHERE signature=? AND status IN ('PENDING_OWNER_PROOF','UNRESOLVED_OWNER')"),
   resolve:q('UPDATE wallet_history_account_candidates SET status=? WHERE wallet=? AND account=? AND mint=? AND signature=?'),
   totals:q("SELECT (SELECT COUNT(*) FROM wallet_history_account_scan) AS accounts,(SELECT COUNT(*) FROM wallet_history_account_scan WHERE back_done=1) AS listedAccounts,(SELECT COUNT(*) FROM wallet_history_account_candidates) AS candidates,(SELECT COUNT(*) FROM wallet_history_account_candidates WHERE status='VERIFIED_PARTICIPANT') AS verified,(SELECT COUNT(*) FROM wallet_history_account_candidates WHERE status='UNRESOLVED_OWNER') AS unresolved,(SELECT COUNT(*) FROM wallet_history_owned_snapshots WHERE record IS NOT NULL) AS ownerSnapshots")
  };
  this.lastPlan=0;this.metrics={pages:0,ownerSnapshots:0,errors:0};
 }
 plan(){
  if(this.now()-this.lastPlan<10000)return;this.lastPlan=this.now();
  for(const t of this.r.st.targets.all())for(const p of TOKEN_PROGRAMS)this.st.snapshotAdd.run(t.wallet,p);
  this.st.scanSeed.run();
 }
 applySnapshot(task,result){
  const slot=result?.context?.slot,rows=result?.value;
  if(!integer(slot)||!Array.isArray(rows))throw Error('INVALID_OWNED_ACCOUNT_SNAPSHOT');
  const seen=new Set();
  for(const x of rows){
   const info=x?.account?.data?.parsed?.info;
   if(!key(x.pubkey)||seen.has(x.pubkey)||x.account?.owner!==task.program||info?.owner!==task.wallet||!key(info.mint))throw Error('UNVERIFIED_OWNED_ACCOUNT');
   seen.add(x.pubkey);
  }
  this.h.atomic(()=>{
   for(const x of rows)this.r.st.owned.run(task.wallet,x.pubkey,x.account.data.parsed.info.mint,slot,slot);
   const record=JSON.stringify(result);
   this.st.snapshotReceipt.run(task.wallet,task.program,slot,record,this.now());
   this.st.snapshotPut.run(slot,record,this.now()+300000,task.wallet,task.program);
   this.st.scanSeed.run();
  });this.metrics.ownerSnapshots++;
 }
 applyPage(task,rows,limit){
  const back=!task.back_done,before=back?task.back_cursor:task.refresh_cursor,anchor=back?null:task.refresh_anchor||task.head;
  if(!Array.isArray(rows)||rows.length>limit||rows.some((x,i)=>!sig(x.signature)||!integer(x.slot)||!Object.hasOwn(x,'err')||i&&x.slot>rows[i-1].slot||x.signature===before)||new Set(rows.map(x=>x.signature)).size!==rows.length)throw Error('INVALID_ACCOUNT_SIGNATURE_PAGE');
  const index=anchor?rows.findIndex(x=>x.signature===anchor):-1,selected=index>=0?rows.slice(0,index):rows,now=this.now();
  this.h.atomic(()=>{
   const current=this.st.scanGet.get(task.wallet,task.account,task.mint);
   if(!current||current.back_cursor!==task.back_cursor||current.refresh_cursor!==task.refresh_cursor||current.head!==task.head)throw Error('STALE_ACCOUNT_PAGE');
   for(const x of selected){
    if(this.st.candidate.run(task.wallet,task.account,task.mint,x.signature,x.slot,integer(x.blockTime)?x.blockTime:null,x.err===null?null:JSON.stringify(x.err)).changes)
     this.h.st.insertJob.run(x.signature,x.slot,task.priority,now);
   }
   if(back)this.st.back.run(task.head||rows[0]?.signature||null,rows.at(-1)?.signature||task.back_cursor,rows.length<limit?1:0,now+1000,task.wallet,task.account,task.mint);
   else{
    const finished=index>=0||rows.length<limit,newHead=task.refresh_head||rows[0]?.signature||task.head;
    const gap=finished&&!!anchor&&index<0;
    this.st.refresh.run(finished&&!gap?newHead:task.head,finished?null:rows.at(-1).signature,finished?null:newHead,finished?null:anchor,now+(finished?60000:1000),gap?1:0,task.wallet,task.account,task.mint);
   }
  });this.metrics.pages++;
 }
 // Raw pre/post owner metadata is contemporaneous; an address observed as
 // owned today is never assumed to have been owned throughout its history.
 prove(tx,signature,slot){
  const keys=tx.transaction.message.accountKeys.map(k=>typeof k==='string'?k:k?.pubkey);
  const balances=[...(Array.isArray(tx.meta.preTokenBalances)?tx.meta.preTokenBalances:[]),...(Array.isArray(tx.meta.postTokenBalances)?tx.meta.postTokenBalances:[])];
  let partial=false;
  for(const c of this.st.candidates.all(signature)){
   const candidates=balances.filter(b=>keys[b.accountIndex]===c.account&&b.mint===c.mint);
   const owned=candidates.some(b=>b.owner===c.wallet),direct=keys.includes(c.wallet);
   let status;
   if(c.slot!==slot){status='UNRESOLVED_OWNER';partial=true}
   else if(direct||owned){
    this.h.st.insertSig.run(c.wallet,signature,slot,c.block_time,c.err,this.now());status='VERIFIED_PARTICIPANT';
   }else if(candidates.length&&candidates.every(b=>key(b.owner)&&b.owner!==c.wallet))status='OTHER_OWNER_AT_TRANSACTION';
   else{status='UNRESOLVED_OWNER';partial=true}
   this.st.resolve.run(status,c.wallet,c.account,c.mint,signature);
  }
  return partial;
 }
 dispatch(collector,kinds){
  this.plan();const now=this.now();
  const snapshot=this.st.snapshotReady.all(now).find(x=>!kinds.includes('owned:'+x.wallet+':'+x.program));
  if(snapshot&&this.r.turn%8===0){
   return this.r.launch('owned:'+snapshot.wallet+':'+snapshot.program,collector,[{method:'getTokenAccountsByOwner',params:[snapshot.wallet,{programId:snapshot.program},{encoding:'jsonParsed',commitment:'finalized'}]}],r=>{
    try{if(r.results?.[0]?.status!=='OK')throw Error('OWNER_SNAPSHOT_RPC');this.applySnapshot(snapshot,r.results[0].result)}
    catch{this.metrics.errors++;this.st.snapshotRetry.run(this.now()+60000,snapshot.wallet,snapshot.program)}
   });
  }
  const t=this.st.scanReady.all(now).find(x=>!kinds.includes('account:'+x.wallet+':'+x.account+':'+x.mint));
  if(!t)return false;
  const limit=100,before=t.back_done?t.refresh_cursor:t.back_cursor;
  return this.r.launch('account:'+t.wallet+':'+t.account+':'+t.mint,collector,[{method:'getSignaturesForAddress',params:[t.account,{commitment:'finalized',limit,...(before?{before}:{})}]}],r=>{
   try{if(r.results?.[0]?.status!=='OK')throw Error('ACCOUNT_PAGE_RPC');this.applyPage(t,r.results[0].result,limit)}
   catch{this.metrics.errors++;this.st.retry.run(this.now()+30000,t.wallet,t.account,t.mint)}
  });
 }
 snapshot(){return {...this.st.totals.get(),...this.metrics,scope:'OBSERVED_OR_CURRENT_TOKEN_ACCOUNTS_ONLY',complete:false}}
}
