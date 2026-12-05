//! Durable derived token index. Source DB is read-only; checkpoint and projection
//! advance atomically. Confirmed evidence is provisional, not finalized coverage.
use crate::token_identity as ident;
mod migration_recovery;
mod swap_recovery;
pub use swap_recovery::{repair as repair_swap_receipts,repair_range as repair_swap_range};
pub use migration_recovery::repair as repair_migration_receipts;
use meme_storage::{DB_NAME,archive::live::{Reader as EvidenceReader,EvidenceRead}};
use rusqlite::{params,Connection,OpenFlags,OptionalExtension,Transaction};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest,Sha256};
use std::{collections::HashMap,path::Path,sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}},time::{Duration,SystemTime,UNIX_EPOCH,Instant}};
use tokio::sync::watch;
const INDEX:&str="meme-token-v1.sqlite";
const APP:i64=0x4d525535;
const SCHEMA:&str=r#"
CREATE TABLE checkpoint(id INTEGER PRIMARY KEY CHECK(id=1),cursor INTEGER NOT NULL,hash TEXT,source TEXT NOT NULL);
CREATE TABLE signature_slots(signature TEXT PRIMARY KEY,slot INTEGER NOT NULL);
CREATE TABLE truncated_recovery_resolved(signature TEXT NOT NULL,slot INTEGER NOT NULL,receipt_id INTEGER NOT NULL,PRIMARY KEY(signature,slot));
CREATE TABLE token(mint TEXT PRIMARY KEY,curve TEXT,creator TEXT,quote TEXT,supply TEXT,mint_supply TEXT,name TEXT,symbol TEXT,uri TEXT,image TEXT,
 identity_slot INTEGER NOT NULL DEFAULT 0,launch_at INTEGER,complete_slot INTEGER,pool TEXT,identity_source TEXT,last_seen INTEGER NOT NULL DEFAULT 0);
CREATE TABLE pool(address TEXT PRIMARY KEY,mint TEXT NOT NULL,quote TEXT NOT NULL,slot INTEGER NOT NULL);
CREATE TABLE oracle(symbol TEXT NOT NULL,published INTEGER NOT NULL,received INTEGER NOT NULL,price REAL NOT NULL,PRIMARY KEY(symbol,published,received));
CREATE TABLE event(key TEXT PRIMARY KEY,receipt_id INTEGER NOT NULL,signature TEXT NOT NULL,slot INTEGER NOT NULL,ordinal INTEGER NOT NULL,
 program TEXT NOT NULL,name TEXT NOT NULL,body TEXT NOT NULL,received INTEGER NOT NULL,chain_at INTEGER NOT NULL,state TEXT NOT NULL,dependency TEXT);
CREATE INDEX event_pending ON event(dependency,state,receipt_id);
CREATE TABLE trade(key TEXT PRIMARY KEY REFERENCES event(key),mint TEXT NOT NULL,pair TEXT NOT NULL,side TEXT NOT NULL,wallet TEXT NOT NULL,
 chain_at INTEGER NOT NULL,received INTEGER NOT NULL,slot INTEGER NOT NULL,base_raw TEXT NOT NULL,quote_raw TEXT NOT NULL,quote_symbol TEXT NOT NULL,
 price_quote REAL NOT NULL,quote_reserve REAL,usd REAL,oracle_published INTEGER,price_kind TEXT NOT NULL,receipt_id INTEGER NOT NULL,ordinal INTEGER NOT NULL);
CREATE INDEX trade_mint_time ON trade(mint,chain_at);
CREATE INDEX token_recent ON token(last_seen DESC,mint);
CREATE INDEX trade_latest ON trade(mint,slot DESC,chain_at DESC,receipt_id DESC,ordinal DESC);
CREATE INDEX trade_time ON trade(chain_at,mint);
CREATE TABLE recovery(kind TEXT NOT NULL,key TEXT NOT NULL,uri TEXT,next_at INTEGER NOT NULL DEFAULT 0,priority INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(kind,key));
CREATE INDEX recovery_due ON recovery(kind,next_at,priority DESC);
CREATE TABLE counters(name TEXT PRIMARY KEY,n INTEGER NOT NULL);
PRAGMA application_id=1297241397;
PRAGMA user_version=1;
"#;
const MIGRATION_2:&str=r#"
ALTER TABLE token ADD COLUMN supply_read_at INTEGER;
ALTER TABLE token ADD COLUMN supply_read_slot INTEGER;
CREATE TABLE vault_snapshot(pool TEXT PRIMARY KEY,base_raw TEXT NOT NULL,quote_raw TEXT NOT NULL,slot INTEGER NOT NULL,received INTEGER NOT NULL);
CREATE INDEX pending_recent ON event(state,dependency,chain_at);
CREATE INDEX recovery_priority ON recovery(kind,priority DESC,next_at);
PRAGMA user_version=2;
"#;
const MIGRATION_3:&str=r#"
CREATE TABLE event_state_count(state TEXT PRIMARY KEY,n INTEGER NOT NULL CHECK(n>=0));
INSERT INTO event_state_count SELECT state,count(*) FROM event GROUP BY state;
CREATE TRIGGER event_state_insert AFTER INSERT ON event BEGIN
 INSERT INTO event_state_count VALUES(new.state,1) ON CONFLICT(state) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER event_state_update AFTER UPDATE OF state ON event WHEN old.state!=new.state BEGIN
 UPDATE event_state_count SET n=n-1 WHERE state=old.state;
 INSERT INTO event_state_count VALUES(new.state,1) ON CONFLICT(state) DO UPDATE SET n=n+1;
END;
CREATE INDEX pool_mint ON pool(mint,slot);
PRAGMA user_version=3;
"#;
const MIGRATION_4:&str=r#"
ALTER TABLE recovery ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE recovery ADD COLUMN last_reason TEXT;
PRAGMA user_version=4;
"#;
const MIGRATION_6:&str=r#"
CREATE TABLE risk_evidence_meta(id INTEGER PRIMARY KEY CHECK(id=1),baseline_cursor INTEGER NOT NULL,baseline_hash TEXT,initialized_at_ms INTEGER NOT NULL);
INSERT INTO risk_evidence_meta SELECT 1,cursor,hash,0 FROM checkpoint WHERE id=1;
CREATE TABLE vault_history(receipt_id INTEGER PRIMARY KEY,pool TEXT NOT NULL,mint TEXT NOT NULL,quote TEXT NOT NULL,
 base_raw TEXT NOT NULL,quote_raw TEXT NOT NULL,slot INTEGER NOT NULL,received INTEGER NOT NULL);
