//! Read-only canonical source -> Rust wallet state -> bounded hot cache + warm derived state.
//! Standalone shadow binary; never participates in the collector's commit path.
use crate::wallet_hot_memory::{Group,Key,Trade,Status,Flow,Result,VERSION,MAYHEM,quality,require};
use meme_storage::archive::live::{Reader,EvidenceRead};
use crate::wallet_rolling::{Fact as RollingFact,Rolling,STREAM_VERSION,MAX_FACTS,WINDOWS};
use rusqlite::{Connection,OpenFlags,OptionalExtension,TransactionBehavior,params};
use serde_json::{Value,json};
use sha2::{Sha256,Digest};
use std::{collections::{BTreeMap,BTreeSet,HashMap},fs::{self,File},io::{self,BufWriter,Write},path::{Path,PathBuf},time::{Duration,Instant,SystemTime,UNIX_EPOCH},thread};
use std::sync::{Arc,Mutex,Condvar,atomic::{AtomicBool,AtomicI64,AtomicU64,Ordering}};
use tokio::sync::watch;
#[derive(Default)]
struct Published{rolling:Option<Rolling>,rowid:i64,high:i64,updated:i64,events:i64,cache_bytes:usize}
#[derive(Default)]
struct Shared{
 enabled:bool,integrated:bool,published:Mutex<Published>,wake:Mutex<u64>,signal:Condvar,
 observer_alive:AtomicBool,maintenance_alive:AtomicBool,observer_failed:AtomicBool,maintenance_failed:AtomicBool,
 commits:AtomicU64,wakeups:AtomicU64,timeouts:AtomicU64,projection_rowid:AtomicI64,projection_at:AtomicI64,
 maintenance_at:AtomicI64,quality_updates:AtomicU64,repairs:AtomicU64,
}
#[derive(Clone,Default)]
pub struct Monitor(Arc<Shared>);
impl Monitor{
 pub fn new(enabled:bool,integrated:bool)->Self{Self(Arc::new(Shared{enabled,integrated,..Default::default()}))}
 pub fn enabled(&self)->bool{self.0.enabled}
 // No raw evidence, disk I/O or wallet processing on projection writer.
 // The high-water is monotone; notification coalescing is intentional.
 pub fn committed(&self,rowid:i64,at:i64){
  if !self.enabled(){return}
  self.0.projection_rowid.fetch_max(rowid,Ordering::AcqRel);
  self.0.projection_at.store(at,Ordering::Release);
  self.0.commits.fetch_add(1,Ordering::Relaxed);
  let mut n=self.0.wake.lock().unwrap_or_else(|p|p.into_inner());*n=n.wrapping_add(1);self.0.signal.notify_one();
 }
 fn generation(&self)->u64{*self.0.wake.lock().unwrap_or_else(|p|p.into_inner())}
 fn wait(&self,generation:u64){
  let n=self.0.wake.lock().unwrap_or_else(|p|p.into_inner());
  let(_guard,timeout)=self.0.signal.wait_timeout_while(n,Duration::from_millis(250),|n|*n==generation).unwrap_or_else(|p|p.into_inner());
  if timeout.timed_out(){self.0.timeouts.fetch_add(1,Ordering::Relaxed);}else{self.0.wakeups.fetch_add(1,Ordering::Relaxed);}
 }
 pub fn notify_stop(&self){let mut n=self.0.wake.lock().unwrap_or_else(|p|p.into_inner());*n=n.wrapping_add(1);self.0.signal.notify_all();}
 pub fn fail(&self,maintenance:bool){if maintenance{self.0.maintenance_failed.store(true,Ordering::Release);}else{self.0.observer_failed.store(true,Ordering::Release);}}
 pub fn view(&self,mint:Option<&str>,quote:&str)->Option<Value>{
  let p=self.0.published.try_lock().ok()?;let at=now();
  let observer=self.0.observer_alive.load(Ordering::Acquire);let maintenance=self.0.maintenance_alive.load(Ordering::Acquire);
  let healthy=self.enabled()&&observer&&maintenance&&!self.0.observer_failed.load(Ordering::Acquire)&&!self.0.maintenance_failed.load(Ordering::Acquire);
  let high=p.high.max(self.0.projection_rowid.load(Ordering::Acquire));let current=healthy&&p.rolling.is_some()&&at.saturating_sub(p.updated)<=2000&&p.updated<=at;
  Some(json!({"enabled":self.enabled(),"integrated":self.0.integrated,"healthy":healthy,"observerAlive":observer,"maintenanceAlive":maintenance,"current":current,"caughtUp":current&&high==p.rowid,"rowid":p.rowid,"sourceHighRowid":high,"rowidDistance":high.saturating_sub(p.rowid),"events":p.events,"publishedAtMs":p.updated,"sampledAtMs":at,"cacheEstimatedBytes":p.cache_bytes,"projectionNotificationAtMs":self.0.projection_at.load(Ordering::Acquire),"projectionNotifications":self.0.commits.load(Ordering::Relaxed),"notificationWakeups":self.0.wakeups.load(Ordering::Relaxed),"timeoutWakeups":self.0.timeouts.load(Ordering::Relaxed),"maintenanceAtMs":self.0.maintenance_at.load(Ordering::Acquire),"qualityUpdates":self.0.quality_updates.load(Ordering::Relaxed),"repairs":self.0.repairs.load(Ordering::Relaxed),"rolling":if current{p.rolling.as_ref().map(Rolling::summary)}else{None},"token":if current{mint.and_then(|k|p.rolling.as_ref().map(|r|r.view(k,quote)))}else{None},"coverageComplete":false,"executionReady":false}))
 }
}
struct Alive<'a>{flag:&'a AtomicBool}
impl<'a> Alive<'a>{fn new(flag:&'a AtomicBool)->Self{flag.store(true,Ordering::Release);Self{flag}}}
impl Drop for Alive<'_>{fn drop(&mut self){self.flag.store(false,Ordering::Release);}}
fn stopped(stop:Option<&watch::Receiver<bool>>)->bool{stop.is_some_and(|s|*s.borrow())}
const MAX_GROUP_BYTES:usize=32*1024*1024;
const MAX_WALLET_BYTES:usize=128*1024*1024;
const MAX_BATCH_BYTES:usize=256*1024*1024;
const MAX_SEED_ROWS:i64=20_000_000;
const CACHE_BYTES:usize=512*1024*1024;
const CACHE_ENTRIES:usize=100_000;
const PAGE:i64=2048;
const SQL:&str="SELECT t.rowid,t.key,t.wallet,t.mint,t.quote_symbol,t.side,t.slot,t.chain_at,t.received,t.receipt_id,t.base_raw,t.quote_raw,e.signature,e.state,e.receipt_id,e.slot,e.chain_at,e.received,e.ordinal,t.ordinal,e.program,e.name FROM trade t LEFT JOIN event e ON e.key=t.key";
const SCHEMA:&str="
CREATE TABLE meta(id INTEGER PRIMARY KEY CHECK(id=1),version TEXT NOT NULL,source TEXT NOT NULL,seed_hash TEXT NOT NULL,seed_rowid INTEGER NOT NULL,rowid_cursor INTEGER NOT NULL,receipt_cursor INTEGER NOT NULL,receipt_hash TEXT NOT NULL,revision INTEGER NOT NULL,events INTEGER NOT NULL,seed_complete INTEGER NOT NULL);
CREATE TABLE groups(wallet TEXT NOT NULL,mint TEXT NOT NULL,quote TEXT NOT NULL,rev INTEGER NOT NULL,dirty INTEGER NOT NULL,body BLOB NOT NULL,PRIMARY KEY(wallet,mint,quote)) WITHOUT ROWID;
CREATE INDEX repair_queue ON groups(dirty,rev,wallet,mint,quote);
CREATE TABLE wallets(wallet TEXT PRIMARY KEY,rev INTEGER NOT NULL,qrev INTEGER NOT NULL,pending INTEGER NOT NULL,dirty INTEGER NOT NULL,excluded TEXT,quality BLOB NOT NULL) WITHOUT ROWID;
CREATE INDEX quality_queue ON wallets(pending,rev,wallet);
CREATE TABLE batches(through_rowid INTEGER PRIMARY KEY,from_rowid INTEGER NOT NULL,receipt_cursor INTEGER NOT NULL,receipt_hash TEXT NOT NULL,events INTEGER NOT NULL,revision INTEGER NOT NULL,summary BLOB NOT NULL);
PRAGMA application_id=1297241415; PRAGMA user_version=1;";
fn now()->i64{SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64}
fn rss()->Option<u64>{fs::read_to_string("/proc/self/status").ok()?.lines().find(|l|l.starts_with("VmRSS:"))?.split_whitespace().nth(1)?.parse::<u64>().ok().map(|n|n*1024)}
fn hash(b:&[u8])->String{hex::encode(Sha256::digest(b))}
fn raw(s:String)->Result<u64>{let n=s.parse::<u64>()?;require(n>0&&n.to_string()==s,"invalid canonical amount")?;Ok(n)}
fn log(v:Value){println!("{}",v)}
fn source(dir:&Path)->Result<Connection>{
 let p=dir.join("meme-token-v1.sqlite");require(fs::symlink_metadata(&p)?.file_type().is_file(),"unsafe source projection")?;
 let db=Connection::open_with_flags(p,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
 db.busy_timeout(Duration::from_secs(5))?;db.execute_batch("PRAGMA query_only=ON; PRAGMA temp_store=FILE; PRAGMA cache_size=-65536;")?;
 let id:i64=db.pragma_query_value(None,"application_id",|r|r.get(0))?;let v:i64=db.pragma_query_value(None,"user_version",|r|r.get(0))?;
 require(id==1297241397&&(v==5||v==6),"foreign source schema")?;Ok(db)
}
fn warm(root:&Path,write:bool)->Result<Connection>{
 let p=root.join("wallet-state.sqlite");require(fs::symlink_metadata(&p)?.file_type().is_file(),"unsafe warm state")?;
 let db=Connection::open_with_flags(p,if write{OpenFlags::SQLITE_OPEN_READ_WRITE}else{OpenFlags::SQLITE_OPEN_READ_ONLY})?;
 db.busy_timeout(Duration::from_secs(10))?;db.execute_batch("PRAGMA cache_size=-65536;")?;
 if write{db.execute_batch("PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=2048; PRAGMA max_page_count=4194304;")?;}else{db.execute_batch("PRAGMA query_only=ON;")?;}
 let id:i64=db.pragma_query_value(None,"application_id",|r|r.get(0))?;
 let version:i64=db.pragma_query_value(None,"user_version",|r|r.get(0))?;
 require(id==1297241415&&version==1,"foreign warm schema")?;Ok(db)
}
#[derive(Clone,Debug)]
struct Meta{source:String,seed_hash:String,seed:i64,rowid:i64,cursor:i64,hash:String,rev:i64,events:i64}
fn meta(db:&Connection)->Result<Meta>{
 let (v,m,done)=db.query_row("SELECT version,source,seed_hash,seed_rowid,rowid_cursor,receipt_cursor,receipt_hash,revision,events,seed_complete FROM meta WHERE id=1",[],|r|Ok((r.get::<_,String>(0)?,Meta{source:r.get(1)?,seed_hash:r.get(2)?,seed:r.get(3)?,rowid:r.get(4)?,cursor:r.get(5)?,hash:r.get(6)?,rev:r.get(7)?,events:r.get(8)?},r.get::<_,i64>(9)?)))?;
 require(v==VERSION&&done==1,"incomplete or incompatible warm state")?;Ok(m)
}
fn head(db:&Connection)->Result<(i64,String,String,i64)>{
 let(c,h,s)=db.query_row("SELECT cursor,hash,source FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
 let rowid=db.query_row("SELECT coalesce(max(rowid),0) FROM trade",[],|r|r.get(0))?;Ok((c,h,s,rowid))
}
fn check_source(dir:&Path,m:&Meta,reader:&Reader)->Result<()>{
 require(Path::new(&m.source)==dir.join("meme-rust-v1.sqlite")&&reader.hash_at(m.cursor)?.as_deref()==Some(m.hash.as_str()),"source checkpoint ancestry mismatch")
}
fn trade(r:&rusqlite::Row<'_>,max_receipt:i64)->Result<Trade>{
 let rowid=r.get(0)?;let event:String=r.get(1)?;let wallet:String=r.get(2)?;let mint:String=r.get(3)?;let sym:String=r.get(4)?;let side:String=r.get(5)?;
 let slot:i64=r.get(6)?;let chain:i64=r.get(7)?;let received:i64=r.get(8)?;let receipt:i64=r.get(9)?;
 let sig:String=r.get(12)?;let state:String=r.get(13)?;let program:String=r.get(20)?;let name:String=r.get(21)?;
 require(rowid>0&&slot>=0&&chain>0&&received>0&&receipt>0&&receipt<=max_receipt&&state=="TRADE"&&r.get::<_,i64>(14)?==receipt&&r.get::<_,i64>(15)?==slot&&r.get::<_,i64>(16)?==chain&&r.get::<_,i64>(17)?==received&&r.get::<_,i64>(18)?==r.get::<_,i64>(19)?,"canonical event linkage mismatch")?;
 require(matches!(sym.as_str(),"SOL"|"USDC")&&matches!(side.as_str(),"buy"|"sell")&&event.len()==64&&wallet.len()>=32&&wallet.len()<=44&&mint.len()>=32&&mint.len()<=44&&sig.len()>=64&&sig.len()<=88,"invalid trade identity")?;
 require((program=="pumpfun"&&name=="TradeEvent")||(program=="pumpswap"&&name==if side=="buy"{"BuyEvent"}else{"SellEvent"}),"unsupported venue")?;
 Ok(Trade{key:Key{wallet,mint,quote:sym},event,signature:sig,rowid,slot,chain,received,receipt,buy:side=="buy",base:raw(r.get(10)?)?,quote:raw(r.get(11)?)?})
}
fn encode(g:&Group)->Result<Vec<u8>>{require(g.estimated_bytes()<=MAX_GROUP_BYTES,"group memory limit reached")?;let b=serde_json::to_vec(g)?;require(b.len()<=MAX_GROUP_BYTES,"group state byte limit reached")?;Ok(b)}
fn decode(b:&[u8])->Result<Group>{require(b.len()<=MAX_GROUP_BYTES,"oversized persisted group")?;Ok(serde_json::from_slice(b)?)}
fn put_group(db:&Connection,k:&Key,g:&Group,rev:i64)->Result<()>{
 let b=encode(g)?;db.execute("INSERT INTO groups VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(wallet,mint,quote) DO UPDATE SET rev=excluded.rev,dirty=excluded.dirty,body=excluded.body",params![k.wallet,k.mint,k.quote,rev,i64::from(g.status==Status::Dirty),b])?;Ok(())
}
fn load_wallet(db:&Connection,w:&str)->Result<Vec<(Key,Group)>>{
 let mut q=db.prepare("SELECT mint,quote,body FROM groups WHERE wallet=?1 ORDER BY mint,quote")?;let mut rs=q.query([w])?;let mut out=vec![];let mut bytes=0usize;
 while let Some(r)=rs.next()?{let b:Vec<u8>=r.get(2)?;let g=decode(&b)?;bytes=bytes.saturating_add(g.estimated_bytes()+128);require(bytes<=MAX_WALLET_BYTES&&out.len()<200_000,"wallet quality memory budget exceeded")?;out.push((Key{wallet:w.to_owned(),mint:r.get(0)?,quote:r.get(1)?},g))}
 Ok(out)
}
fn seed_wallet(db:&Connection,w:&str,groups:&[(Key,Group)],roles:&HashMap<String,String>)->Result<()>{
 let excluded=if w==MAYHEM{Some("DOCUMENTED_MAYHEM_VAULT")}else{roles.get(w).map(String::as_str)};
 let q=quality(w,excluded,groups);db.execute("INSERT INTO wallets VALUES(?1,0,0,0,0,?2,?3)",params![w,excluded,serde_json::to_vec(&q)?])?;Ok(())
}
fn seed(dir:&Path,index:&Path,root:&Path)->Result<()>{
 require(!root.exists(),"seed requires a new root")?;
 let parent=root.parent().ok_or("missing root parent")?.canonicalize()?;require(!parent.starts_with(dir)&&!parent.starts_with(index),"warm store outside source and reference required")?;
 let bytes=fs::read(index.join("report.json"))?;let q:Value=serde_json::from_slice(&bytes)?;let s=&q["snapshot"];
 require(q["version"]=="CATEGORY5-TRADING-INTELLIGENCE-1"&&s["selection"]=="ALL_CANONICAL_WALLETS"&&s["source"].as_str().is_some_and(|x|Path::new(x)==dir.join("meme-rust-v1.sqlite")),"invalid seed report")?;
 require(q["policy"]==json!({"minMatched":30,"minMints":10,"minMatchFraction":0.8,"minBlockMatched":10,"maxPositiveMintShare":0.5,"minConvergenceWallets":2}),"quality policy mismatch")?;
 let rowid=s["canonicalRowid"].as_i64().ok_or("missing seed rowid")?;let count=s["canonicalRows"].as_i64().ok_or("missing seed count")?;
 let cursor=s["cursor"].as_i64().ok_or("missing seed cursor")?;let h=s["checkpointHash"].as_str().ok_or("missing seed hash")?;
 require(count>0&&count<=MAX_SEED_ROWS&&rowid>=count,"seed budget invalid")?;
 let completion=fs::read(q["nativeCompletion"].as_str().ok_or("missing native supplement")?)?;
 require(q["nativeCompletionSha256"].as_str()==Some(hash(&completion).as_str()),"native completion hash mismatch")?;
 let c:Value=serde_json::from_slice(&completion)?;let mut roles=HashMap::new();
 for w in c["wallets"].as_array().ok_or("invalid native supplement")?{if w["labels"].as_array().is_some_and(|a|a.iter().any(|x|x=="OBSERVED_INTERMEDIARY_ACTIVITY")){roles.insert(w["wallet"].as_str().ok_or("missing wallet")?.to_owned(),"OBSERVED_INTERMEDIARY_EXCLUDED".to_owned());}}
 let reader=Reader::open(dir)?;require(reader.hash_at(cursor)?.as_deref()==Some(h),"seed archive hash mismatch")?;
 let src=source(dir)?;src.execute_batch("BEGIN")?;let(sc,_,ss,sr)=head(&src)?;require(sc>=cursor&&sr>=rowid&&ss==s["source"].as_str().unwrap(),"seed source regressed")?;
 fs::create_dir(root)?;let mut db=Connection::open(root.join("wallet-state.sqlite"))?;
 db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA cache_size=-65536; PRAGMA max_page_count=4194304;")?;db.execute_batch(SCHEMA)?;
 let started=Instant::now();let tx=db.transaction()?;
 let sql=format!("{SQL} WHERE t.rowid<=?1 ORDER BY t.wallet,t.mint,t.quote_symbol,t.slot,t.key");
 let(mut n,mut wallets,mut groups)=(0i64,0i64,0i64);let mut current:Option<Key>=None;let mut g=Group::default();let mut wallet_groups=vec![];let mut wallet_bytes=0usize;
 let finish_group=|tx:&Connection,k:Key,g:Group,v:&mut Vec<(Key,Group)>,mem:&mut usize|->Result<()>{
  *mem=mem.saturating_add(g.estimated_bytes()+128);require(*mem<=MAX_WALLET_BYTES&&v.len()<200_000,"seed wallet memory limit")?;put_group(tx,&k,&g,0)?;v.push((k,g));Ok(())
 };
 {let mut stmt=src.prepare(&sql)?;let mut rows=stmt.query([rowid])?;
 while let Some(r)=rows.next()?{
  let t=trade(r,cursor)?;
  if current.as_ref().is_some_and(|k|k!=&t.key){
   let old=current.take().unwrap();let old_wallet=old.wallet.clone();
   finish_group(&tx,old,std::mem::take(&mut g),&mut wallet_groups,&mut wallet_bytes)?;groups+=1;
   if old_wallet!=t.key.wallet{seed_wallet(&tx,&old_wallet,&wallet_groups,&roles)?;wallets+=1;wallet_groups.clear();wallet_bytes=0;}
  }
  if current.is_none(){current=Some(t.key.clone())}
  g.apply(&t)?;n+=1;
  if n%100_000==0{eprintln!("seed rows {n}/{count}; wallets {wallets}; rss {:?}",rss());require(g.estimated_bytes()<=MAX_GROUP_BYTES,"seed group memory limit")?;}
 }}
 if let Some(k)=current{let w=k.wallet.clone();finish_group(&tx,k,g,&mut wallet_groups,&mut wallet_bytes)?;groups+=1;seed_wallet(&tx,&w,&wallet_groups,&roles)?;wallets+=1;}
 require(n==count&&q["counts"]["wallets"].as_i64()==Some(wallets),"seed population mismatch")?;
 tx.execute("INSERT INTO meta VALUES(1,?1,?2,?3,?4,?4,?5,?6,0,?7,1)",params![VERSION,ss,hash(&bytes),rowid,cursor,h,n])?;tx.commit()?;src.execute_batch("COMMIT")?;
 db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
 File::open(root)?.sync_all()?;File::open(&parent)?.sync_all()?;
 log(json!({"version":VERSION,"status":"SEEDED_PENDING_REFERENCE_PARITY","wallets":wallets,"groups":groups,"events":n,"rowid":rowid,"elapsedMs":started.elapsed().as_millis(),"rssBytes":rss(),"rawDatabaseCopied":false,"rpcRequests":0,"executionReady":false}));Ok(())
}
struct Cache{data:HashMap<Key,(i64,Group,u64,usize)>,order:BTreeSet<(u64,Key)>,bytes:usize,tick:u64,hits:u64,misses:u64,evictions:u64}
impl Cache{
 fn new()->Self{Self{data:HashMap::new(),order:BTreeSet::new(),bytes:0,tick:0,hits:0,misses:0,evictions:0}}
 fn take(&mut self,k:&Key,rev:i64)->Option<Group>{
  let(v,g,t,b)=self.data.remove(k)?;self.order.remove(&(t,k.clone()));self.bytes-=b;
  if v==rev{self.hits+=1;Some(g)}else{None}
 }
 fn put(&mut self,k:Key,g:Group,rev:i64){
  let b=g.estimated_bytes()+k.wallet.capacity()+k.mint.capacity()+k.quote.capacity()+256;
  if b>CACHE_BYTES{return}
  while self.bytes+b>CACHE_BYTES||self.data.len()>=CACHE_ENTRIES{
   let Some((t,key))=self.order.pop_first()else{break};let(_,_,_,n)=self.data.remove(&key).expect("cache order");let _=t;self.bytes-=n;self.evictions+=1;
  }
  self.tick+=1;self.bytes+=b;self.order.insert((self.tick,k.clone()));self.data.insert(k,(rev,g,self.tick,b));
 }
}
fn read_group(db:&Connection,k:&Key,cache:&mut Cache)->Result<Group>{
 let rev:Option<i64>=db.query_row("SELECT rev FROM groups WHERE wallet=?1 AND mint=?2 AND quote=?3",params![k.wallet,k.mint,k.quote],|r|r.get(0)).optional()?;
 if let Some(rev)=rev{
  if let Some(g)=cache.take(k,rev){return Ok(g)}
  cache.misses+=1;let b:Vec<u8>=db.query_row("SELECT body FROM groups WHERE wallet=?1 AND mint=?2 AND quote=?3",params![k.wallet,k.mint,k.quote],|r|r.get(0))?;decode(&b)
 }else{cache.misses+=1;Ok(Group::default())}
}
#[derive(Default)]
struct Member{flow:Flow,sigs:BTreeSet<String>,candidate:bool,stale:bool,max_buy:u64,prior_mean:Option<u128>}
fn observe(rows:&[Trade],q:&HashMap<String,(i64,i64,i64,Value)>)->Result<Value>{
 let mut tokens=BTreeMap::<(String,String),BTreeMap<String,Member>>::new();let(mut historical,mut fresh,mut stale,mut known)=(0u64,0u64,0u64,0u64);let at=now();
 // A backlog page is not a current signal. Exclude stale and future receipt/chain timestamps
 // from the fresh observation lane; still account for every row in historical state.
 for r in rows{
  if r.received>at||r.chain>at||at-r.received>30_000||at-r.chain>30_000{historical+=1;continue}
  fresh+=1;let m=tokens.entry((r.key.mint.clone(),r.key.quote.clone())).or_default().entry(r.key.wallet.clone()).or_default();
  m.flow.add(r)?;m.sigs.insert(r.signature.clone());if r.buy{m.max_buy=m.max_buy.max(r.quote)}
  if let Some((rev,qrev,dirty,p))=q.get(&r.key.wallet){known+=1;m.stale=rev!=qrev;if m.stale{stale+=1;}m.candidate=*dirty==0&&r.key.wallet!=MAYHEM&&p["quotes"][&r.key.quote]["tier"]=="OBSERVED_POSITIVE_CANDIDATE";m.prior_mean=p["quotes"][&r.key.quote]["meanBuyEventRaw"].as_str().and_then(|x|x.parse().ok());}
 }
 let mut result=vec![];let mut convergence=0;
 for((mint,quote),members)in tokens{
  let mut total=Flow::default();let mut candidate_buy=0u128;let mut candidate_sell=0u128;let mut sigs=BTreeMap::<String,usize>::new();let mut accum=vec![];let mut distributors=0usize;
  for(w,m)in &members{
   total.merge(&m.flow);
   if m.candidate&&m.flow.buy_quote>m.flow.sell_quote&&m.flow.buy_base>m.flow.sell_base{candidate_buy+=m.flow.buy_quote;candidate_sell+=m.flow.sell_quote;for sig in &m.sigs{*sigs.entry(sig.clone()).or_default()+=1;}accum.push((w,m));}
   if m.candidate&&m.flow.sell_quote>m.flow.buy_quote&&m.flow.sell_base>m.flow.buy_base{distributors+=1;}
  }
  let distinct=accum.iter().filter(|(_,m)|m.sigs.iter().all(|s|sigs[s]==1)).count();let converged=distinct>=2;if converged{convergence+=1;}
  let candidates:Vec<_>=accum.iter().map(|(w,m)|json!({"wallet":w,"netQuoteBuyRaw":(m.flow.buy_quote-m.flow.sell_quote).to_string(),"netBaseRaw":(m.flow.buy_base-m.flow.sell_base).to_string(),"staleQuality":m.stale,"maxBuyEventRaw":m.max_buy.to_string(),"priorMeanBuyEventRaw":m.prior_mean.map(|x|x.to_string())})).collect();
  result.push(json!({"mint":mint,"quote":quote,"flow":total.wire(),"addresses":members.len(),"candidateAccumulatingAddresses":accum.len(),"candidateDistributingAddresses":distributors,"distinctTransactionCandidateAddresses":distinct,"convergenceCandidate":converged,"candidateNetAccumulationRaw":(candidate_buy-candidate_sell).to_string(),"candidateMembers":candidates,"independentOwnershipVerified":false}));
 }
 require(historical+fresh==rows.len() as u64,"observation membership mismatch")?;
 Ok(json!({"scope":"CANONICAL_INSERTION_BATCH_FRESH_RECEIPTS_NOT_FIXED_SLOT_WINDOW","freshEvents":fresh,"historicalOrStaleEvents":historical,"knownFreshEvents":known,"staleQualityFreshEvents":stale,"convergenceObservations":convergence,"tokens":result,"observedAtMs":at,"executionReady":false}))
}
fn parity_gate(root:&Path,m:&Meta)->Result<()>{let v:Value=serde_json::from_slice(&fs::read(root.join("seed-parity.json"))?)?;require(v["version"]==VERSION&&v["passed"]==true&&v["seedReportSha256"].as_str()==Some(m.seed_hash.as_str())&&v["rowid"].as_i64()==Some(m.seed),"full seed reference parity required before live run")}
// Migration is additive and is executed only under the observer's OS lock.
const ROLLING_SCHEMA:&str="
CREATE TABLE IF NOT EXISTS rolling_meta(id INTEGER PRIMARY KEY CHECK(id=1),version TEXT NOT NULL,started_at INTEGER NOT NULL,start_rowid INTEGER NOT NULL,last_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rolling_facts(rowid INTEGER PRIMARY KEY,stamp INTEGER NOT NULL,body BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS rolling_expiry ON rolling_facts(stamp);
CREATE TABLE IF NOT EXISTS rolling_idle(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,rowid_cursor INTEGER NOT NULL,kind TEXT NOT NULL,body BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS batch_archives(first_rowid INTEGER PRIMARY KEY,last_rowid INTEGER NOT NULL,batches INTEGER NOT NULL,events INTEGER NOT NULL,sha256 TEXT NOT NULL,bytes INTEGER NOT NULL,file TEXT NOT NULL UNIQUE);";
fn rolling_meta(db:&Connection)->Result<(i64,i64,i64)>{
 let(v,started,rowid,last):(String,i64,i64,i64)=db.query_row("SELECT version,started_at,start_rowid,last_at FROM rolling_meta WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))?;
 require(v==STREAM_VERSION&&started>0&&last>=started&&rowid>=0,"invalid rolling metadata")?;Ok((started,rowid,last))
}
fn load_rolling(db:&Connection,m:&Meta,at:i64)->Result<Rolling>{
 let(_,start,last)=rolling_meta(db)?;require(start<=m.rowid&&last<=at,"rolling clock/cursor regressed")?;
 let count:i64=db.query_row("SELECT count(*) FROM rolling_facts",[],|r|r.get(0))?;require(count>=0&&count as usize<=MAX_FACTS,"persisted rolling capacity exceeded")?;
 let mut stream=Rolling::new(at);let mut stmt=db.prepare("SELECT rowid,stamp,body FROM rolling_facts WHERE stamp>?1 ORDER BY rowid")?;let mut rs=stmt.query([at-WINDOWS[5]])?;
 while let Some(r)=rs.next()?{
  let rowid:i64=r.get(0)?;let stamp:i64=r.get(1)?;let b:Vec<u8>=r.get(2)?;require(b.len()<=8192,"oversized rolling fact")?;let fact:RollingFact=serde_json::from_slice(&b)?;
  require(rowid==fact.rowid&&stamp==fact.stamp()&&rowid>start&&rowid<=m.rowid&&fact.observed<=last,"rolling fact provenance mismatch")?;
  stream.restore(fact,at)?;
 }
 Ok(stream)
}
// Archive old immutable observation batches, never ledger/lot state.
const ARCHIVE_TRIGGER:i64=8192;
const ARCHIVE_PAGE:i64=256;
const ARCHIVE_BYTES:i64=8*1024*1024*1024;
fn archive_batches(root:&Path,db:&mut Connection)->Result<bool>{
 let exists:i64=db.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='batch_archives'",[],|r|r.get(0))?;
 if exists==0{return Ok(false)}
 let n:i64=db.query_row("SELECT count(*) FROM batches",[],|r|r.get(0))?;if n<ARCHIVE_TRIGGER{return Ok(false)}
 // Read immutable prefix without holding a writer lock during filesystem I/O.
 let mut records=vec![];let mut size=0usize;
 {let mut stmt=db.prepare("SELECT from_rowid,through_rowid,receipt_cursor,receipt_hash,events,revision,summary FROM batches ORDER BY through_rowid LIMIT ?1")?;let mut rs=stmt.query([ARCHIVE_PAGE])?;
 while let Some(r)=rs.next()?{
  let body:Vec<u8>=r.get(6)?;size+=body.len();if size>32*1024*1024&&!records.is_empty(){break}
  records.push(json!({"fromRowid":r.get::<_,i64>(0)?,"throughRowid":r.get::<_,i64>(1)?,"receiptCursor":r.get::<_,i64>(2)?,"receiptHash":r.get::<_,String>(3)?,"events":r.get::<_,i64>(4)?,"revision":r.get::<_,i64>(5)?,"summary":serde_json::from_slice::<Value>(&body)?}));
 }}
 if records.is_empty(){return Ok(false)}
 let first=records[0]["fromRowid"].as_i64().unwrap();let mut last=first;let mut events=0i64;
 for r in &records{require(r["fromRowid"].as_i64()==Some(last),"archive cursor discontinuity")?;last=r["throughRowid"].as_i64().unwrap();events+=r["events"].as_i64().unwrap();}
 let bytes=serde_json::to_vec(&records)?;let digest=hash(&bytes);let nbytes=bytes.len() as i64;
 let archived:i64=db.query_row("SELECT coalesce(sum(bytes),0) FROM batch_archives",[],|r|r.get(0))?;
 require(archived+nbytes<=ARCHIVE_BYTES,"archive disk budget reached; retain existing state and rotate explicitly")?;
 let dir=root.join("batch-archive");fs::create_dir_all(&dir)?;require(fs::symlink_metadata(&dir)?.file_type().is_dir(),"unsafe archive directory")?;
 let name=format!("batches-{first}-{last}-{digest}.json");let dest=dir.join(&name);
 if dest.exists(){require(fs::symlink_metadata(&dest)?.file_type().is_file()&&hash(&fs::read(&dest)?)==digest,"existing archive collision")?;}else{
  let tmp=dir.join(format!(".tmp-{}-{}",std::process::id(),now()));let mut f=fs::OpenOptions::new().create_new(true).write(true).open(&tmp)?;
  f.write_all(&bytes)?;f.sync_all()?;fs::hard_link(&tmp,&dest)?;fs::remove_file(&tmp)?;
 }
 File::open(&dir)?.sync_all()?;File::open(root)?.sync_all()?;
 let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
 let previous:Option<i64>=tx.query_row("SELECT max(last_rowid) FROM batch_archives",[],|r|r.get(0))?;
 require(first==previous.unwrap_or(meta(&tx)?.seed),"archive prefix not contiguous")?;
 let(count,sum):(i64,i64)=tx.query_row("SELECT count(*),coalesce(sum(events),0) FROM batches WHERE through_rowid>?1 AND through_rowid<=?2",params![first,last],|r|Ok((r.get(0)?,r.get(1)?)))?;
 require(count==records.len() as i64&&sum==events,"archive source changed")?;
 tx.execute("INSERT INTO batch_archives VALUES(?1,?2,?3,?4,?5,?6,?7)",params![first,last,count,events,digest,nbytes,name])?;
 require(tx.execute("DELETE FROM batches WHERE through_rowid>?1 AND through_rowid<=?2",params![first,last])?==count as usize,"archive deletion count mismatch")?;tx.commit()?;
 log(json!({"status":"BATCH_ARCHIVED","firstRowid":first,"lastRowid":last,"batches":count,"events":events,"bytes":nbytes,"sha256":digest}));Ok(true)
}
fn archived_prefix(root:&Path,db:&Connection,seed:i64)->Result<(i64,i64,i64,i64)>{
 let exists:i64=db.query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='batch_archives'",[],|r|r.get(0))?;
 if exists==0{return Ok((seed,0,0,0))}
 let(mut chain,mut batches,mut events,mut bytes)=(seed,0i64,0i64,0i64);
 let mut stmt=db.prepare("SELECT first_rowid,last_rowid,batches,events,sha256,bytes,file FROM batch_archives ORDER BY first_rowid")?;let mut rs=stmt.query([])?;
 while let Some(r)=rs.next()?{
  let first:i64=r.get(0)?;let last:i64=r.get(1)?;let count:i64=r.get(2)?;let n:i64=r.get(3)?;let digest:String=r.get(4)?;let size:i64=r.get(5)?;let name:String=r.get(6)?;
  require(first==chain&&last>first&&count>0&&n>0&&size>0&&size<=64*1024*1024&&name==format!("batches-{first}-{last}-{digest}.json"),"archive manifest invalid")?;
  let p=root.join("batch-archive").join(name);require(fs::symlink_metadata(&p)?.file_type().is_file()&&fs::metadata(&p)?.len()==size as u64,"archive file missing or changed size")?;
  let data=fs::read(p)?;require(hash(&data)==digest,"archive hash mismatch")?;
  let rows:Vec<Value>=serde_json::from_slice(&data)?;let(mut cursor,mut sum)=(first,0i64);
  for x in &rows{require(x["fromRowid"].as_i64()==Some(cursor),"archived batch gap")?;let next=x["throughRowid"].as_i64().ok_or("missing archive cursor")?;require(next>cursor,"archive cursor regressed")?;cursor=next;sum+=x["events"].as_i64().ok_or("missing archived count")?;}
  require(cursor==last&&sum==n&&rows.len()==count as usize,"archive population mismatch")?;
  chain=last;batches+=count;events+=n;bytes+=size;
 }
 Ok((chain,batches,events,bytes))
}
fn prune_rolling(db:&Connection,at:i64)->Result<()>{
 db.execute("DELETE FROM rolling_facts WHERE stamp<=?1",[at-WINDOWS[5]])?;
 db.execute("UPDATE rolling_meta SET last_at=?1 WHERE id=1 AND last_at<=?1",[at])?;Ok(())
}
fn record_rolling_idle(db:&Connection,at:i64,rowid:i64,kind:&str,body:&Value)->Result<()>{
 let n:i64=db.query_row("SELECT count(*) FROM rolling_idle",[],|r|r.get(0))?;require(n<100_000,"rolling idle journal cap reached")?;
 let body=serde_json::to_vec(body)?;require(body.len()<=16*1024*1024,"rolling idle record exceeds budget")?;
 db.execute("INSERT INTO rolling_idle(at,rowid_cursor,kind,body) VALUES(?1,?2,?3,?4)",params![at,rowid,kind,body])?;Ok(())
}
fn init_rolling(db:&mut Connection,m:&Meta)->Result<Rolling>{
 let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
 tx.execute_batch(ROLLING_SCHEMA)?;let at=now();
 let created=tx.execute("INSERT OR IGNORE INTO rolling_meta VALUES(1,?1,?2,?3,?2)",params![STREAM_VERSION,at,m.rowid])?==1;
 let(_,_,prior)=rolling_meta(&tx)?;let stream=load_rolling(&tx,m,at)?;prune_rolling(&tx,at)?;
 let record=json!({"version":STREAM_VERSION,"kind":if created{"STREAM_INITIALIZED"}else{"STREAM_RESUMED"},"rowid":m.rowid,"observedAtMs":at,"previousPersistedAtMs":prior,"restoredFacts":stream.retained(),"downtimeTransitionsReconstructed":false,"state":stream.summary(),"executionReady":false});
 record_rolling_idle(&tx,at,m.rowid,"START",&record)?;tx.commit()?;log(record);Ok(stream)
}
fn publish_transitions(changes:&[Value],through:i64){
 let at=now();
 for change in changes{
  let observed=change["observedAtMs"].as_i64().unwrap_or(at);
  log(json!({"version":STREAM_VERSION,"status":"STREAM_TRANSITION","committedThroughRowid":through,"publishedAtMs":at,"admissionToPublishMs":at.saturating_sub(observed),"transition":change,"executionReady":false}));
 }
}
pub fn run(dir:&Path,root:&Path,seconds:u64,monitor:Monitor,stop:Option<watch::Receiver<bool>>)->Result<()>{
 let _alive=Alive::new(&monitor.0.observer_alive);let mut draining:Option<Instant>=None;
 let mut db=warm(root,true)?;let reader=Reader::open(dir)?;let mut src=source(dir)?;let start=Instant::now();let mut cache=Cache::new();let mut processed=0i64;let mut batches=0u64;let mut max_ms=0u128;let mut last_log=Instant::now();let initial=meta(&db)?;check_source(dir,&initial,&reader)?;parity_gate(root,&initial)?;let rolling=init_rolling(&mut db,&initial)?;{let mut p=monitor.0.published.lock().unwrap_or_else(|p|p.into_inner());*p=Published{rolling:Some(rolling),rowid:initial.rowid,high:initial.rowid,events:initial.events,updated:now(),cache_bytes:0};}
 log(json!({"version":VERSION,"status":"STARTED_OR_RESUMED","rowid":initial.rowid,"seedRowid":initial.seed,"events":initial.events,"rssBytes":rss()}));
 while seconds==0||start.elapsed().as_secs()<seconds{
  if stopped(stop.as_ref())&&draining.is_none(){draining=Some(Instant::now());}
  if draining.is_some_and(|t|t.elapsed()>=Duration::from_secs(30)){break}
  let generation=monitor.generation();let m=meta(&db)?;let tx=src.transaction()?;let(c,h,s,high)=head(&tx)?;require(s==m.source&&c>=m.cursor&&high>=m.rowid,"source regression")?;
  if c==m.cursor{require(h==m.hash,"same-cursor hash mismatch")?;}
  require(reader.hash_at(c)?.as_deref()==Some(h.as_str()),"live archive checkpoint mismatch")?;
  let sql=format!("{SQL} WHERE t.rowid>?1 AND t.rowid<=?2 ORDER BY t.rowid LIMIT ?3");
  let mut rows=vec![];{let mut stmt=tx.prepare(&sql)?;let mut rs=stmt.query(params![m.rowid,high,PAGE])?;while let Some(r)=rs.next()?{rows.push(trade(r,c)?);}}tx.commit()?;
  if rows.is_empty(){
   let mut p=monitor.0.published.lock().unwrap_or_else(|p|p.into_inner());p.updated=0;let at=now();let mut changes=vec![];let rolling=p.rolling.as_mut().ok_or("missing rolling state")?;let expired=rolling.advance(at,&mut changes)?;
   if expired>0||!changes.is_empty(){
    let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;require(meta(&tx)?.rowid==m.rowid,"second state writer or cursor changed")?;prune_rolling(&tx,at)?;
    if !changes.is_empty(){record_rolling_idle(&tx,at,m.rowid,"EXPIRY",&json!({"version":STREAM_VERSION,"transitions":changes,"state":rolling.summary()}))?;}
    tx.commit()?;publish_transitions(&changes,m.rowid);
   }
   if last_log.elapsed().as_secs()>=5{log(json!({"status":"STREAM_IDLE","rowid":m.rowid,"sourceHighRowid":high,"rowidDistance":high-m.rowid,"rolling":rolling.summary(),"rssBytes":rss()}));last_log=Instant::now();}
   p.rowid=m.rowid;p.high=high;p.events=m.events;p.updated=at;p.cache_bytes=cache.bytes;drop(p);
   if draining.is_some(){break}monitor.wait(generation);continue
  }
  require(fs::metadata(root.join("wallet-state.sqlite-wal")).map(|x|x.len()).unwrap_or(0)<=1024*1024*1024,"warm WAL budget exceeded; stop and checkpoint")?;
  let begin=Instant::now();let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;let current=meta(&tx)?;require(current.rowid==m.rowid,"second state writer or cursor changed")?;
  let rev=current.rev+1;let mut groups=BTreeMap::<Key,(Group,bool)>::new();let mut q=HashMap::new();let mut bytes=0usize;
  for r in &rows{
   if !q.contains_key(&r.key.wallet){
    let p:Option<(i64,i64,i64,Vec<u8>)>=tx.query_row("SELECT rev,qrev,dirty,quality FROM wallets WHERE wallet=?1",[&r.key.wallet],|x|Ok((x.get(0)?,x.get(1)?,x.get(2)?,x.get(3)?))).optional()?;
    if let Some((v,qv,d,b))=p{q.insert(r.key.wallet.clone(),(v,qv,d,serde_json::from_slice(&b)?));}
   }
   if !groups.contains_key(&r.key){
    let g=read_group(&tx,&r.key,&mut cache)?;bytes=bytes.saturating_add(g.estimated_bytes()+128);require(bytes<=MAX_BATCH_BYTES,"batch hot state budget exceeded")?;
    let dirty=g.status==Status::Dirty;groups.insert(r.key.clone(),(g,dirty));
   }
   let(g,_)=groups.get_mut(&r.key).unwrap();let old=g.estimated_bytes();g.apply(r)?;let new=g.estimated_bytes();bytes=bytes.saturating_sub(old).saturating_add(new);require(new<=MAX_GROUP_BYTES&&bytes<=MAX_BATCH_BYTES,"hot group/batch budget exceeded")?;
  }
  // Existing per-page result is retained solely as a reference diagnostic.
  // The live stream admits each event into persistent rolling windows.
  let mut summary=observe(&rows,&q)?;let mut p=monitor.0.published.lock().unwrap_or_else(|p|p.into_inner());p.updated=0;let rolling=p.rolling.as_mut().ok_or("missing rolling state")?;let at=now();let mut changes=vec![];
  rolling.advance(at,&mut changes)?;prune_rolling(&tx,at)?;
  let(mut fresh,mut known,mut stale)=(0usize,0usize,0usize);let mut receipt_ages=vec![];let mut chain_ages=vec![];
  {let mut insert=tx.prepare_cached("INSERT INTO rolling_facts(rowid,stamp,body) VALUES(?1,?2,?3)")?;
   for row in &rows{
    if let Some(fact)=RollingFact::from_trade(row,at,q.get(&row.key.wallet)){
     fresh+=1;receipt_ages.push(at-fact.received);chain_ages.push(at-fact.chain);known+=usize::from(fact.known);stale+=usize::from(fact.stale);
     let b=serde_json::to_vec(&fact)?;require(b.len()<=8192,"rolling fact exceeds budget")?;
     insert.execute(params![fact.rowid,fact.stamp(),b])?;rolling.admit(fact,at,&mut changes)?;
    }
   }
  }
  let entries=changes.iter().filter(|x|x["kind"]=="CONVERGENCE_ENTER").count();let exits=changes.len()-entries;
  let ages=|xs:&mut Vec<i64>|->Value{xs.sort_unstable();if xs.is_empty(){Value::Null}else{json!({"samples":xs.len(),"p50":xs[xs.len()/2],"p95":xs[(xs.len()-1)*95/100],"max":xs[xs.len()-1]})}};let receipt_age=ages(&mut receipt_ages);let chain_age=ages(&mut chain_ages);
  summary["rolling"]=json!({"version":STREAM_VERSION,"admittedEvents":fresh,"historicalOrStaleEvents":rows.len()-fresh,"knownEvents":known,"staleQualityEvents":stale,"convergenceEntries":entries,"convergenceExits":exits,"transitions":changes,"state":rolling.summary(),"receiptToAdmissionMs":receipt_age,"chainToAdmissionMs":chain_age,"qualityContext":"PINNED_PRE_BATCH_PUBLISHED_QUALITY","publication":"DURABLE_PAGE_COMMIT"});
  let mut dirty_delta=BTreeMap::<String,i64>::new();
  for(k,(g,was))in &groups{put_group(&tx,k,g,rev)?;*dirty_delta.entry(k.wallet.clone()).or_default()+=i64::from(g.status==Status::Dirty)-i64::from(*was);}
  for(w,d)in dirty_delta{
   let excluded=(w==MAYHEM).then_some("DOCUMENTED_MAYHEM_VAULT");
   tx.execute("INSERT INTO wallets VALUES(?1,?2,-1,1,?3,?4,?5) ON CONFLICT(wallet) DO UPDATE SET rev=excluded.rev,pending=1,dirty=wallets.dirty+excluded.dirty",params![w,rev,d,excluded,&b"{}"[..]])?;
   require(tx.query_row("SELECT dirty FROM wallets WHERE wallet=?1",[&w],|r|r.get::<_,i64>(0))?>=0,"negative dirty count")?;
  }
  let end=rows.last().unwrap().rowid;let n=rows.len() as i64;
  // Keep a bounded observation journal. Never silently rotate or overwrite it.
  let retained:i64=tx.query_row("SELECT count(*) FROM batches",[],|r|r.get(0))?;require(retained<100_000,"shadow batch journal cap reached; archive explicitly")?;
  let body=serde_json::to_vec(&summary)?;require(body.len()<=16*1024*1024,"observation artifact cap exceeded")?;
  tx.execute("INSERT INTO batches VALUES(?1,?2,?3,?4,?5,?6,?7)",params![end,m.rowid,c,h,n,rev,body])?;
  tx.execute("UPDATE meta SET rowid_cursor=?1,receipt_cursor=?2,receipt_hash=?3,revision=?4,events=events+?5 WHERE id=1",params![end,c,h,rev,n])?;tx.commit()?;
  let rolling_summary=rolling.summary();p.rowid=end;p.high=high;p.events=m.events+n;p.updated=at;p.cache_bytes=cache.bytes;drop(p);publish_transitions(&changes,end);
  for(k,(g,_))in groups{cache.put(k,g,rev)}
  processed+=n;batches+=1;max_ms=max_ms.max(begin.elapsed().as_millis());
  if last_log.elapsed().as_secs()>=5{log(json!({"status":"PROGRESS","rowid":end,"sourceHighRowid":high,"rowidDistance":high-end,"invocationEvents":processed,"batches":batches,"cacheEntries":cache.data.len(),"cacheEstimatedBytes":cache.bytes,"cacheHits":cache.hits,"cacheMisses":cache.misses,"cacheEvictions":cache.evictions,"maxApplyCommitMs":max_ms,"rssBytes":rss(),"lastFreshEvents":summary["freshEvents"],"lastBatchConvergenceDiagnostic":summary["convergenceObservations"],"lastRollingEntries":entries,"lastRollingExits":exits,"receiptToAdmissionMs":receipt_age,"chainToAdmissionMs":chain_age,"rolling":rolling_summary}));last_log=Instant::now();}
 }
 let m=meta(&db)?;let rolling_summary=monitor.0.published.lock().unwrap_or_else(|p|p.into_inner()).rolling.as_ref().map(Rolling::summary);log(json!({"version":VERSION,"status":"RUN_COMPLETE","rowid":m.rowid,"events":m.events,"invocationEvents":processed,"batches":batches,"elapsedMs":start.elapsed().as_millis(),"cacheEstimatedBytes":cache.bytes,"cacheHits":cache.hits,"cacheMisses":cache.misses,"cacheEvictions":cache.evictions,"maxApplyCommitMs":max_ms,"rssBytes":rss(),"rolling":rolling_summary,"rpcRequests":0,"executionReady":false}));Ok(())
}
fn repair_one(src:&Connection,db:&mut Connection)->Result<bool>{
 let item:Option<(Key,i64,Vec<u8>)>=db.query_row("SELECT wallet,mint,quote,rev,body FROM groups WHERE dirty=1 ORDER BY rev,wallet,mint,quote LIMIT 1",[],|r|Ok((Key{wallet:r.get(0)?,mint:r.get(1)?,quote:r.get(2)?},r.get(3)?,r.get(4)?))).optional()?;
 let Some((k,rev,b))=item else{return Ok(false)};let old=decode(&b)?;let m=meta(db)?;
 let sql=format!("{SQL} WHERE t.mint=?1 AND t.wallet=?2 AND t.quote_symbol=?3 AND t.rowid<=?4 ORDER BY t.slot,t.key");
 let mut g=Group::default();{let mut stmt=src.prepare(&sql)?;let mut rs=stmt.query(params![k.mint,k.wallet,k.quote,old.last_rowid])?;while let Some(r)=rs.next()?{let t=trade(r,m.cursor)?;g.apply(&t)?;require(g.flow.events()<=1_000_000&&g.estimated_bytes()<=MAX_GROUP_BYTES,"repair group budget exceeded")?;}}
 require(g.flow==old.flow&&g.last_rowid==old.last_rowid&&g.status!=Status::Dirty,"repair flow/prefix mismatch")?;
 let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;let current:Option<i64>=tx.query_row("SELECT rev FROM groups WHERE wallet=?1 AND mint=?2 AND quote=?3",params![k.wallet,k.mint,k.quote],|r|r.get(0)).optional()?;
 if current!=Some(rev){tx.rollback()?;return Ok(false)}
 let next=meta(&tx)?.rev+1;put_group(&tx,&k,&g,next)?;
 tx.execute("UPDATE wallets SET rev=?2,pending=1,dirty=dirty-1 WHERE wallet=?1 AND dirty>0",params![k.wallet,next])?;
 tx.execute("UPDATE meta SET revision=?1 WHERE id=1",[next])?;tx.commit()?;Ok(true)
}
fn quality_one(db:&mut Connection)->Result<bool>{
 // Read snapshot and release read lock before doing quality computation.
 let tx=db.transaction()?;
 let item:Option<(String,i64,Option<String>)>=tx.query_row("SELECT wallet,rev,excluded FROM wallets WHERE pending=1 ORDER BY rev,wallet LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
 let Some((w,rev,excluded))=item else{tx.commit()?;return Ok(false)};
 let groups=load_wallet(&tx,&w)?;tx.commit()?;let q=quality(&w,excluded.as_deref(),&groups);let b=serde_json::to_vec(&q)?;
 let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;let n=tx.execute("UPDATE wallets SET quality=?3,qrev=?2,pending=0 WHERE wallet=?1 AND rev=?2",params![w,rev,b])?;tx.commit()?;Ok(n==1)
}
pub fn maintain(dir:&Path,root:&Path,seconds:u64,monitor:Monitor,stop:Option<watch::Receiver<bool>>)->Result<()>{
 let _alive=Alive::new(&monitor.0.maintenance_alive);let mut draining:Option<Instant>=None;
 let mut db=warm(root,true)?;let src=source(dir)?;let reader=Reader::open(dir)?;let m=meta(&db)?;check_source(dir,&m,&reader)?;parity_gate(root,&m)?;
 let start=Instant::now();let mut last=Instant::now();let mut archive_check=Instant::now();let(mut repaired,mut quality_updates)=(0u64,0u64);
 while seconds==0||start.elapsed().as_secs()<seconds{
  if stopped(stop.as_ref())&&draining.is_none(){draining=Some(Instant::now());}
  if draining.is_some_and(|t|t.elapsed()>=Duration::from_secs(30)){break}
  let r=repair_one(&src,&mut db)?;repaired+=u64::from(r);
  let mut q=0;for _ in 0..32{if quality_one(&mut db)?{q+=1}else{break}}quality_updates+=q;if archive_check.elapsed()>=Duration::from_secs(10){archive_batches(root,&mut db)?;archive_check=Instant::now();}monitor.0.maintenance_at.store(now(),Ordering::Release);monitor.0.quality_updates.store(quality_updates,Ordering::Relaxed);monitor.0.repairs.store(repaired,Ordering::Relaxed);
  if last.elapsed().as_secs()>=5{log(json!({"status":"MAINTENANCE_PROGRESS","repaired":repaired,"qualityUpdates":quality_updates,"rssBytes":rss()}));last=Instant::now();}
  if !r&&q==0{if draining.is_some(){break}thread::sleep(Duration::from_millis(250))}
 }
 log(json!({"status":"MAINTENANCE_COMPLETE","repaired":repaired,"qualityUpdates":quality_updates,"elapsedMs":start.elapsed().as_millis(),"rssBytes":rss()}));Ok(())
}
fn status(dir:&Path,root:&Path)->Result<()>{
 let db=warm(root,false)?;db.execute_batch("BEGIN")?;let m=meta(&db)?;let reader=Reader::open(dir)?;check_source(dir,&m,&reader)?;
 let src=source(dir)?;let(_,_,_,high)=head(&src)?;
 let(wallets,pending,dirty):(i64,i64,i64)=db.query_row("SELECT count(*),coalesce(sum(pending),0),coalesce(sum(dirty),0) FROM wallets",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
 let (groups,actual_dirty):(i64,i64)=db.query_row("SELECT count(*),coalesce(sum(dirty),0) FROM groups",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
 let(n,b):(i64,i64)=db.query_row("SELECT count(*),coalesce(sum(events),0) FROM batches",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
 let canonical:i64=src.query_row("SELECT count(*) FROM trade WHERE rowid<=?1",[m.rowid],|r|r.get(0))?;
 require(canonical==m.events&&dirty==actual_dirty,"warm population or dirty count mismatch")?;
 let(mut chain,archived_batches,archived_events,archived_bytes)=archived_prefix(root,&db,m.seed)?;{let mut q=db.prepare("SELECT from_rowid,through_rowid FROM batches ORDER BY through_rowid")?;let mut rs=q.query([])?;while let Some(r)=rs.next()?{require(r.get::<_,i64>(0)?==chain,"batch cursor discontinuity")?;chain=r.get(1)?;}}
 require(chain==m.rowid&&b+archived_events==m.events-src.query_row("SELECT count(*) FROM trade WHERE rowid<=?1",[m.seed],|r|r.get::<_,i64>(0))?,"batch terminal cursor or event count mismatch")?;
 log(json!({"version":VERSION,"status":"STATE_STATUS","seedRowid":m.seed,"rowid":m.rowid,"sourceHighRowid":high,"rowidDistance":high-m.rowid,"events":m.events,"canonicalPopulationExact":true,"wallets":wallets,"groups":groups,"dirtyGroups":dirty,"pendingQualityWallets":pending,"batches":n+archived_batches,"activeBatches":n,"archivedBatches":archived_batches,"archiveBytes":archived_bytes,"incrementalEvents":b+archived_events,"batchCursorContinuous":true,"seedReportSha256":m.seed_hash,"warmBytes":fs::metadata(root.join("wallet-state.sqlite"))?.len(),"coverageComplete":false,"netProfitVerified":false,"statisticalEdgeVerified":false,"executionReady":false}));Ok(())
}
fn stream_status(dir:&Path,root:&Path,mint:Option<&str>,quote:&str)->Result<()>{
 require(matches!(quote,"SOL"|"USDC"),"invalid quote")?;
 let db=warm(root,false)?;db.execute_batch("BEGIN")?;let m=meta(&db)?;let reader=Reader::open(dir)?;check_source(dir,&m,&reader)?;
 let(started,start_rowid,last)=rolling_meta(&db)?;let at=now();let stream=load_rolling(&db,&m,at)?;
 let src=source(dir)?;let(_,_,_,high)=head(&src)?;require(high>=m.rowid,"source rowid regressed")?;
 log(json!({"version":STREAM_VERSION,"status":"STREAM_STATUS","rowid":m.rowid,"sourceHighRowid":high,"rowidDistance":high-m.rowid,"firstStreamRowid":start_rowid,"startedAtMs":started,"lastPersistedAtMs":last,"warmupElapsedMs":at.saturating_sub(started),"rolling":stream.summary(),"token":mint.map(|x|stream.view(x,quote)),"scope":"AS_OF_QUERY_RECONSTRUCTION_OF_RETAINED_ADMITTED_FACTS","liveProcessVerified":false,"coverageComplete":false,"executionReady":false}));Ok(())
}
fn export(dir:&Path,root:&Path,sample:usize)->Result<()>{
 let db=warm(root,false)?;db.execute_batch("BEGIN")?;let m=meta(&db)?;let reader=Reader::open(dir)?;check_source(dir,&m,&reader)?;
 let mut out=BufWriter::with_capacity(256*1024,io::stdout().lock());
 let emit=|o:&mut BufWriter<_>,v:&Value|->Result<()>{serde_json::to_writer(&mut *o,v)?;writeln!(o)?;Ok(())};
 emit(&mut out,&json!({"type":"header","version":VERSION,"rowid":m.rowid,"seedRowid":m.seed,"cursor":m.cursor,"checkpointHash":m.hash,"seedReportSha256":m.seed_hash,"events":m.events,"sample":sample}))?;
 let sql=if sample==0{"SELECT wallet,excluded,rev,qrev,quality FROM wallets ORDER BY wallet"}else{"SELECT wallet,excluded,rev,qrev,quality FROM wallets ORDER BY rev DESC,wallet LIMIT ?1"};
 let mut stmt=db.prepare(sql)?;let mut rows=if sample==0{stmt.query([])?}else{stmt.query([sample as i64])?};let(mut n,mut events)=(0u64,0u64);
 while let Some(r)=rows.next()?{
  let w:String=r.get(0)?;let role:Option<String>=r.get(1)?;let rev:i64=r.get(2)?;let qrev:i64=r.get(3)?;let stored:Vec<u8>=r.get(4)?;let gs=load_wallet(&db,&w)?;
  let mut flows=BTreeMap::<String,Flow>::new();let mut positions=vec![];let mut outcomes=vec![];for(k,g)in &gs{flows.entry(k.quote.clone()).or_default().merge(&g.flow);positions.push(g.position(k));outcomes.extend(g.outcomes.iter().map(|x|x.wire(k)));}
  let count=flows.values().map(Flow::events).sum::<u64>();events+=count;n+=1;
  emit(&mut out,&json!({"type":"wallet","wallet":w,"observations":count,"rawFlows":flows.iter().map(|(k,v)|(k.clone(),v.wire())).collect::<BTreeMap<_,_>>(),"positions":positions,"outcomes":outcomes,"quality":quality(&w,role.as_deref(),&gs),"storedQuality":serde_json::from_slice::<Value>(&stored)?,"qualityCurrent":rev==qrev}))?;
 }
 emit(&mut out,&json!({"type":"end","wallets":n,"events":events}))?;out.flush()?;Ok(())
}
pub fn cli()->Result<()>{
 let a:Vec<String>=std::env::args().skip(1).collect();
 require(a.len()>=3,"usage: meme-wallet-hot seed DIRECTORY INDEX ROOT | run|maintain DIRECTORY ROOT [SECONDS=180;0=continuous] | status DIRECTORY ROOT | stream-status DIRECTORY ROOT [MINT [QUOTE=SOL]] | export DIRECTORY ROOT [SAMPLE=0]")?;
 let dir=PathBuf::from(&a[1]).canonicalize()?;
 match a[0].as_str(){
  "seed" if a.len()==4=>seed(&dir,&PathBuf::from(&a[2]).canonicalize()?,&PathBuf::from(&a[3])),
  "run"|"maintain" if a.len()<=4=>{let root=PathBuf::from(&a[2]).canonicalize()?;let seconds=a.get(3).map(|x|x.parse::<u64>()).transpose()?.unwrap_or(180);require(seconds<=86400,"duration out of bounds")?;if a[0]=="run"{run(&dir,&root,seconds,Monitor::new(true,false),None)}else{maintain(&dir,&root,seconds,Monitor::new(true,false),None)}},
  "status" if a.len()==3=>status(&dir,&PathBuf::from(&a[2]).canonicalize()?),
  "stream-status" if a.len()<=5=>stream_status(&dir,&PathBuf::from(&a[2]).canonicalize()?,a.get(3).map(String::as_str),a.get(4).map(String::as_str).unwrap_or("SOL")),
  "export" if a.len()<=4=>{let n=a.get(3).map(|x|x.parse::<usize>()).transpose()?.unwrap_or(0);require(n<=128,"sample cap exceeded")?;export(&dir,&PathBuf::from(&a[2]).canonicalize()?,n)},
  _=>Err("invalid command".into())
 }
}

// Linux advisory locks match the existing flock wrapper. Retained for the
// whole engine lifetime; no dependency or unsafe lockfile deletion.
#[cfg(target_os="linux")]
fn lock_worker(path:&Path)->Result<File>{
 use std::os::fd::AsRawFd;
 extern "C"{fn flock(fd:std::os::raw::c_int,operation:std::os::raw::c_int)->std::os::raw::c_int;}
 let f=fs::OpenOptions::new().create(true).read(true).write(true).truncate(false).open(path)?;
 if unsafe{flock(f.as_raw_fd(),2|4)}!=0{return Err(std::io::Error::last_os_error().into())}Ok(f)
}
#[cfg(not(target_os="linux"))]
fn lock_worker(_path:&Path)->Result<File>{Err("integrated wallet runtime requires Linux advisory locks".into())}
pub struct WorkerLocks{_observer:File,_maintenance:File}
pub fn prepare(dir:&Path,root:&Path)->Result<WorkerLocks>{
 let dir=dir.canonicalize()?;let root=root.canonicalize()?;require(!root.starts_with(&dir),"wallet state must be outside raw data root")?;
 let locks=WorkerLocks{_observer:lock_worker(&root.join("run.lock"))?,_maintenance:lock_worker(&root.join("maintain.lock"))?};
 let db=warm(&root,false)?;let m=meta(&db)?;let reader=Reader::open(&dir)?;check_source(&dir,&m,&reader)?;parity_gate(&root,&m)?;Ok(locks)
}
pub fn profile(root:&Path,wallet:&str)->Result<Option<Value>>{
 let db=warm(root,false)?;db.execute_batch("BEGIN")?;let m=meta(&db)?;
 let p:Option<(i64,i64,i64,Vec<u8>)>=db.query_row("SELECT rev,qrev,dirty,quality FROM wallets WHERE wallet=?1",[wallet],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
 Ok(p.map(|(rev,qrev,dirty,b)|->Result<Value>{let q:Value=serde_json::from_slice(&b)?;Ok(json!({"wallet":wallet,"rowid":m.rowid,"revision":rev,"qualityRevision":qrev,"qualityCurrent":rev==qrev&&dirty==0,"dirtyGroups":dirty,"quality":q,"netProfitVerified":false,"executionReady":false}))}).transpose()?)
}
#[cfg(test)]
mod integration_tests{
 use super::*;
 #[test]fn notification_is_coalesced_without_losing_highwater(){let m=Monitor::new(true,true);let g=m.generation();m.committed(12,100);m.committed(15,101);m.committed(14,102);assert_eq!(m.0.projection_rowid.load(Ordering::Acquire),15);m.wait(g);assert_eq!(m.0.wakeups.load(Ordering::Relaxed),1);assert_eq!(m.view(None,"SOL").unwrap()["healthy"],false);}
 #[test]fn archive_prefix_preserves_counts_and_detects_tampering(){
  let root=std::env::temp_dir().join(format!("meme-wallet-archive-test-{}-{}",std::process::id(),now()));
  fs::create_dir(&root).unwrap();
  let mut db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();db.execute_batch(ROLLING_SCHEMA).unwrap();
  db.execute("INSERT INTO meta VALUES(1,?1,'source','seed',10,?2,1,'hash',0,?2,1)",params![VERSION,10+ARCHIVE_TRIGGER]).unwrap();
  {let tx=db.transaction().unwrap();for i in 0..ARCHIVE_TRIGGER{tx.execute("INSERT INTO batches VALUES(?1,?2,1,'hash',1,1,?3)",params![11+i,10+i,&b"{}"[..]]).unwrap();}tx.commit().unwrap();}
  assert!(archive_batches(&root,&mut db).unwrap());
  let (last,count,events,bytes)=archived_prefix(&root,&db,10).unwrap();assert_eq!((last,count,events),(10+ARCHIVE_PAGE,ARCHIVE_PAGE,ARCHIVE_PAGE));assert!(bytes>0);
  assert_eq!(db.query_row("SELECT count(*) FROM batches",[],|r|r.get::<_,i64>(0)).unwrap(),ARCHIVE_TRIGGER-ARCHIVE_PAGE);
  let file:String=db.query_row("SELECT file FROM batch_archives",[],|r|r.get(0)).unwrap();let path=root.join("batch-archive").join(file);
  fs::write(path,b"corrupted").unwrap();assert!(archived_prefix(&root,&db,10).is_err());fs::remove_dir_all(root).unwrap();
 }
 #[cfg(target_os="linux")]
 #[test]fn engine_lock_excludes_manual_worker(){
  let root=std::env::temp_dir().join(format!("meme-wallet-lock-test-{}-{}",std::process::id(),now()));
  let f=lock_worker(&root).unwrap();assert!(lock_worker(&root).is_err());drop(f);let f=lock_worker(&root).unwrap();drop(f);fs::remove_file(root).unwrap();
 }
 #[test]fn disabled_monitor_stays_fail_closed(){let m=Monitor::default();m.committed(100,100);assert_eq!(m.view(None,"SOL").unwrap()["projectionNotifications"],0);assert_eq!(m.view(None,"SOL").unwrap()["current"],false);}
}
