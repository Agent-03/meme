//! Independent, bounded derived relationship index. No raw evidence duplication.
//! Canonical and native lanes have independent durable cursors.
use crate::{participant::{self as p,Entry,Result,VERSION,require},token_identity::key};
use meme_storage::archive::live::{Reader,EvidenceRead};
use rusqlite::{Connection,OpenFlags,OptionalExtension,TransactionBehavior,params};
use serde_json::{Value,json};
use sha2::{Sha256,Digest};
use std::{path::{Path,PathBuf},fs::{self,File},sync::{Arc,atomic::{AtomicBool,AtomicI64,Ordering}},thread,time::{Duration,Instant}};
use tokio::sync::watch;
const PAGE:i64=1024;
const ATTRIBUTION_SCHEMA:&str=r#"
CREATE TABLE IF NOT EXISTS attribution_meta(id INTEGER PRIMARY KEY CHECK(id=1),cursor INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS trade_actor(signature TEXT NOT NULL,wallet TEXT NOT NULL,slot INTEGER NOT NULL,first_rowid INTEGER NOT NULL,last_rowid INTEGER NOT NULL,buys INTEGER NOT NULL,sells INTEGER NOT NULL,PRIMARY KEY(signature,wallet,slot)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS actor_wallet_slot ON trade_actor(wallet,slot,signature);
CREATE INDEX IF NOT EXISTS actor_rowid ON trade_actor(last_rowid);
"#;
fn attribution_cursor(db:&Connection)->Result<i64>{Ok(db.query_row("SELECT cursor FROM attribution_meta WHERE id=1",[],|r|r.get(0))?)}
fn add_actor(db:&Connection,r:&Trade)->Result<()>{
 db.execute("INSERT INTO trade_actor VALUES(?1,?2,?3,?4,?4,?5,?6) ON CONFLICT(signature,wallet,slot) DO UPDATE SET last_rowid=excluded.last_rowid,buys=buys+excluded.buys,sells=sells+excluded.sells",params![r.sig,r.wallet,r.slot,r.rowid,i64::from(r.buy),i64::from(!r.buy)])?;Ok(())
}
fn advance_actor(db:&Connection,from:i64,to:i64)->Result<()>{
 require(db.execute("UPDATE attribution_meta SET cursor=?1 WHERE id=1 AND cursor=?2",params![to,from])?==1,"attribution cursor mismatch")?;Ok(())
}
// Offline additive migration: existing relationship witnesses remain untouched.
// Each page and cursor commit together. Restart resumes the missing suffix.
pub fn upgrade(dir:&Path,root:&Path)->Result<()>{
 let dir=dir.canonicalize()?;let root=root.canonicalize()?;require(!root.starts_with(&dir),"participant state inside source")?;
 let _a=lock(&root,"canonical")?;let _b=lock(&root,"native")?;
 let mut db=state(&root,true)?;let mut src=source(&dir)?;let reader=Reader::open(&dir)?;
 let mut m=meta(&db)?;ancestry(&dir,&m,&reader)?;let target=m.rowid;
 require(m.events<=5_000_000,"attribution event budget reached")?;
 {let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;tx.execute_batch(ATTRIBUTION_SCHEMA)?;tx.execute("INSERT OR IGNORE INTO attribution_meta VALUES(1,?1)",[m.start])?;tx.commit()?;}
 let mut cursor=attribution_cursor(&db)?;require(cursor>=m.start&&cursor<=target,"invalid attribution migration cursor")?;
 let mut pages=0;
 while cursor<target{
  m.rowid=cursor;let(c,h,_,rows)=read_page(&mut src,&m)?;require(reader.hash_at(c)?.as_deref()==Some(h.as_str()),"migration source anchor mismatch")?;
  let rows:Vec<_>=rows.into_iter().take_while(|r|r.rowid<=target).collect();require(!rows.is_empty(),"attribution migration ended early")?;
  let end=rows.last().unwrap().rowid;let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
  for r in &rows{add_actor(&tx,r)?;}advance_actor(&tx,cursor,end)?;tx.commit()?;cursor=end;pages+=1;
  require(fs::metadata(root.join("participant.sqlite-wal")).map(|x|x.len()).unwrap_or(0)<=512*1024*1024,"attribution WAL budget reached")?;
  if pages%100==0{log(json!({"status":"ATTRIBUTION_UPGRADE_PROGRESS","rowid":cursor,"target":target}));}
 }
 let total:i64=db.query_row("SELECT coalesce(sum(buys+sells),0) FROM trade_actor",[],|r|r.get(0))?;
 require(total==m.events,"attribution event conservation failed")?;
 log(json!({"status":"ATTRIBUTION_UPGRADE_COMPLETE","rowid":cursor,"events":total,"existingStatePreserved":true,"executionReady":false}));Ok(())
}
pub(crate) fn actor_state(root:&Path)->Result<Connection>{
 let db=state(root,false)?;db.execute_batch("BEGIN")?;require(attribution_cursor(&db)?==meta(&db)?.rowid,"attribution migration incomplete")?;Ok(db)
}

const SCHEMA:&str=r#"
CREATE TABLE meta(id INTEGER PRIMARY KEY CHECK(id=1),version TEXT NOT NULL,source TEXT NOT NULL,start_rowid INTEGER NOT NULL,rowid_cursor INTEGER NOT NULL,receipt_cursor INTEGER NOT NULL,receipt_hash TEXT NOT NULL,max_slot INTEGER NOT NULL,events INTEGER NOT NULL,late_buys INTEGER NOT NULL,crowded_groups INTEGER NOT NULL,sealed_groups INTEGER NOT NULL,pair_witnesses INTEGER NOT NULL,native_start INTEGER NOT NULL,native_cursor INTEGER NOT NULL,native_hash TEXT,native_rows INTEGER NOT NULL,native_refused INTEGER NOT NULL,native_duplicates INTEGER NOT NULL,native_conflicts INTEGER NOT NULL);
CREATE TABLE wallets(wallet TEXT PRIMARY KEY,buys INTEGER NOT NULL,sells INTEGER NOT NULL,first_slot INTEGER NOT NULL,last_slot INTEGER NOT NULL,declared_creator_trades INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE creator_registry(mint TEXT NOT NULL,creator TEXT NOT NULL,identity_slot INTEGER NOT NULL,first_rowid INTEGER NOT NULL,last_rowid INTEGER NOT NULL,first_receipt_cursor INTEGER NOT NULL,last_receipt_cursor INTEGER NOT NULL,PRIMARY KEY(mint,creator,identity_slot)) WITHOUT ROWID;
CREATE INDEX creator_by_wallet ON creator_registry(creator,mint);
CREATE TABLE open_group(slot INTEGER NOT NULL,mint TEXT NOT NULL,quote TEXT NOT NULL,crowded INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(slot,mint,quote)) WITHOUT ROWID;
CREATE TABLE open_member(slot INTEGER NOT NULL,mint TEXT NOT NULL,quote TEXT NOT NULL,wallet TEXT NOT NULL,signature TEXT NOT NULL,rowid_witness INTEGER NOT NULL,PRIMARY KEY(slot,mint,quote,wallet)) WITHOUT ROWID;
CREATE TABLE coentry(a TEXT NOT NULL,b TEXT NOT NULL,mint TEXT NOT NULL,quote TEXT NOT NULL,slot INTEGER NOT NULL,a_rowid INTEGER NOT NULL,b_rowid INTEGER NOT NULL,a_signature TEXT NOT NULL,b_signature TEXT NOT NULL,PRIMARY KEY(a,b,mint,quote,slot)) WITHOUT ROWID;
CREATE INDEX coentry_b ON coentry(b,a,slot);
CREATE INDEX coentry_mint ON coentry(mint,slot);
CREATE TABLE native_tx(signature TEXT PRIMARY KEY,slot INTEGER NOT NULL,receipt INTEGER NOT NULL,receipt_hash TEXT NOT NULL,fingerprint TEXT NOT NULL,payer TEXT NOT NULL,succeeded INTEGER NOT NULL,conflict INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE INDEX native_payer ON native_tx(payer,conflict);
CREATE TABLE native_signer(signature TEXT NOT NULL,wallet TEXT NOT NULL,PRIMARY KEY(signature,wallet)) WITHOUT ROWID;
CREATE INDEX signer_wallet ON native_signer(wallet,signature);
CREATE TABLE native_link(signature TEXT NOT NULL,kind TEXT NOT NULL,a TEXT NOT NULL,b TEXT NOT NULL,witness TEXT NOT NULL,amount TEXT,PRIMARY KEY(signature,kind,witness,a,b)) WITHOUT ROWID;
CREATE INDEX native_a ON native_link(a,kind,b);
CREATE INDEX native_b ON native_link(b,kind,a);
CREATE TABLE native_refusal(receipt INTEGER PRIMARY KEY,receipt_hash TEXT NOT NULL,reason TEXT NOT NULL);
CREATE TABLE native_conflict(receipt INTEGER PRIMARY KEY,signature TEXT NOT NULL,receipt_hash TEXT NOT NULL,fingerprint TEXT NOT NULL);
PRAGMA application_id=1297241420; PRAGMA user_version=1;
"#;
#[derive(Clone,Default)]
pub struct Monitor(Arc<Health>);
#[derive(Default)]
struct Health{canonical:AtomicBool,native:AtomicBool,failed:AtomicBool,canonical_at:AtomicI64,native_at:AtomicI64}
impl Monitor{
 pub fn status(&self)->Value{json!({"canonicalAlive":self.0.canonical.load(Ordering::Acquire),"nativeAlive":self.0.native.load(Ordering::Acquire),"failed":self.0.failed.load(Ordering::Acquire),"canonicalHeartbeatMs":self.0.canonical_at.load(Ordering::Acquire),"nativeHeartbeatMs":self.0.native_at.load(Ordering::Acquire)})}
 pub fn fail(&self){self.0.failed.store(true,Ordering::Release);}
}
struct Alive<'a>(&'a AtomicBool);
impl<'a> Alive<'a>{fn new(x:&'a AtomicBool)->Self{x.store(true,Ordering::Release);Self(x)}}
impl Drop for Alive<'_>{fn drop(&mut self){self.0.store(false,Ordering::Release)}}
fn now()->i64{crate::tokens::now()}
fn log(v:Value){println!("{}",v)}
fn source(dir:&Path)->Result<Connection>{
 let path=dir.join("meme-token-v1.sqlite");require(fs::symlink_metadata(&path)?.file_type().is_file(),"unsafe source")?;
 let db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;db.busy_timeout(Duration::from_secs(5))?;db.execute_batch("PRAGMA query_only=ON; PRAGMA cache_size=-65536;")?;
 require(db.pragma_query_value(None,"application_id",|r|r.get::<_,i64>(0))?==1297241397&&(5..=6).contains(&db.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0))?),"source schema mismatch")?;Ok(db)
}
fn state(root:&Path,write:bool)->Result<Connection>{
 let path=root.join("participant.sqlite");require(fs::symlink_metadata(&path)?.file_type().is_file(),"unsafe participant state")?;
 let db=Connection::open_with_flags(path,if write{OpenFlags::SQLITE_OPEN_READ_WRITE}else{OpenFlags::SQLITE_OPEN_READ_ONLY})?;db.busy_timeout(Duration::from_secs(10))?;db.execute_batch("PRAGMA cache_size=-32768;")?;
 if write{db.execute_batch("PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=2048; PRAGMA max_page_count=2097152;")?;}else{db.execute_batch("PRAGMA query_only=ON;")?;}
 require(db.pragma_query_value(None,"application_id",|r|r.get::<_,i64>(0))?==1297241420&&db.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0))?==1,"participant schema mismatch")?;Ok(db)
}
#[derive(Debug)]
struct Meta{source:String,start:i64,rowid:i64,cursor:i64,hash:String,max_slot:i64,events:i64,late:i64,crowded:i64,sealed:i64,pairs:i64,native_start:i64,native_cursor:i64,native_hash:Option<String>,native_rows:i64,refused:i64,duplicates:i64,conflicts:i64}
fn meta(db:&Connection)->Result<Meta>{
 let(v,m)=db.query_row("SELECT version,source,start_rowid,rowid_cursor,receipt_cursor,receipt_hash,max_slot,events,late_buys,crowded_groups,sealed_groups,pair_witnesses,native_start,native_cursor,native_hash,native_rows,native_refused,native_duplicates,native_conflicts FROM meta WHERE id=1",[],|r|Ok((r.get::<_,String>(0)?,Meta{source:r.get(1)?,start:r.get(2)?,rowid:r.get(3)?,cursor:r.get(4)?,hash:r.get(5)?,max_slot:r.get(6)?,events:r.get(7)?,late:r.get(8)?,crowded:r.get(9)?,sealed:r.get(10)?,pairs:r.get(11)?,native_start:r.get(12)?,native_cursor:r.get(13)?,native_hash:r.get(14)?,native_rows:r.get(15)?,refused:r.get(16)?,duplicates:r.get(17)?,conflicts:r.get(18)?})))?;
 require(v==VERSION&&m.start<=m.rowid&&m.native_start<=m.native_cursor,"invalid participant metadata")?;Ok(m)
}
fn head(db:&Connection)->Result<(i64,String,String,i64)>{
 let(c,h,s)=db.query_row("SELECT cursor,hash,source FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
 let high=db.query_row("SELECT coalesce(max(rowid),0) FROM trade",[],|r|r.get(0))?;Ok((c,h,s,high))
}
fn ancestry(dir:&Path,m:&Meta,reader:&Reader)->Result<()>{
 require(Path::new(&m.source)==dir.join("meme-rust-v1.sqlite")&&reader.hash_at(m.cursor)?.as_deref()==Some(m.hash.as_str()),"canonical anchor mismatch")?;
 if m.native_cursor>0{require(reader.hash_at(m.native_cursor)?==m.native_hash,"native anchor mismatch")?}Ok(())
}
pub fn init(dir:&Path,root:&Path,rows:i64,receipts:i64)->Result<()>{
 require((1..=2_000_000).contains(&rows)&&(1..=1_000_000).contains(&receipts)&&!root.exists(),"invalid new root or seed budget")?;
 let dir=dir.canonicalize()?;let parent=root.parent().ok_or("missing parent")?.canonicalize()?;require(!parent.starts_with(&dir),"state must be outside source")?;
 let src=source(&dir)?;src.execute_batch("BEGIN")?;let(c,h,s,high)=head(&src)?;let reader=Reader::open(&dir)?;
 require(c>0&&high>0&&Path::new(&s)==dir.join("meme-rust-v1.sqlite")&&reader.hash_at(c)?.as_deref()==Some(h.as_str()),"source checkpoint mismatch")?;
 let start=(high-rows).max(0);let native_start=(c-receipts).max(0);let nh=if native_start>0{Some(reader.hash_at(native_start)?.ok_or("missing native anchor")?)}else{None};src.execute_batch("COMMIT")?;
 fs::create_dir(root)?;let mut db=Connection::open(root.join("participant.sqlite"))?;
 db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA max_page_count=2097152;")?;let tx=db.transaction()?;tx.execute_batch(SCHEMA)?;
 tx.execute("INSERT INTO meta VALUES(1,?1,?2,?3,?3,?4,?5,-1,0,0,0,0,0,?6,?6,?7,0,0,0,0)",params![VERSION,s,start,c,h,native_start,nh])?;tx.execute_batch(ATTRIBUTION_SCHEMA)?;tx.execute("INSERT INTO attribution_meta VALUES(1,?1)",[start])?;tx.commit()?;File::open(root)?.sync_all()?;File::open(parent)?.sync_all()?;
 log(json!({"status":"INITIALIZED","version":VERSION,"startExclusiveRowid":start,"initialSourceHighRowid":high,"nativeStartExclusive":native_start,"initialReceiptCursor":c,"coverageComplete":false,"executionReady":false}));Ok(())
}
#[derive(Debug)]
struct Trade{rowid:i64,slot:i64,mint:String,quote:String,wallet:String,buy:bool,sig:String,creator:Option<String>,identity_slot:i64}
fn read_page(src:&mut Connection,m:&Meta)->Result<(i64,String,i64,Vec<Trade>)>{
 let tx=src.transaction()?;let(c,h,s,high)=head(&tx)?;require(s==m.source&&c>=m.cursor&&high>=m.rowid&&(c!=m.cursor||h==m.hash),"source regressed")?;
 let mut rows=vec![];
 {let mut q=tx.prepare("SELECT t.rowid,t.slot,t.mint,t.quote_symbol,t.wallet,t.side,e.signature,e.state,e.receipt_id,t.receipt_id,e.slot,e.ordinal,t.ordinal,e.chain_at,t.chain_at,e.received,t.received,k.creator,coalesce(k.identity_slot,0) FROM trade t LEFT JOIN event e ON e.key=t.key LEFT JOIN token k ON k.mint=t.mint WHERE t.rowid>?1 AND t.rowid<=?2 ORDER BY t.rowid LIMIT ?3")?;
 let mut rs=q.query(params![m.rowid,high,PAGE])?;while let Some(r)=rs.next()?{
 let rowid:i64=r.get(0)?;let slot:i64=r.get(1)?;let mint:String=r.get(2)?;let quote:String=r.get(3)?;let wallet:String=r.get(4)?;let side:String=r.get(5)?;let sig:String=r.get(6)?;
 require(slot>=0&&rowid>m.rowid&&matches!(quote.as_str(),"SOL"|"USDC")&&matches!(side.as_str(),"buy"|"sell")&&key(&mint).is_some()&&key(&wallet).is_some()&&sig.len()<=88&&bs58::decode(&sig).into_vec().is_ok_and(|v|v.len()==64)&&r.get::<_,String>(7)?=="TRADE"&&r.get::<_,i64>(8)?==r.get::<_,i64>(9)?&&r.get::<_,i64>(8)?<=c&&r.get::<_,i64>(10)?==slot&&r.get::<_,i64>(11)?==r.get::<_,i64>(12)?&&r.get::<_,i64>(13)?==r.get::<_,i64>(14)?&&r.get::<_,i64>(15)?==r.get::<_,i64>(16)?,"invalid canonical linkage")?;
 let creator=r.get::<_,Option<String>>(17)?.filter(|x|key(x).is_some());rows.push(Trade{rowid,slot,mint,quote,wallet,buy:side=="buy",sig,creator,identity_slot:r.get(18)?});
 }}
 tx.commit()?;Ok((c,h,high,rows))
}
fn add_trade(db:&Connection,r:&Trade,c:i64,max_slot:&mut i64,late:&mut i64)->Result<()>{
 *max_slot=(*max_slot).max(r.slot);
 let creator=r.creator.as_ref().filter(|_|r.identity_slot>0&&r.identity_slot<=r.slot);
 let own=creator.is_some_and(|x|x==&r.wallet);
 db.execute("INSERT INTO wallets VALUES(?1,?2,?3,?4,?4,?5) ON CONFLICT(wallet) DO UPDATE SET buys=buys+excluded.buys,sells=sells+excluded.sells,first_slot=min(first_slot,excluded.first_slot),last_slot=max(last_slot,excluded.last_slot),declared_creator_trades=declared_creator_trades+excluded.declared_creator_trades",params![r.wallet,i64::from(r.buy),i64::from(!r.buy),r.slot,i64::from(own)])?;
 if let Some(creator)=creator{db.execute("INSERT INTO creator_registry VALUES(?1,?2,?3,?4,?4,?5,?5) ON CONFLICT(mint,creator,identity_slot) DO UPDATE SET last_rowid=excluded.last_rowid,last_receipt_cursor=excluded.last_receipt_cursor",params![r.mint,creator,r.identity_slot,r.rowid,c])?;}
 if !r.buy{return Ok(())}
 // Slot watermark is based on observed canonical insertion order. Late
 // groups are excluded from timing research, not from participant totals.
 if r.slot<=*max_slot-p::SEAL_LAG{*late+=1;return Ok(())}
 db.execute("INSERT OR IGNORE INTO open_group(slot,mint,quote) VALUES(?1,?2,?3)",params![r.slot,r.mint,r.quote])?;
 let crowded:i64=db.query_row("SELECT crowded FROM open_group WHERE slot=?1 AND mint=?2 AND quote=?3",params![r.slot,r.mint,r.quote],|x|x.get(0))?;
 if crowded!=0{return Ok(())}
 db.execute("INSERT OR IGNORE INTO open_member VALUES(?1,?2,?3,?4,?5,?6)",params![r.slot,r.mint,r.quote,r.wallet,r.sig,r.rowid])?;
 let n:i64=db.query_row("SELECT count(*) FROM open_member WHERE slot=?1 AND mint=?2 AND quote=?3",params![r.slot,r.mint,r.quote],|x|x.get(0))?;
 if n>p::MAX_SLOT_MEMBERS as i64{db.execute("UPDATE open_group SET crowded=1 WHERE slot=?1 AND mint=?2 AND quote=?3",params![r.slot,r.mint,r.quote])?;db.execute("DELETE FROM open_member WHERE slot=?1 AND mint=?2 AND quote=?3",params![r.slot,r.mint,r.quote])?;}
 Ok(())
}
fn seal(db:&Connection,max_slot:i64)->Result<(i64,i64,i64)>{
 let cutoff=max_slot-p::SEAL_LAG;let mut groups=vec![];
 {let mut s=db.prepare("SELECT slot,mint,quote,crowded FROM open_group WHERE slot<=?1 ORDER BY slot,mint,quote LIMIT 20000")?;let mut rs=s.query([cutoff])?;while let Some(r)=rs.next()?{groups.push((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?));}}
 let(mut crowded,mut pairs)=(0i64,0i64);
 for(slot,mint,quote,overflow)in &groups{
  if *overflow!=0{crowded+=1;}else{
   let mut members=vec![];{let mut s=db.prepare("SELECT wallet,signature,rowid_witness FROM open_member WHERE slot=?1 AND mint=?2 AND quote=?3 ORDER BY wallet")?;let mut rs=s.query(params![slot,mint,quote])?;while let Some(r)=rs.next()?{members.push(Entry{wallet:r.get(0)?,signature:r.get(1)?,rowid:r.get(2)?});}}
   for(a,b)in p::pairs(&members)?{pairs+=db.execute("INSERT INTO coentry VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![a.wallet,b.wallet,mint,quote,slot,a.rowid,b.rowid,a.signature,b.signature])? as i64;}
  }
  db.execute("DELETE FROM open_member WHERE slot=?1 AND mint=?2 AND quote=?3",params![slot,mint,quote])?;
  db.execute("DELETE FROM open_group WHERE slot=?1 AND mint=?2 AND quote=?3",params![slot,mint,quote])?;
 }
 Ok((groups.len() as i64,crowded,pairs))
}
fn canonical_step(dir:&Path,src:&mut Connection,db:&mut Connection,reader:&Reader)->Result<bool>{
 let m=meta(db)?;let(c,h,_,rows)=read_page(src,&m)?;
 if rows.is_empty(){return Ok(false)}
 require(reader.hash_at(c)?.as_deref()==Some(h.as_str()),"new canonical checkpoint mismatch")?;
 let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;require(meta(&tx)?.rowid==m.rowid,"concurrent canonical writer")?;
 let mut max_slot=m.max_slot;let mut late=0;
 require(m.events+rows.len() as i64<=5_000_000,"attribution event capacity reached")?;
 require(attribution_cursor(&tx)?==m.rowid,"run offline attribution upgrade first")?;
 for r in &rows{add_trade(&tx,r,c,&mut max_slot,&mut late)?;add_actor(&tx,r)?;}
 let(sealed,crowded,pairs)=seal(&tx,max_slot)?;
 require(m.pairs+pairs<=5_000_000,"coentry witness capacity reached")?;
 let pending:i64=tx.query_row("SELECT count(*) FROM open_group",[],|r|r.get(0))?;require(pending<=100_000,"open group capacity reached")?;
 let end=rows.last().unwrap().rowid;advance_actor(&tx,m.rowid,end)?;
 tx.execute("UPDATE meta SET rowid_cursor=?1,receipt_cursor=?2,receipt_hash=?3,max_slot=?4,events=events+?5,late_buys=late_buys+?6,crowded_groups=crowded_groups+?7,sealed_groups=sealed_groups+?8,pair_witnesses=pair_witnesses+?9 WHERE id=1",params![end,c,h,max_slot,rows.len() as i64,late,crowded,sealed,pairs])?;
 tx.commit()?;let _=dir;Ok(true)
}
fn native_step(db:&mut Connection,reader:&Reader,through:i64)->Result<bool>{
 let m=meta(db)?;if m.native_cursor>=through{return Ok(false)}
 let rows=reader.receipts_after(m.native_cursor)?;require(!rows.is_empty(),"native archive ended early")?;
 let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;require(meta(&tx)?.native_cursor==m.native_cursor,"concurrent native writer")?;
 let(mut cursor,mut hash,mut admitted,mut refused,mut dup,mut conflicts)=(m.native_cursor,m.native_hash.clone(),0i64,0i64,0i64,0i64);
 for rec in rows.into_iter().take_while(|r|r.id<=through){
  require(rec.id==cursor+1,"native receipt discontinuity")?;cursor=rec.id;hash=Some(rec.hash.clone());
  if !matches!(rec.kind.as_str(),"transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction"){continue}
  let parsed=(||->Result<p::Native>{let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("missing native raw")?)?;let sig=rec.signature.as_deref().ok_or("missing signature")?;let slot=rec.slot.as_deref().ok_or("missing slot")?.parse()?;p::native(&raw["rawTransaction"],sig,slot)})();
  let x=match parsed{Ok(x)=>x,Err(_)=>{refused+=1;tx.execute("INSERT INTO native_refusal VALUES(?1,?2,'UNSUPPORTED_OR_INVALID_NATIVE_SHAPE')",params![rec.id,rec.hash])?;continue}};
  let fingerprint=hex::encode(Sha256::digest(serde_json::to_vec(&x)?));
  let previous:Option<String>=tx.query_row("SELECT fingerprint FROM native_tx WHERE signature=?1",[&x.signature],|r|r.get(0)).optional()?;
  if let Some(prev)=previous{
   if prev==fingerprint{dup+=1;}else{conflicts+=1;tx.execute("UPDATE native_tx SET conflict=1 WHERE signature=?1",[&x.signature])?;tx.execute("INSERT INTO native_conflict VALUES(?1,?2,?3,?4)",params![rec.id,x.signature,rec.hash,fingerprint])?;}
   continue
  }
  tx.execute("INSERT INTO native_tx VALUES(?1,?2,?3,?4,?5,?6,?7,0)",params![x.signature,x.slot,rec.id,rec.hash,fingerprint,x.payer,i64::from(x.succeeded)])?;
  for w in &x.signers{tx.execute("INSERT INTO native_signer VALUES(?1,?2)",params![x.signature,w])?;}
  for l in &x.links{tx.execute("INSERT INTO native_link VALUES(?1,?2,?3,?4,?5,?6)",params![x.signature,l.kind,l.a,l.b,l.witness,l.amount.map(|a|a.to_string())])?;}
  admitted+=1;
 }
 require(cursor>m.native_cursor&&reader.hash_at(cursor)?==hash,"native terminal checkpoint mismatch")?;
 require(m.native_rows+admitted<=1_000_000&&m.refused+refused<=1_000_000&&m.conflicts+conflicts<=1_000_000,"native witness capacity reached")?;
 tx.execute("UPDATE meta SET native_cursor=?1,native_hash=?2,native_rows=native_rows+?3,native_refused=native_refused+?4,native_duplicates=native_duplicates+?5,native_conflicts=native_conflicts+?6 WHERE id=1",params![cursor,hash,admitted,refused,dup,conflicts])?;tx.commit()?;Ok(true)
}
#[cfg(target_os="linux")]
fn lock(root:&Path,lane:&str)->Result<File>{
 use std::os::fd::AsRawFd;extern "C"{fn flock(fd:std::os::raw::c_int,op:std::os::raw::c_int)->std::os::raw::c_int;}
 let f=fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(root.join(format!("{lane}.lock")))?;
 require(unsafe{flock(f.as_raw_fd(),2|4)}==0,"participant worker already active")?;Ok(f)
}
#[cfg(not(target_os="linux"))]
fn lock(_root:&Path,_lane:&str)->Result<File>{Err("Linux lock required".into())}
pub fn validate(dir:&Path,root:&Path)->Result<()>{
 let dir=dir.canonicalize()?;let root=root.canonicalize()?;require(!root.starts_with(&dir),"participant state inside source")?;
 let db=state(&root,false)?;let m=meta(&db)?;require(attribution_cursor(&db)?==m.rowid,"run offline attribution upgrade first")?;ancestry(&dir,&m,&Reader::open(&dir)?)
}
pub fn run(dir:&Path,root:&Path,native:bool,seconds:u64,monitor:Monitor,stop:Option<watch::Receiver<bool>>)->Result<()>{
 let dir=dir.canonicalize()?;let root=root.canonicalize()?;let _lock=lock(&root,if native{"native"}else{"canonical"})?;
 let _alive=Alive::new(if native{&monitor.0.native}else{&monitor.0.canonical});let mut db=state(&root,true)?;let mut src=source(&dir)?;let reader=Reader::open(&dir)?;ancestry(&dir,&meta(&db)?,&reader)?;
 require(db.query_row("SELECT a.cursor=m.rowid_cursor FROM attribution_meta a JOIN meta m ON m.id=a.id WHERE a.id=1",[],|r|r.get::<_,bool>(0))?,"run offline attribution upgrade first")?;
 let start=Instant::now();let mut last=Instant::now();let mut steps=0u64;
 while (seconds==0||start.elapsed().as_secs()<seconds)&&!stop.as_ref().is_some_and(|s|*s.borrow()){
  require(fs::metadata(root.join("participant.sqlite-wal")).map(|x|x.len()).unwrap_or(0)<=512*1024*1024,"participant WAL budget reached")?;
  let progressed=if native{let(c,_,_,_)=head(&src)?;native_step(&mut db,&reader,c)?}else{canonical_step(&dir,&mut src,&mut db,&reader)?};
  if progressed{steps+=1}else{thread::sleep(Duration::from_millis(if native{1000}else{250}))}
  let at=now();if native{monitor.0.native_at.store(at,Ordering::Release)}else{monitor.0.canonical_at.store(at,Ordering::Release)}
  if last.elapsed()>=Duration::from_secs(5){let m=meta(&db)?;let(c,_,_,high)=head(&src)?;log(json!({"status":"PARTICIPANT_PROGRESS","lane":if native{"native"}else{"canonical"},"steps":steps,"rowid":m.rowid,"sourceRowid":high,"nativeCursor":m.native_cursor,"projectionCursor":c,"pairs":m.pairs,"nativeRows":m.native_rows,"lateBuys":m.late,"executionReady":false}));last=Instant::now();}
 }
 log(json!({"status":"PARTICIPANT_STOPPED","lane":if native{"native"}else{"canonical"},"steps":steps,"elapsedMs":start.elapsed().as_millis(),"executionReady":false}));Ok(())
}
pub fn status(dir:&Path,root:&Path,audit:bool)->Result<Value>{
 let dir=dir.canonicalize()?;let db=state(root,false)?;db.execute_batch("BEGIN")?;let m=meta(&db)?;let reader=Reader::open(&dir)?;ancestry(&dir,&m,&reader)?;
 let src=source(&dir)?;let(c,_,_,high)=head(&src)?;require(high>=m.rowid&&c>=m.native_cursor,"source regressed")?;
 let mut checks=Value::Null;
 if audit{
  let actor_total:i64=db.query_row("SELECT coalesce(sum(buys+sells),0) FROM trade_actor",[],|r|r.get(0))?;
  require(attribution_cursor(&db)?==m.rowid&&actor_total==m.events,"attribution count mismatch")?;
  let mut actor_sample=0i64;
  {let mut q=db.prepare("SELECT signature,wallet,slot,last_rowid FROM trade_actor ORDER BY last_rowid DESC LIMIT 128")?;let mut rs=q.query([])?;let mut v=src.prepare("SELECT e.signature,t.wallet,t.slot FROM trade t JOIN event e ON t.key=e.key WHERE t.rowid=?1")?;while let Some(r)=rs.next()?{let expected=(r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)?);let found=v.query_row([r.get::<_,i64>(3)?],|x|Ok((x.get::<_,String>(0)?,x.get::<_,String>(1)?,x.get::<_,i64>(2)?)))?;require(found==expected,"actor source witness mismatch")?;actor_sample+=1;}}
  let n:i64=src.query_row("SELECT count(*) FROM trade WHERE rowid>?1 AND rowid<=?2",params![m.start,m.rowid],|r|r.get(0))?;
  let w:i64=db.query_row("SELECT coalesce(sum(buys+sells),0) FROM wallets",[],|r|r.get(0))?;
  let pairs:i64=db.query_row("SELECT count(*) FROM coentry",[],|r|r.get(0))?;
  let native:i64=db.query_row("SELECT count(*) FROM native_tx",[],|r|r.get(0))?;
  let refused:i64=db.query_row("SELECT count(*) FROM native_refusal",[],|r|r.get(0))?;
  let conflicts:i64=db.query_row("SELECT count(*) FROM native_conflict",[],|r|r.get(0))?;
  let invalid:i64=db.query_row("SELECT count(*) FROM coentry WHERE a>=b OR a_signature=b_signature OR a_rowid<=?1 OR b_rowid<=?1 OR a_rowid>?2 OR b_rowid>?2",params![m.start,m.rowid],|r|r.get(0))?;
  require(n==m.events&&w==n&&pairs==m.pairs&&native==m.native_rows&&refused==m.refused&&conflicts==m.conflicts&&invalid==0,"participant population mismatch")?;
  // Independently re-read a deterministic recent sample of pair endpoints.
  let mut witnesses=0i64;
  {let mut q=db.prepare("SELECT a,b,mint,quote,slot,a_rowid,b_rowid,a_signature,b_signature FROM coentry ORDER BY slot DESC,a,b,mint,quote LIMIT 128")?;let mut rs=q.query([])?;
   let mut verify=src.prepare("SELECT t.wallet,t.mint,t.quote_symbol,t.slot,t.side,e.signature FROM trade t JOIN event e ON e.key=t.key WHERE t.rowid=?1")?;
   while let Some(r)=rs.next()?{let mint:String=r.get(2)?;let quote:String=r.get(3)?;let slot:i64=r.get(4)?;
    for(wi,ri,si)in [(0,5,7),(1,6,8)]{let expected=(r.get::<_,String>(wi)?,mint.clone(),quote.clone(),slot,"buy".to_owned(),r.get::<_,String>(si)?);
     let found=verify.query_row([r.get::<_,i64>(ri)?],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,String>(4)?,r.get::<_,String>(5)?)))?;require(found==expected,"coentry source witness mismatch")?;
    }witnesses+=1;
   }}
  let mut native_sample=0i64;
  {let mut q=db.prepare("SELECT signature,slot,receipt,receipt_hash,fingerprint FROM native_tx WHERE conflict=0 ORDER BY receipt DESC LIMIT 16")?;let mut rs=q.query([])?;
   while let Some(r)=rs.next()?{
    let sig:String=r.get(0)?;let slot:i64=r.get(1)?;let receipt:i64=r.get(2)?;let rh:String=r.get(3)?;let fingerprint:String=r.get(4)?;
    let rec=reader.receipts_after(receipt-1)?.into_iter().next().ok_or("missing sampled native receipt")?;
    require(rec.id==receipt&&rec.hash==rh&&rec.signature.as_deref()==Some(sig.as_str())&&rec.slot.as_deref().and_then(|v|v.parse::<i64>().ok())==Some(slot),"sample native receipt identity mismatch")?;
    let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("missing sampled native raw")?)?;
    let n=p::native(&raw["rawTransaction"],&sig,slot)?;
    require(hex::encode(Sha256::digest(serde_json::to_vec(&n)?))==fingerprint,"sample native fingerprint mismatch")?;
    let(mut actual,mut signers)=(Vec::new(),Vec::new());
    {let mut stmt=db.prepare("SELECT kind,a,b,witness,amount FROM native_link WHERE signature=?1")?;let mut rows=stmt.query([&sig])?;while let Some(x)=rows.next()?{actual.push(p::Link{kind:x.get(0)?,a:x.get(1)?,b:x.get(2)?,witness:x.get(3)?,amount:x.get::<_,Option<String>>(4)?.map(|v|v.parse::<u64>()).transpose()?});}}
    {let mut stmt=db.prepare("SELECT wallet FROM native_signer WHERE signature=?1 ORDER BY wallet")?;let mut rows=stmt.query([&sig])?;while let Some(x)=rows.next()?{signers.push(x.get::<_,String>(0)?);}}
    let(mut expected,mut expected_signers)=(n.links,n.signers);actual.sort();expected.sort();expected_signers.sort();
    let (payer,succeeded):(String,i64)=db.query_row("SELECT payer,succeeded FROM native_tx WHERE signature=?1",[&sig],|x|Ok((x.get(0)?,x.get(1)?)))?;
    require(actual==expected&&signers==expected_signers&&payer==n.payer&&succeeded==i64::from(n.succeeded),"sample native derived evidence mismatch")?;native_sample+=1;
   }}
  checks=json!({"attributionPopulationExact":true,"sampleActorWitnessesVerified":actor_sample,"sampleNativeTransactionsVerified":native_sample,"samplePairWitnessesVerified":witnesses,"canonicalPopulationExact":true,"walletCountConservation":true,"pairWitnessCountExact":true,"nativeInventoryExact":true,"sourceAnchorsVerified":true,"fullRelationshipReplayVerified":false});
 }
 Ok(json!({"version":VERSION,"attributionRowid":attribution_cursor(&db)?,"startExclusiveRowid":m.start,"rowid":m.rowid,"sourceHighRowid":high,"rowidDistance":high-m.rowid,"events":m.events,"maxObservedSlot":m.max_slot,"sealedThroughSlot":m.max_slot-p::SEAL_LAG,"lateBuyEventsExcludedFromTiming":m.late,"crowdedGroupsExcluded":m.crowded,"sealedGroups":m.sealed,"coentryWitnesses":m.pairs,"nativeStartExclusive":m.native_start,"nativeCursor":m.native_cursor,"nativeRowidDistance":c-m.native_cursor,"nativeUniqueTransactions":m.native_rows,"nativeRefused":m.refused,"nativeDuplicateObservations":m.duplicates,"nativeConflictObservations":m.conflicts,"archiveCheckpointHash":m.hash,"nativeCheckpointHash":m.native_hash,"audit":checks,"stateBytes":fs::metadata(root.join("participant.sqlite"))?.len(),"coverageComplete":false,"ownershipVerified":false,"executionReady":false}))
}
pub fn wallet(root:&Path,w:&str,limit:usize)->Result<Value>{
 require(key(w).is_some()&&(1..=100).contains(&limit),"invalid participant wallet query")?;
 let db=state(root,false)?;db.execute_batch("BEGIN")?;let m=meta(&db)?;
 let activity:Option<(i64,i64,i64,i64,i64)>=db.query_row("SELECT buys,sells,first_slot,last_slot,declared_creator_trades FROM wallets WHERE wallet=?1",[w],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional()?;
 let signer:i64=db.query_row("SELECT count(*) FROM native_signer s JOIN native_tx t ON t.signature=s.signature WHERE s.wallet=?1 AND t.conflict=0",[w],|r|r.get(0))?;
 let payer:i64=db.query_row("SELECT count(*) FROM native_tx WHERE payer=?1 AND conflict=0",[w],|r|r.get(0))?;
 let mut creators=vec![];{let mut q=db.prepare("SELECT mint,identity_slot,first_rowid,last_rowid,first_receipt_cursor,last_receipt_cursor FROM creator_registry WHERE creator=?1 ORDER BY last_rowid DESC LIMIT ?2")?;let mut rs=q.query(params![w,limit as i64])?;while let Some(r)=rs.next()?{creators.push(json!({"mint":r.get::<_,String>(0)?,"identitySlot":r.get::<_,i64>(1)?,"firstObservedRowid":r.get::<_,i64>(2)?,"lastObservedRowid":r.get::<_,i64>(3)?,"firstObservedReceiptCursor":r.get::<_,i64>(4)?,"lastObservedReceiptCursor":r.get::<_,i64>(5)?,"kind":"DECLARED_CREATOR_REGISTRY_OBSERVATION"}));}}
 let mut peers=vec![];{let mut q=db.prepare("SELECT peer,count(*),count(DISTINCT mint),min(slot),max(slot) FROM (SELECT b AS peer,mint,slot FROM coentry WHERE a=?1 UNION ALL SELECT a,mint,slot FROM coentry WHERE b=?1) GROUP BY peer ORDER BY count(*) DESC,peer LIMIT ?2")?;let mut rs=q.query(params![w,limit as i64])?;while let Some(r)=rs.next()?{peers.push(json!({"peer":r.get::<_,String>(0)?,"coentryWitnesses":r.get::<_,i64>(1)?,"distinctMints":r.get::<_,i64>(2)?,"firstSlot":r.get::<_,i64>(3)?,"lastSlot":r.get::<_,i64>(4)?,"kind":"SAME_SLOT_FIRST_BUY_DIFFERENT_SIGNATURES","coordinationVerified":false}));}}
 // Only observed successful SOL transfer sources, never inferred funding origins.
 let mut transfer_sources=vec![];
 {let mut q=db.prepare("SELECT l.a,count(DISTINCT l.signature),count(*),min(t.slot),max(t.slot) FROM native_link l JOIN native_tx t ON t.signature=l.signature WHERE l.b=?1 AND l.kind='OBSERVED_SOL_TRANSFER' AND t.conflict=0 GROUP BY l.a ORDER BY count(*) DESC,l.a LIMIT ?2")?;
 let mut rs=q.query(params![w,limit as i64])?;while let Some(r)=rs.next()?{
  let a:String=r.get(0)?;let fanout:i64=db.query_row("SELECT count(DISTINCT l.b) FROM native_link l JOIN native_tx t ON t.signature=l.signature WHERE l.a=?1 AND l.kind='OBSERVED_SOL_TRANSFER' AND t.conflict=0",[&a],|x|x.get(0))?;
  let mut recipients=vec![];if fanout<=64{
   let mut peers=db.prepare("SELECT l.b,count(DISTINCT l.signature) FROM native_link l JOIN native_tx t ON t.signature=l.signature WHERE l.a=?1 AND l.b<>?2 AND l.kind='OBSERVED_SOL_TRANSFER' AND t.conflict=0 GROUP BY l.b ORDER BY count(DISTINCT l.signature) DESC,l.b LIMIT ?3")?;
   let mut rows=peers.query(params![a,w,limit as i64])?;while let Some(x)=rows.next()?{recipients.push(json!({"wallet":x.get::<_,String>(0)?,"transactions":x.get::<_,i64>(1)?}));}
  }
  transfer_sources.push(json!({"source":a,"transactionsToWallet":r.get::<_,i64>(1)?,"transfersToWallet":r.get::<_,i64>(2)?,"firstSlot":r.get::<_,i64>(3)?,"lastSlot":r.get::<_,i64>(4)?,"observedRecipientFanout":fanout,"highFanoutExpansionSuppressed":fanout>64,"otherObservedRecipients":recipients,"fundingOriginVerified":false,"commonOwnershipVerified":false}));
 }}
 let mut links=vec![];{let mut q=db.prepare("SELECT l.kind,l.a,l.b,l.signature,l.witness,l.amount,t.slot,t.receipt,t.receipt_hash,t.succeeded FROM native_link l JOIN native_tx t ON t.signature=l.signature WHERE (l.a=?1 OR l.b=?1) AND t.conflict=0 ORDER BY t.receipt DESC,l.signature,l.witness LIMIT ?2")?;let mut rs=q.query(params![w,limit as i64])?;while let Some(r)=rs.next()?{links.push(json!({"kind":r.get::<_,String>(0)?,"from":r.get::<_,String>(1)?,"to":r.get::<_,String>(2)?,"signature":r.get::<_,String>(3)?,"instructionWitness":r.get::<_,String>(4)?,"lamports":r.get::<_,Option<String>>(5)?,"slot":r.get::<_,i64>(6)?,"receipt":r.get::<_,i64>(7)?,"receiptHash":r.get::<_,String>(8)?,"transactionSucceeded":r.get::<_,i64>(9)?!=0}));}}
 Ok(json!({"version":VERSION,"wallet":w,"canonicalRowid":m.rowid,"nativeReceiptCursor":m.native_cursor,"activity":activity.map(|(b,s,f,l,c)|json!({"buys":b,"sells":s,"firstSlot":f,"lastSlot":l,"declaredCreatorTrades":c})),"observedNativeSignedTransactions":signer,"observedNativePayerTransactions":payer,"declaredCreatorLinks":creators,"coentryPeers":peers,"observedSolTransferSources":transfer_sources,"nativeLinks":links,"limitPerSection":limit,"coverageComplete":false,"ownershipVerified":false,"independentOwnersVerified":false,"executionReady":false}))
}
pub fn token(root:&Path,mint:&str,limit:usize)->Result<Value>{
 require(key(mint).is_some()&&(1..=100).contains(&limit),"invalid participant token query")?;
 let db=state(root,false)?;db.execute_batch("BEGIN")?;let m=meta(&db)?;
 let mut creators=vec![];{let mut q=db.prepare("SELECT creator,identity_slot,first_rowid,last_rowid FROM creator_registry WHERE mint=?1 ORDER BY last_rowid DESC LIMIT ?2")?;let mut rs=q.query(params![mint,limit as i64])?;while let Some(r)=rs.next()?{creators.push(json!({"creator":r.get::<_,String>(0)?,"identitySlot":r.get::<_,i64>(1)?,"firstObservedRowid":r.get::<_,i64>(2)?,"lastObservedRowid":r.get::<_,i64>(3)?}));}}
 let mut pairs=vec![];{let mut q=db.prepare("SELECT a,b,quote,count(*),min(slot),max(slot) FROM coentry WHERE mint=?1 GROUP BY a,b,quote ORDER BY count(*) DESC,a,b,quote LIMIT ?2")?;let mut rs=q.query(params![mint,limit as i64])?;while let Some(r)=rs.next()?{pairs.push(json!({"a":r.get::<_,String>(0)?,"b":r.get::<_,String>(1)?,"quote":r.get::<_,String>(2)?,"witnesses":r.get::<_,i64>(3)?,"firstSlot":r.get::<_,i64>(4)?,"lastSlot":r.get::<_,i64>(5)?}));}}
 Ok(json!({"version":VERSION,"mint":mint,"canonicalRowid":m.rowid,"sealedThroughSlot":m.max_slot-p::SEAL_LAG,"declaredCreatorRegistryObservations":creators,"sameSlotCoentryPairs":pairs,"coverageComplete":false,"ownershipVerified":false,"executionReady":false}))
}
pub fn cli()->Result<()>{
 let a:Vec<String>=std::env::args().skip(1).collect();require(a.len()>=3,"usage: meme-participant init DIRECTORY ROOT [ROWS=500000] [RECEIPTS=500000] | canonical|native DIRECTORY ROOT [SECONDS=180] | status|audit DIRECTORY ROOT | wallet DIRECTORY ROOT ADDRESS [LIMIT=20]")?;
 let dir=PathBuf::from(&a[1]).canonicalize()?;let root=PathBuf::from(&a[2]);
 match a[0].as_str(){
 "inventory" if a.len()==3=>{validate(&dir,&root)?;log(crate::participant_assessment::inventory(&root)?);Ok(())},
 "assessment" if a.len()==4=>{validate(&dir,&root)?;log(crate::participant_assessment::wallet(&root,&a[3])?);Ok(())},
 "relationship" if a.len()==5=>{validate(&dir,&root)?;log(crate::participant_assessment::relationship(&root,&a[3],&a[4])?);Ok(())},
 "upgrade" if a.len()==3=>upgrade(&dir,&root),
 "init" if a.len()<=5=>init(&dir,&root,a.get(3).map(|x|x.parse()).transpose()?.unwrap_or(500000),a.get(4).map(|x|x.parse()).transpose()?.unwrap_or(500000)),
 "canonical"|"native" if a.len()<=4=>run(&dir,&root,a[0]=="native",a.get(3).map(|x|x.parse()).transpose()?.unwrap_or(180),Monitor::default(),None),
 "status"|"audit" if a.len()==3=>{log(status(&dir,&root,a[0]=="audit")?);Ok(())},
 "token" if (4..=5).contains(&a.len())=>{validate(&dir,&root)?;log(token(&root,&a[3],a.get(4).map(|x|x.parse()).transpose()?.unwrap_or(20))?);Ok(())},
 "wallet" if (4..=5).contains(&a.len())=>{validate(&dir,&root)?;log(wallet(&root,&a[3],a.get(4).map(|x|x.parse()).transpose()?.unwrap_or(20))?);Ok(())},
 _=>Err("invalid participant command".into())
 }
}

#[cfg(test)]
mod tests{
 use super::*;
 fn k(n:u8)->String{bs58::encode([n;32]).into_string()}
 fn trade(id:i64,slot:i64,w:u8,s:u8)->Trade{Trade{rowid:id,slot,mint:k(10),quote:"SOL".into(),wallet:k(w),buy:true,sig:bs58::encode([s;64]).into_string(),creator:Some(k(1)),identity_slot:1}}
 #[test]fn durable_slot_group_seals_once_and_excludes_late_buy(){
  let db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();let(mut max,mut late)=(-1,0);
  add_trade(&db,&trade(1,100,1,1),10,&mut max,&mut late).unwrap();add_trade(&db,&trade(2,100,2,2),10,&mut max,&mut late).unwrap();
  assert_eq!(seal(&db,max).unwrap(),(0,0,0));add_trade(&db,&trade(3,164,3,3),10,&mut max,&mut late).unwrap();
  assert_eq!(seal(&db,max).unwrap(),(1,0,1));assert_eq!(seal(&db,max).unwrap(),(0,0,0));
  add_trade(&db,&trade(4,100,4,4),10,&mut max,&mut late).unwrap();assert_eq!(late,1);
  assert_eq!(db.query_row("SELECT sum(buys) FROM wallets",[],|r|r.get::<_,i64>(0)).unwrap(),4);
  assert_eq!(db.query_row("SELECT count(*) FROM coentry",[],|r|r.get::<_,i64>(0)).unwrap(),1);
 }
 #[test]fn crowded_group_cannot_emit_partial_edges(){
  let db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();let(mut max,mut late)=(-1,0);
  for i in 1..=9{add_trade(&db,&trade(i,100,i as u8,i as u8),10,&mut max,&mut late).unwrap();}
  assert_eq!(seal(&db,164).unwrap(),(1,1,0));assert_eq!(db.query_row("SELECT count(*) FROM coentry",[],|r|r.get::<_,i64>(0)).unwrap(),0);
 }
}
