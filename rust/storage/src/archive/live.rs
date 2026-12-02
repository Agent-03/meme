//! Live archive-first evidence, with an independently rebuildable locator DB.
//! Raw bytes are never inserted into SQLite after the legacy boundary.
use super::*;
use crate::{Commit,Metrics,StorageError,Verification};
use rusqlite::{params,OptionalExtension,Transaction};
use std::{cell::RefCell,collections::HashSet};

pub const DIRECTORY:&str="live-evidence-v1";
pub const LOCATOR:&str="meme-live-locator-v1.sqlite";
pub(super) const LIVE_FORMAT:&str="MEME-LIVE-EVIDENCE-ZSTD-1";
const LOCATOR_APP:i64=0x4d524c31;
const LOCATOR_SCHEMA:&str=r#"
CREATE TABLE segment(first_id INTEGER PRIMARY KEY,last_id INTEGER NOT NULL,previous_id INTEGER NOT NULL,
 previous_hash TEXT NOT NULL,digest TEXT NOT NULL,events INTEGER NOT NULL,stored_bytes INTEGER NOT NULL);
CREATE TABLE location(id INTEGER PRIMARY KEY,sha256 TEXT NOT NULL UNIQUE,segment_first INTEGER NOT NULL REFERENCES segment(first_id));
PRAGMA application_id=1297239089;
PRAGMA user_version=1;
"#;
fn convert(e:Box<dyn Error>)->StorageError{StorageError::Archive(e.to_string())}
fn open_legacy(directory:&Path)->Result<Connection>{
    let path=directory.join(DB_NAME);regular(&path)?;
    for suffix in ["-wal","-shm","-journal"]{
        let p=directory.join(format!("{DB_NAME}{suffix}"));
        match fs::symlink_metadata(&p){Ok(_)=>regular(&p)?,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{},Err(e)=>return Err(e.into())}
    }
    let db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;db.execute_batch("PRAGMA query_only=ON;")?;
    require(db.pragma_query_value(None,"application_id",|r|r.get::<_,i64>(0))?==0x4d525533
        &&db.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0))?==1,"unsupported legacy evidence schema")?;
    Ok(db)
}
fn manifest(db:&Connection,source_path:PathBuf)->Result<Manifest>{
    let last:Option<(u64,String)>=db.query_row("SELECT id,sha256 FROM receipts ORDER BY id DESC LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let first:Option<(u64,String)>=db.query_row("SELECT id,sha256 FROM receipts ORDER BY id LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let (first_source_id,first_source_hash)=first.unwrap_or((0,hex::encode(ZERO)));
    let (initial_after,initial_hash)=last.map_or((0,None),|(id,h)|(id,Some(h)));
    parse_hash(&first_source_hash)?;if let Some(h)=&initial_hash{parse_hash(h)?;}
    Ok(Manifest{format:LIVE_FORMAT.into(),source_path,source_app_id:0x4d525533,initial_after,initial_hash,first_source_id,first_source_hash})
}
const LOCATOR_MIGRATION:&str=r#"
CREATE TABLE packed_frame(first_id INTEGER PRIMARY KEY REFERENCES segment(first_id),name TEXT NOT NULL,
 offset INTEGER NOT NULL,length INTEGER NOT NULL);
PRAGMA user_version=2;
"#;
fn open_locator(directory:&Path)->Result<Connection>{
    let p=directory.join(LOCATOR);
    let existed=crate::safe_file(&p)?;
    for suffix in ["-wal","-shm","-journal"]{require(!crate::safe_file(&directory.join(format!("{LOCATOR}{suffix}")))?||existed,"orphan locator sidecar")?;}
    let mut db=Connection::open(&p)?;
    db.busy_timeout(Duration::from_secs(5))?;
    if !existed{let tx=db.transaction()?;tx.execute_batch(LOCATOR_SCHEMA)?;tx.commit()?;}
    require(db.pragma_query_value(None,"application_id",|r|r.get::<_,i64>(0))?==LOCATOR_APP,"foreign locator schema")?;
    let version:i64=db.pragma_query_value(None,"user_version",|r|r.get(0))?;
    if version==1{let tx=db.transaction()?;tx.execute_batch(LOCATOR_MIGRATION)?;tx.commit()?;}
    else{require(version==2,"foreign locator schema")?;}
    let mode:String=db.query_row("PRAGMA journal_mode=WAL",[],|r|r.get(0))?;require(mode=="wal","locator WAL unavailable")?;
    // The locator is not evidence. It is published only after archive fsync
    // and is checked/reconstructed against the entire chain before startup.
    db.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA wal_autocheckpoint=32768; PRAGMA journal_size_limit=67108864;")?;
    Ok(db)
}
#[derive(Clone,Debug,PartialEq,Eq)]
struct Pointer{first:u64,last:u64,previous:u64,previous_hash:String,digest:String,events:u64,stored:u64}
fn pointer_row(r:&rusqlite::Row<'_>)->rusqlite::Result<Pointer>{
    Ok(Pointer{first:r.get(0)?,last:r.get(1)?,previous:r.get(2)?,previous_hash:r.get(3)?,digest:r.get(4)?,events:r.get(5)?,stored:r.get(6)?})
}
fn pointer(s:&Segment,previous_hash:[u8;32],events:u64)->Pointer{
    Pointer{first:s.info.first_id,last:s.info.last_id,previous:s.info.previous_id,previous_hash:hex::encode(previous_hash),
        digest:hex::encode(s.digest),events,stored:s.info.stored_bytes}
}
fn packed_location(db:&Connection,first:u64)->Result<Option<pack::Location>>{
    Ok(db.prepare_cached("SELECT name,offset,length FROM packed_frame WHERE first_id=?1")?
        .query_row([first],|r|Ok(pack::Location{name:r.get(0)?,offset:r.get(1)?,length:r.get(2)?})).optional()?)
}
fn index_segment(tx:&Transaction<'_>,s:&Segment,previous_hash:[u8;32],events:u64)->Result<()>{
    require(s.info.first_id==s.info.previous_id.checked_add(1).ok_or_else(||invalid("ID overflow"))?
        &&s.info.last_id-s.info.first_id+1==s.records.len() as u64,"noncontiguous live segment")?;
    let p=pointer(s,previous_hash,events);
    let old=tx.query_row("SELECT first_id,last_id,previous_id,previous_hash,digest,events,stored_bytes FROM segment WHERE first_id=?1",[p.first],pointer_row).optional()?;
    if let Some(old)=old{
        require(old==p,"locator segment mismatch")?;
        require(packed_location(tx,p.first)?==s.packed,"packed locator mismatch")?;
        let mut q=tx.prepare_cached("SELECT id,sha256,segment_first FROM location WHERE id BETWEEN ?1 AND ?2 ORDER BY id")?;
        let mut rows=q.query(params![p.first,p.last])?;
        for r in &s.records{
            let row=rows.next()?.ok_or_else(||invalid("missing locator receipt"))?;
            require(row.get::<_,u64>(0)?==r.id&&row.get::<_,String>(1)?==hex::encode(r.sha)&&row.get::<_,u64>(2)?==p.first,"locator receipt mismatch")?;
        }
        require(rows.next()?.is_none(),"extra locator receipt")?;
    }else{
        tx.execute("INSERT INTO segment VALUES(?1,?2,?3,?4,?5,?6,?7)",params![p.first,p.last,p.previous,p.previous_hash,p.digest,p.events,p.stored])?;
        if let Some(loc)=&s.packed{tx.execute("INSERT INTO packed_frame VALUES(?1,?2,?3,?4)",params![p.first,loc.name,loc.offset,loc.length])?;}
        let mut q=tx.prepare_cached("INSERT INTO location VALUES(?1,?2,?3)")?;
        for r in &s.records{q.execute(params![r.id,hex::encode(r.sha),p.first])?;}
    }
    Ok(())
}
fn decoded_events(s:&Segment)->Result<u64>{
    let mut n=0_u64;for r in &s.records{n+=Prepared::from_raw(r.raw.clone())?.events.len() as u64;}Ok(n)
}
fn check_catalog(db:&Connection,scan:&Scan)->Result<()>{
    let n:u64=db.query_row("SELECT count(*) FROM location",[],|r|r.get(0))?;
    let segments:u64=db.query_row("SELECT count(*) FROM segment",[],|r|r.get(0))?;
    let packed:u64=db.query_row("SELECT count(*) FROM packed_frame",[],|r|r.get(0))?;
    require(n==scan.records&&segments==scan.segments&&packed==scan.packed_frames,"locator contains extra/missing objects")?;
    let bad:u64=db.query_row("SELECT count(*) FROM pragma_foreign_key_check",[],|r|r.get(0))?;
    require(bad==0,"locator foreign key failure")
}
// A negative lookup can skip a random read on the frozen 14GiB legacy
// database. Positives always use exact SQLite uniqueness checks. Both filters
// are populated from all stored hashes before serving; never authoritative.
const BLOOM_WORDS:usize=2*1024*1024;
struct Bloom{bits:Vec<u64>}
impl Bloom{
    fn new()->Self{Self{bits:vec![0;BLOOM_WORDS]}}
    fn indexes(h:&[u8;32])->impl Iterator<Item=usize>{
        let a=u64::from_be_bytes(h[..8].try_into().expect("hash"));
        let b=u64::from_be_bytes(h[8..16].try_into().expect("hash"))|1;
        (0..5).map(move|i|a.wrapping_add(b.wrapping_mul(i)) as usize%(BLOOM_WORDS*64))
    }
    fn insert(&mut self,h:&[u8;32]){for i in Self::indexes(h){self.bits[i/64]|=1_u64<<(i%64);}}
    fn maybe(&self,h:&[u8;32])->bool{Self::indexes(h).all(|i|self.bits[i/64]&(1_u64<<(i%64))!=0)}
}
// The verified prefix is produced ONLY by a full offline scan. On a
// subsequent startup it avoids decompression and decoder replay of the sealed
// prefix, but never skips compressed-byte checksum verification. The mutable
// locator is independently hashed. A lost locator falls back to full replay.
const PREFIX_FILE:&str="meme-live-verified-prefix-v1.json";
const PREFIX_LIMIT:u64=64*1024*1024;
#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct PrefixFile{name:String,bytes:u64,sha256:String}
#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Prefix{
    format:String,decoder:String,manifest:Manifest,head:Head,events:u64,raw_bytes:u64,stored_bytes:u64,
    pack_files:u64,packed_frames:u64,partial_tail_bytes:u64,catalog_sha256:String,files:Vec<PrefixFile>,
}
fn decoder_id()->String{
    let mut h=Sha256::new();
    h.update(b"MEME-PREFIX-1");
    h.update(include_bytes!("../../../decoder/src/lib.rs"));
    h.update(include_bytes!("../../../decoder/schema.json"));
    h.update(include_bytes!("../lib.rs"));
    hex::encode(h.finalize())
}
fn file_witness(path:&Path)->Result<PrefixFile>{
    regular(path)?;let mut f=File::open(path)?;let bytes=f.metadata()?.len();let mut digest=Sha256::new();
    let mut buf=[0_u8;64*1024];let mut read=0_u64;
    loop{let n=f.read(&mut buf)?;if n==0{break;}digest.update(&buf[..n]);read+=n as u64;}
    require(read==bytes&&f.metadata()?.len()==bytes,"prefix file changed during verification")?;
    Ok(PrefixFile{name:path.file_name().ok_or_else(||invalid("prefix filename"))?.to_string_lossy().into_owned(),bytes,sha256:hex::encode(digest.finalize())})
}
fn digest_row(digest:&mut Sha256,row:&impl Serialize)->Result<()>{
    let bytes=serde_json::to_vec(row)?;digest.update((bytes.len() as u64).to_be_bytes());digest.update(bytes);Ok(())
}
fn catalog_digest(db:&Connection,head:&Head)->Result<Option<String>>{
    let mut digest=Sha256::new();digest.update(b"MEME-CATALOG-1");
    let mut segments=0_u64;let mut records=0_u64;
    {
        let mut q=db.prepare("SELECT s.first_id,s.last_id,s.previous_id,s.previous_hash,s.digest,s.events,s.stored_bytes,f.name,f.offset,f.length FROM segment s LEFT JOIN packed_frame f ON f.first_id=s.first_id WHERE s.first_id<=?1 ORDER BY s.first_id")?;
        let mut rows=q.query([head.last_id])?;
        while let Some(r)=rows.next()?{
            let p=pointer_row(r)?;let loc=(r.get::<_,Option<String>>(7)?,r.get::<_,Option<u64>>(8)?,r.get::<_,Option<u64>>(9)?);
            digest_row(&mut digest,&(p.first,p.last,p.previous,p.previous_hash,p.digest,p.events,p.stored,loc))?;
            segments+=1;
        }
    }
    {
        let mut q=db.prepare("SELECT id,sha256,segment_first FROM location WHERE id<=?1 ORDER BY id")?;
        let mut rows=q.query([head.last_id])?;
        while let Some(r)=rows.next()?{
            digest_row(&mut digest,&(r.get::<_,u64>(0)?,r.get::<_,String>(1)?,r.get::<_,u64>(2)?))?;
            records+=1;
        }
    }
    if records!=head.records||segments!=head.segments{return Ok(None);}
    Ok(Some(hex::encode(digest.finalize())))
}
fn load_prefix(directory:&Path,archive:&Archive,db:&Connection)->Result<Option<Prefix>>{
    let path=directory.join(PREFIX_FILE);
    if !crate::safe_file(&path)?{return Ok(None);}
    require(fs::metadata(&path)?.len()<=PREFIX_LIMIT,"prefix file too large")?;
    let p:Prefix=serde_json::from_slice(&fs::read(path)?)?;
    require(p.format=="MEME-VERIFIED-PREFIX-1"&&p.manifest==archive.manifest,"foreign verified prefix")?;
    require(p.head.last_id<=archive.head.last_id&&p.head.segments<=archive.head.segments&&p.head.records<=archive.head.records,"verified prefix ahead of committed head")?;
    if p.decoder!=decoder_id(){return Ok(None);}
    let (paths,_)=archive.segments()?;
    require(p.files.len()<=paths.len(),"verified prefix files missing")?;
    for (expected,path) in p.files.iter().zip(&paths){
        let actual=file_witness(path)?;
        require(actual.name==expected.name&&actual.bytes==expected.bytes&&actual.sha256==expected.sha256,"verified prefix file mismatch")?;
    }
    if catalog_digest(db,&p.head)?.as_deref()!=Some(p.catalog_sha256.as_str()){return Ok(None);}
    Ok(Some(p))
}
fn save_prefix(directory:&Path,archive:&Archive,db:&Connection,scan:&Scan,events:u64)->Result<()>{
    let (paths,_)=archive.segments()?;
    let files=paths.iter().map(|p|file_witness(p)).collect::<Result<Vec<_>>>()?;
    let head=Head::from_scan(scan);require(head==archive.head,"prefix not at committed head")?;
    let catalog_sha256=catalog_digest(db,&head)?.ok_or_else(||invalid("prefix catalog counts"))?;
    let p=Prefix{format:"MEME-VERIFIED-PREFIX-1".into(),decoder:decoder_id(),manifest:archive.manifest.clone(),head,events,
        raw_bytes:scan.raw_bytes,stored_bytes:scan.stored_bytes,pack_files:scan.pack_files,packed_frames:scan.packed_frames,
        partial_tail_bytes:scan.partial_tail_bytes,catalog_sha256,files};
    let bytes=serde_json::to_vec(&p)?;require(bytes.len() as u64<=PREFIX_LIMIT,"prefix manifest bound")?;
    atomic_publish(directory,PREFIX_FILE,&bytes,crate::safe_file(&directory.join(PREFIX_FILE))?)
}
pub(crate) struct Writer{
    archive:Archive,legacy:Connection,locator:Connection,_lock:File,
    base_receipts:u64,base_events:u64,events:u64,bytes:u64,
    packs:pack::Writer,pack_files:u64,packed_frames:u64,partial_tail_bytes:u64,
    legacy_filter:Bloom,live_filter:Bloom,profile:crate::ArchiveProfile,
}
impl Writer{
    pub(crate) fn open(directory:&Path)->std::result::Result<Self,StorageError>{Self::open_inner(directory).map_err(convert)}
    fn open_inner(directory:&Path)->Result<Self>{
        let started=Instant::now();let directory=directory.canonicalize()?;
        let lock_path=directory.join("meme-rust-writer.lock");crate::safe_file(&lock_path)?;
        let lock=OpenOptions::new().read(true).write(true).create(true).truncate(false).open(lock_path)?;
        fs2::FileExt::try_lock_exclusive(&lock).map_err(|_|StorageError::Locked)?;
        let legacy=open_legacy(&directory)?;
        let initial=manifest(&legacy,directory.join(DB_NAME).canonicalize()?)?;
        let root=directory.join(DIRECTORY);
        require(root.exists()||!directory.join(LOCATOR).exists(),"live archive missing with locator present")?;
        let mut archive=Archive::open(&root,Some(&initial))?;
        let mut locator=open_locator(&directory)?;
        // Every restart validates the full immutable chain. A lagging
        // locator is repaired from evidence; a conflicting locator fails closed.
        // A fully published, checksum-valid contiguous orphan tail is original
        // live evidence (not a historical copy) and may be adopted.
        let mut previous_hash=ZERO;let mut events=0_u64;
        let mut live_filter=Bloom::new();let mut legacy_filter=Bloom::new();
        {let mut q=legacy.prepare("SELECT sha256 FROM receipts ORDER BY sha256")?;let mut rows=q.query([])?;
         while let Some(r)=rows.next()?{legacy_filter.insert(&parse_hash(&r.get::<_,String>(0)?)?);}}
        // Repair each missing frame incrementally; if interrupted, the next
        // restart checks the committed prefix and resumes idempotently.
        let mut repaired=0_u64;let mut checked=0_u64;
        let prefix=load_prefix(&directory,&archive,&locator)?;
        let mut start=Scan{last_id:initial.initial_after,..Scan::default()};let mut skip=0;let mut reused=0;
        if let Some(p)=prefix{
            start.last_id=p.head.last_id;start.last_hash=parse_hash(&p.head.plain_sha256)?;
            start.records=p.head.records;start.segments=p.head.segments;start.raw_bytes=p.raw_bytes;start.stored_bytes=p.stored_bytes;
            start.pack_files=p.pack_files;start.packed_frames=p.packed_frames;start.partial_tail_bytes=p.partial_tail_bytes;
            previous_hash=start.last_hash;events=p.events;skip=p.files.len();reused=start.segments;
            let mut q=locator.prepare("SELECT sha256 FROM location WHERE id<=?1")?;
            let mut rows=q.query([start.last_id])?;
            while let Some(r)=rows.next()?{live_filter.insert(&parse_hash(&r.get::<_,String>(0)?)?);}
        }
        let scan=archive.scan_suffix(true,start,skip,&mut |s|{
            let n=decoded_events(s)?;
            for r in &s.records{live_filter.insert(&r.sha);}
            let exists:bool=locator.query_row("SELECT EXISTS(SELECT 1 FROM segment WHERE first_id=?1)",[s.info.first_id],|r|r.get(0))?;
            if exists{checked+=1;}
            // Do not expose an orphan to readers before head adoption. No
            // readers exist until Store::open_archive returns successfully.
            let tx=locator.transaction()?;
            index_segment(&tx,s,previous_hash,n)?;tx.commit()?;
            if !exists{repaired+=1;}
            events+=n;previous_hash=s.digest;Ok(())
        })?;
        check_catalog(&locator,&scan)?;
        archive.enable_head_journal()?;
        if scan.uncommitted_segments>0{
            // Complete orphan frames might have survived a process kill before
            // their original sync returned. Re-sync all evidence files before
            // advancing the durable root of trust.
            let (paths,_)=archive.segments()?;
            for path in paths{File::open(path)?.sync_all()?;}
            sync_dir(&archive.root)?;archive.advance_head(Head::from_scan(&scan))?;
        }
        let (base_receipts,base_events)=crate::counts(&legacy)?;
        let packs=pack::Writer::open(&archive.root)?;
        let profile=crate::ArchiveProfile{startup_ms:started.elapsed().as_secs_f64()*1000.0,startup_checked_frames:checked,startup_repaired_frames:repaired,startup_reused_frames:reused,..Default::default()};
        Ok(Self{archive,legacy,locator,_lock:lock,base_receipts,base_events,events,bytes:scan.stored_bytes,
            packs,pack_files:scan.pack_files,packed_frames:scan.packed_frames,partial_tail_bytes:scan.partial_tail_bytes,legacy_filter,live_filter,profile})
    }
    pub(crate) fn counts(&self)->(u64,u64){(self.base_receipts+self.archive.head.records,self.base_events+self.events)}
    pub(crate) fn metrics(&self,m:&mut Metrics){
        m.archive_receipts=self.archive.head.records;m.archive_segments=self.archive.head.segments;
        m.archive_bytes=self.bytes;m.legacy_high_water=self.archive.manifest.initial_after;
        m.archive_high_water=self.archive.head.last_id;
        m.archive_head_journal=true;
        m.archive_pack_files=self.pack_files;m.archive_packed_frames=self.packed_frames;m.archive_partial_tail_bytes=self.partial_tail_bytes;m.archive_profile=self.profile.clone();
    }
    pub(crate) fn write(&mut self,batch:Vec<Prepared>)->std::result::Result<(Commit,f64,f64),StorageError>{
        self.write_inner(batch).map_err(convert)
    }
    fn write_inner(&mut self,batch:Vec<Prepared>)->Result<(Commit,f64,f64)>{
        let dedup_time=Instant::now();let mut result=Commit::default();let mut seen=HashSet::new();let mut items=Vec::new();
        let mut id=self.archive.head.last_id;
        let mut lookup=self.locator.prepare_cached("SELECT id FROM location WHERE sha256=?1")?;
        let mut old=self.legacy.prepare_cached("SELECT id FROM receipts WHERE sha256=?1")?;
        for p in batch{
            let sha=parse_hash(&p.hash)?;
            let duplicate=if !seen.insert(p.hash.clone()){true}else{
                let in_live=if self.live_filter.maybe(&sha){self.profile.live_exact_lookups+=1;lookup.query_row([&p.hash],|r|r.get::<_,u64>(0)).optional()?.is_some()}else{self.profile.live_negative_skips+=1;false};
                if in_live{true}else if self.legacy_filter.maybe(&sha){self.profile.legacy_exact_lookups+=1;old.query_row([&p.hash],|r|r.get::<_,u64>(0)).optional()?.is_some()}else{self.profile.legacy_negative_skips+=1;false}
            };
            if duplicate{
                result.duplicate_receipts+=1;continue;
            }
            id=id.checked_add(1).filter(|n|*n<=i64::MAX as u64).ok_or_else(||invalid("receipt ID overflow"))?;
            let n=p.events.len() as u64;
            result.inserted_receipts+=1;result.inserted_events+=n;
            result.malformed_receipts+=u64::from(p.status=="MALFORMED");result.rejected_events+=p.rejected as u64;
            items.push((Record{id,sha,raw:p.raw},n));
        }
        drop(lookup);drop(old);self.profile.dedup.record(dedup_time);
        let mut archive_ms=0.0;let mut locator_ms=0.0;
        let mut iter=items.into_iter().peekable();
        while iter.peek().is_some(){
            let mut records=Vec::new();let mut size=BODY_HEADER;let mut events=0_u64;
            while let Some((r,_))=iter.peek(){
                if size+FRAME_HEADER+r.raw.len()>MAX_PLAIN{break;}
                let (r,n)=iter.next().expect("peeked");size+=FRAME_HEADER+r.raw.len();records.push(r);events+=n;
            }
            require(!records.is_empty(),"live segment bound")?;
            let time=Instant::now();let previous=self.archive.head.last_id;let prev_hash=parse_hash(&self.archive.head.plain_sha256)?;
            let stage=Instant::now();
            let body=encode_body(previous,prev_hash,&records)?;let data=encode_file(&body)?;
            self.profile.encode.record(stage);
            let stage=Instant::now();
            let (loc,created)=self.packs.append_profiled(&self.archive.root,records[0].id,&data)?;
            self.profile.append_sync.record(stage);
            self.pack_files+=u64::from(created);
            let stage=Instant::now();
            let segment=pack::read(&self.archive.root,&loc,previous,prev_hash)?;
            require(segment.records.len()==records.len()&&segment.records.iter().zip(&records).all(|(a,b)|a.id==b.id&&a.sha==b.sha&&a.raw==b.raw),"live archive readback mismatch")?;
            self.profile.readback.record(stage);
            let stage=Instant::now();
            self.archive.advance_head(Head{last_id:segment.info.last_id,plain_sha256:hex::encode(segment.digest),
                records:self.archive.head.records+records.len() as u64,segments:self.archive.head.segments+1})?;
            self.profile.head_sync.record(stage);
            archive_ms+=time.elapsed().as_secs_f64()*1000.0;
            let time=Instant::now();let tx=self.locator.transaction()?;
            index_segment(&tx,&segment,prev_hash,events)?;
            self.profile.locator_insert.record(time);let stage=Instant::now();tx.commit()?;self.profile.locator_commit.record(stage);
            locator_ms+=time.elapsed().as_secs_f64()*1000.0;
            for r in &segment.records{self.live_filter.insert(&r.sha);}
            self.events+=events;self.bytes+=segment.info.stored_bytes;self.packed_frames+=1;
        }
        // All records are durable before the caller receives acknowledgement.
        // Any error after a partial batch fails the writer; restart reconciles
        // the committed prefix and deduplicates a retried receipt by hash.
        Ok((result,locator_ms,archive_ms))
    }
    pub(crate) fn verify(&self)->std::result::Result<Verification,StorageError>{
        self.verify_inner().map_err(convert)
    }
    fn verify_inner(&self)->Result<Verification>{
        let mut previous_hash=ZERO;let mut events=0;
        let tx=self.locator.unchecked_transaction()?;
        let scan=self.archive.scan(false,|s|{
            let n=decoded_events(s)?;
            // Existing rows only: verification does not silently repair.
            require(tx.query_row("SELECT EXISTS(SELECT 1 FROM segment WHERE first_id=?1)",[s.info.first_id],|r|r.get::<_,bool>(0))?,"missing locator segment")?;
            index_segment(&tx,s,previous_hash,n)?;
            events+=n;previous_hash=s.digest;Ok(())
        })?;
        check_catalog(&tx,&scan)?;tx.rollback()?;
        let mut v=crate::verify_database(&self.legacy)?;
        v.receipts+=scan.records;v.events+=events;v.hashes_checked+=scan.records;
        v.passed&=events==self.events&&scan.records==self.archive.head.records;
        Ok(v)
    }
}