CREATE INDEX vault_history_pool_time ON vault_history(pool,received,slot,receipt_id);
CREATE INDEX vault_history_mint_time ON vault_history(mint,received,slot,receipt_id);
PRAGMA user_version=6;
"#;
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
pub fn now()->i64{SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis().min(i64::MAX as u128) as i64}
#[derive(Clone,Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Window {
    pub buys:u64,pub sells:u64,pub unique_buyers:u64,pub unique_sellers:u64,
    pub observed_priced_volume_usd:f64,pub volume_usd:Option<f64>,pub unpriced_trades:u64,
}
#[derive(Clone,Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Token {
    pub mint:String,pub name:Option<String>,pub symbol:Option<String>,pub creator:Option<String>,
    pub metadata_uri:Option<String>,pub image_url:Option<String>,pub lifecycle:String,pub pair:String,
    pub launch_at:Option<i64>,pub last_seen_at:i64,pub identity_source:Option<String>,pub quote_symbol:String,
    pub launch_supply_raw:Option<String>,pub mint_supply_raw:Option<String>,
    pub price_usd:Option<f64>,pub fdv_usd:Option<f64>,pub market_cap_usd:Option<f64>,
    pub fdv_source:Option<&'static str>,pub current_supply_value_usd:Option<f64>,pub supply_read_at_ms:Option<i64>,pub liquidity_source:Option<&'static str>,pub liquidity_read_at_ms:Option<i64>,pub rejection_reasons:Vec<&'static str>,
    pub liquidity_usd:Option<f64>,pub quote_reserve_usd:Option<f64>,pub price_kind:String,
    pub price_stale:bool,pub windows:HashMap<&'static str,Window>,pub active:bool,pub change_5m_pct:Option<f64>,
    pub coverage_complete:bool,pub rug_safety_verified:bool,
}
#[derive(Clone,Debug,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ProjectionStage{pub samples:u64,pub total_ms:f64,pub max_ms:f64,pub buckets:[u64;11]}
impl ProjectionStage{
    fn record(&mut self,start:Instant){
        let ms=start.elapsed().as_secs_f64()*1000.0;
        let i=[1.0,5.0,10.0,25.0,50.0,100.0,250.0,500.0,1000.0,5000.0].iter().position(|b|ms<=*b).unwrap_or(10);
        self.samples+=1;self.total_ms+=ms;self.max_ms=self.max_ms.max(ms);self.buckets[i]+=1;
    }
}
#[derive(Clone,Debug,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ProjectionWriter{
    pub committed_cursor:i64,pub last_commit_at_ms:i64,pub receipts_applied:u64,pub transactions:u64,
    pub source_read:ProjectionStage,pub apply:ProjectionStage,pub commit:ProjectionStage,pub maintenance:ProjectionStage,
}
#[derive(Clone,Debug,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ProjectionCheckpoint{
    pub runs:u64,pub errors:u64,pub busy:u64,pub wal_bytes:u64,pub log_frames:i64,pub checkpointed_frames:i64,pub pending_frames:i64,
    pub duration:ProjectionStage,
}
#[derive(Clone,Debug,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ProjectionProgress{pub writer:ProjectionWriter,pub checkpoint:ProjectionCheckpoint}
#[derive(Clone,Debug,Serialize,Default)]
#[serde(rename_all="camelCase")]
pub struct Status {
    pub projection_progress:ProjectionProgress,
    pub healthy:bool,pub cursor:i64,pub source_high_water:i64,pub lag_receipts:i64,pub indexed_tokens:u64,pub indexed_trades:u64,
    pub pending_events:u64,pub recovery_jobs:u64,pub visible_tokens:usize,pub qualified_tokens:usize,pub counters:HashMap<String,u64>,
    pub snapshot_at_ms:i64,pub last_error:Option<&'static str>,pub coverage_complete:bool,
    pub rejection_counts:HashMap<String,u64>,pub recovery_by_kind:HashMap<String,u64>,pub snapshot_ms:f64,pub event_states:HashMap<String,u64>,pub recovery_retry_reasons:HashMap<String,u64>,pub due_recovery_jobs:u64,
}
#[derive(Clone,Debug)]
pub struct Job{pub kind:String,pub key:String,pub uri:Option<String>,pub priority:i64}
#[derive(Default)]
struct Snapshot{status:Status,tokens:Vec<Token>,jobs:Vec<Job>}
#[derive(Clone,Default)]
pub struct Monitor(Arc<Mutex<Snapshot>>,Arc<Mutex<ProjectionProgress>>);
impl Monitor{
    pub fn status(&self)->Status{let mut s=self.0.lock().unwrap_or_else(|p|p.into_inner()).status.clone();s.projection_progress=self.1.lock().unwrap_or_else(|p|p.into_inner()).clone();s}
    fn publish_writer(&self,w:&ProjectionWriter){self.1.lock().unwrap_or_else(|p|p.into_inner()).writer=w.clone();}
    pub fn tokens(&self)->Vec<Token>{self.0.lock().unwrap_or_else(|p|p.into_inner()).tokens.clone()}
    // One publication supplies both lists and their qualification counts.
    pub fn token_snapshot(&self)->(Status,Vec<Token>){let(mut status,list)={let s=self.0.lock().unwrap_or_else(|p|p.into_inner());(s.status.clone(),s.tokens.clone())};status.projection_progress=self.1.lock().unwrap_or_else(|p|p.into_inner()).clone();(status,list)}
    pub fn jobs(&self)->Vec<Job>{let snapshot=self.0.lock().unwrap_or_else(|p|p.into_inner());if snapshot.status.healthy{snapshot.jobs.clone()}else{vec![]}}
    fn publish(&self,s:Snapshot){*self.0.lock().unwrap_or_else(|p|p.into_inner())=s;}
    pub fn failed(&self){let mut s=self.0.lock().unwrap_or_else(|p|p.into_inner());s.status.healthy=false;s.status.last_error=Some("TOKEN_INDEX_FAILED");}
}
fn bump(tx:&Transaction<'_>,name:&str,n:u64)->Result<()>{
    tx.prepare_cached("INSERT INTO counters VALUES(?1,?2) ON CONFLICT(name) DO UPDATE SET n=n+excluded.n")?.execute(params![name,n])?;Ok(())
}
fn recover(tx:&Transaction<'_>,kind:&str,key:&str,uri:Option<&str>,priority:i64)->Result<()>{
    tx.prepare_cached("INSERT INTO recovery(kind,key,uri,priority) VALUES(?1,?2,?3,?4) ON CONFLICT(kind,key) DO UPDATE SET uri=excluded.uri,priority=max(recovery.priority,excluded.priority),next_at=CASE WHEN recovery.uri IS NOT excluded.uri THEN 0 ELSE recovery.next_at END,attempts=CASE WHEN recovery.uri IS NOT excluded.uri THEN 0 ELSE recovery.attempts END,last_reason=CASE WHEN recovery.uri IS NOT excluded.uri THEN NULL ELSE recovery.last_reason END WHERE recovery.uri IS NOT excluded.uri OR recovery.priority<excluded.priority")?.execute(params![kind,key,uri,priority])?;Ok(())
}
fn retry(tx:&Transaction<'_>,kind:&str,key:&str,at:i64,reason:&str)->Result<()>{
    // Persist exponential retry backoff. A provider outage or noncanonical
    // account cannot generate a hot retry loop on every new observation.
    let attempts:Option<i64>=tx.query_row("SELECT attempts FROM recovery WHERE kind=?1 AND key=?2",params![kind,key],|r|r.get(0)).optional()?;
    if let Some(n)=attempts{
        let base=match kind{"metadata"=>60_000,"vaults"=>30_000,_=>120_000};
        let delay=(base*2_i64.pow(n.clamp(0,5) as u32)).min(3_600_000);
        tx.execute("UPDATE recovery SET next_at=?3,attempts=min(attempts+1,32),last_reason=?4 WHERE kind=?1 AND key=?2",params![kind,key,at+delay,reason])?;
    }
    Ok(())
}
fn remove_job(tx:&Transaction<'_>,kind:&str,key:&str)->Result<()>{tx.execute("DELETE FROM recovery WHERE kind=?1 AND key=?2",params![kind,key])?;Ok(())}
fn strf<'a>(v:&'a Value,k:&str)->Option<&'a str>{v[k].as_str()}
fn pk<'a>(v:&'a Value,k:&str)->Option<&'a str>{let s=strf(v,k)?;ident::key(s)?;Some(s)}
fn amt(v:&Value,k:&str)->Option<u64>{strf(v,k)?.parse().ok()}
fn positive(v:&Value,k:&str)->Option<u64>{amt(v,k).filter(|n|*n>0)}
fn stamp(f:&Value,received:i64)->Option<i64>{let t=strf(f,"timestamp")?.parse::<i64>().ok()?.checked_mul(1000)?;if t<=0||t>received{return None;}Some(t)}
fn field(v:&Value,k:&str)->Option<String>{strf(v,k).filter(|s|!s.is_empty()&&s.len()<=1024).map(str::to_owned)}
fn sql_err(msg:&str)->Box<dyn std::error::Error+Send+Sync>{std::io::Error::other(msg).into()}
fn safe_path(p:&Path)->Result<bool>{
    match std::fs::symlink_metadata(p){
        Ok(m)=>{if !m.is_file()||m.file_type().is_symlink(){return Err(sql_err("unsafe index path"));}
            #[cfg(unix)]{use std::os::unix::fs::MetadataExt;if m.nlink()!=1{return Err(sql_err("linked index path"));}}
            Ok(true)},
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(false),Err(e)=>Err(e.into()),
    }
}
fn open(directory:&Path)->Result<(EvidenceReader,Connection)>{
    let source_path=directory.join(DB_NAME).canonicalize()?;
    let source=EvidenceReader::open(directory)?;
    let path=directory.join(INDEX);let exists=safe_path(&path)?;
    for suffix in ["-wal","-shm","-journal"]{if safe_path(&directory.join(format!("{INDEX}{suffix}")))?&&!exists{return Err(sql_err("orphan index sidecar"));}}
    let mut db=Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    let id:i64=db.pragma_query_value(None,"application_id",|r|r.get(0))?;
    let v:i64=db.pragma_query_value(None,"user_version",|r|r.get(0))?;
    if exists{
        if id!=APP||!(1..=6).contains(&v){return Err(sql_err("foreign token index"));}
    }else{
        let tx=db.transaction()?;tx.execute_batch(SCHEMA)?;
        tx.execute("INSERT INTO checkpoint VALUES(1,0,NULL,?1)",[source_path.to_string_lossy().as_ref()])?;tx.commit()?;
    }
    let mode:String=db.query_row("PRAGMA journal_mode=WAL",[],|r|r.get(0))?;
    if !mode.eq_ignore_ascii_case("wal"){return Err(sql_err("token WAL unavailable"));}
    db.execute_batch("PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA wal_autocheckpoint=32768; PRAGMA journal_size_limit=67108864;")?;
    let (cursor,hash,path):(i64,Option<String>,String)=db.query_row("SELECT cursor,hash,source FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    if path!=source_path.to_string_lossy(){return Err(sql_err("token index source changed"));}
    if cursor>0 {
        let actual=source.hash_at(cursor)?;
        if actual.is_none()||actual!=hash{return Err(sql_err("evidence checkpoint mismatch"));}
    }
    if v==1||!exists{let tx=db.transaction()?;tx.execute_batch(MIGRATION_2)?;tx.commit()?;}
    if v<3||!exists{let tx=db.transaction()?;tx.execute_batch(MIGRATION_3)?;tx.commit()?;}
    if v<4||!exists{let tx=db.transaction()?;tx.execute_batch(MIGRATION_4)?;tx.commit()?;}
    if v<5||!exists{let tx=db.transaction()?;crate::lifecycle::migrate(&tx,now())?;tx.commit()?;}
    if v<6||!exists{let tx=db.transaction()?;tx.execute_batch(MIGRATION_6)?;
        tx.execute("UPDATE risk_evidence_meta SET initialized_at_ms=?1 WHERE id=1",[now()])?;tx.commit()?;}
    // Additive derived index; no historical row or schema-version changes.
    db.execute_batch("CREATE TABLE IF NOT EXISTS truncated_recovery_resolved(signature TEXT NOT NULL,slot INTEGER NOT NULL,receipt_id INTEGER NOT NULL,PRIMARY KEY(signature,slot));")?;
    db.execute_batch("CREATE INDEX IF NOT EXISTS migration_event_mint_time ON event((CASE WHEN name='CreatePoolEvent' THEN json_extract(body,'$.fields.base_mint') ELSE json_extract(body,'$.fields.mint') END),chain_at,receipt_id) WHERE name IN ('CompleteEvent','CompletePumpAmmMigrationEvent','CreatePoolEvent');")?;
    Ok((source,db))
}
#[derive(Debug)]
struct Row{key:String,receipt:i64,slot:i64,ordinal:i64,program:String,name:String,body:Value,received:i64,chain:i64}
fn save_state(tx:&Transaction<'_>,key:&str,state:&str,dependency:Option<&str>)->Result<()>{
    tx.prepare_cached("UPDATE event SET state=?2,dependency=?3 WHERE key=?1 AND (state IS NOT ?2 OR dependency IS NOT ?3)")?.execute(params![key,state,dependency])?;Ok(())
}
fn defer(tx:&Transaction<'_>,r:&Row,kind:&str,key:&str)->Result<()>{
    save_state(tx,&r.key,"PENDING",Some(&format!("{kind}:{key}")))?;recover(tx,kind,key,None,r.chain)
}
fn load_pending(tx:&Transaction<'_>,dep:&str)->Result<Vec<Row>>{
    let mut q=tx.prepare("SELECT key,receipt_id,signature,slot,ordinal,program,name,body,received,chain_at FROM event WHERE dependency=?1 AND state='PENDING' ORDER BY chain_at DESC,receipt_id,ordinal LIMIT 128")?;
    let rows=q.query_map([dep],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?,r.get::<_,String>(5)?,r.get::<_,String>(6)?,r.get::<_,String>(7)?,r.get::<_,i64>(8)?,r.get::<_,i64>(9)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter().map(|(key,receipt,_signature,slot,ordinal,program,name,body,received,chain)|Ok(Row{key,receipt,slot,ordinal,program,name,body:serde_json::from_str(&body)?,received,chain})).collect()
}
fn drain(tx:&Transaction<'_>,dep:&str)->Result<()>{
    let rows=load_pending(tx,dep)?;
    for r in rows{apply_trade(tx,&r)?;}Ok(())
}
type Identity=(Option<String>,Option<String>,Option<String>,i64,Option<i64>,Option<String>);
fn identity(tx:&Transaction<'_>,mint:&str)->Result<Option<Identity>>{
    Ok(tx.prepare_cached("SELECT curve,quote,COALESCE(supply,mint_supply),identity_slot,complete_slot,pool FROM token WHERE mint=?1")?.query_row([mint],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional()?)
}
fn queue_image(tx:&Transaction<'_>,mint:&str,uri:Option<&str>)->Result<()>{
    if let Some(uri)=uri.filter(|u|!ident::metadata_urls(u).is_empty()){
        let (has,last):(bool,i64)=tx.query_row("SELECT image IS NOT NULL,last_seen FROM token WHERE mint=?1",[mint],|r|Ok((r.get(0)?,r.get(1)?)))?;
        if !has{recover(tx,"metadata",mint,Some(uri),last)?;}
    }Ok(())
}
fn put_pool(tx:&Transaction<'_>,address:&str,mint:&str,q:&str,slot:i64)->Result<()>{
    if ident::canonical_pool(mint,q).as_deref()!=Some(address){bump(tx,"noncanonicalPool",1)?;return Ok(());}
    tx.execute("INSERT INTO pool VALUES(?1,?2,?3,?4) ON CONFLICT(address) DO NOTHING",params![address,mint,q,slot])?;
    remove_job(tx,"pool",address)?;
    if identity(tx,mint)?.is_none_or(|i|i.2.is_none()){
        let priority:i64=tx.query_row("SELECT COALESCE(max(chain_at),0) FROM event WHERE dependency=?1 AND state='PENDING'",[format!("pool:{address}")],|r|r.get(0))?;
        recover(tx,"mint",mint,None,priority)?;
    }else{drain(tx,&format!("pool:{address}"))?;}
    Ok(())
}
fn apply(tx:&Transaction<'_>,r:&Row)->Result<()>{
    let f=&r.body["fields"];
    match (r.program.as_str(),r.name.as_str()){
        ("pumpfun","CreateEvent")=>{
            let (Some(mint),Some(curve),Some(q),Some(supply))=(pk(f,"mint"),pk(f,"bonding_curve"),pk(f,"quote_mint"),positive(f,"token_total_supply"))else{return save_state(tx,&r.key,"INVALID",None);};
            if ident::curve(mint).as_deref()!=Some(curve){return save_state(tx,&r.key,"INVALID",None);}
            if identity(tx,mint)?.is_some_and(|i|i.0.as_deref().is_some_and(|v|v!=curve)||i.1.as_deref().is_some_and(|v|!ident::same_quote(v,q))){bump(tx,"identityConflict",1)?;return save_state(tx,&r.key,"CONFLICT",None);}
            let uri=field(f,"uri");
            tx.execute("INSERT INTO token(mint,curve,creator,quote,supply,name,symbol,uri,identity_slot,launch_at,identity_source,last_seen)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'NATIVE_CREATE_EVENT',?10)
                ON CONFLICT(mint) DO UPDATE SET curve=excluded.curve,creator=excluded.creator,quote=excluded.quote,
                supply=excluded.supply,name=COALESCE(excluded.name,token.name),symbol=COALESCE(excluded.symbol,token.symbol),
                image=CASE WHEN excluded.uri IS NOT NULL AND token.uri IS NOT excluded.uri THEN NULL ELSE token.image END,
                uri=COALESCE(excluded.uri,token.uri),identity_slot=CASE WHEN token.launch_at IS NULL THEN excluded.identity_slot ELSE min(token.identity_slot,excluded.identity_slot) END,
                launch_at=COALESCE(token.launch_at,excluded.launch_at),identity_source='NATIVE_CREATE_EVENT',last_seen=max(token.last_seen,excluded.last_seen)",
                params![mint,curve,pk(f,"creator"),q,supply.to_string(),field(f,"name"),field(f,"symbol"),uri,r.slot,r.chain])?;
            recover(tx,"mint",mint,None,r.chain)?;queue_image(tx,mint,uri.as_deref())?;drain(tx,&format!("mint:{mint}"))?;
            save_state(tx,&r.key,"IDENTITY",None)?;
            crate::lifecycle::record(tx,mint,crate::lifecycle::Evidence{receipt:r.receipt,event_key:Some(&r.key),kind:"NATIVE_CREATE_EVENT",received:r.received,slot:r.slot})
        }
        ("pumpfun","CompleteEvent"|"CompletePumpAmmMigrationEvent")=>{
            let (Some(mint),Some(curve),Some(q))=(pk(f,"mint"),pk(f,"bonding_curve"),pk(f,"quote_mint"))else{return save_state(tx,&r.key,"INVALID",None);};
            if ident::curve(mint).as_deref()!=Some(curve){return save_state(tx,&r.key,"INVALID",None);}
            if identity(tx,mint)?.is_some_and(|i|i.1.as_deref().is_some_and(|v|!ident::same_quote(v,q))){return save_state(tx,&r.key,"CONFLICT",None);}
            let pool=pk(f,"pool").filter(|p|ident::canonical_pool(mint,q).as_deref()==Some(*p));
            tx.execute("INSERT INTO token(mint,curve,quote,complete_slot,pool,last_seen) VALUES(?1,?2,?3,?4,?5,?6)
                ON CONFLICT(mint) DO UPDATE SET complete_slot=min(COALESCE(token.complete_slot,excluded.complete_slot),excluded.complete_slot),
                pool=COALESCE(excluded.pool,token.pool),last_seen=max(token.last_seen,excluded.last_seen)",params![mint,curve,q,r.slot,pool,r.chain])?;
            if let Some(p)=pool{put_pool(tx,p,mint,q,r.slot)?;}
            recover(tx,"mint",mint,None,r.chain)?;save_state(tx,&r.key,"LIFECYCLE",None)?;
            crate::lifecycle::record(tx,mint,crate::lifecycle::Evidence{receipt:r.receipt,event_key:Some(&r.key),kind:if r.name=="CompleteEvent"{"NATIVE_COMPLETE_EVENT"}else{"NATIVE_MIGRATION_EVENT"},received:r.received,slot:r.slot})
        }
        ("pumpswap","CreatePoolEvent")=>{
            let (Some(mint),Some(q),Some(pool))=(pk(f,"base_mint"),pk(f,"quote_mint"),pk(f,"pool"))else{return save_state(tx,&r.key,"INVALID",None);};
            if ident::canonical_pool(mint,q).as_deref()!=Some(pool)||f["base_mint_decimals"].as_u64()!=Some(6)||ident::quote(q).is_none_or(|(_,d)|f["quote_mint_decimals"].as_u64()!=Some(u64::from(d))){
                return save_state(tx,&r.key,"INVALID",None);
            }
            put_pool(tx,pool,mint,q,r.slot)?;save_state(tx,&r.key,"POOL",None)?;
            crate::lifecycle::record(tx,mint,crate::lifecycle::Evidence{receipt:r.receipt,event_key:Some(&r.key),kind:"CANONICAL_POOL_EVENT",received:r.received,slot:r.slot})
        }
        ("pumpfun","TradeEvent")|("pumpswap","BuyEvent"|"SellEvent")=>apply_trade(tx,r),
        _=>save_state(tx,&r.key,"IGNORED",None),
    }
}
fn oracle(tx:&Transaction<'_>,symbol:&str,chain:i64,received:i64)->Result<Option<(f64,i64)>>{
    Ok(tx.prepare_cached("SELECT price,published FROM oracle WHERE symbol=?1 AND published BETWEEN ?2-120000 AND ?2 AND received<=?3 ORDER BY published DESC,received DESC LIMIT 1")?.query_row(params![symbol,chain,received],|r|Ok((r.get(0)?,r.get(1)?))).optional()?)
}
fn apply_trade(tx:&Transaction<'_>,r:&Row)->Result<()>{
    let f=&r.body["fields"];
    let (mint,pair,q,side,base,amount,price_kind,mark,real)=if r.program=="pumpfun"{
        let (Some(mint),Some(q),Some(user),Some(side),Some(base),Some(amount),Some(vq),Some(vb))=(pk(f,"mint"),pk(f,"quote_mint"),pk(f,"user"),f["is_buy"].as_bool(),positive(f,"token_amount"),positive(f,"quote_amount"),positive(f,"virtual_quote_reserves"),positive(f,"virtual_token_reserves"))else{return save_state(tx,&r.key,"INVALID",None);};
        let _=user;
        let Some((_,dec))=ident::quote(q)else{return save_state(tx,&r.key,"UNSUPPORTED_QUOTE",None);};
        let Some((Some(curve),Some(iq),Some(_),identity_slot,completed,_))=identity(tx,mint)?else{return defer(tx,r,"mint",mint);};
        let launch:Option<i64>=tx.query_row("SELECT launch_at FROM token WHERE mint=?1",[mint],|row|row.get(0))?;
        if !ident::same_quote(&iq,q)||completed.is_some_and(|s|r.slot>s)||launch.is_some_and(|_|r.slot<identity_slot){return save_state(tx,&r.key,"CONFLICT",None);}
        (mint.to_owned(),curve,q.to_owned(),if side{"buy"}else{"sell"},base,amount,"CURVE_RESERVE_MARK",vq as f64/10_f64.powi(dec as i32)/(vb as f64/1e6),amt(f,"real_quote_reserves").map(|n|n as f64/10_f64.powi(dec as i32)))
    }else{
        let Some(pair)=pk(f,"pool")else{return save_state(tx,&r.key,"INVALID",None);};
        let mapping:Option<(String,String)>=tx.query_row("SELECT mint,quote FROM pool WHERE address=?1",[pair],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
        let Some((mint,q))=mapping else{return defer(tx,r,"pool",pair);};
        let Some((_,dec))=ident::quote(&q)else{return save_state(tx,&r.key,"UNSUPPORTED_QUOTE",None);};
        let Some((Some(_),Some(iq),Some(_),identity_slot,_,_))=identity(tx,&mint)?else{return defer(tx,r,"mint",&mint);};
        let launch:Option<i64>=tx.query_row("SELECT launch_at FROM token WHERE mint=?1",[&mint],|row|row.get(0))?;
        if !ident::same_quote(&iq,&q)||launch.is_some_and(|_|r.slot<identity_slot){return save_state(tx,&r.key,"CONFLICT",None);}
        let buy=r.name=="BuyEvent";
        let (Some(base),Some(amount))=(positive(f,if buy{"base_amount_out"}else{"base_amount_in"}),positive(f,if buy{"quote_amount_in"}else{"quote_amount_out"}))else{return save_state(tx,&r.key,"INVALID",None);};
        (mint,pair.to_owned(),q,if buy{"buy"}else{"sell"},base,amount,"AMM_EXECUTION_PRICE",amount as f64/10_f64.powi(dec as i32)/(base as f64/1e6),None)
    };
    let Some(wallet)=pk(f,"user")else{return save_state(tx,&r.key,"INVALID",None);};
    let Some((symbol,dec))=ident::quote(&q)else{return save_state(tx,&r.key,"UNSUPPORTED_QUOTE",None);};
    if !mark.is_finite()||mark<=0.0{return save_state(tx,&r.key,"INVALID",None);}
    let o=oracle(tx,symbol,r.chain,r.received)?;
    let usd=o.map(|(p,_)|amount as f64/10_f64.powi(dec as i32)*p);
    tx.prepare_cached("INSERT INTO trade VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18) ON CONFLICT(key) DO NOTHING")?.execute(
        params![r.key,mint,pair,side,wallet,r.chain,r.received,r.slot,base.to_string(),amount.to_string(),symbol,mark,real,usd,o.map(|(_,t)|t),price_kind,r.receipt,r.ordinal])?;
    tx.prepare_cached("UPDATE token SET last_seen=?2 WHERE mint=?1 AND last_seen<?2")?.execute(params![mint,r.chain])?;
    tx.prepare_cached("UPDATE recovery SET priority=?2 WHERE key=?1 AND kind IN ('mint','metadata') AND priority<?2")?.execute(params![mint,r.chain])?;
    tx.prepare_cached("UPDATE recovery SET priority=?2 WHERE key=?1 AND kind IN ('pool','vaults') AND priority<?2")?.execute(params![pair,r.chain])?;
    save_state(tx,&r.key,"TRADE",None)
}
fn apply_special(tx:&Transaction<'_>,raw:&Value,receipt:i64)->Result<()>{
    let at=raw["at"].as_i64().unwrap_or(0);if at<=0{return Ok(());}
    match raw["type"].as_str(){
        Some("native_oracle_account")=>{
            let p=&raw["validatedPrice"];
            if let (Some(symbol),Some(published),Some(received),Some(price))=(p["symbol"].as_str(),p["publishedAtMs"].as_i64(),p["receivedAtMs"].as_i64(),p["priceUsd"].as_f64()){
                if ["SOL","USDC"].contains(&symbol)&&published<=received&&received<=at&&received-published<=120_000&&price.is_finite()&&price>0.0{
                    tx.execute("INSERT OR IGNORE INTO oracle VALUES(?1,?2,?3,?4)",params![symbol,published,received,price])?;
                }
            }
        }
        Some("rust_token_account_recovery")=>{
            let Some(kind)=raw["kind"].as_str()else{return Ok(());};
            let Some(key)=pk(raw,"key")else{return Ok(());};
            retry(tx,kind,key,at,"ACCOUNT_RESPONSE_PENDING_VALIDATION")?;
            let Some(slot)=raw["result"]["context"]["slot"].as_i64().filter(|s|*s>=0)else{return Ok(());};
            let Some(accounts)=raw["result"]["value"].as_array()else{return Ok(());};
            let expected=match kind{
                "pool"=>vec![key.to_owned()],
                "vaults"=>{let Some(p)=accounts.first().and_then(|a|ident::pool_account(key,a))else{bump(tx,"vaultAccountRejected",1)?;return Ok(());};vec![key.to_owned(),p.base_vault,p.quote_vault]},
                "mint"=>{let (Some(curve),Some(meta))=(ident::curve(key),ident::metadata(key))else{return Ok(());};vec![key.to_owned(),curve,meta]},
                _=>return Ok(()),
            };
            if raw["addresses"].as_array().is_none_or(|a|a.len()!=expected.len()||a.iter().zip(&expected).any(|(v,k)|v.as_str()!=Some(k.as_str()))){bump(tx,"accountAddressMismatch",1)?;return Ok(());}
            if kind=="pool"&&accounts.len()==1{
                if let Some((mint,q))=ident::decode_pool(key,&accounts[0]){
                    put_pool(tx,key,&mint,&q,slot)?;bump(tx,"poolsRecovered",1)?;
                    crate::lifecycle::record(tx,&mint,crate::lifecycle::Evidence{receipt,event_key:None,kind:"VERIFIED_POOL_ACCOUNT",received:at,slot})?;
                    if let Some(p)=ident::pool_account(key,&accounts[0]){let priority:i64=tx.query_row("SELECT max(COALESCE((SELECT last_seen FROM token WHERE mint=?1),0),COALESCE((SELECT max(chain_at) FROM event WHERE dependency=?2 AND state='PENDING'),0))",params![mint,format!("pool:{key}")],|r|r.get(0))?;
                        recover(tx,"vaults",key,Some(&format!("{},{}",p.base_vault,p.quote_vault)),priority.max(at-120_000))?;}
                }else{bump(tx,"accountRecoveryRejected",1)?;bump(tx,"poolAccountRejected",1)?;let reason=ident::pool_scope_reason(key,&accounts[0]);
                    if reason=="POOL_OUTSIDE_CANONICAL_SCOPE"{
                        // Retain pending rows and original receipt. Revisit
                        // after an hour rather than wasting hot recovery slots.
                        tx.execute("UPDATE recovery SET last_reason=?2,next_at=max(next_at,?3) WHERE kind='pool' AND key=?1",params![key,reason,at+3_600_000])?;
                        bump(tx,"poolOutsideCanonicalScope",1)?;
                    }else{tx.execute("UPDATE recovery SET last_reason=?2 WHERE kind='pool' AND key=?1",params![key,reason])?;}}
            }else if kind=="mint"{
                let known=identity(tx,key)?.and_then(|i|i.1);
                let pool_quote:Option<String>=tx.query_row("SELECT quote FROM pool WHERE mint=?1 ORDER BY slot DESC LIMIT 1",[key],|r|r.get(0)).optional()?;
                let trade_quote:Option<String>=tx.query_row("SELECT json_extract(body,'$.fields.quote_mint') FROM event WHERE dependency=?1 AND program='pumpfun' AND name='TradeEvent' AND state='PENDING' ORDER BY chain_at DESC LIMIT 1",[format!("mint:{key}")],|r|r.get(0)).optional()?.flatten();
                let witness=known.or(pool_quote.clone()).or(trade_quote);
                let found=ident::decode_identity(key,accounts,witness.as_deref()).or_else(||{
                    if accounts.get(1).is_some_and(Value::is_null){ident::decode_migrated_identity(key,accounts,pool_quote.as_deref()?)}else{None}
                });
                if let Some(i)=found{
                    let previous_slot:Option<i64>=tx.query_row("SELECT supply_read_slot FROM token WHERE mint=?1",[key],|r|r.get(0)).optional()?.flatten();
                    if previous_slot.is_some_and(|old|old>slot){bump(tx,"olderAccountSnapshot",1)?;return Ok(());}
                    if identity(tx,key)?.is_some_and(|old|old.0.as_deref().is_some_and(|v|v!=i.curve)||old.1.as_deref().is_some_and(|v|!ident::same_quote(v,&i.quote))){
                        bump(tx,"identityConflict",1)?;return Ok(());
                    }
                    let pool=if i.complete{ident::canonical_pool(key,&i.quote)}else{None};
                    tx.execute("INSERT INTO token(mint,curve,creator,quote,supply,mint_supply,name,symbol,uri,identity_slot,complete_slot,identity_source,last_seen)
                        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'VERIFIED_ACCOUNT_READ',0)
                        ON CONFLICT(mint) DO UPDATE SET curve=excluded.curve,creator=COALESCE(excluded.creator,token.creator),quote=excluded.quote,
                        supply=COALESCE(token.supply,excluded.supply),mint_supply=excluded.mint_supply,
                        name=COALESCE(excluded.name,token.name),symbol=COALESCE(excluded.symbol,token.symbol),
                        image=CASE WHEN excluded.uri IS NOT NULL AND token.uri IS NOT excluded.uri THEN NULL ELSE token.image END,
                        uri=COALESCE(excluded.uri,token.uri),identity_slot=CASE WHEN token.launch_at IS NULL THEN excluded.identity_slot ELSE token.identity_slot END,
                        complete_slot=COALESCE(token.complete_slot,excluded.complete_slot),identity_source=COALESCE(token.identity_source,excluded.identity_source)",
                        params![i.mint,i.curve,i.creator,i.quote,i.supply.map(|v|v.to_string()),i.mint_supply.to_string(),i.name,i.symbol,i.uri,slot,i.complete.then_some(slot)])?;
                    tx.execute("UPDATE token SET supply_read_at=?2,supply_read_slot=?3 WHERE mint=?1 AND (supply_read_slot IS NULL OR supply_read_slot<=?3)",params![key,at,slot])?;
                    tx.execute("UPDATE recovery SET next_at=?2,attempts=0,last_reason=NULL WHERE kind='mint' AND key=?1",params![key,at+300_000])?;queue_image(tx,key,i.uri.as_deref())?;
                    if let Some(p)=pool{let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM pool WHERE address=?1)",[&p],|r|r.get(0))?;if !exists{recover(tx,"pool",&p,None,at)?;}}
                    drain(tx,&format!("mint:{key}"))?;
                    let mut stmt=tx.prepare("SELECT address FROM pool WHERE mint=?1 LIMIT 32")?;
                    let pools=stmt.query_map([key],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
                    for p in pools{drain(tx,&format!("pool:{p}"))?;}
                    bump(tx,"mintsRecovered",1)?;
                    crate::lifecycle::record(tx,key,crate::lifecycle::Evidence{receipt,event_key:None,kind:"VERIFIED_MINT_ACCOUNT",received:at,slot})?;
                }else{bump(tx,"accountRecoveryRejected",1)?;bump(tx,"mintAccountRejected",1)?;tx.execute("UPDATE recovery SET last_reason='MINT_ACCOUNT_UNVERIFIED' WHERE kind='mint' AND key=?1",[key])?;}
            }else if kind=="vaults"&&accounts.len()==3{
                if let Some(p)=ident::pool_account(key,&accounts[0]){
                    let addresses=&raw["addresses"];
                    if addresses[1].as_str()==Some(p.base_vault.as_str())&&addresses[2].as_str()==Some(p.quote_vault.as_str()){
                        if let (Some(base),Some(quote))=(ident::vault_amount(&accounts[1],&p.mint,key),ident::vault_amount(&accounts[2],&p.quote,key)){
                            tx.execute("INSERT INTO vault_snapshot VALUES(?1,?2,?3,?4,?5) ON CONFLICT(pool) DO UPDATE SET base_raw=excluded.base_raw,quote_raw=excluded.quote_raw,slot=excluded.slot,received=excluded.received WHERE excluded.slot>=vault_snapshot.slot",
                                params![key,base.to_string(),quote.to_string(),slot,at])?;
                            // Keep validated account observations with their exact receipt provenance.
                            // Older-slot reads remain evidence, not replacements for the latest vault snapshot.
                            tx.prepare_cached("INSERT INTO vault_history(receipt_id,pool,mint,quote,base_raw,quote_raw,slot,received) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)")?
                                .execute(params![receipt,key,p.mint,p.quote,base.to_string(),quote.to_string(),slot,at])?;
                            tx.execute("UPDATE recovery SET next_at=?2,attempts=0,last_reason=NULL WHERE kind='vaults' AND key=?1",params![key,at+25_000])?;bump(tx,"vaultSnapshots",1)?;
                        }else{bump(tx,"vaultAccountRejected",1)?;}
                    }
                }
            }
        }
        Some("rust_token_metadata")=>{
            let (Some(mint),Some(uri))=(pk(raw,"key"),raw["uri"].as_str())else{return Ok(());};
            retry(tx,"metadata",mint,at,"METADATA_RESPONSE_PENDING_VALIDATION")?;
            let image=raw["metadata"]["image"].as_str().and_then(|i|ident::metadata_urls(i).into_iter().next());
            if let Some(image)=image{
                let changed=tx.execute("UPDATE token SET image=?3 WHERE mint=?1 AND uri=?2",params![mint,uri,image])?;
                if changed>0{remove_job(tx,"metadata",mint)?;bump(tx,"imagesResolved",1)?;}
            }else{bump(tx,"metadataRejected",1)?;}
        }
        Some("rust_token_recovery_error")=>{
            if let (Some(kind),Some(key))=(raw["kind"].as_str(),raw["key"].as_str()){retry(tx,kind,key,at,raw["reason"].as_str().unwrap_or("RECOVERY_UNAVAILABLE"))?;bump(tx,"recoveryErrors",1)?;if raw["reason"]=="RPC_RATE_LIMITED"{bump(tx,"recoveryRateLimited",1)?;}}
        }
        _=>{}
    }
    Ok(())
}
// Durable acquisition, not an assertion of event or transaction coverage.
fn truncated_job(tx:&Transaction<'_>,raw:&Value,report:Option<&str>,receipt:i64)->Result<()>{
    let Some(sig)=raw["signature"].as_str().filter(|s|bs58::decode(s).into_vec().is_ok_and(|b|b.len()==64))else{return Ok(());};
    let Some(slot)=raw["slot"].as_i64().filter(|s|*s>=0)else{return Ok(());};
    let Some(at)=raw["at"].as_i64().filter(|t|*t>0)else{return Ok(());};
    let key=format!("{sig}:{slot}");
    if raw["type"]=="program_log" && raw["observedSuccess"]==true && raw.get("err").is_some_and(Value::is_null)
        && raw["logRetention"]=="FULL" && report.is_some_and(|r|r.contains("\"truncated\":true")){
        let done:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM truncated_recovery_resolved WHERE signature=?1 AND slot=?2)",params![sig,slot],|r|r.get(0))?;
        if !done{
            tx.execute("INSERT OR IGNORE INTO recovery(kind,key,uri,priority) VALUES('truncated_transaction',?1,?2,?3)",params![key,sig,at])?;
        }
    }else if matches!(raw["type"].as_str(),Some("transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction")){
        let native=&raw["rawTransaction"];
        let pending:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM recovery WHERE kind='truncated_transaction' AND key=?1)",[&key],|r|r.get(0))?;
        if !pending{return Ok(());}
        if native["transaction"]["signatures"][0].as_str()==Some(sig)
            && native["slot"].as_i64().is_none_or(|s|s==slot)
            && native["meta"].get("err").is_some_and(Value::is_null)
            && native["meta"]["innerInstructions"].is_array()
            && report.is_some(){
            tx.execute("INSERT OR IGNORE INTO truncated_recovery_resolved VALUES(?1,?2,?3)",params![sig,slot,receipt])?;
            remove_job(tx,"truncated_transaction",&key)?;
            bump(tx,"truncatedNativeEvidenceRecovered",1)?;
        }else if raw["recoveryKind"]=="truncated_transaction"{
            retry(tx,"truncated_transaction",&key,at,"NATIVE_DETAIL_INCOMPLETE")?;
        }
    }
    Ok(())
}
pub fn seed_truncated_recovery(directory:&Path,ids:&[i64],commit:bool)->Result<Value>{
    if ids.is_empty()||ids.len()>64||ids.iter().collect::<std::collections::BTreeSet<_>>().len()!=ids.len(){return Err("invalid seed list".into());}
    if !safe_path(&directory.join(INDEX))?{return Err("existing canonical projection required".into());}
    let (source,mut db)=open(directory)?;
    let tx=db.transaction()?;
    let (cursor,hash):(i64,Option<String>)=tx.query_row("SELECT cursor,hash FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    let mut rows=Vec::new();
    for &id in ids{
        if id<=source.legacy_boundary()||id>cursor{return Err("seed outside projected live range".into());}
        let rec=source.raw_live_receipt(id)?.ok_or("receipt missing")?;
        if source.hash_at(id)?.as_deref()!=Some(rec.hash.as_str()){return Err("seed hash mismatch".into());}
        let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("raw missing")?)?;
        if rec.kind!="program_log"||raw["type"]!="program_log"||raw["observedSuccess"]!=true||raw["logRetention"]!="FULL"||!raw.get("err").is_some_and(Value::is_null)||!rec.report.as_deref().is_some_and(|r|r.contains("\"truncated\":true")){return Err("not a successful truncated log".into());}
        let sig=rec.signature.as_deref().ok_or("signature missing")?;
        let slot=rec.slot.as_deref().ok_or("slot missing")?;
        if raw["signature"].as_str()!=Some(sig)||raw["slot"].as_i64().map(|s|s.to_string()).as_deref()!=Some(slot){return Err("seed identity mismatch".into());}
        truncated_job(&tx,&raw,rec.report.as_deref(),id)?;
        let key=format!("{sig}:{slot}");
        let queued:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM recovery WHERE kind='truncated_transaction' AND key=?1)",[&key],|r|r.get(0))?;
        rows.push(serde_json::json!({"receipt":id,"signature":sig,"slot":slot,"queued":queued}));
    }
    if commit{tx.commit()?;}else{tx.rollback()?;}
    Ok(serde_json::json!({"phase":"RUST.4-FULL-C.10-SEED","committed":commit,"projectionCursor":cursor,"checkpointHash":hash,"results":rows,"coverageComplete":false,"executionReady":false}))
}

fn advance(source:&impl EvidenceRead,db:&mut Connection,cursor:i64,profile:&mut ProjectionWriter)->Result<i64>{
    let stage=Instant::now();let receipts=source.receipts_after(cursor)?;profile.source_read.record(stage);
    if receipts.is_empty(){return Ok(cursor);}
    let stage=Instant::now();let tx=db.transaction()?;
    for rec in &receipts {
        if let Some(raw)=rec.raw.as_deref().filter(|_|(rec.kind=="program_log"&&rec.report.as_deref().is_some_and(|r|r.contains("\"truncated\":true")))
            ||matches!(rec.kind.as_str(),"transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction")){
            truncated_job(&tx,&serde_json::from_slice(raw)?,rec.report.as_deref(),rec.id)?;
        }
        if rec.events==0{
            if let Some(raw)=&rec.raw{apply_special(&tx,&serde_json::from_slice(raw)?,rec.id)?;}
            continue;
        }
        let (Some(sig),Some(slot),Some(raw),Some(report))=(&rec.signature,rec.slot.as_ref().and_then(|s|s.parse::<i64>().ok()),&rec.raw,&rec.report)else{bump(&tx,"missingReceiptIdentity",1)?;continue;};
        let raw:Value=serde_json::from_slice(raw)?;let report:Value=serde_json::from_str(report)?;
        let Some(received)=raw["at"].as_i64().filter(|n|*n>0)else{bump(&tx,"missingReceiptTime",1)?;continue;};
        if report["truncated"].as_bool()!=Some(false)||report["mixedOrderUnverified"].as_bool()!=Some(false)||report["failedInvocation"].as_bool()==Some(true){
            bump(&tx,"ambiguousReceipts",1)?;
            if matches!(rec.kind.as_str(),"transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction")
                && raw["type"].as_str()==Some(rec.kind.as_str()){
                migration_recovery::recover_pair(&tx,&raw,&report,sig,slot,rec.id)?;
                swap_recovery::recover_swaps(&tx,&raw,&report,sig,slot,rec.id,false)?;
            }
            continue;
        }
        if !["program_log","native_full_transaction","transaction_detail","wallet_reconciliation_transaction"].contains(&rec.kind.as_str()){bump(&tx,"unsupportedReceipt",1)?;continue;}
        let known:Option<i64>=tx.prepare_cached("SELECT slot FROM signature_slots WHERE signature=?1")?.query_row([sig],|r|r.get(0)).optional()?;
        if known.is_some_and(|s|s!=slot){bump(&tx,"signatureSlotConflicts",1)?;continue;}
        if known.is_none(){tx.prepare_cached("INSERT INTO signature_slots VALUES(?1,?2)")?.execute(params![sig,slot])?;}
        let Some(events)=report["events"].as_array()else{continue;};
        let mut counts=HashMap::<(&str,&str),u64>::new();
        for (ordinal,e) in events.iter().enumerate(){
            let (Some(program),Some(name),Some(payload),Some(chain))=(e["program"].as_str(),e["name"].as_str(),e["payload"].as_str(),stamp(&e["fields"],received))else{bump(&tx,"invalidEvent",1)?;continue;};
            let occurrence=counts.entry((program,payload)).or_default();*occurrence+=1;
            let key=hex::encode(Sha256::digest(format!("{sig}:{slot}:{program}:{payload}:{occurrence}")));
            let inserted=tx.prepare_cached("INSERT OR IGNORE INTO event VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'NEW',NULL)")?.execute(
                params![key,rec.id,sig,slot,ordinal as i64,program,name,e.to_string(),received,chain])?;
            if inserted==0{bump(&tx,"duplicateEventOccurrences",1)?;continue;}
            let row=Row{key,receipt:rec.id,slot,ordinal:ordinal as i64,program:program.to_owned(),name:name.to_owned(),body:e.clone(),received,chain};
            apply(&tx,&row)?;
        }
    }
    let last=receipts.last().expect("nonempty");
    tx.execute("UPDATE checkpoint SET cursor=?1,hash=?2 WHERE id=1",params![last.id,last.hash])?;
    profile.apply.record(stage);let stage=Instant::now();tx.commit()?;profile.commit.record(stage);
    profile.committed_cursor=last.id;profile.last_commit_at_ms=now();profile.transactions+=1;profile.receipts_applied+=receipts.len() as u64;Ok(last.id)
}
fn window(db:&Connection,mint:&str,start:i64,end:i64)->Result<Window>{
    Ok(db.query_row("SELECT count(CASE WHEN side='buy' THEN 1 END),count(CASE WHEN side='sell' THEN 1 END),
        count(DISTINCT CASE WHEN side='buy' THEN wallet END),count(DISTINCT CASE WHEN side='sell' THEN wallet END),
        COALESCE(sum(usd),0.0),count(*)-count(usd) FROM trade WHERE mint=?1 AND chain_at BETWEEN ?2 AND ?3",
        params![mint,start,end],|r|{
            let missing:u64=r.get(5)?;let volume:f64=r.get(4)?;
            Ok(Window{buys:r.get(0)?,sells:r.get(1)?,unique_buyers:r.get(2)?,unique_sellers:r.get(3)?,observed_priced_volume_usd:volume,volume_usd:(missing==0).then_some(volume),unpriced_trades:missing})
        })?)
}
fn snapshot(source:&impl EvidenceRead,db:&Connection,cursor:i64)->Result<Snapshot>{
    let started=Instant::now();let at=now();let high=source.high_water()?;
    let mut counters=HashMap::new();
    {let mut s=db.prepare("SELECT name,n FROM counters")?;for row in s.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,u64>(1)?)))?{let (k,v)=row?;counters.insert(k,v);}}
    let jobs={
        let mut s=db.prepare("WITH recent AS (
            SELECT kind,key,uri,priority FROM recovery WHERE next_at<=?1 AND kind IN ('mint','pool')
            AND (kind='pool' OR priority>=?1-300000 OR NOT EXISTS(SELECT 1 FROM token t WHERE t.mint=recovery.key AND t.supply_read_at IS NOT NULL))
            ORDER BY priority DESC,next_at,key LIMIT 512
        ), hot AS (
            SELECT kind,key,uri,priority,(SELECT count(*) FROM event e WHERE e.state='PENDING' AND e.dependency=recent.kind||':'||recent.key AND e.chain_at>=?1-300000) AS activity
            FROM recent ORDER BY activity DESC,priority DESC,key LIMIT 160
        )
        SELECT kind,key,uri,priority FROM hot
        UNION ALL SELECT kind,key,uri,priority FROM (SELECT kind,key,uri,priority FROM recovery WHERE next_at<=?1 AND kind='vaults' AND priority>=?1-120000 ORDER BY priority DESC,next_at,key LIMIT 24)
        UNION ALL SELECT kind,key,uri,priority FROM (SELECT kind,key,uri,priority FROM recovery WHERE next_at<=?1 AND kind='metadata' ORDER BY priority DESC,next_at,key LIMIT 64)
        UNION ALL SELECT kind,key,uri,priority FROM (SELECT kind,key,uri,priority FROM recovery WHERE next_at<=?1 AND kind='truncated_transaction' ORDER BY priority,next_at,key LIMIT 128)")?;
        let rows=s.query_map([at],|r|Ok(Job{kind:r.get(0)?,key:r.get(1)?,uri:r.get(2)?,priority:r.get(3)?}))?.collect::<rusqlite::Result<Vec<_>>>()?;rows
    };
    let mints={
        let mut s=db.prepare("SELECT mint,name,symbol,creator,uri,image,launch_at,last_seen,identity_source,supply,mint_supply,complete_slot FROM token WHERE last_seen>=?1 ORDER BY last_seen DESC,mint LIMIT 500")?;
        let rows=s.query_map([at-3_600_000],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,Option<String>>(5)?,r.get::<_,Option<i64>>(6)?,r.get::<_,i64>(7)?,r.get::<_,Option<String>>(8)?,r.get::<_,Option<String>>(9)?,r.get::<_,Option<String>>(10)?,r.get::<_,Option<i64>>(11)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;rows
    };
    let mut tokens=Vec::new();
    let mut rejection_counts=HashMap::<String,u64>::new();
    for (mint,name,symbol,creator,uri,image,launch,last,source_kind,supply,mint_supply,completed) in mints{
        let row=db.query_row("SELECT pair,quote_symbol,price_quote,quote_reserve,price_kind,chain_at,slot FROM trade WHERE mint=?1 AND chain_at<=?2 ORDER BY slot DESC,chain_at DESC,receipt_id DESC,ordinal DESC LIMIT 1",params![mint,at],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,f64>(2)?,r.get::<_,Option<f64>>(3)?,r.get::<_,String>(4)?,r.get::<_,i64>(5)?,r.get::<_,i64>(6)?))).optional()?;
        let Some((pair,q,mark,reserve,kind,chain,slot))=row else{continue;};
        let stale=at-chain>30_000||completed.is_some_and(|s|slot<=s&&kind=="CURVE_RESERVE_MARK");
        let price=db.query_row("SELECT price FROM oracle WHERE symbol=?1 AND published BETWEEN ?2-120000 AND ?2 AND received<=?2 ORDER BY published DESC,received DESC LIMIT 1",params![q,at],|r|r.get::<_,f64>(0)).optional()?;
        let usd=if stale{None}else{price.map(|p|p*mark)};
        let supply_at:Option<i64>=db.query_row("SELECT supply_read_at FROM token WHERE mint=?1",[&mint],|r|r.get(0))?;
        let launch_units=supply.as_ref().and_then(|n|n.parse::<u64>().ok());
        let current_units=mint_supply.as_ref().and_then(|n|n.parse::<u64>().ok()).filter(|_|supply_at.is_some_and(|t|at-t<=300_000));
        let fdv=usd.zip(launch_units.or(current_units)).map(|(p,n)|p*n as f64/1e6);
        let fdv_source=fdv.map(|_|if launch_units.is_some(){"LAUNCH_OR_CURVE_SUPPLY"}else{"CURRENT_MINT_TOTAL_SUPPLY"});
        let reserve_usd=if stale{None}else{price.zip(reserve).map(|(p,r)|p*r)};
        let mut windows=HashMap::new();
        for (label,ms) in [("1m",60_000),("5m",300_000),("15m",900_000),("1h",3_600_000)]{windows.insert(label,window(db,&mint,at-ms,at)?);}
        let anchor:Option<f64>=db.query_row("SELECT price_quote FROM trade WHERE mint=?1 AND pair=?2 AND quote_symbol=?3 AND chain_at BETWEEN ?4-300000 AND ?4 ORDER BY chain_at,receipt_id,ordinal LIMIT 1",params![mint,pair,q,at],|r|r.get(0)).optional()?;
        let change=anchor.filter(|p|*p>0.0).map(|p|(mark/p-1.0)*100.0);
        let five=&windows["5m"];
        let mut reasons=Vec::new();
        if stale{reasons.push("STALE_PRICE");}else if usd.is_none(){reasons.push("NO_FRESH_ORACLE");}
        if image.is_none(){reasons.push(if uri.as_ref().is_none_or(|u|ident::metadata_urls(u).is_empty()){"NO_SUPPORTED_METADATA_URI"}else{"IMAGE_PENDING"});}
        if fdv.is_none(){reasons.push("FDV_UNKNOWN");}else if fdv.is_some_and(|v|v<1000.0){reasons.push("FDV_BELOW_MIN");}
        if five.volume_usd.is_none(){reasons.push("UNPRICED_VOLUME");}else if five.volume_usd.is_some_and(|v|v<250.0){reasons.push("LOW_VOLUME");}
        if five.buys<3{reasons.push("LOW_BUYS");}
        if five.unique_buyers<3{reasons.push("LOW_UNIQUE_BUYERS");}
        if change.is_none_or(|v|v.abs()<0.2){reasons.push("NO_MOVEMENT");}
        for reason in &reasons{*rejection_counts.entry((*reason).to_owned()).or_default()+=1;}
        let active=reasons.is_empty();
        let current_supply_value=usd.zip(current_units).map(|(p,n)|p*n as f64/1e6);
        let vault:Option<(String,String,i64)>=db.query_row("SELECT base_raw,quote_raw,received FROM vault_snapshot WHERE pool=?1",[&pair],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
        let liquidity=vault.as_ref().and_then(|(b,qraw,t)|{
            if *t>at||at-*t>30_000||kind!="AMM_EXECUTION_PRICE"{return None;}
            let base=b.parse::<u64>().ok()?;let amount=qraw.parse::<u64>().ok()?;
            if base==0||amount==0{return None;}
            let dec=if q=="SOL"{9}else{6};
            price.map(|p|2.0*amount as f64/10_f64.powi(dec)*p)
        });
        let liquidity_at=vault.as_ref().map(|(_,_,t)|*t);
        tokens.push(Token{mint,name,symbol,creator,metadata_uri:uri,image_url:image,lifecycle:if kind=="AMM_EXECUTION_PRICE"{"MIGRATED_POOL"}else if completed.is_some(){"CURVE_COMPLETE"}else{"BONDING_CURVE"}.to_owned(),pair,launch_at:launch,last_seen_at:last,identity_source:source_kind,quote_symbol:q,launch_supply_raw:supply,mint_supply_raw:mint_supply,
            price_usd:usd,fdv_usd:fdv,fdv_source,market_cap_usd:None,liquidity_usd:liquidity,liquidity_source:liquidity.map(|_|"VERIFIED_POOL_VAULTS_RESERVE_MARK"),liquidity_read_at_ms:liquidity_at,current_supply_value_usd:current_supply_value,supply_read_at_ms:supply_at,rejection_reasons:reasons,quote_reserve_usd:reserve_usd,price_kind:kind,price_stale:stale,windows,active,change_5m_pct:change,coverage_complete:false,rug_safety_verified:false});
    }
    let count=|sql:&str|->Result<u64>{Ok(db.query_row(sql,[],|r|r.get(0))?)};
    let grouped=|sql:&str|->Result<HashMap<String,u64>>{
        let mut q=db.prepare(sql)?;let rows=q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,u64>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;Ok(rows.into_iter().collect())
    };
    let status=Status{projection_progress:ProjectionProgress::default(),healthy:true,cursor,source_high_water:high,lag_receipts:high.saturating_sub(cursor),
        indexed_tokens:count("SELECT count(*) FROM token")?,indexed_trades:count("SELECT COALESCE((SELECT n FROM event_state_count WHERE state='TRADE'),0)")?,
        pending_events:count("SELECT COALESCE((SELECT n FROM event_state_count WHERE state='PENDING'),0)")?,recovery_jobs:count("SELECT count(*) FROM recovery")?,
        visible_tokens:tokens.len(),qualified_tokens:tokens.iter().filter(|t|t.active).count(),counters,snapshot_at_ms:at,last_error:None,coverage_complete:false,rejection_counts,recovery_by_kind:grouped("SELECT kind,count(*) FROM recovery GROUP BY kind")?,event_states:grouped("SELECT state,n FROM event_state_count WHERE n>0")?,recovery_retry_reasons:grouped("SELECT last_reason,count(*) FROM recovery WHERE last_reason IS NOT NULL GROUP BY last_reason")?,due_recovery_jobs:db.query_row("SELECT count(*) FROM recovery WHERE next_at<=?1",[at],|r|r.get(0))?,snapshot_ms:started.elapsed().as_secs_f64()*1000.0};
    Ok(Snapshot{status,tokens,jobs})
}
// Keep FULL durability for the canonical index. Routine PASSIVE WAL
// checkpointing runs separately; the foreground fallback bounds normal growth.
fn projection_checkpoint_loop(directory:&Path,monitor:&Monitor,finished:&AtomicBool,stop:&watch::Receiver<bool>)->Result<()>{
    let db=Connection::open_with_flags(directory.join(INDEX),OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.execute_batch("PRAGMA busy_timeout=250; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0;")?;
    let path=directory.join(format!("{INDEX}-wal"));
    let mut last_writes=0;let mut pending=0_i64;
    while !finished.load(Ordering::Acquire)&&!*stop.borrow(){
        for _ in 0..15{if finished.load(Ordering::Acquire)||*stop.borrow(){return Ok(());}std::thread::sleep(Duration::from_millis(100));}
        let bytes=std::fs::metadata(&path).map(|m|m.len()).unwrap_or(0);
        let writes={let mut p=monitor.1.lock().unwrap_or_else(|p|p.into_inner());p.checkpoint.wal_bytes=bytes;p.writer.transactions+p.writer.maintenance.samples};
        if bytes<8*1024*1024||(writes==last_writes&&pending==0){continue;}
        last_writes=writes;
        let stage=Instant::now();
        let result=db.query_row("PRAGMA wal_checkpoint(PASSIVE)",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)));
        let mut p=monitor.1.lock().unwrap_or_else(|p|p.into_inner());let m=&mut p.checkpoint;
        m.runs+=1;m.duration.record(stage);
        match result{
            Ok((busy,log,done))=>{m.log_frames=log;m.checkpointed_frames=done;m.pending_frames=(log-done).max(0);pending=m.pending_frames;if busy!=0||pending>0{m.busy+=1;}},
            Err(_)=>{m.errors+=1;pending=1;},
        }
    }
    Ok(())
}
pub fn run(directory:&Path,monitor:Monitor,hot:crate::hot_memory::Monitor,stop:watch::Receiver<bool>)->Result<()>{run_with_wallet(directory,monitor,hot,stop,crate::wallet_runtime::Monitor::default())}
fn notify_wallet(db:&Connection,wallet:&crate::wallet_runtime::Monitor,last:&mut i64){
 if !wallet.enabled(){return}
 match db.query_row("SELECT coalesce(max(rowid),0) FROM trade",[],|r|r.get::<_,i64>(0)){
  Ok(rowid) if rowid>*last=>{*last=rowid;wallet.committed(rowid,now());}
  Ok(_)=>{},Err(e)=>tracing::warn!(error=%e,"wallet projection notification unavailable; cursor recovery remains enabled")
 }
}
pub fn run_with_wallet(directory:&Path,monitor:Monitor,hot:crate::hot_memory::Monitor,stop:watch::Receiver<bool>,wallet:crate::wallet_runtime::Monitor)->Result<()>{
    let (source,mut db)=open(directory)?;
    let mut wallet_high=-1;notify_wallet(&db,&wallet,&mut wallet_high);
    let mut cursor=db.query_row("SELECT cursor FROM checkpoint WHERE id=1",[],|r|r.get(0))?;
    let finished=AtomicBool::new(false);
    let mut profile=ProjectionWriter{committed_cursor:cursor,..Default::default()};monitor.publish_writer(&profile);
    std::thread::scope(|scope|{
        struct Stop<'a>(&'a AtomicBool);
        impl Drop for Stop<'_>{fn drop(&mut self){self.0.store(true,Ordering::Release);}}
        let guard=Stop(&finished);
        let checkpoint=scope.spawn(||projection_checkpoint_loop(directory,&monitor,&finished,&stop));
        let reader=scope.spawn(||->Result<()>{
            let source=EvidenceReader::open(directory)?;
            let db=Connection::open_with_flags(directory.join(INDEX),OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            db.busy_timeout(Duration::from_secs(5))?;
            while !*stop.borrow()&&!finished.load(Ordering::Acquire){
                let tx=db.unchecked_transaction()?;
                let cursor=tx.query_row("SELECT cursor FROM checkpoint WHERE id=1",[],|r|r.get(0))?;
                let view=snapshot(&source,&tx,cursor)?;
                if hot.enabled(){if let Err(e)=crate::hot_memory::reconcile(&source,&tx,&hot,cursor){hot.fail("HOT_RECONCILE_FAILED");tracing::warn!(error=%e,"hot memory reconciliation failed");}}
                tx.commit()?;monitor.publish(view);
                for _ in 0..20{if *stop.borrow()||finished.load(Ordering::Acquire){break;}std::thread::sleep(Duration::from_millis(100));}
            }
            Ok(())
        });
        let result=(||->Result<()>{
    let mut last:Option<Instant>=None;
    while !*stop.borrow()&&!reader.is_finished()&&!checkpoint.is_finished(){
        let next=advance(&source,&mut db,cursor,&mut profile)?;
        if next!=cursor{notify_wallet(&db,&wallet,&mut wallet_high);}
        monitor.publish_writer(&profile);
        // Continue draining large dependency queues across ticks without rescanning all events.
        if last.is_none_or(|t|t.elapsed()>=Duration::from_secs(2)){
            let maintenance=Instant::now();let tx=db.transaction()?;
            let deps={
                let mut s=tx.prepare("SELECT dep FROM (SELECT 'mint:'||t.mint AS dep FROM token t WHERE t.curve IS NOT NULL AND t.quote IS NOT NULL AND COALESCE(t.supply,t.mint_supply) IS NOT NULL AND EXISTS(SELECT 1 FROM event e WHERE e.dependency='mint:'||t.mint AND e.state='PENDING') ORDER BY t.last_seen DESC,t.mint LIMIT 4) UNION ALL SELECT dep FROM (SELECT 'pool:'||p.address AS dep FROM pool p JOIN token t ON t.mint=p.mint WHERE t.curve IS NOT NULL AND t.quote IS NOT NULL AND COALESCE(t.supply,t.mint_supply) IS NOT NULL AND EXISTS(SELECT 1 FROM event e WHERE e.dependency='pool:'||p.address AND e.state='PENDING') ORDER BY t.last_seen DESC,p.address LIMIT 4)")?;
                let rows=s.query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;rows
            };
            for dep in deps{drain(&tx,&dep)?;}
            tx.execute("INSERT OR IGNORE INTO recovery(kind,key,priority) SELECT 'pool',p.address,t.last_seen FROM pool p JOIN token t ON t.mint=p.mint WHERE t.last_seen>=?1 AND NOT EXISTS(SELECT 1 FROM recovery r WHERE r.kind='vaults' AND r.key=p.address) LIMIT 32",[now()-120_000])?;
            // Existing RUST.5 tokens may have no scheduled supply or newly supported metadata job.
            tx.execute("INSERT OR IGNORE INTO recovery(kind,key,priority) SELECT 'mint',mint,last_seen FROM token WHERE last_seen>=?1 AND (supply_read_at IS NULL OR supply_read_at<?2) ORDER BY last_seen DESC LIMIT 32",params![now()-120_000,now()-300_000])?;
            let image_jobs={
                let mut stmt=tx.prepare("SELECT mint,uri,last_seen FROM token WHERE image IS NULL AND uri IS NOT NULL AND last_seen>=?1 AND NOT EXISTS(SELECT 1 FROM recovery r WHERE r.kind='metadata' AND r.key=token.mint) ORDER BY last_seen DESC LIMIT 64")?;
                let rows=stmt.query_map([now()-300_000],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;rows
            };
            for (mint,uri,priority) in image_jobs{if !ident::metadata_urls(&uri).is_empty(){recover(&tx,"metadata",&mint,Some(&uri),priority)?;}}
            tx.commit()?;notify_wallet(&db,&wallet,&mut wallet_high);profile.maintenance.record(maintenance);monitor.publish_writer(&profile);
            last=Some(Instant::now());
        }
        if next==cursor{std::thread::sleep(Duration::from_millis(100));}else{std::thread::yield_now();}
        cursor=next;
    }
    Ok(())
        })();
        drop(guard);
        let read_result=reader.join().map_err(|_|sql_err("token snapshot thread panicked"))?;
        let checkpoint_result=checkpoint.join().map_err(|_|sql_err("token checkpoint thread panicked"))?;
        result?;read_result?;checkpoint_result
    })
}

#[cfg(test)]
mod tests{
    use super::*;
    use serde_json::json;
    #[test]fn truncated_acquisition_is_durable_and_idempotent(){
        let mut db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();db.execute_batch(MIGRATION_2).unwrap();
        let sig=bs58::encode([7_u8;64]).into_string();
        let raw=json!({"type":"program_log","signature":sig,"slot":42,"at":1000,"observedSuccess":true,"err":null,"logRetention":"FULL"});
        let report=r#"{"events":[],"truncated":true}"#;
        let tx=db.transaction().unwrap();
        truncated_job(&tx,&raw,Some(report),1).unwrap();
        truncated_job(&tx,&raw,Some(report),2).unwrap();
        assert_eq!(tx.query_row("SELECT count(*) FROM recovery WHERE kind='truncated_transaction'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        let detail=json!({"type":"transaction_detail","signature":sig,"slot":42,"at":2000,"rawTransaction":{"slot":42,"transaction":{"signatures":[sig]},"meta":{"err":null,"innerInstructions":[]}}});
        truncated_job(&tx,&detail,Some(report),3).unwrap();
        truncated_job(&tx,&raw,Some(report),4).unwrap();
        assert_eq!(tx.query_row("SELECT count(*) FROM recovery WHERE kind='truncated_transaction'",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert_eq!(tx.query_row("SELECT receipt_id FROM truncated_recovery_resolved",[],|r|r.get::<_,i64>(0)).unwrap(),3);
    }
    #[test]fn timestamp_admission_and_amounts(){
        assert_eq!(stamp(&json!({"timestamp":"100"}),100_000),Some(100_000));
        assert!(stamp(&json!({"timestamp":"101"}),100_000).is_none());
        assert_eq!(amt(&json!({"a":"18446744073709551615"}),"a"),Some(u64::MAX));
        assert!(amt(&json!({"a":3}),"a").is_none());
    }
    #[test]fn repeated_receipt_occurrences_and_cursor_are_idempotent(){
        let source=Connection::open_in_memory().unwrap();
        source.execute_batch("CREATE TABLE receipts(id INTEGER PRIMARY KEY,sha256 TEXT,signature TEXT,slot TEXT,kind TEXT,raw BLOB,report_json TEXT,event_count INTEGER);").unwrap();
        let mut db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();db.execute_batch(MIGRATION_2).unwrap();db.execute_batch(MIGRATION_3).unwrap();db.execute_batch(MIGRATION_4).unwrap();
        db.execute("INSERT INTO checkpoint VALUES(1,0,NULL,'fixture')",[]).unwrap();
        let tx=db.transaction().unwrap();crate::lifecycle::migrate(&tx,100_000).unwrap();tx.commit().unwrap();
        // These are deterministic projection fixtures, not simulated market research.
        let mint=bs58::encode([2_u8;32]).into_string();
        let wallet=bs58::encode([3_u8;32]).into_string();
        let curve=ident::curve(&mint).unwrap();
        let create=json!({"program":"pumpfun","name":"CreateEvent","payload":"01","fields":{
            "mint":mint,"bonding_curve":curve,"quote_mint":ident::ZERO,"token_total_supply":"1000000000000000",
            "creator":wallet,"timestamp":"100","name":"Fixture","symbol":"F"}});
        let trade=json!({"program":"pumpfun","name":"TradeEvent","payload":"02","fields":{
            "mint":mint,"quote_mint":ident::ZERO,"user":wallet,"is_buy":true,"token_amount":"1000000",
            "quote_amount":"10000000","virtual_quote_reserves":"10000000000","virtual_token_reserves":"100000000000",
            "real_quote_reserves":"5000000000","timestamp":"100"}});
        for (id,sig,events,truncated) in [(1,"a",vec![create],false),(2,"b",vec![trade.clone(),trade.clone()],false),(3,"b",vec![trade.clone(),trade.clone()],false),(4,"c",vec![trade],true)]{
            let report=json!({"events":events,"truncated":truncated,"mixedOrderUnverified":false,"failedInvocation":false});
            let count=report["events"].as_array().unwrap().len() as i64;
            source.execute("INSERT INTO receipts VALUES(?1,?2,?3,'1','program_log',?4,?5,?6)",
                params![id,format!("hash{id}"),sig,serde_json::to_vec(&json!({"at":100000})).unwrap(),report.to_string(),count]).unwrap();
        }
        let mut profile=ProjectionWriter::default();
        let cursor=advance(&source,&mut db,0,&mut profile).unwrap();assert_eq!(cursor,4);
        assert_eq!(advance(&source,&mut db,cursor,&mut profile).unwrap(),4);
        assert_eq!((profile.committed_cursor,profile.receipts_applied,profile.transactions),(4,4,1));
        let w=window(&db,&mint,0,100001).unwrap();
        assert_eq!((w.buys,w.unique_buyers,w.unpriced_trades),(2,1,2));
        let duplicates:u64=db.query_row("SELECT n FROM counters WHERE name='duplicateEventOccurrences'",[],|r|r.get(0)).unwrap();assert_eq!(duplicates,2);
        let checkpoint:i64=db.query_row("SELECT cursor FROM checkpoint WHERE id=1",[],|r|r.get(0)).unwrap();assert_eq!(checkpoint,4);
        assert_eq!(db.query_row("SELECT count(*) FROM lifecycle_registry",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        assert_eq!(db.query_row("SELECT count(*) FROM lifecycle_history",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        assert_eq!(db.query_row("SELECT source_cursor FROM lifecycle_history",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }
    #[test]fn recovery_retry_backoff_is_persistent_and_bounded(){
        let mut db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();db.execute_batch(MIGRATION_2).unwrap();db.execute_batch(MIGRATION_3).unwrap();db.execute_batch(MIGRATION_4).unwrap();
        let tx=db.transaction().unwrap();recover(&tx,"pool","test",None,1).unwrap();
        retry(&tx,"pool","test",1000,"UNAVAILABLE").unwrap();
        retry(&tx,"pool","test",1000,"UNAVAILABLE").unwrap();
        let result:(i64,i64)=tx.query_row("SELECT attempts,next_at FROM recovery WHERE key='test'",[],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(result,(2,241000));tx.commit().unwrap();
    }
    #[test]fn unchanged_recovery_and_event_state_do_not_write(){
        let mut db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();db.execute_batch(MIGRATION_2).unwrap();db.execute_batch(MIGRATION_3).unwrap();db.execute_batch(MIGRATION_4).unwrap();
        let tx=db.transaction().unwrap();
        recover(&tx,"pool","fixture",None,100).unwrap();retry(&tx,"pool","fixture",1000,"UNAVAILABLE").unwrap();
        tx.execute("INSERT INTO event VALUES('e',1,'s',1,0,'pumpfun','TradeEvent','{}',1000,1000,'PENDING','pool:fixture')",[]).unwrap();
        let before=tx.total_changes();recover(&tx,"pool","fixture",None,90).unwrap();
        save_state(&tx,"e","PENDING",Some("pool:fixture")).unwrap();assert_eq!(tx.total_changes(),before);
        recover(&tx,"pool","fixture",None,101).unwrap();
        assert_eq!(tx.query_row("SELECT priority,attempts,next_at FROM recovery WHERE kind='pool' AND key='fixture'",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?))).unwrap(),(101,1,121000));
        tx.commit().unwrap();
    }
    #[test]fn migration_preserves_existing_checkpoint(){
        let db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();
        db.execute("INSERT INTO checkpoint VALUES(1,42,'hash','fixture')",[]).unwrap();db.execute_batch(MIGRATION_2).unwrap();db.execute_batch(MIGRATION_3).unwrap();db.execute_batch(MIGRATION_4).unwrap();
        let cursor:i64=db.query_row("SELECT cursor FROM checkpoint",[],|r|r.get(0)).unwrap();assert_eq!(cursor,42);
        let v:i64=db.pragma_query_value(None,"user_version",|r|r.get(0)).unwrap();assert_eq!(v,4);
    }
    #[test]fn lifecycle_baseline_pool_only_late_identity_and_rollback(){
        let mut db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();db.execute_batch(MIGRATION_2).unwrap();db.execute_batch(MIGRATION_3).unwrap();db.execute_batch(MIGRATION_4).unwrap();
        db.execute("INSERT INTO checkpoint VALUES(1,42,'hash','fixture')",[]).unwrap();
        let mint=bs58::encode([7_u8;32]).into_string();
        let curve=ident::curve(&mint).unwrap();let pool=ident::canonical_pool(&mint,ident::SOL).unwrap();
        let other=bs58::encode([8_u8;32]).into_string();let other_curve=ident::curve(&other).unwrap();
        db.execute("INSERT INTO pool VALUES(?1,?2,?3,10)",params![pool,mint,ident::SOL]).unwrap();
        db.execute("INSERT INTO token(mint,curve,quote,identity_source,identity_slot,last_seen) VALUES(?1,?2,?3,'VERIFIED_ACCOUNT_READ',12,1000)",params![other,other_curve,ident::SOL]).unwrap();
        let tx=db.transaction().unwrap();crate::lifecycle::migrate(&tx,2000).unwrap();tx.commit().unwrap();
        assert_eq!(db.query_row("PRAGMA user_version",[],|r|r.get::<_,i64>(0)).unwrap(),5);
        assert_eq!(db.query_row("SELECT cursor FROM checkpoint",[],|r|r.get::<_,i64>(0)).unwrap(),42);
        assert_eq!(db.query_row("SELECT count(*) FROM lifecycle_registry",[],|r|r.get::<_,i64>(0)).unwrap(),2);
        assert_eq!(db.query_row("SELECT has_token,pool_count FROM lifecycle_history WHERE mint=?1",[&mint],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?))).unwrap(),(0,1));
        assert_eq!(db.query_row("SELECT evidence_received_at_ms FROM lifecycle_history WHERE mint=?1",[&mint],|r|r.get::<_,Option<i64>>(0)).unwrap(),None);
        let tx=db.transaction().unwrap();
        tx.execute("INSERT INTO token(mint,curve,quote,identity_source,identity_slot,complete_slot,last_seen) VALUES(?1,?2,?3,'VERIFIED_ACCOUNT_READ',20,20,3000)",params![mint,curve,ident::SOL]).unwrap();
        crate::lifecycle::record(&tx,&mint,crate::lifecycle::Evidence{receipt:43,event_key:None,kind:"VERIFIED_MINT_ACCOUNT",received:3000,slot:20}).unwrap();
        crate::lifecycle::record(&tx,&mint,crate::lifecycle::Evidence{receipt:44,event_key:None,kind:"VERIFIED_MINT_ACCOUNT",received:4000,slot:21}).unwrap();
        assert_eq!(tx.query_row("SELECT count(*) FROM lifecycle_history WHERE mint=?1",[&mint],|r|r.get::<_,i64>(0)).unwrap(),2);
        tx.commit().unwrap();
        // A later accepted completion observation can refine a prior account
        // read's completion witness to an earlier slot. It is not a fabricated
        // earlier registration time.
        let tx=db.transaction().unwrap();
        let body=json!({"fields":{"mint":mint,"bonding_curve":curve,"quote_mint":ident::SOL}});
        tx.execute("INSERT INTO event VALUES('complete',45,'s',15,0,'pumpfun','CompleteEvent',?1,5000,1000,'NEW',NULL)",[body.to_string()]).unwrap();
        let row=Row{key:"complete".into(),receipt:45,slot:15,ordinal:0,program:"pumpfun".into(),name:"CompleteEvent".into(),body,received:5000,chain:1000};
        apply(&tx,&row).unwrap();
        assert_eq!(tx.query_row("SELECT complete_slot FROM lifecycle_history WHERE mint=?1 ORDER BY id DESC LIMIT 1",[&mint],|r|r.get::<_,i64>(0)).unwrap(),15);
        tx.rollback().unwrap();
        assert_eq!(db.query_row("SELECT complete_slot FROM token WHERE mint=?1",[&mint],|r|r.get::<_,i64>(0)).unwrap(),20);
        assert_eq!(db.query_row("SELECT count(*) FROM lifecycle_history WHERE mint=?1",[&mint],|r|r.get::<_,i64>(0)).unwrap(),2);
        assert_eq!(db.query_row("SELECT count(*) FROM lifecycle_registry WHERE monitoring_state!='UNCLASSIFIED'",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }
    #[test]fn risk_evidence_migration_preserves_snapshot_and_checkpoint(){
        let db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();db.execute_batch(MIGRATION_2).unwrap();
        db.execute_batch(MIGRATION_3).unwrap();db.execute_batch(MIGRATION_4).unwrap();
        db.execute("INSERT INTO checkpoint VALUES(1,42,'hash','fixture')",[]).unwrap();
        db.execute("INSERT INTO vault_snapshot VALUES('pool','1','2',3,4)",[]).unwrap();
        db.execute_batch(MIGRATION_6).unwrap();
        assert_eq!(db.query_row("SELECT baseline_cursor FROM risk_evidence_meta",[],|r|r.get::<_,i64>(0)).unwrap(),42);
        assert_eq!(db.query_row("SELECT count(*) FROM vault_history",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert_eq!(db.query_row("SELECT quote_raw FROM vault_snapshot",[],|r|r.get::<_,String>(0)).unwrap(),"2");
    }
    #[test]fn projection_schema_and_window_null_semantics(){
        let mut db=Connection::open_in_memory().unwrap();db.execute_batch(SCHEMA).unwrap();
        let tx=db.transaction().unwrap();
        tx.execute("INSERT INTO event VALUES('e',1,'s',1,0,'pumpfun','TradeEvent','{}',1000,1000,'TRADE',NULL)",[]).unwrap();
        tx.execute("INSERT INTO trade VALUES('e','m','p','buy','w',1000,1000,1,'1','1','SOL',1.0,NULL,NULL,NULL,'CURVE_RESERVE_MARK',1,0)",[]).unwrap();
        tx.commit().unwrap();let w=window(&db,"m",0,2000).unwrap();
        assert_eq!(w.buys,1);assert_eq!(w.unique_buyers,1);assert_eq!(w.unpriced_trades,1);assert!(w.volume_usd.is_none());
    }
}
