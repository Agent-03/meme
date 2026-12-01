//! RUST.3: isolated, durable receipt store. Acknowledgement means COMMIT succeeded.
//! No legacy database is opened, no provider calls, no inferred unique trade counts.
pub mod archive;
use meme_decoder::decode_receipt;
use meme_evidence::Signature;
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}},
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use thiserror::Error;
use tokio::sync::{mpsc, oneshot};

pub const DB_NAME: &str = "meme-rust-v1.sqlite";
pub const MAX_RECEIPT_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_BATCH_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_BATCH_RECORDS: usize = 256;
const APP_ID: i64 = 0x4d525533;
const SCHEMA: &str = r#"
CREATE TABLE receipts (
 id INTEGER PRIMARY KEY,
 sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256)=64),
 kind TEXT NOT NULL,
 signature TEXT,
 slot TEXT,
 raw BLOB NOT NULL,
 decode_status TEXT NOT NULL CHECK(decode_status IN ('DECODED','NOT_ELIGIBLE','MALFORMED')),
 report_json TEXT,
 event_count INTEGER NOT NULL CHECK(event_count>=0),
 rejected INTEGER NOT NULL CHECK(rejected>=0),
 committed_at_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX receipt_identity ON receipts(signature,slot);
CREATE INDEX receipt_kind ON receipts(kind,id);
CREATE TABLE events (
 receipt_id INTEGER NOT NULL REFERENCES receipts(id) ON DELETE RESTRICT,
 ordinal INTEGER NOT NULL CHECK(ordinal>=0),
 program TEXT NOT NULL,
 name TEXT NOT NULL,
 schema_blob TEXT NOT NULL,
 payload_hex TEXT NOT NULL,
 event_json TEXT NOT NULL,
 PRIMARY KEY(receipt_id,ordinal)
) STRICT, WITHOUT ROWID;
CREATE INDEX event_kind ON events(program,name,receipt_id);
PRAGMA application_id=1297241395;
PRAGMA user_version=1;
"#;

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("storage filesystem operation failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("SQLite operation failed: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("unsafe or foreign storage path/schema")]
    ForeignStore,
    #[error("storage directory is already locked by another engine")]
    Locked,
    #[error("receipt or batch exceeds configured safety bounds")]
    Bounds,
    #[error("storage writer stopped; commit not confirmed")]
    Closed,
    #[error("storage writer failed; commit not confirmed")]
    WriterFailed,
    #[error("storage writer panicked")]
    Panicked,
    #[error("live evidence archive failed: {0}")]
    Archive(String),
    #[error("stored evidence integrity check failed")]
    Integrity,
}

#[derive(Clone, Debug)]
pub struct Options {
    pub directory: PathBuf,
    pub queue_batches: usize,
}
impl Options {
    pub fn new(directory: impl Into<PathBuf>) -> Self {
        Self { directory: directory.into(), queue_batches: 8 }
    }
}

#[derive(Debug)]
struct EventRow {
    program: &'static str,
    name: String,
    schema_blob: String,
    payload: String,
    json: String,
}
#[derive(Debug)]
pub struct Prepared {
    raw: Vec<u8>,
    observed_at: Option<i64>,
    hash: String,
    kind: String,
    signature: Option<String>,
    slot: Option<String>,
    status: &'static str,
    report: Option<String>,
    rejected: usize,
    events: Vec<EventRow>,
    // Account for decoded copies as well as original evidence in the queue.
    weight: usize,
}
impl Prepared {
    /// Run off the network event loop. Raw bytes are retained even for invalid
    /// JSON or unrecognized record types; no newline normalization here.
    pub fn from_raw(raw: Vec<u8>) -> Result<Self, StorageError> {
        if raw.is_empty() || raw.len() > MAX_RECEIPT_BYTES { return Err(StorageError::Bounds); }
        let hash = hex::encode(Sha256::digest(&raw));
        let parsed = serde_json::from_slice::<Value>(&raw);
        let mut p = Self { raw, observed_at: None, hash, kind: "MALFORMED".into(), signature: None, slot: None,
            status: "MALFORMED", report: None, rejected: 0, events: Vec::new(), weight: 0 };
        p.weight = p.raw.len();
        if let Ok(v) = parsed {
            p.observed_at=v["at"].as_i64().filter(|n|*n>0);
            p.kind = v["type"].as_str().filter(|s| s.len() <= 128).unwrap_or("untyped").to_owned();
            let tx = v.get("rawTransaction").unwrap_or(&v);
            p.signature = v["signature"].as_str()
                .or_else(|| tx["transaction"]["signatures"][0].as_str())
                .and_then(|s| Signature::try_from(s.to_owned()).ok())
                .map(String::from);
            p.slot = v["slot"].as_u64().or_else(|| tx["slot"].as_u64()).map(|s| s.to_string());
            p.status = "NOT_ELIGIBLE";
            if let Some(report) = decode_receipt(&v) {
                p.status = "DECODED";
                p.rejected = report.rejected;
                let report_json = serde_json::to_string(&report).map_err(|_| StorageError::Integrity)?;
                p.weight = p.weight.saturating_add(report_json.len());
                p.report = Some(report_json);
                for e in report.events {
                    let json = serde_json::to_string(&e).map_err(|_| StorageError::Integrity)?;
                    let program = match e.program {
                        meme_decoder::Program::Pumpfun => "pumpfun",
                        meme_decoder::Program::Pumpswap => "pumpswap",
                    };
                    p.weight = p.weight.saturating_add(json.len()).saturating_add(e.payload.len())
                        .saturating_add(e.name.len()).saturating_add(e.schema_blob.len()).saturating_add(256);
                    p.events.push(EventRow { program, name: e.name, schema_blob: e.schema_blob,
                        payload: e.payload, json });
                }
            }
        }
        if p.weight > MAX_BATCH_BYTES { return Err(StorageError::Bounds); }
        Ok(p)
    }
    pub fn weight(&self) -> usize { self.weight }
    pub fn received_at_ms(&self)->Option<i64>{self.observed_at}
    /// Borrow only the already decoded observation; no second raw payload copy.
    pub fn preview(&self)->Option<Observation<'_>>{
        Some(Observation{signature:self.signature.as_deref()?,slot:self.slot.as_deref()?.parse().ok()?,
            received_at:self.observed_at?,kind:&self.kind,report:self.report.as_deref()?,sha256:&self.hash})
    }
}