#[derive(Debug)]
pub struct Receipt{pub id:i64,pub hash:String,pub signature:Option<String>,pub slot:Option<String>,pub kind:String,pub raw:Option<Vec<u8>>,pub report:Option<String>,pub events:i64}
pub trait EvidenceRead{
    fn high_water(&self)->std::result::Result<i64,StorageError>;
    fn hash_at(&self,id:i64)->std::result::Result<Option<String>,StorageError>;
    fn id_by_hash(&self,hash:&str)->std::result::Result<Option<i64>,StorageError>;
    fn receipts_after(&self,cursor:i64)->std::result::Result<Vec<Receipt>,StorageError>;
}
impl EvidenceRead for Connection{
    fn high_water(&self)->std::result::Result<i64,StorageError>{Ok(self.query_row("SELECT coalesce(max(id),0) FROM receipts",[],|r|r.get(0))?)}
    fn hash_at(&self,id:i64)->std::result::Result<Option<String>,StorageError>{Ok(self.query_row("SELECT sha256 FROM receipts WHERE id=?1",[id],|r|r.get(0)).optional()?)}
    fn id_by_hash(&self,hash:&str)->std::result::Result<Option<i64>,StorageError>{Ok(self.prepare_cached("SELECT id FROM receipts WHERE sha256=?1")?.query_row([hash],|r|r.get(0)).optional()?)}
    fn receipts_after(&self,cursor:i64)->std::result::Result<Vec<Receipt>,StorageError>{
        let mut q=self.prepare_cached("SELECT id,sha256,signature,slot,kind,CASE WHEN event_count>0 OR (kind='program_log' AND json_extract(report_json,'$.truncated')=1) OR kind IN ('transaction_detail','native_full_transaction','wallet_reconciliation_transaction','native_oracle_account','rust_token_account_recovery','rust_token_metadata','rust_token_recovery_error') THEN raw ELSE NULL END,report_json,event_count FROM receipts WHERE id>?1 ORDER BY id LIMIT 512")?;
        let rows=q.query_map([cursor],|r|Ok(Receipt{id:r.get(0)?,hash:r.get(1)?,signature:r.get(2)?,slot:r.get(3)?,kind:r.get(4)?,raw:r.get(5)?,report:r.get(6)?,events:r.get(7)?}))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
}
pub struct Reader{legacy:Connection,locator:Option<Connection>,root:PathBuf,boundary:i64,cache:RefCell<Option<Segment>>}
impl Reader{
    pub fn open(directory:&Path)->std::result::Result<Self,StorageError>{Self::open_inner(directory).map_err(convert)}
    fn open_inner(directory:&Path)->Result<Self>{
        let legacy=open_legacy(directory)?;let root=directory.join(DIRECTORY);
        let boundary=legacy.high_water()?;
        require(root.exists()||!directory.join(LOCATOR).exists(),"archive missing with locator present")?;
        let locator=if root.exists(){
            let path=directory.join(LOCATOR);regular(&path)?;
            let c=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            c.busy_timeout(Duration::from_secs(5))?;c.execute_batch("PRAGMA query_only=ON;")?;
            require(c.pragma_query_value(None,"application_id",|r|r.get::<_,i64>(0))?==LOCATOR_APP&&c.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0))?==2,"foreign locator")?;
            Some(c)
        }else{None};
        Ok(Self{legacy,locator,root,boundary,cache:RefCell::new(None)})
    }
    pub fn legacy_boundary(&self)->i64{self.boundary}
    /// Real-evidence offline stress replay includes even zero-event receipts.
    pub fn raw_live_after(&self,cursor:i64)->std::result::Result<Vec<Receipt>,StorageError>{self.read_live(cursor,true,1024).map_err(convert)}
    /// Retrieve one live archived receipt using the same segment and raw hash checks as replay.
    pub fn raw_live_receipt(&self,id:i64)->std::result::Result<Option<Receipt>,StorageError>{
        if id<=self.boundary{return Ok(None);}
        Ok(self.read_live(id-1,true,1).map_err(convert)?.into_iter().next().filter(|r|r.id==id))
    }
    fn read_live(&self,cursor:i64,retain_all:bool,record_limit:usize)->Result<Vec<Receipt>>{
        let Some(locator)=&self.locator else{return Ok(vec![]);};
        require(cursor>=self.boundary&&cursor>=0,"invalid replay cursor")?;
        // Anchor at a published locator watermark. Aggregate several small
        // segments into one bounded projection transaction to avoid a second
        // fsync per archive segment. Never hold a long locator read snapshot.
        let high=self.high_water()?;
        let mut cursor=cursor;let mut out=Vec::new();let mut weight=0_usize;
        let mut cache=self.cache.borrow_mut();
        while out.len()<record_limit&&cursor<high{
            let p=locator.query_row("SELECT s.first_id,s.last_id,s.previous_id,s.previous_hash,s.digest,s.events,s.stored_bytes
                FROM location l JOIN segment s ON s.first_id=l.segment_first WHERE l.id>?1 ORDER BY l.id LIMIT 1",
                [cursor],pointer_row).optional()?.ok_or_else(||invalid("published locator range missing"))?;
            require(p.first<=cursor as u64+1&&p.last>cursor as u64,"locator replay discontinuity")?;
            if cache.as_ref().is_none_or(|s|s.info.first_id!=p.first){
                let previous_hash=parse_hash(&p.previous_hash)?;
                let s=if let Some(loc)=packed_location(locator,p.first)?{pack::read(&self.root,&loc,p.previous,previous_hash)?}
                    else{read_segment(&self.root.join(filename(p.first,p.last)),p.previous,previous_hash)?};
                require(hex::encode(s.digest)==p.digest,"locator segment hash mismatch")?;*cache=Some(s);
            }
            let s=cache.as_ref().expect("segment loaded");
            let after=cursor;
            for r in s.records.iter().filter(|r|r.id>after as u64).take(record_limit-out.len()){
                require(r.id==cursor as u64+1&&r.id<=high as u64,"archive receipt discontinuity")?;
                let p=Prepared::from_raw(r.raw.clone())?;
                require(p.hash==hex::encode(r.sha),"replay hash mismatch")?;
                if !out.is_empty()&&weight.saturating_add(p.weight())>crate::MAX_BATCH_BYTES{return Ok(out);}
                weight+=p.weight();
                let retain=retain_all||!p.events.is_empty()||(p.kind=="program_log"&&p.report.as_deref().is_some_and(|r|r.contains("\"truncated\":true")))||matches!(p.kind.as_str(),"transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction"|"native_oracle_account"|"rust_token_account_recovery"|"rust_token_metadata"|"rust_token_recovery_error");
                cursor=r.id as i64;
                out.push(Receipt{id:cursor,hash:p.hash,signature:p.signature,slot:p.slot,kind:p.kind,raw:retain.then_some(p.raw),report:p.report,events:p.events.len() as i64});
            }
            require(cursor>after,"empty archive replay range")?;
        }
        Ok(out)
    }
}
impl EvidenceRead for Reader{
    fn high_water(&self)->std::result::Result<i64,StorageError>{
        if let Some(c)=&self.locator{let n:i64=c.query_row("SELECT coalesce(max(id),0) FROM location",[],|r|r.get(0))?;Ok(n.max(self.boundary))}else{self.legacy.high_water()}
    }
    fn hash_at(&self,id:i64)->std::result::Result<Option<String>,StorageError>{
        if id<=self.boundary||self.locator.is_none(){return self.legacy.hash_at(id);}
        Ok(self.locator.as_ref().expect("locator").query_row("SELECT sha256 FROM location WHERE id=?1",[id],|r|r.get(0)).optional()?)
    }
    fn id_by_hash(&self,hash:&str)->std::result::Result<Option<i64>,StorageError>{
        if let Some(c)=&self.locator{
            let id=c.prepare_cached("SELECT id FROM location WHERE sha256=?1")?.query_row([hash],|r|r.get(0)).optional()?;
            if id.is_some(){return Ok(id);}
        }
        self.legacy.id_by_hash(hash)
    }
    fn receipts_after(&self,cursor:i64)->std::result::Result<Vec<Receipt>,StorageError>{
        if cursor<self.boundary||self.locator.is_none(){let rows=self.legacy.receipts_after(cursor)?;if !rows.is_empty()||self.locator.is_none(){return Ok(rows);}}
        self.read_live(cursor,false,1024).map_err(convert)
    }
}

/// Offline live-chain audit. Unlike historical export, new archive receipts
/// have no original SQLite copy. Verify the chain, IDs, decoded event counts,
/// compact locator and frozen historical boundary, without repairing anything.
pub fn verify_live(directory:&Path)->std::result::Result<(),Box<dyn Error>>{verify_or_checkpoint(directory,false)}
pub fn checkpoint_live(directory:&Path)->std::result::Result<(),Box<dyn Error>>{verify_or_checkpoint(directory,true)}
fn verify_or_checkpoint(directory:&Path,checkpoint:bool)->Result<()>{
    let source=Source::open(directory)?;
    let initial=manifest(&source.db,source.path.clone())?;
    let root=directory.join(DIRECTORY);
    require(root.is_dir()&&root.join("manifest.json").is_file()&&root.join("head.json").is_file(),"live archive missing")?;
    let archive=Archive::open(&root,Some(&initial))?;
    let path=directory.join(LOCATOR);regular(&path)?;
    let db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;db.execute_batch("PRAGMA query_only=ON;")?;
    require(db.pragma_query_value(None,"application_id",|r|r.get::<_,i64>(0))?==LOCATOR_APP&&db.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0))?==2,"foreign locator")?;
    let started=Instant::now();let mut previous=ZERO;let mut events=0_u64;
    let scan=archive.scan(false,|s|{
        let n=decoded_events(s)?;
        require(db.query_row("SELECT EXISTS(SELECT 1 FROM segment WHERE first_id=?1)",[s.info.first_id],|r|r.get::<_,bool>(0))?,"missing locator segment")?;
        let tx=db.unchecked_transaction()?;
        index_segment(&tx,s,previous,n)?;
        tx.rollback()?;
        previous=s.digest;events+=n;Ok(())
    })?;
    check_catalog(&db,&scan)?;
    require(scan.records>0,"no live archived receipts")?;
    if checkpoint{save_prefix(directory,&archive,&db,&scan,events)?;}
    report(serde_json::json!({"scope":"LIVE_ARCHIVE_CHAIN_AND_LOCATOR","passed":true,
        "legacyHighWater":initial.initial_after,"archiveHighWater":scan.last_id,
        "archiveReceipts":scan.records,"archiveSegments":scan.segments,"archiveBytes":scan.stored_bytes,
        "decodedEvents":events,"pendingFiles":scan.pending_files,"uncommittedSegments":scan.uncommitted_segments,
        "packFiles":scan.pack_files,"packedFrames":scan.packed_frames,"partialTailBytes":scan.partial_tail_bytes,
        "elapsedSeconds":started.elapsed().as_secs_f64(),
        "verifiedPrefixWritten":checkpoint,"fullLegacyHashScanPerformed":false,"liveProviderCoverageVerified":false}))
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn live_cutover_preserves_legacy_and_replays_after_restart(){
        let dir=tempfile::tempdir().unwrap();
        let (mut db,lock)=crate::open_database(dir.path()).unwrap();
        crate::write_batch(&mut db,vec![Prepared::from_raw(b"legacy".to_vec()).unwrap()]).unwrap();
        drop(db);drop(lock);
        let mut writer=Writer::open(dir.path()).unwrap();
        let batch=||[b"legacy".as_slice(),b"new",b"new",b"\xff\n"].into_iter().map(|r|Prepared::from_raw(r.to_vec()).unwrap()).collect();
        let (c,_,_)=writer.write(batch()).unwrap();assert_eq!((c.inserted_receipts,c.duplicate_receipts),(2,2));
        let reader=Reader::open(dir.path()).unwrap();
        assert_eq!(reader.high_water().unwrap(),3);assert_eq!(reader.receipts_after(0).unwrap()[0].id,1);
        let next=reader.receipts_after(1).unwrap();assert_eq!(next.iter().map(|r|r.id).collect::<Vec<_>>(),vec![2,3]);
        assert!(next.iter().all(|r|r.raw.is_none()));
        let all=reader.raw_live_after(1).unwrap();
        assert_eq!(reader.legacy_boundary(),1);
        assert_eq!(all[0].raw.as_deref(),Some(b"new".as_slice()));
        assert_eq!(all[1].raw.as_deref(),Some(b"\xff\n".as_slice()));
        assert_eq!(reader.id_by_hash(&hex::encode(hash(b"new"))).unwrap(),Some(2));
        assert!(writer.verify().unwrap().passed);
        assert!(writer.packed_frames>0);assert_eq!(writer.pack_files,1);
        assert_eq!(reader.legacy.high_water().unwrap(),1);
        drop(reader);drop(writer);
        let mut writer=Writer::open(dir.path()).unwrap();
        assert_eq!(writer.write(batch()).unwrap().0.duplicate_receipts,4);
        assert_eq!(writer.counts().0,3);drop(writer);
        assert!(crate::open_database(dir.path()).is_err());
    }
    #[tokio::test]
    async fn engine_handle_ack_and_native_replay(){
        use base64::{engine::general_purpose::STANDARD,Engine as _};
        let dir=tempfile::tempdir().unwrap();let (db,lock)=crate::open_database(dir.path()).unwrap();drop(db);drop(lock);
        let store=crate::Store::open_archive(crate::Options::new(dir.path())).unwrap();let h=store.handle();
        let mut bytes=vec![95,114,97,156,212,46,152,8];bytes.extend([1_u8;96]);bytes.extend((-1_i64).to_le_bytes());bytes.extend([2_u8;32]);
        let value=serde_json::json!({"type":"program_log","observedSuccess":true,"err":null,"logRetention":"FULL",
            "logs":[format!("Program {} invoke [1]",meme_decoder::PUMPFUN),format!("Program data: {}",STANDARD.encode(bytes)),format!("Program {} success",meme_decoder::PUMPFUN)]});
        let raw=serde_json::to_vec(&value).unwrap();
        let (a,b)=tokio::join!(h.submit(vec![Prepared::from_raw(raw.clone()).unwrap()]),h.submit_enrichment(vec![Prepared::from_raw(b"fixture".to_vec()).unwrap()]));
        assert_eq!(a.unwrap().inserted_events,1);assert_eq!(b.unwrap().inserted_receipts,1);
        let status=h.status();assert_eq!(status.backend,"ZSTD_ARCHIVE_FIRST");assert_eq!(status.metrics.archive_receipts,2);
        let reader=Reader::open(dir.path()).unwrap();let rows=reader.receipts_after(0).unwrap();
        assert_eq!(rows.len(),2);let native=rows.iter().find(|r|r.events==1).unwrap();assert_eq!(native.raw.as_deref(),Some(raw.as_slice()));
        assert!(h.verify().await.unwrap().passed);drop(reader);drop(h);store.close().unwrap();
        verify_live(dir.path()).unwrap();
    }
    #[test]
    fn v1_locator_migrates_without_rewriting_old_receipts(){
        let dir=tempfile::tempdir().unwrap();let (db,lock)=crate::open_database(dir.path()).unwrap();drop(db);drop(lock);
        // A v1 locator and standalone live frame exactly as the prior writer
        // used. The first v2 startup must preserve the old location.
        let w=Writer::open(dir.path()).unwrap();
        let r=Record{id:1,sha:hash(b"old frame"),raw:b"old frame".to_vec()};
        let body=encode_body(0,ZERO,&[r]).unwrap();
        atomic_create(&w.archive.root,&filename(1,1),&encode_file(&body).unwrap()).unwrap();drop(w);
        let w=Writer::open(dir.path()).unwrap();assert_eq!(w.counts().0,1);drop(w);
        let db=Connection::open(dir.path().join(LOCATOR)).unwrap();
        db.execute_batch("DROP TABLE packed_frame; PRAGMA user_version=1;").unwrap();drop(db);
        let mut w=Writer::open(dir.path()).unwrap();
        assert_eq!(w.locator.pragma_query_value(None,"user_version",|r|r.get::<_,u64>(0)).unwrap(),2);
        assert_eq!(w.write(vec![Prepared::from_raw(b"old frame".to_vec()).unwrap(),Prepared::from_raw(b"new frame".to_vec()).unwrap()]).unwrap().0.duplicate_receipts,1);
        let reader=Reader::open(dir.path()).unwrap();
        assert_eq!(reader.receipts_after(0).unwrap().iter().map(|r|r.id).collect::<Vec<_>>(),vec![1,2]);
        assert!(w.verify().unwrap().passed);drop(reader);drop(w);
        checkpoint_live(dir.path()).unwrap();
        // Model complete loss of the derived locator, including WAL/SHM
        // sidecars that may remain after a read-only verification connection.
        // Move the fixture files together; never delete production evidence.
        let quarantine=dir.path().join("fixture-locator-backup");
        fs::create_dir(&quarantine).unwrap();
        fs::rename(dir.path().join(LOCATOR),quarantine.join(LOCATOR)).unwrap();
        for suffix in ["-wal","-shm","-journal"]{
            let name=format!("{LOCATOR}{suffix}");
            match fs::rename(dir.path().join(&name),quarantine.join(&name)){
                Ok(())=>{},
                Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{},
                Err(e)=>panic!("fixture sidecar move failed: {e}"),
            }
        }
        let w=Writer::open(dir.path()).unwrap();assert_eq!(w.counts().0,2);
        assert_eq!(w.profile.startup_reused_frames,0);assert_eq!(w.profile.startup_repaired_frames,2);
        assert!(w.verify().unwrap().passed);
    }
    #[test]
    fn orphan_locator_sidecar_is_refused_without_touching_evidence(){
        let dir=tempfile::tempdir().unwrap();let (db,lock)=crate::open_database(dir.path()).unwrap();drop(db);drop(lock);
        let mut w=Writer::open(dir.path()).unwrap();
        w.write(vec![Prepared::from_raw(b"committed evidence".to_vec()).unwrap()]).unwrap();
        let head=w.archive.head.clone();drop(w);
        // Quarantine only the main locator to model an ambiguous partial loss.
        fs::rename(dir.path().join(LOCATOR),dir.path().join("fixture-locator-backup.sqlite")).unwrap();
        let wal=dir.path().join(format!("{LOCATOR}-wal"));
        if !wal.exists(){fs::write(&wal,b"fixture orphan sidecar").unwrap();}
        let before=fs::read(&wal).unwrap();
        let err=match Writer::open(dir.path()){Ok(_)=>panic!("orphan sidecar accepted"),Err(e)=>e};
        assert!(err.to_string().contains("orphan locator sidecar"));
        assert_eq!(fs::read(&wal).unwrap(),before);
        assert!(!dir.path().join(LOCATOR).exists());
        let archive=Archive::open(&dir.path().join(DIRECTORY),None).unwrap();
        assert_eq!(archive.head,head);
        assert_eq!(archive.scan(false,|_|Ok(())).unwrap().records,1);
    }
    #[test]
    fn complete_packed_orphan_with_partial_suffix_is_adopted(){
        let dir=tempfile::tempdir().unwrap();let (db,lock)=crate::open_database(dir.path()).unwrap();drop(db);drop(lock);
        let mut w=Writer::open(dir.path()).unwrap();
        w.write(vec![Prepared::from_raw(b"ack".to_vec()).unwrap()]).unwrap();
        let previous=parse_hash(&w.archive.head.plain_sha256).unwrap();
        let r=Record{id:2,sha:hash(b"orphan"),raw:b"orphan".to_vec()};
        let data=encode_file(&encode_body(1,previous,&[r]).unwrap()).unwrap();
        let loc=w.packs.append(&w.archive.root,2,&data).unwrap();
        let path=w.archive.root.join(&loc.name);drop(w);
        let mut f=OpenOptions::new().append(true).open(&path).unwrap();f.write_all(b"MEF").unwrap();f.sync_all().unwrap();drop(f);
        let before=fs::metadata(&path).unwrap().len();
        let mut w=Writer::open(dir.path()).unwrap();assert_eq!(w.counts().0,2);assert_eq!(w.partial_tail_bytes,3);
        assert_eq!(w.write(vec![Prepared::from_raw(b"orphan".to_vec()).unwrap(),Prepared::from_raw(b"next".to_vec()).unwrap()]).unwrap().0.duplicate_receipts,1);
        assert_eq!(fs::metadata(&path).unwrap().len(),before);assert_eq!(w.pack_files,2);
        assert!(w.verify().unwrap().passed);
    }
    #[test]
    fn verified_prefix_reuses_sealed_files_and_replays_tail(){
        let dir=tempfile::tempdir().unwrap();let (db,lock)=crate::open_database(dir.path()).unwrap();drop(db);drop(lock);
        let mut w=Writer::open(dir.path()).unwrap();
        w.write(vec![Prepared::from_raw(b"first".to_vec()).unwrap()]).unwrap();drop(w);
        checkpoint_live(dir.path()).unwrap();
        let mut w=Writer::open(dir.path()).unwrap();assert_eq!(w.profile.startup_reused_frames,1);
        w.write(vec![Prepared::from_raw(b"second".to_vec()).unwrap()]).unwrap();drop(w);
        let w=Writer::open(dir.path()).unwrap();assert_eq!(w.profile.startup_reused_frames,1);assert_eq!(w.profile.startup_checked_frames,1);
        assert_eq!(w.counts().0,2);assert!(w.verify().unwrap().passed);drop(w);
        let (paths,_)=Archive::open(&dir.path().join(DIRECTORY),None).unwrap().segments().unwrap();
        let mut f=OpenOptions::new().append(true).open(&paths[0]).unwrap();f.write_all(b"corrupt").unwrap();f.sync_all().unwrap();drop(f);
        assert!(Writer::open(dir.path()).is_err());
    }
    #[test]
    fn truncated_acknowledged_pack_fails_closed(){
        let dir=tempfile::tempdir().unwrap();let (db,lock)=crate::open_database(dir.path()).unwrap();drop(db);drop(lock);
        let mut w=Writer::open(dir.path()).unwrap();
        w.write(vec![Prepared::from_raw(b"one".to_vec()).unwrap()]).unwrap();
        let (paths,_)=w.archive.segments().unwrap();drop(w);
        let f=OpenOptions::new().write(true).open(&paths[0]).unwrap();f.set_len(f.metadata().unwrap().len()-1).unwrap();f.sync_all().unwrap();drop(f);
        assert!(Writer::open(dir.path()).is_err());
    }
    #[test]
    fn published_orphan_and_missing_locator_are_recovered(){
        let dir=tempfile::tempdir().unwrap();let (db,lock)=crate::open_database(dir.path()).unwrap();drop(db);drop(lock);
        let writer=Writer::open(dir.path()).unwrap();
        let r=Record{id:1,sha:hash(b"raw"),raw:b"raw".to_vec()};
        let body=encode_body(0,ZERO,&[r]).unwrap();
        atomic_create(&writer.archive.root,&filename(1,1),&encode_file(&body).unwrap()).unwrap();drop(writer);
        let writer=Writer::open(dir.path()).unwrap();assert_eq!(writer.counts().0,1);assert!(writer.verify().unwrap().passed);
        drop(writer);
        // Remove only the derived fixture locator; archive is authoritative.
        fs::remove_file(dir.path().join(LOCATOR)).unwrap();
        let writer=Writer::open(dir.path()).unwrap();assert_eq!(writer.counts().0,1);assert!(writer.verify().unwrap().passed);
    }
}