pub struct Observation<'a>{pub signature:&'a str,pub slot:i64,pub received_at:i64,pub kind:&'a str,pub report:&'a str,pub sha256:&'a str}
#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub inserted_receipts: u64,
    pub duplicate_receipts: u64,
    pub inserted_events: u64,
    pub malformed_receipts: u64,
    pub rejected_events: u64,
}
impl Commit {
    pub fn merge(&mut self, other: Self) {
        self.inserted_receipts += other.inserted_receipts;
        self.duplicate_receipts += other.duplicate_receipts;
        self.inserted_events += other.inserted_events;
        self.malformed_receipts += other.malformed_receipts;
        self.rejected_events += other.rejected_events;
    }
}
#[derive(Clone,Debug,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ArchiveStage{pub samples:u64,pub total_ms:f64,pub max_ms:f64,pub buckets:[u64;11]}
impl ArchiveStage{
    pub(crate) fn record(&mut self,start:Instant){
        let ms=start.elapsed().as_secs_f64()*1000.0;
        let i=[1.0,5.0,10.0,25.0,50.0,100.0,250.0,500.0,1000.0,5000.0].iter().position(|b|ms<=*b).unwrap_or(10);
        self.samples+=1;self.total_ms+=ms;self.max_ms=self.max_ms.max(ms);self.buckets[i]+=1;
    }
}
#[derive(Clone,Debug,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct ArchiveProfile{
    pub startup_ms:f64,pub startup_checked_frames:u64,pub startup_repaired_frames:u64,pub startup_reused_frames:u64,
    pub legacy_exact_lookups:u64,pub legacy_negative_skips:u64,pub live_exact_lookups:u64,pub live_negative_skips:u64,
    pub dedup:ArchiveStage,pub encode:ArchiveStage,pub append_sync:ArchiveStage,pub readback:ArchiveStage,
    pub head_sync:ArchiveStage,pub locator_insert:ArchiveStage,pub locator_commit:ArchiveStage,
}
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub healthy: bool,
    pub committed_receipts: u64,
    pub committed_events: u64,
    pub duplicate_receipts_this_run: u64,
    pub batches_committed: u64,
    pub batches_failed: u64,
    pub last_commit_ms: f64,
    pub max_commit_ms: f64,
    pub total_commit_ms: f64,
    pub error: Option<&'static str>,
    pub live_batches: u64,
    pub enrichment_batches: u64,
    pub live_receipts: u64,
    pub enrichment_receipts: u64,
    pub last_batch_records: usize,
    pub max_batch_records: usize,
    pub total_queue_wait_ms: f64,
    pub max_queue_wait_ms: f64,
    pub total_sql_write_ms: f64,
    pub total_sync_commit_ms: f64,
    pub max_sync_commit_ms: f64,
    pub checkpoint_runs: u64,
    pub checkpoint_errors: u64,
    pub checkpoint_busy: u64,
    pub wal_bytes: u64,
    pub wal_frames: i64,
    pub checkpointed_frames: i64,
    pub max_checkpoint_ms: f64,
    pub archive_receipts:u64,pub archive_segments:u64,pub archive_bytes:u64,pub legacy_high_water:u64,pub archive_high_water:u64,
    pub total_archive_publish_ms:f64,pub max_archive_publish_ms:f64,pub total_locator_write_ms:f64,
    pub archive_head_journal:bool,pub archive_pack_files:u64,pub archive_packed_frames:u64,pub archive_partial_tail_bytes:u64,pub archive_profile:ArchiveProfile,
    pub locator_checkpoint_runs:u64,pub locator_checkpoint_errors:u64,pub locator_checkpoint_busy:u64,pub locator_wal_bytes:u64,pub locator_max_checkpoint_ms:f64,
    pub locator_log_frames:i64,pub locator_checkpointed_frames:i64,pub locator_pending_frames:i64,pub locator_checkpoint_duration:ArchiveStage,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub schema_version: u32,
    pub backend:&'static str,
    pub journal_mode: &'static str,
    pub synchronous: &'static str,
    pub queue_batches: usize,
    pub queued_batches: usize,
    pub enrichment_queue_batches: usize,
    pub enrichment_queued_batches: usize,
    pub max_batch_bytes: usize,
    #[serde(flatten)]
    pub metrics: Metrics,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verification {
    pub quick_check: bool,
    pub foreign_key_violations: u64,
    pub receipts: u64,
    pub events: u64,
    pub receipt_event_count_mismatches: u64,
    pub report_event_mismatches: u64,
    pub hashes_checked: u64,
    pub hash_mismatches: u64,
    pub passed: bool,
}

enum Command {
    Write(Vec<Prepared>, Instant, oneshot::Sender<Result<Commit, StorageError>>),
    Verify(oneshot::Sender<Result<Verification, StorageError>>),
}
#[derive(Clone)]
pub struct Handle {
    tx: mpsc::Sender<Command>,
    enrichment: mpsc::Sender<Command>,
    metrics: Arc<Mutex<Metrics>>,
    archive_mode:bool,
}
impl Handle {
    pub async fn submit(&self, batch: Vec<Prepared>) -> Result<Commit, StorageError> {
        self.submit_to(batch, &self.tx).await
    }
    pub async fn submit_enrichment(&self, batch: Vec<Prepared>) -> Result<Commit, StorageError> {
        self.submit_to(batch, &self.enrichment).await
    }
    async fn submit_to(&self, batch: Vec<Prepared>, lane: &mpsc::Sender<Command>) -> Result<Commit, StorageError> {
        if batch.is_empty() || batch.len() > MAX_BATCH_RECORDS ||
            batch.iter().try_fold(0_usize, |n, p| n.checked_add(p.weight)).unwrap_or(usize::MAX) > MAX_BATCH_BYTES {
            return Err(StorageError::Bounds);
        }
        let (tx, rx) = oneshot::channel();
        // Backpressure: await capacity; never silently discard an accepted batch.
        lane.send(Command::Write(batch, Instant::now(), tx)).await.map_err(|_| StorageError::Closed)?;
        rx.await.map_err(|_| StorageError::Closed)?
    }
    pub async fn verify(&self) -> Result<Verification, StorageError> {
        let (tx, rx) = oneshot::channel();
        self.tx.send(Command::Verify(tx)).await.map_err(|_| StorageError::Closed)?;
        rx.await.map_err(|_| StorageError::Closed)?
    }
    pub fn status(&self) -> Status {
        let cap = self.tx.max_capacity();
        let mut metrics = self.metrics.lock().unwrap_or_else(|p| p.into_inner()).clone();
        if self.tx.is_closed() { metrics.healthy = false; }
        Status { schema_version: 1, backend:if self.archive_mode{"ZSTD_ARCHIVE_FIRST"}else{"SQLITE_RAW"}, journal_mode:if self.archive_mode{"APPEND_ONLY_SEGMENTS"}else{"WAL"}, synchronous: "FULL",
            queue_batches: cap, queued_batches: cap - self.tx.capacity(), enrichment_queue_batches: self.enrichment.max_capacity(), enrichment_queued_batches: self.enrichment.max_capacity()-self.enrichment.capacity(), max_batch_bytes: MAX_BATCH_BYTES, metrics }
    }
}
pub struct Store {
    handle: Handle,
    join: JoinHandle<Result<(), StorageError>>,
}
impl Store {
    pub fn open(opts: Options) -> Result<Self, StorageError> {Self::open_backend(opts,false)}
    /// Engine cutover: original SQLite must exist; no fallback to raw writes.
    pub fn open_archive(opts: Options) -> Result<Self, StorageError> {Self::open_backend(opts,true)}
    fn open_backend(opts: Options,archive_mode:bool) -> Result<Self, StorageError> {
        if !(1..=32).contains(&opts.queue_batches) { return Err(StorageError::Bounds); }
        let (tx, rx) = mpsc::channel(opts.queue_batches);
        let (enrichment, enrichment_rx) = mpsc::channel(2);
        let metrics = Arc::new(Mutex::new(Metrics::default()));
        let writer_metrics = Arc::clone(&metrics);
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel(1);
        let join = thread::Builder::new().name("meme-evidence-writer".into()).spawn(move || {
            if archive_mode{
                let mut writer=match archive::live::Writer::open(&opts.directory){Ok(w)=>w,Err(e)=>{let _=ready_tx.send(Err(e));return Ok(());}};
                {let mut m=writer_metrics.lock().unwrap_or_else(|p|p.into_inner());let (r,e)=writer.counts();m.committed_receipts=r;m.committed_events=e;m.healthy=true;writer.metrics(&mut m);}
                if ready_tx.send(Ok(())).is_err(){return Ok(());}
                let finished=AtomicBool::new(false);
                let result=thread::scope(|scope|{
                    // RAII stop also handles an unexpected writer unwind.
                    struct Stop<'a>(&'a AtomicBool);
                    impl Drop for Stop<'_>{fn drop(&mut self){self.0.store(true,Ordering::Release);}}
                    let guard=Stop(&finished);
                    let checkpoint=scope.spawn(||locator_checkpoint_loop(&opts.directory,&writer_metrics,&finished));
                    let result=writer_loop(&mut writer,rx,enrichment_rx,&writer_metrics);
                    drop(guard);checkpoint.join().map_err(|_|StorageError::Panicked)?;
                    result
                });
                let mut m=writer_metrics.lock().unwrap_or_else(|p|p.into_inner());m.healthy=false;if result.is_err(){m.error=Some("ARCHIVE_WRITER_FAILED");}
                return result;
            }
            let (mut conn, _lock) = match open_database(&opts.directory) {
                Ok(db) => db,
                Err(e) => { let _ = ready_tx.send(Err(e)); return Ok(()); }
            };
            match counts(&conn) {
                Ok((r, e)) => {
                    let mut m = writer_metrics.lock().unwrap_or_else(|p| p.into_inner());
                    m.committed_receipts = r; m.committed_events = e; m.healthy = true;
                }
                Err(e) => { let _ = ready_tx.send(Err(e)); return Ok(()); }
            }
            if ready_tx.send(Ok(())).is_err() { return Ok(()); }
            let result = thread::scope(|scope| {
                let finished=Arc::new(AtomicBool::new(false));
                let checkpoint_stop=Arc::clone(&finished);
                let checkpoint_dir=opts.directory.clone();
                let checkpoint_metrics=Arc::clone(&writer_metrics);
                let checkpoint=scope.spawn(move || checkpoint_loop(&checkpoint_dir,&checkpoint_metrics,&checkpoint_stop));
                let result=writer_loop(&mut conn, rx, enrichment_rx, &writer_metrics);
                finished.store(true,Ordering::Release);
                checkpoint.join().map_err(|_|StorageError::Panicked)?;
                if result.is_ok(){conn.query_row("PRAGMA wal_checkpoint(PASSIVE)",[],|_|Ok(()))?;}
                result
            });
            let mut m = writer_metrics.lock().unwrap_or_else(|p| p.into_inner());
            m.healthy = false;
            if result.is_err() { m.error = Some("STORAGE_WRITER_FAILED"); }
            result
        })?;
        match ready_rx.recv() {
            Ok(Ok(())) => Ok(Self { handle: Handle { tx, enrichment, metrics,archive_mode }, join }),
            Ok(Err(e)) => { let _ = join.join(); Err(e) }
            Err(_) => { let _ = join.join(); Err(StorageError::Panicked) }
        }
    }
    pub fn handle(&self) -> Handle { self.handle.clone() }
    /// Drop all cloned handles before calling. Drains accepted work, joins
    /// the single writer and releases the directory lock. Call off Tokio workers.
    pub fn close(self) -> Result<(), StorageError> {
        let Self { handle, join } = self;
        drop(handle);
        join.join().map_err(|_| StorageError::Panicked)?
    }
}

fn safe_file(path: &Path) -> Result<bool, StorageError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if !meta.is_file() || meta.file_type().is_symlink() { return Err(StorageError::ForeignStore); }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if meta.nlink() != 1 { return Err(StorageError::ForeignStore); }
            }
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}
fn open_database(directory: &Path) -> Result<(Connection, File), StorageError> {
    fs::create_dir_all(directory)?;
    if fs::symlink_metadata(directory)?.file_type().is_symlink() { return Err(StorageError::ForeignStore); }
    let root = directory.canonicalize()?;
    let lock_path = root.join("meme-rust-writer.lock");
    safe_file(&lock_path)?;
    let lock = OpenOptions::new().read(true).write(true).create(true).truncate(false).open(lock_path)?;
    fs2::FileExt::try_lock_exclusive(&lock).map_err(|_| StorageError::Locked)?;
    if root.join(archive::live::DIRECTORY).exists()||root.join(archive::live::LOCATOR).exists(){return Err(StorageError::ForeignStore);}
    let path = root.join(DB_NAME);
    let existed = safe_file(&path)?;
    for suffix in ["-wal", "-shm", "-journal"] {
        let present = safe_file(&root.join(format!("{DB_NAME}{suffix}")))?;
        if present && !existed { return Err(StorageError::ForeignStore); }
    }
    let mut conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    let id: i64 = conn.pragma_query_value(None, "application_id", |r| r.get(0))?;
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if existed {
        if id != APP_ID || version != 1 { return Err(StorageError::ForeignStore); }
    } else {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(SCHEMA)?;
        tx.commit()?;
    }
    let mode: String = conn.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") { return Err(StorageError::ForeignStore); }
    conn.execute_batch("PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA wal_autocheckpoint=32768;")?;
    Ok((conn, lock))
}
fn counts(conn: &Connection) -> Result<(u64, u64), StorageError> {
    Ok((conn.query_row("SELECT count(*) FROM receipts", [], |r| r.get(0))?,
        conn.query_row("SELECT count(*) FROM events", [], |r| r.get(0))?))
}
fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default().as_millis().min(i64::MAX as u128) as i64
}
#[cfg(test)]
fn write_batch(conn: &mut Connection, batch: Vec<Prepared>) -> Result<Commit, StorageError> {
    write_profiled_batch(conn,batch).map(|(result,_,_)|result)
}
fn write_profiled_batch(conn: &mut Connection, batch: Vec<Prepared>) -> Result<(Commit,f64,f64), StorageError> {
    let started=Instant::now();
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut result = Commit::default();
    let at = now_ms();
    for p in batch {
        let inserted = tx.prepare_cached(
            "INSERT INTO receipts(sha256,kind,signature,slot,raw,decode_status,report_json,event_count,rejected,committed_at_ms)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(sha256) DO NOTHING")?.execute(params![p.hash,p.kind,p.signature,p.slot,p.raw,p.status,p.report,p.events.len() as i64,p.rejected as i64,at])?;
        if inserted == 0 { result.duplicate_receipts += 1; continue; }
        let id = tx.last_insert_rowid();
        for (ordinal, e) in p.events.into_iter().enumerate() {
            tx.prepare_cached("INSERT INTO events(receipt_id,ordinal,program,name,schema_blob,payload_hex,event_json) VALUES(?1,?2,?3,?4,?5,?6,?7)")?.execute(params![id,ordinal as i64,e.program,e.name,e.schema_blob,e.payload,e.json])?;
            result.inserted_events += 1;
        }
        result.inserted_receipts += 1;
        result.malformed_receipts += u64::from(p.status == "MALFORMED");
        result.rejected_events += p.rejected as u64;
    }
    let sql_ms=started.elapsed().as_secs_f64()*1000.0;
    let sync_started=Instant::now();
    tx.commit()?;
    Ok((result,sql_ms,sync_started.elapsed().as_secs_f64()*1000.0))
}
fn verify_database(conn: &Connection) -> Result<Verification, StorageError> {
    let quick_check = {
        let mut stmt = conn.prepare("PRAGMA quick_check")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>,_>>()?;
        rows.len() == 1 && rows[0] == "ok"
    };
    let foreign_key_violations = conn.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |r| r.get::<_,u64>(0))?;
    let (receipts, events) = counts(conn)?;
    let mismatches = conn.query_row("SELECT count(*) FROM receipts r WHERE r.event_count != (SELECT count(*) FROM events e WHERE e.receipt_id=r.id)", [], |r| r.get::<_,u64>(0))?;
    // Ensure each eligible report's ordered event copies equal the queryable rows.
    let report_mismatches = conn.query_row(
        "SELECT count(*) FROM receipts r WHERE
         (r.decode_status='DECODED' AND (r.report_json IS NULL OR
             json_array_length(r.report_json,'$.events') IS NOT r.event_count OR
             json_extract(r.report_json,'$.rejected') IS NOT r.rejected OR
             EXISTS(SELECT 1 FROM events e WHERE e.receipt_id=r.id AND
                 (json(e.event_json) IS NOT json(json_extract(r.report_json,'$.events[' || e.ordinal || ']')) OR
                 json_extract(e.event_json,'$.program') IS NOT e.program OR
                 json_extract(e.event_json,'$.name') IS NOT e.name OR
                 json_extract(e.event_json,'$.schemaBlob') IS NOT e.schema_blob OR
                 json_extract(e.event_json,'$.payload') IS NOT e.payload_hex)))) OR
         (r.decode_status!='DECODED' AND (r.report_json IS NOT NULL OR r.event_count!=0 OR r.rejected!=0))",
        [], |r| r.get::<_,u64>(0))?;
    let (mut checked, mut bad) = (0_u64,0_u64);
    let mut stmt = conn.prepare("SELECT sha256,raw FROM receipts ORDER BY id")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let hash: String = row.get(0)?;
        let raw: Vec<u8> = row.get(1)?;
        checked += 1;
        if hex::encode(Sha256::digest(raw)) != hash { bad += 1; }
    }
    Ok(Verification { quick_check, foreign_key_violations, receipts, events,
        receipt_event_count_mismatches: mismatches, report_event_mismatches: report_mismatches, hashes_checked: checked, hash_mismatches: bad,
        passed: quick_check && foreign_key_violations == 0 && mismatches == 0 && report_mismatches == 0 && bad == 0 && checked == receipts })
}
// Routine passive checkpoints run on a separate connection. The foreground
// 32768-page autocheckpoint remains a fallback; WAL is never deleted manually.
fn checkpoint_loop(directory:&Path,metrics:&Mutex<Metrics>,stop:&AtomicBool){
    let path=directory.join(DB_NAME);
    let Ok(conn)=Connection::open_with_flags(&path,OpenFlags::SQLITE_OPEN_READ_WRITE)else{
        metrics.lock().unwrap_or_else(|p|p.into_inner()).checkpoint_errors+=1;return;
    };
    if conn.execute_batch("PRAGMA busy_timeout=250; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0;").is_err(){
        metrics.lock().unwrap_or_else(|p|p.into_inner()).checkpoint_errors+=1;return;
    }
    let wal=directory.join(format!("{DB_NAME}-wal"));
    while !stop.load(Ordering::Acquire){
        for _ in 0..20{
            if stop.load(Ordering::Acquire){return;}
            thread::sleep(Duration::from_millis(100));
        }
        let size=fs::metadata(&wal).map(|m|m.len()).unwrap_or(0);
        metrics.lock().unwrap_or_else(|p|p.into_inner()).wal_bytes=size;
        if size<8*1024*1024{continue;}
        let start=Instant::now();
        let result=conn.query_row("PRAGMA wal_checkpoint(PASSIVE)",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)));
        let ms=start.elapsed().as_secs_f64()*1000.0;
        let mut m=metrics.lock().unwrap_or_else(|p|p.into_inner());
        m.checkpoint_runs+=1;m.max_checkpoint_ms=m.max_checkpoint_ms.max(ms);
        match result{
            Ok((busy,log,done))=>{m.wal_frames=log;m.checkpointed_frames=done;if busy!=0{m.checkpoint_busy+=1;}},
            Err(_)=>m.checkpoint_errors+=1,
        }
    }
}
// Passive locator checkpoints are no longer triggered inside a live batch.
// Derived WAL only; the raw archive remains independently fsynced.
fn locator_checkpoint_loop(directory:&Path,metrics:&Mutex<Metrics>,stop:&AtomicBool){
    let path=directory.join(archive::live::LOCATOR);
    let Ok(conn)=Connection::open_with_flags(&path,OpenFlags::SQLITE_OPEN_READ_WRITE)else{metrics.lock().unwrap_or_else(|p|p.into_inner()).locator_checkpoint_errors+=1;return;};
    if conn.execute_batch("PRAGMA busy_timeout=250; PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0;").is_err(){metrics.lock().unwrap_or_else(|p|p.into_inner()).locator_checkpoint_errors+=1;return;}
    let wal=directory.join(format!("{}-wal",archive::live::LOCATOR));
    let mut last_batches=0;let mut pending=0_i64;let mut last=Instant::now();
    while !stop.load(Ordering::Acquire){
        thread::sleep(Duration::from_millis(250));
        if stop.load(Ordering::Acquire){return;}
        let size=fs::metadata(&wal).map(|m|m.len()).unwrap_or(0);
        let batches={let mut m=metrics.lock().unwrap_or_else(|p|p.into_inner());m.locator_wal_bytes=size;m.batches_committed};
        // Small/reused WALs need no constant full sweeps. Under pressure,
        // service outstanding frames earlier instead of a giant foreground
        // autocheckpoint. Physical allocation is distinct from pending frames.
        let interval=if size>=64*1024*1024{Duration::from_millis(500)}else{Duration::from_secs(1)};
        if last.elapsed()<interval||size<8*1024*1024||(batches==last_batches&&pending==0){continue;}
        last_batches=batches;last=Instant::now();let stage=Instant::now();
        let result=conn.query_row("PRAGMA wal_checkpoint(PASSIVE)",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)));
        let mut m=metrics.lock().unwrap_or_else(|p|p.into_inner());
        m.locator_checkpoint_runs+=1;m.locator_checkpoint_duration.record(stage);
        m.locator_max_checkpoint_ms=m.locator_checkpoint_duration.max_ms;
        m.locator_wal_bytes=fs::metadata(&wal).map(|m|m.len()).unwrap_or(0);
        match result{
            Ok((busy,log,done))=>{
                pending=(log-done).max(0);m.locator_log_frames=log;m.locator_checkpointed_frames=done;m.locator_pending_frames=pending;
                if busy!=0||pending>0{m.locator_checkpoint_busy+=1;}
            },
            Err(_)=>{m.locator_checkpoint_errors+=1;pending=1;}
        }
    }
}
trait Backend{
    fn write(&mut self,batch:Vec<Prepared>)->Result<(Commit,f64,f64),StorageError>;
    fn verify(&self)->Result<Verification,StorageError>;
    fn archive_metrics(&self,_m:&mut Metrics)->bool{false}
}
impl Backend for Connection{
    fn write(&mut self,batch:Vec<Prepared>)->Result<(Commit,f64,f64),StorageError>{write_profiled_batch(self,batch)}
    fn verify(&self)->Result<Verification,StorageError>{verify_database(self)}
}
impl Backend for archive::live::Writer{
    fn write(&mut self,batch:Vec<Prepared>)->Result<(Commit,f64,f64),StorageError>{archive::live::Writer::write(self,batch)}
    fn verify(&self)->Result<Verification,StorageError>{archive::live::Writer::verify(self)}
    fn archive_metrics(&self,m:&mut Metrics)->bool{self.metrics(m);true}
}
fn writer_loop(backend: &mut impl Backend, mut rx: mpsc::Receiver<Command>, mut enrichment: mpsc::Receiver<Command>, metrics: &Mutex<Metrics>) -> Result<(), StorageError> {
    // Dedicated OS thread; this runtime only waits on the two bounded channels.
    // Prefer live receipts; a bounded 16-command burst guarantees enrichment
    // progress even under a continuous live load.
    let runtime=tokio::runtime::Builder::new_current_thread().build()?;
    let mut live_closed=false;
    let mut low_closed=false;
    let mut burst=0_usize;
    while !live_closed||!low_closed{
        let (is_live,command)=runtime.block_on(async{
            if burst>=16{
                tokio::select!{biased;
                    cmd=enrichment.recv(),if !low_closed=>(false,cmd),
                    cmd=rx.recv(),if !live_closed=>(true,cmd),
                }
            }else{
                tokio::select!{biased;
                    cmd=rx.recv(),if !live_closed=>(true,cmd),
                    cmd=enrichment.recv(),if !low_closed=>(false,cmd),
                }
            }
        });
        let Some(command)=command else{if is_live{live_closed=true;}else{low_closed=true;}continue;};
        if is_live{burst=burst.saturating_add(1);}else{burst=0;}
        match command {
            Command::Write(batch, queued_at, ack) => {
                let start = Instant::now();
                let queue_ms=queued_at.elapsed().as_secs_f64()*1000.0;
                let records=batch.len();
                match backend.write(batch) {
                    Ok((result,sql_ms,sync_ms)) => {
                        let ms = start.elapsed().as_secs_f64() * 1000.0;
                        let mut m = metrics.lock().unwrap_or_else(|p| p.into_inner());
                        m.committed_receipts += result.inserted_receipts;
                        m.committed_events += result.inserted_events;
                        m.duplicate_receipts_this_run += result.duplicate_receipts;
                        m.batches_committed += 1; m.last_commit_ms = ms;
                        m.max_commit_ms = m.max_commit_ms.max(ms); m.total_commit_ms += ms;
                        m.last_batch_records=records;m.max_batch_records=m.max_batch_records.max(records);
                        m.total_queue_wait_ms+=queue_ms;m.max_queue_wait_ms=m.max_queue_wait_ms.max(queue_ms);
                        if backend.archive_metrics(&mut m){
                            m.total_archive_publish_ms+=sync_ms;m.max_archive_publish_ms=m.max_archive_publish_ms.max(sync_ms);m.total_locator_write_ms+=sql_ms;
                        }else{m.total_sql_write_ms+=sql_ms;m.total_sync_commit_ms+=sync_ms;m.max_sync_commit_ms=m.max_sync_commit_ms.max(sync_ms);}
                        if is_live{m.live_batches+=1;m.live_receipts+=result.inserted_receipts;}
                        else{m.enrichment_batches+=1;m.enrichment_receipts+=result.inserted_receipts;}
                        drop(m);
                        let _ = ack.send(Ok(result));
                    }
                    Err(e) => {
                        let mut m = metrics.lock().unwrap_or_else(|p| p.into_inner());
                        m.healthy = false; m.batches_failed += 1; m.error = Some("BATCH_COMMIT_FAILED");
                        drop(m);
                        let _ = ack.send(Err(StorageError::WriterFailed));
                        return Err(e);
                    }
                }
            }
            Command::Verify(ack) => {let _ = ack.send(backend.verify());}
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn raw(s: &str) -> Prepared { Prepared::from_raw(s.as_bytes().to_vec()).unwrap() }
    #[tokio::test]
    async fn exact_receipts_dedup_restart_and_malformed_bytes_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let opts = Options::new(dir.path());
        let store = Store::open(opts.clone()).unwrap();
        let h = store.handle();
        let first = h.submit(vec![raw(r#"{"type":"other"}"#),raw("broken"),raw(r#"{"type":"other"}"#)]).await.unwrap();
        assert_eq!((first.inserted_receipts,first.duplicate_receipts,first.malformed_receipts),(2,1,1));
        assert!(h.verify().await.unwrap().passed);
        drop(h); store.close().unwrap();
        let store = Store::open(opts).unwrap();
        let h = store.handle();
        assert_eq!(h.status().metrics.committed_receipts,2);
        assert_eq!(h.submit(vec![raw("broken")]).await.unwrap().duplicate_receipts,1);
        assert_eq!(h.verify().await.unwrap().hashes_checked,2);
        drop(h); store.close().unwrap();
    }
    #[test]
    fn foreign_database_and_second_writer_refused() {
        let dir = tempfile::tempdir().unwrap();
        let opts = Options::new(dir.path());
        let store = Store::open(opts.clone()).unwrap();
        assert!(matches!(Store::open(opts.clone()),Err(StorageError::Locked)));
        store.close().unwrap();
        let foreign = tempfile::tempdir().unwrap();
        let conn = Connection::open(foreign.path().join(DB_NAME)).unwrap();
        conn.execute_batch("CREATE TABLE legacy(x);").unwrap();
        drop(conn);
        assert!(matches!(Store::open(Options::new(foreign.path())),Err(StorageError::ForeignStore)));
    }
    #[test]
    fn rollback_includes_raw_and_events() {
        let dir = tempfile::tempdir().unwrap();
        let (mut conn,_lock) = open_database(dir.path()).unwrap();
        conn.execute_batch("CREATE TRIGGER reject_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
        let mut p = raw(r#"{"type":"other"}"#);
        p.events.push(EventRow { program:"pumpfun", name:"test".into(), schema_blob:"test".into(), payload:"00".into(), json:"{}".into() });
        assert!(write_batch(&mut conn,vec![raw("first"),p]).is_err());
        assert_eq!(counts(&conn).unwrap(),(0,0));
    }
    #[tokio::test]
    async fn atomic_events_and_concurrent_submissions() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(Options::new(dir.path())).unwrap();
        let h = store.handle();
        // Deterministic protocol-byte fixture only, not market evidence.
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let mut bytes = vec![95,114,97,156,212,46,152,8];
        bytes.extend([1_u8;96]);
        bytes.extend((-1_i64).to_le_bytes());
        bytes.extend([2_u8;32]);
        let record = serde_json::json!({
            "type":"program_log","observedSuccess":true,"err":null,"logRetention":"FULL",
            "logs":[format!("Program {} invoke [1]",meme_decoder::PUMPFUN),
                format!("Program data: {}",STANDARD.encode(bytes)),
                format!("Program {} success",meme_decoder::PUMPFUN)]
        });
        let p = Prepared::from_raw(serde_json::to_vec(&record).unwrap()).unwrap();
        assert_eq!(p.events.len(),1);
        assert_eq!(p.events[0].name,"CompleteEvent");
        let (a,b) = tokio::join!(h.submit(vec![p]),h.submit(vec![raw("other")]));
        assert_eq!(a.unwrap().inserted_events,1);
        assert_eq!(b.unwrap().inserted_receipts,1);
        let v = h.verify().await.unwrap();
        assert!(v.passed);
        assert_eq!((v.receipts,v.events),(2,1));
        drop(h); store.close().unwrap();
    }
    #[tokio::test]
    async fn priority_lanes_drain_and_preserve_acknowledgements() {
        let dir=tempfile::tempdir().unwrap();let store=Store::open(Options::new(dir.path())).unwrap();let h=store.handle();
        let (live,low)=tokio::join!(h.submit(vec![raw("live")]),h.submit_enrichment(vec![raw("enrichment")]));
        assert_eq!(live.unwrap().inserted_receipts,1);assert_eq!(low.unwrap().inserted_receipts,1);
        let status=h.status();assert_eq!(status.metrics.live_batches,1);assert_eq!(status.metrics.enrichment_batches,1);
        assert!(h.verify().await.unwrap().passed);drop(h);store.close().unwrap();
    }
    #[tokio::test]
    async fn bounds_do_not_enqueue_or_discard_accepted_batches() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(Options::new(dir.path())).unwrap();
        let h = store.handle();
        assert!(matches!(Prepared::from_raw(vec![0;MAX_RECEIPT_BYTES+1]),Err(StorageError::Bounds)));
        assert!(matches!(h.submit(vec![]).await,Err(StorageError::Bounds)));
        assert_eq!(h.status().metrics.committed_receipts,0);
        drop(h);store.close().unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn symlink_database_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::NamedTempFile::new().unwrap();
        std::os::unix::fs::symlink(other.path(),dir.path().join(DB_NAME)).unwrap();
        assert!(matches!(Store::open(Options::new(dir.path())),Err(StorageError::ForeignStore)));
    }
}
