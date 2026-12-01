//! RUST.5S.2 offline, append-only, lossless evidence segments.
//! Existing SQLite remains authoritative until a separately validated cutover.
use super::{DB_NAME,MAX_RECEIPT_BYTES,Prepared};
pub mod live;
mod pack;
mod head_journal;
use flate2::{Compression,write::GzEncoder};
use rusqlite::{Connection,OpenFlags};
use serde::{Deserialize,Serialize};
use sha2::{Digest,Sha256};
use std::{error::Error,fs::{self,File,OpenOptions},io::{Read,Write,Cursor},path::{Path,PathBuf},time::{Duration,Instant,SystemTime,UNIX_EPOCH}};

type Result<T>=std::result::Result<T,Box<dyn Error>>;
const FORMAT:&str="MEME-EVIDENCE-ZSTD-1";
const MAGIC:&[u8;8]=b"MESEG001";
const BODY_MAGIC:&[u8;8]=b"MEBODY01";
const MAX_PLAIN:usize=16*1024*1024;
const MAX_COMPRESSED:usize=32*1024*1024;
const MAX_RECORDS:usize=4096;
const BODY_HEADER:usize=8+8+32+8;
const FRAME_HEADER:usize=8+8+32;
const FILE_HEADER:usize=8+8+8+32+32;
const ZERO:[u8;32]=[0;32];

fn invalid(msg:&str)->Box<dyn Error>{std::io::Error::new(std::io::ErrorKind::InvalidData,msg).into()}
fn require(test:bool,msg:&str)->Result<()>{if !test{return Err(invalid(msg));}Ok(())}
fn hash(bytes:&[u8])->[u8;32]{Sha256::digest(bytes).into()}
fn parse_hash(s:&str)->Result<[u8;32]>{hex::decode(s)?.try_into().map_err(|_|invalid("invalid SHA256"))}
fn number(input:&mut impl Read)->Result<u64>{let mut b=[0;8];input.read_exact(&mut b)?;Ok(u64::from_be_bytes(b))}
fn array<const N:usize>(input:&mut impl Read)->Result<[u8;N]>{let mut b=[0;N];input.read_exact(&mut b)?;Ok(b)}
fn regular(path:&Path)->Result<()>{
    let m=fs::symlink_metadata(path)?;
    require(m.is_file()&&!m.file_type().is_symlink(),"unsafe archive/source file")?;
    #[cfg(unix)]{
        use std::os::unix::fs::MetadataExt;
        require(m.nlink()==1,"hardlinked archive/source file")?;
    }
    Ok(())
}
fn sync_dir(path:&Path)->Result<()>{File::open(path)?.sync_all()?;Ok(())}
fn atomic_publish(root:&Path,name:&str,bytes:&[u8],replace:bool)->Result<()>{
    let final_path=root.join(name);
    if replace{regular(&final_path)?;}else{require(matches!(fs::symlink_metadata(&final_path),Err(e) if e.kind()==std::io::ErrorKind::NotFound),"archive object already exists or inaccessible")?;}
    let nonce=SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
    let pending=root.join(format!(".pending-{}-{nonce}",std::process::id()));
    let mut f=OpenOptions::new().write(true).create_new(true).open(&pending)?;
    f.write_all(bytes)?;f.sync_all()?;drop(f);
    // Only the archive lock owner may publish. Pending files are not commits.
    if replace{regular(&final_path)?;}else{require(matches!(fs::symlink_metadata(&final_path),Err(e) if e.kind()==std::io::ErrorKind::NotFound),"archive object already exists or inaccessible")?;}
    fs::rename(&pending,&final_path)?;
    sync_dir(root)?;
    Ok(())
}
fn atomic_create(root:&Path,name:&str,bytes:&[u8])->Result<()>{atomic_publish(root,name,bytes,false)}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Manifest{
    format:String,source_path:PathBuf,source_app_id:i64,initial_after:u64,
    initial_hash:Option<String>,first_source_id:u64,first_source_hash:String,
}
struct Source{db:Connection,path:PathBuf,_lock:File}
impl Source{
    fn open(directory:&Path)->Result<Self>{
        let lock_path=directory.join("meme-rust-writer.lock");regular(&lock_path)?;
        let lock=OpenOptions::new().read(true).open(lock_path)?;
        fs2::FileExt::try_lock_shared(&lock).map_err(|_|invalid("stop the live engine before offline archive operations"))?;
        let path=directory.join(DB_NAME);regular(&path)?;
        for suffix in ["-wal","-shm","-journal"]{
            let side=directory.join(format!("{DB_NAME}{suffix}"));
            match fs::symlink_metadata(&side){Ok(_)=>regular(&side)?,Err(e) if e.kind()==std::io::ErrorKind::NotFound=>{},Err(e)=>return Err(e.into())}
        }
        let path=path.canonicalize()?;
        let db=Connection::open_with_flags(&path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.busy_timeout(Duration::from_secs(5))?;db.execute_batch("PRAGMA query_only=ON;")?;
        let app:i64=db.pragma_query_value(None,"application_id",|r|r.get(0))?;
        let schema:i64=db.pragma_query_value(None,"user_version",|r|r.get(0))?;
        require(app==0x4d525533&&schema==1,"unsupported source database")?;
        Ok(Self{db,path,_lock:lock})
    }
    fn boundary(&self,after:u64)->Result<Manifest>{
        let (first,first_hash):(u64,String)=self.db.query_row("SELECT id,sha256 FROM receipts ORDER BY id LIMIT 1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
        parse_hash(&first_hash)?;
        let initial_hash=if after==0{None}else{
            let s:String=self.db.query_row("SELECT sha256 FROM receipts WHERE id=?1",[after],|r|r.get(0))?;
            parse_hash(&s)?;Some(s)
        };
        Ok(Manifest{format:FORMAT.into(),source_path:self.path.clone(),source_app_id:0x4d525533,
            initial_after:after,initial_hash,first_source_id:first,first_source_hash:first_hash})
    }
}
#[derive(Debug)]
struct Record{id:u64,sha:[u8;32],raw:Vec<u8>}
#[derive(Clone,Debug,Serialize)]
#[serde(rename_all="camelCase")]
struct SegmentInfo{
    file:String,previous_id:u64,first_id:u64,last_id:u64,records:usize,
    raw_bytes:u64,plain_bytes:u64,stored_bytes:u64,plain_sha256:String,
}
struct Segment{info:SegmentInfo,records:Vec<Record>,digest:[u8;32],packed:Option<pack::Location>}
fn filename(first:u64,last:u64)->String{format!("segment-{first:020}-{last:020}.zst")}
fn frame_record(body:&mut Vec<u8>,r:&Record){
    body.extend_from_slice(&r.id.to_be_bytes());
    body.extend_from_slice(&(r.raw.len() as u64).to_be_bytes());
    body.extend_from_slice(&r.sha);body.extend_from_slice(&r.raw);
}
fn encode_body(previous:u64,prev_hash:[u8;32],records:&[Record])->Result<Vec<u8>>{
    require(!records.is_empty()&&records.len()<=MAX_RECORDS,"segment record bound")?;
    let mut body=Vec::new();body.extend_from_slice(BODY_MAGIC);body.extend_from_slice(&previous.to_be_bytes());
    body.extend_from_slice(&prev_hash);body.extend_from_slice(&(records.len() as u64).to_be_bytes());
    let mut last=previous;
    for r in records{
        require(r.id>last&&!r.raw.is_empty()&&r.raw.len()<=MAX_RECEIPT_BYTES,"invalid archive record")?;
        require(hash(&r.raw)==r.sha,"source receipt hash mismatch")?;
        require(body.len()+FRAME_HEADER+r.raw.len()<=MAX_PLAIN,"segment plain bound")?;
        frame_record(&mut body,r);last=r.id;
    }
    Ok(body)
}
fn encode_file(body:&[u8])->Result<Vec<u8>>{
    let compressed=zstd::bulk::compress(body,3)?;
    require(compressed.len()<=MAX_COMPRESSED,"segment compressed bound")?;
    let mut bytes=Vec::with_capacity(FILE_HEADER+compressed.len());bytes.extend_from_slice(MAGIC);
    bytes.extend_from_slice(&(body.len() as u64).to_be_bytes());bytes.extend_from_slice(&(compressed.len() as u64).to_be_bytes());
    bytes.extend_from_slice(&hash(body));bytes.extend_from_slice(&hash(&compressed));bytes.extend_from_slice(&compressed);Ok(bytes)
}
fn read_segment(path:&Path,previous:u64,prev_hash:[u8;32])->Result<Segment>{
    regular(path)?;
    let f=File::open(path)?;
    require(f.metadata()?.len()<=(MAX_COMPRESSED+FILE_HEADER) as u64,"oversized segment file")?;
    let s=decode_segment(f,previous,prev_hash)?;
    require(path.file_name().and_then(|s|s.to_str())==Some(s.info.file.as_str()),"segment filename mismatch")?;
    Ok(s)
}
fn decode_segment(mut f:impl Read,previous:u64,prev_hash:[u8;32])->Result<Segment>{
    require(array::<8>(&mut f)?==*MAGIC,"wrong segment magic")?;
    let n=usize::try_from(number(&mut f)?)?;let compressed_n=usize::try_from(number(&mut f)?)?;
    require((BODY_HEADER..=MAX_PLAIN).contains(&n)&&compressed_n>0&&compressed_n<=MAX_COMPRESSED,"segment bounds")?;
    let plain_hash=array::<32>(&mut f)?;let compressed_hash=array::<32>(&mut f)?;
    let mut compressed=vec![0;compressed_n];f.read_exact(&mut compressed)?;
    require(f.read(&mut [0;1])?==0,"trailing segment bytes")?;
    require(hash(&compressed)==compressed_hash,"compressed checksum mismatch")?;
    let body=zstd::bulk::decompress(&compressed,n)?;
    require(body.len()==n&&hash(&body)==plain_hash,"uncompressed checksum mismatch")?;
    let mut cursor=Cursor::new(body.as_slice());
    require(array::<8>(&mut cursor)?==*BODY_MAGIC,"wrong body magic")?;
    require(number(&mut cursor)?==previous&&array::<32>(&mut cursor)?==prev_hash,"segment chain mismatch")?;
    let count=usize::try_from(number(&mut cursor)?)?;
    require((1..=MAX_RECORDS).contains(&count),"segment count bound")?;
    let mut records=Vec::with_capacity(count);let mut last=previous;let mut raw_bytes=0_u64;
    for _ in 0..count{
        let id=number(&mut cursor)?;let len=usize::try_from(number(&mut cursor)?)?;let sha=array::<32>(&mut cursor)?;
        require(id>last&&len>0&&len<=MAX_RECEIPT_BYTES,"invalid record order or length")?;
        let end=cursor.position() as usize;
        require(len<=body.len().saturating_sub(end),"truncated record")?;
        let raw=body[end..end+len].to_vec();cursor.set_position((end+len) as u64);
        require(hash(&raw)==sha,"record SHA256 mismatch")?;
        raw_bytes+=len as u64;last=id;records.push(Record{id,sha,raw});
    }
    require(cursor.position()==n as u64,"trailing body bytes")?;
    let first=records[0].id;
    let name=filename(first,last);
    Ok(Segment{info:SegmentInfo{file:name,previous_id:previous,first_id:first,last_id:last,records:count,
        raw_bytes,plain_bytes:n as u64,stored_bytes:(FILE_HEADER+compressed_n) as u64,plain_sha256:hex::encode(plain_hash)},
        records,digest:plain_hash,packed:None})
}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
struct Head{last_id:u64,plain_sha256:String,records:u64,segments:u64}
impl Head{
    fn initial(after:u64)->Self{Self{last_id:after,plain_sha256:hex::encode(ZERO),records:0,segments:0}}
    fn from_scan(scan:&Scan)->Self{Self{last_id:scan.last_id,plain_sha256:hex::encode(scan.last_hash),records:scan.records,segments:scan.segments}}
}
struct Archive{root:PathBuf,manifest:Manifest,head:Head,head_journal:Option<head_journal::Journal>,_lock:File}
impl Archive{
    fn open(root:&Path,initial:Option<&Manifest>)->Result<Self>{
        if !root.exists(){
            require(initial.is_some(),"archive directory missing")?;
            fs::create_dir(root)?;
            sync_dir(root.parent().filter(|p|!p.as_os_str().is_empty()).unwrap_or(Path::new(".")))?;
        }
        let m=fs::symlink_metadata(root)?;
        require(m.is_dir()&&!m.file_type().is_symlink(),"unsafe archive directory")?;
        let root=root.canonicalize()?;
        let lock_path=root.join(".archive.lock");
        if lock_path.exists(){regular(&lock_path)?;}
        let lock=OpenOptions::new().read(true).write(true).create(true).truncate(false).open(&lock_path)?;
        fs2::FileExt::try_lock_exclusive(&lock).map_err(|_|invalid("archive is in use"))?;
        let manifest_path=root.join("manifest.json");
        if !manifest_path.exists(){
            let initial=initial.ok_or_else(||invalid("archive manifest missing"))?;
            for entry in fs::read_dir(&root)?{
                let name=entry?.file_name();
                require(name==".archive.lock"||name.to_string_lossy().starts_with(".pending-"),"refusing nonempty uninitialized archive")?;
            }
            atomic_create(&root,"manifest.json",&serde_json::to_vec_pretty(initial)?)?;
        }
        regular(&manifest_path)?;
        require(fs::metadata(&manifest_path)?.len()<=64*1024,"manifest bound")?;
        let manifest:Manifest=serde_json::from_slice(&fs::read(manifest_path)?)?;
        require((manifest.format==FORMAT||manifest.format==live::LIVE_FORMAT)&&manifest.source_app_id==0x4d525533,"unsupported manifest")?;
        parse_hash(&manifest.first_source_hash)?;
        require((manifest.initial_after==0)==manifest.initial_hash.is_none(),"invalid manifest boundary")?;
        if let Some(h)=&manifest.initial_hash{parse_hash(h)?;}
        if let Some(initial)=initial{require(&manifest==initial,"source or initial boundary changed")?;}
        let head_path=root.join("head.json");
        if !head_path.exists(){
            require(initial.is_some(),"archive committed head missing")?;
            for entry in fs::read_dir(&root)?{
                let entry=entry?;let name=entry.file_name();let name=name.to_string_lossy();
                require(!name.starts_with("segment-")&&!name.starts_with("pack-")&&!name.starts_with("head-v2"),"head missing with published evidence")?;
            }
            atomic_create(&root,"head.json",&serde_json::to_vec_pretty(&Head::initial(manifest.initial_after))?)?;
        }
        regular(&head_path)?;
        require(fs::metadata(&head_path)?.len()<=64*1024,"head bound")?;
        let head:Head=serde_json::from_slice(&fs::read(head_path)?)?;
        parse_hash(&head.plain_sha256)?;
        require(head.last_id>=manifest.initial_after&&head.last_id<=i64::MAX as u64,"invalid head boundary")?;
        let (head,head_journal)=if manifest.format==live::LIVE_FORMAT{
            head_journal::Journal::load(&root,head)?
        }else{(head,None)};
        Ok(Self{root,manifest,head,head_journal,_lock:lock})
    }
    fn segments(&self)->Result<(Vec<PathBuf>,usize)>{
        let mut paths=Vec::new();let mut pending=0;
        for entry in fs::read_dir(&self.root)?{
            let entry=entry?;let name=entry.file_name();let name=name.to_str().ok_or_else(||invalid("non UTF8 archive filename"))?;
            match name{
                "manifest.json"|"head.json"|".archive.lock"=>{},
                "head-v2.log"|"head-v2.required" if self.manifest.format==live::LIVE_FORMAT=>{regular(&entry.path())?;},
                _ if name.starts_with(".pending-")=>{regular(&entry.path())?;pending+=1;},
                _ if name.starts_with("segment-")&&name.ends_with(".zst")=>{regular(&entry.path())?;paths.push(entry.path());},
                _ if self.manifest.format==live::LIVE_FORMAT&&pack::parse_name(name).is_some()=>{regular(&entry.path())?;paths.push(entry.path());},
                _=>return Err(invalid("unknown archive object")),
            }
        }
        // All names encode a fixed-width first receipt ID. Pack generation
        // orders repeated attempts at the same boundary after a partial tail.
        paths.sort_by_cached_key(|p|{
            let n=p.file_name().expect("archive name").to_string_lossy();
            let first=n.split('-').nth(1).and_then(|s|s.parse::<u64>().ok()).unwrap_or(u64::MAX);
            (first,n.into_owned())
        });Ok((paths,pending))
    }
    fn scan(&self,allow_uncommitted_tail:bool,mut visit:impl FnMut(&Segment)->Result<()>)->Result<Scan>{
        self.scan_suffix(allow_uncommitted_tail,Scan{last_id:self.manifest.initial_after,..Scan::default()},0,&mut visit)
    }
    fn scan_suffix(&self,allow_uncommitted_tail:bool,mut scan:Scan,skip:usize,visit:&mut impl FnMut(&Segment)->Result<()>)->Result<Scan>{
        let (paths,pending)=self.segments()?;
        require(skip<=paths.len(),"verified prefix path count")?;
        scan.pending_files=pending;
        let mut found_head=Head::from_scan(&scan)==self.head;
        for path in paths.into_iter().skip(skip){
            let mut consume=|segment:Segment,scan:&mut Scan|->Result<()>{
                visit(&segment)?;
                scan.last_id=segment.info.last_id;scan.last_hash=segment.digest;
                scan.records+=segment.info.records as u64;scan.raw_bytes+=segment.info.raw_bytes;
                scan.stored_bytes+=segment.info.stored_bytes;scan.segments+=1;
                if Head::from_scan(scan)==self.head{found_head=true;}
                Ok(())
            };
            if pack::parse_name(&path.file_name().expect("archive name").to_string_lossy()).is_some(){
                pack::scan(&path,&mut scan,&mut consume)?;
            }else{
                let segment=read_segment(&path,scan.last_id,scan.last_hash)?;
                consume(segment,&mut scan)?;
            }
        }
        require(found_head,"committed archive head missing or changed")?;
        scan.uncommitted_segments=scan.segments.saturating_sub(self.head.segments);
        require(allow_uncommitted_tail||scan.uncommitted_segments==0,"uncommitted published tail; resume export against original source")?;
        Ok(scan)
    }
    fn enable_head_journal(&mut self)->Result<()>{
        require(self.manifest.format==live::LIVE_FORMAT,"head journal only for live evidence")?;
        if self.head_journal.is_none(){
            self.head_journal=Some(head_journal::Journal::initialize(&self.root,&self.head)?);
        }
        Ok(())
    }
    fn advance_head(&mut self,head:Head)->Result<()>{
        if let Some(journal)=&mut self.head_journal{journal.append(&self.root,&self.head,&head)?;}
        else{atomic_publish(&self.root,"head.json",&serde_json::to_vec_pretty(&head)?,true)?;}
        self.head=head;Ok(())
    }
}
#[derive(Clone,Default,Serialize)]
#[serde(rename_all="camelCase")]
struct Scan{
    last_id:u64,#[serde(skip)]last_hash:[u8;32],records:u64,raw_bytes:u64,stored_bytes:u64,segments:u64,pending_files:usize,uncommitted_segments:u64,pack_files:u64,packed_frames:u64,partial_tail_bytes:u64,
}
#[derive(Default,Serialize)]
#[serde(rename_all="camelCase")]
struct Replay{
    records:u64,decoded:u64,events:u64,rejected:u64,malformed:u64,
    source_mismatches:u64,decoder_mismatches:u64,event_row_mismatches:u64,
}
fn source_compare(source:&Source,segment:&Segment,replay:&mut Replay)->Result<()>{
    let mut stmt=source.db.prepare_cached("SELECT id,sha256,raw,kind,signature,slot,decode_status,report_json,event_count,rejected FROM receipts WHERE id>?1 AND id<=?2 ORDER BY id")?;
    let mut rows=stmt.query(rusqlite::params![segment.info.previous_id,segment.info.last_id])?;
    for rec in &segment.records{
        let Some(row)=rows.next()? else{replay.source_mismatches+=1;return Ok(());};
        let id:u64=row.get(0)?;let sha:String=row.get(1)?;let raw:Vec<u8>=row.get(2)?;
        if id!=rec.id||parse_hash(&sha)?!=rec.sha||raw!=rec.raw{replay.source_mismatches+=1;continue;}
        let kind:String=row.get(3)?;let signature:Option<String>=row.get(4)?;let slot:Option<String>=row.get(5)?;
        let status:String=row.get(6)?;let report:Option<String>=row.get(7)?;
        let events:u64=row.get(8)?;let rejected:u64=row.get(9)?;
        let p=Prepared::from_raw(rec.raw.clone())?;
        replay.records+=1;replay.decoded+=u64::from(p.status=="DECODED");
        replay.malformed+=u64::from(p.status=="MALFORMED");replay.events+=p.events.len() as u64;replay.rejected+=p.rejected as u64;
        if p.kind!=kind||p.signature!=signature||p.slot!=slot||p.status!=status||p.report!=report||p.events.len() as u64!=events||p.rejected as u64!=rejected{
            replay.decoder_mismatches+=1;
        }
        {
            let mut es=source.db.prepare_cached("SELECT ordinal,program,name,schema_blob,payload_hex,event_json FROM events WHERE receipt_id=?1 ORDER BY ordinal")?;
            let mut er=es.query([id])?;
            for (ordinal,e) in p.events.iter().enumerate(){
                let Some(r)=er.next()?else{replay.event_row_mismatches+=1;break;};
                if r.get::<_,u64>(0)?!=ordinal as u64||r.get::<_,String>(1)?!=e.program||r.get::<_,String>(2)?!=e.name||
                    r.get::<_,String>(3)?!=e.schema_blob||r.get::<_,String>(4)?!=e.payload||r.get::<_,String>(5)?!=e.json{
                    replay.event_row_mismatches+=1;
                }
            }
            if er.next()?.is_some(){replay.event_row_mismatches+=1;}
        }
    }
    if rows.next()?.is_some(){replay.source_mismatches+=1;}
    Ok(())
}
fn source_binding(source:&Source,archive:&Archive)->Result<()>{
    require(source.boundary(archive.manifest.initial_after)?==archive.manifest,"source manifest mismatch")
}
fn report(value:serde_json::Value)->Result<()>{println!("{}",serde_json::to_string_pretty(&value)?);Ok(())}

/// Export at most limit further source records. The fixed initial boundary
/// identifies the archive; subsequent invocations resume after the verified tail.
pub fn export(source_dir:&Path,root:&Path,after:u64,limit:u64)->Result<()>{
    require(limit>0&&limit<=i64::MAX as u64&&after<=i64::MAX as u64,"invalid export bounds")?;
    let started=Instant::now();let source=Source::open(source_dir)?;
    // Do not allow the archive to masquerade as the live evidence directory.
    require(root.canonicalize().ok().as_deref()!=source.path.parent(),"archive must be separate from source directory")?;
    let manifest=source.boundary(after)?;let mut archive=Archive::open(root,Some(&manifest))?;
    let mut parity=Replay::default();
    let prior=archive.scan(true,|s|source_compare(&source,s,&mut parity))?;
    require(parity.source_mismatches==0&&parity.decoder_mismatches==0&&parity.event_row_mismatches==0&&parity.records==prior.records,"existing archive parity failed")?;
    if prior.uncommitted_segments>0{archive.advance_head(Head::from_scan(&prior))?;}
    let mut cursor=prior.last_id;let mut prev_hash=prior.last_hash;
    let mut remaining=limit;let mut written=0_u64;let mut raw_bytes=0_u64;let mut stored_bytes=0_u64;
    let mut gzip_bytes=0_u64;let mut zstd_ms=0.0;let mut gzip_ms=0.0;let mut segments=0_u64;
    while remaining>0{
        let mut stmt=source.db.prepare_cached("SELECT id,sha256,raw FROM receipts WHERE id>?1 ORDER BY id LIMIT ?2")?;
        let mut rows=stmt.query(rusqlite::params![cursor,remaining.min(MAX_RECORDS as u64)])?;
        let mut records=Vec::new();let mut bytes=BODY_HEADER;
        while let Some(row)=rows.next()?{
            let id:u64=row.get(0)?;let sha=parse_hash(&row.get::<_,String>(1)?)?;let raw:Vec<u8>=row.get(2)?;
            require(!raw.is_empty()&&raw.len()<=MAX_RECEIPT_BYTES,"source record bound")?;
            if bytes+FRAME_HEADER+raw.len()>MAX_PLAIN{break;}
            bytes+=FRAME_HEADER+raw.len();records.push(Record{id,sha,raw});
        }
        drop(rows);drop(stmt);
        if records.is_empty(){break;}
        let body=encode_body(cursor,prev_hash,&records)?;
        let time=Instant::now();let data=encode_file(&body)?;zstd_ms+=time.elapsed().as_secs_f64()*1000.0;
        // Same framed bytes, same compression level, no extra on-disk gzip copy.
        let time=Instant::now();let mut gz=GzEncoder::new(Vec::new(),Compression::new(3));gz.write_all(&body)?;
        gzip_bytes+=(gz.finish()?.len()+FILE_HEADER) as u64;gzip_ms+=time.elapsed().as_secs_f64()*1000.0;
        let name=filename(records[0].id,records.last().expect("nonempty").id);
        atomic_create(&archive.root,&name,&data)?;
        let checked=read_segment(&archive.root.join(&name),cursor,prev_hash)?;
        require(checked.records.len()==records.len()&&checked.records.iter().zip(&records).all(|(a,b)|a.id==b.id&&a.sha==b.sha&&a.raw==b.raw),"published segment readback failed")?;
        // Publish a durable committed watermark only after segment readback.
        // A crash between segment and head publication leaves an orphan tail
        // which can only be adopted after source and decoder parity.
        let new_head=Head{last_id:checked.info.last_id,plain_sha256:hex::encode(checked.digest),
            records:prior.records+written+records.len() as u64,segments:prior.segments+segments+1};
        archive.advance_head(new_head)?;
        cursor=checked.info.last_id;prev_hash=checked.digest;
        written+=records.len() as u64;remaining-=records.len() as u64;
        raw_bytes+=checked.info.raw_bytes;stored_bytes+=checked.info.stored_bytes;segments+=1;
    }
    let max_source_id:u64=source.db.query_row("SELECT coalesce(max(id),0) FROM receipts",[],|r|r.get(0))?;
    let elapsed=started.elapsed().as_secs_f64();
    report(serde_json::json!({"phase":"RUST.5S.2","scope":"OFFLINE_ARCHIVE_EXPORT","initialAfter":after,
        "previouslyVerifiedRecords":prior.records,"newRecords":written,"newSegments":segments,"lastArchivedId":cursor,
        "sourceHighId":max_source_id,"sourceTailReached":cursor==max_source_id,"rawBytes":raw_bytes,"zstdStoredBytes":stored_bytes,
        "gzipComparableBytes":gzip_bytes,"zstdEncodeMsIncludingChecksums":zstd_ms,"gzipCompressionMs":gzip_ms,
        "zstdReductionPct":if raw_bytes>0{Some(100.0*(1.0-stored_bytes as f64/raw_bytes as f64))}else{None},
        "elapsedSeconds":elapsed,"newRecordsPerSecond":written as f64/elapsed.max(0.000001),
        "ignoredPendingFiles":prior.pending_files,"adoptedSourceVerifiedSegments":prior.uncommitted_segments,"sourceModified":false,"liveCutover":false}))
}
pub fn verify(root:&Path)->Result<()>{
    let archive=Archive::open(root,None)?;
    let scan=archive.scan(false,|_|Ok(()))?;
    report(serde_json::json!({"phase":"RUST.5S.2","scope":"ARCHIVE_INTERNAL_INTEGRITY","manifest":archive.manifest,
        "scan":scan,"passed":scan.records>0,"sourceParityVerified":false}))?;
    require(scan.records>0,"archive has no committed records")
}
pub fn verify_source(source_dir:&Path,root:&Path)->Result<()>{
    let source=Source::open(source_dir)?;let archive=Archive::open(root,None)?;source_binding(&source,&archive)?;
    let start=Instant::now();let mut replay=Replay::default();
    let scan=archive.scan(false,|s|source_compare(&source,s,&mut replay))?;
    let passed=scan.records>0&&replay.records==scan.records&&replay.source_mismatches==0&&replay.decoder_mismatches==0&&replay.event_row_mismatches==0;
    report(serde_json::json!({"phase":"RUST.5S.2","scope":"ARCHIVE_SOURCE_AND_DECODER_PARITY",
        "scan":scan,"replay":replay,"elapsedSeconds":start.elapsed().as_secs_f64(),"passed":passed,
        "completeSourceHistoryClaimed":false}))?;
    require(passed,"archive source or decoder parity failed")
}
/// A compact index is reconstructed from immutable segments, not a second
/// raw-payload database. Output contains segment ranges and checksums only.
pub fn index(root:&Path)->Result<()>{
    let archive=Archive::open(root,None)?;
    let mut out=Vec::new();let scan=archive.scan(false,|s|{out.push(s.info.clone());Ok(())})?;
    report(serde_json::json!({"manifest":archive.manifest,"scan":scan,"segments":out}))
}
/// Exact bytes, no newline normalization; validate the complete chain before output.
pub fn get(root:&Path,id:u64,mut out:impl Write)->Result<()>{
    let archive=Archive::open(root,None)?;let mut raw=None;
    archive.scan(false,|s|{if let Some(r)=s.records.iter().find(|r|r.id==id){raw=Some(r.raw.clone());}Ok(())})?;
    out.write_all(&raw.ok_or_else(||invalid("receipt not archived"))?)?;out.flush()?;Ok(())
}


// Controlled offline write-path comparison. Both sinks retain the same source
// bytes; SQLite additionally maintains its decoded rows. No live cutover.
#[derive(Default,Serialize)]
#[serde(rename_all="camelCase")]
struct BenchStats{records:u64,batches:u64,raw_bytes:u64,event_rows:u64,write_ms:f64,decode_ms:f64,p50_batch_ms:f64,p95_batch_ms:f64,p99_batch_ms:f64,max_batch_ms:f64,final_checkpoint_ms:f64,file_bytes:u64}
fn quantile(samples:&[f64],p:f64)->f64{
    if samples.is_empty(){return 0.0;}
    samples[((samples.len() as f64*p).ceil() as usize).saturating_sub(1).min(samples.len()-1)]
}
fn finish_stats(s:&mut BenchStats,times:&mut [f64]){
    times.sort_unstable_by(f64::total_cmp);
    s.p50_batch_ms=quantile(times,0.50);s.p95_batch_ms=quantile(times,0.95);
    s.p99_batch_ms=quantile(times,0.99);s.max_batch_ms=times.last().copied().unwrap_or(0.0);
}
fn bounded_records(source:&Source,after:u64,limit:u64)->Result<Vec<Record>>{
    let mut q=source.db.prepare_cached("SELECT id,sha256,raw FROM receipts WHERE id>?1 ORDER BY id LIMIT ?2")?;
    let mut rows=q.query(rusqlite::params![after,limit])?;
    let mut records=Vec::new();let mut bytes=BODY_HEADER;
    while let Some(row)=rows.next()?{
        let id:u64=row.get(0)?;let sha=parse_hash(&row.get::<_,String>(1)?)?;let raw:Vec<u8>=row.get(2)?;
        require(!raw.is_empty()&&raw.len()<=MAX_RECEIPT_BYTES,"benchmark receipt bound")?;
        if bytes+FRAME_HEADER+raw.len()>MAX_PLAIN{break;}
        bytes+=FRAME_HEADER+raw.len();require(hash(&raw)==sha,"source hash mismatch")?;
        records.push(Record{id,sha,raw});
    }
    Ok(records)
}
fn directory_bytes(root:&Path)->Result<u64>{
    let mut n=0_u64;for entry in fs::read_dir(root)?{let m=entry?.metadata()?;if m.is_file(){n+=m.len();}}
    Ok(n)
}
pub fn benchmark(source_dir:&Path,dest:&Path,after:u64,limit:u64,batch_size:u64)->Result<()>{
    require((1..=100_000).contains(&limit)&&(1..=super::MAX_BATCH_RECORDS as u64).contains(&batch_size)&&after<=i64::MAX as u64,"benchmark bounds")?;
    let source=Source::open(source_dir)?;
    let manifest=source.boundary(after)?;
    // New directory only. Never overwrite existing evidence or results.
    fs::create_dir(dest)?;
    let dest=dest.canonicalize()?;
    let archive_dir=dest.join("archive");let sqlite_dir=dest.join("sqlite");
    let mut stats_archive=BenchStats::default();let mut stats_sqlite=BenchStats::default();
    let mut archive_times=Vec::new();let mut sqlite_times=Vec::new();
    let started=Instant::now();
    let mut archive=Archive::open(&archive_dir,Some(&manifest))?;
    let mut cursor=after;let mut prev_hash=ZERO;
    while stats_archive.records<limit{
        let records=bounded_records(&source,cursor,(limit-stats_archive.records).min(batch_size))?;
        if records.is_empty(){break;}
        let time=Instant::now();
        let body=encode_body(cursor,prev_hash,&records)?;let file=encode_file(&body)?;
        let name=filename(records[0].id,records.last().expect("nonempty").id);
        atomic_create(&archive.root,&name,&file)?;
        let checked=read_segment(&archive.root.join(&name),cursor,prev_hash)?;
        require(checked.records.len()==records.len()&&checked.records.iter().zip(&records).all(|(a,b)|a.id==b.id&&a.sha==b.sha&&a.raw==b.raw),"benchmark archive readback mismatch")?;
        archive.advance_head(Head{last_id:checked.info.last_id,plain_sha256:hex::encode(checked.digest),
            records:stats_archive.records+records.len() as u64,segments:stats_archive.batches+1})?;
        let ms=time.elapsed().as_secs_f64()*1000.0;archive_times.push(ms);stats_archive.write_ms+=ms;
        stats_archive.records+=records.len() as u64;stats_archive.batches+=1;stats_archive.raw_bytes+=checked.info.raw_bytes;
        cursor=checked.info.last_id;prev_hash=checked.digest;
    }
    require(stats_archive.records==limit,"source range shorter than requested")?;
    let archive_elapsed=started.elapsed().as_secs_f64();
    let mut replay=Replay::default();let scan=archive.scan(false,|s|source_compare(&source,s,&mut replay))?;
    require(scan.records==limit&&replay.records==limit&&replay.source_mismatches==0&&replay.decoder_mismatches==0&&replay.event_row_mismatches==0,"benchmark archive parity failed")?;
    stats_archive.event_rows=replay.events;stats_archive.file_bytes=directory_bytes(&archive_dir)?;
    finish_stats(&mut stats_archive,&mut archive_times);
    let archive_last=cursor;drop(archive);
    let started=Instant::now();
    let (mut db,lock)=super::open_database(&sqlite_dir)?;
    cursor=after;
    while stats_sqlite.records<limit{
        let records=bounded_records(&source,cursor,(limit-stats_sqlite.records).min(batch_size))?;
        if records.is_empty(){break;}
        cursor=records.last().expect("nonempty").id;
        let time=Instant::now();let n=records.len() as u64;
        stats_sqlite.raw_bytes+=records.iter().map(|r|r.raw.len() as u64).sum::<u64>();
        let prepared=records.into_iter().map(|r|Prepared::from_raw(r.raw)).collect::<std::result::Result<Vec<_>,_>>()?;
        require(prepared.iter().map(Prepared::weight).sum::<usize>()<=super::MAX_BATCH_BYTES,"benchmark batch weight exceeds live bound")?;
        stats_sqlite.decode_ms+=time.elapsed().as_secs_f64()*1000.0;
        let time=Instant::now();
        let (result,_,_)=super::write_profiled_batch(&mut db,prepared)?;
        let ms=time.elapsed().as_secs_f64()*1000.0;sqlite_times.push(ms);stats_sqlite.write_ms+=ms;
        require(result.inserted_receipts==n&&result.duplicate_receipts==0,"benchmark SQLite unexpected duplicate")?;
        stats_sqlite.records+=result.inserted_receipts;stats_sqlite.event_rows+=result.inserted_events;stats_sqlite.batches+=1;
    }
    let time=Instant::now();
    let (busy,_,_):(i64,i64,i64)=db.query_row("PRAGMA wal_checkpoint(TRUNCATE)",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    require(busy==0,"benchmark final checkpoint busy")?;
    stats_sqlite.final_checkpoint_ms=time.elapsed().as_secs_f64()*1000.0;
    let sqlite_elapsed=started.elapsed().as_secs_f64();
    let verified=super::verify_database(&db)?;
    require(verified.passed&&stats_sqlite.records==limit&&cursor==archive_last&&stats_sqlite.raw_bytes==stats_archive.raw_bytes&&stats_sqlite.event_rows==replay.events,"benchmark SQLite verification failed")?;
    // Compare every receipt against the source, not just counts or hashes.
    {
        let mut q=source.db.prepare("SELECT sha256,raw FROM receipts WHERE id>?1 AND id<=?2 ORDER BY id")?;
        let mut old=q.query(rusqlite::params![after,cursor])?;
        let mut q=db.prepare("SELECT sha256,raw FROM receipts ORDER BY id")?;
        let mut new=q.query([])?;
        while let Some(r)=old.next()?{
            let Some(n)=new.next()?else{return Err(invalid("benchmark SQLite missing receipt"));};
            require(r.get::<_,String>(0)?==n.get::<_,String>(0)?&&r.get::<_,Vec<u8>>(1)?==n.get::<_,Vec<u8>>(1)?,"benchmark SQLite source mismatch")?;
        }
        require(new.next()?.is_none(),"benchmark SQLite extra receipt")?;
    }
    drop(db);drop(lock);stats_sqlite.file_bytes=directory_bytes(&sqlite_dir)?;
    finish_stats(&mut stats_sqlite,&mut sqlite_times);
    report(serde_json::json!({"scope":"REAL_OFFLINE_DURABLE_STORAGE_COMPARISON","initialAfter":after,"lastId":cursor,"batchSize":batch_size,
        "archive":stats_archive,"sqliteFull":stats_sqlite,"archiveElapsedSeconds":archive_elapsed,"sqliteElapsedSeconds":sqlite_elapsed,
        "archiveRecordsPerSecond":limit as f64/archive_elapsed.max(0.000001),"sqliteRecordsPerSecond":limit as f64/sqlite_elapsed.max(0.000001),
        "archiveSourceAndDecoderParity":true,"sqliteSourceAndInternalParity":true,"liveCutover":false,
        "limitations":["Archive retains exact raw evidence with checksums; SQLite also stores and indexes decoded JSON, so capabilities differ.",
        "Sequential offline trials on new storage, not concurrent live workloads. Archive trial runs first. Read cache and final checkpoint affect comparison.",
        "Per-batch archive time includes compression and readback; SQLite write time excludes decoding, final checkpoint reported separately.",
        "Does not benchmark PostgreSQL or RocksDB, full production database contention, power-loss recovery, or historical query latency."]}))
}

#[cfg(test)]
mod tests{
    use super::*;
    fn rec(id:u64,raw:&[u8])->Record{Record{id,sha:hash(raw),raw:raw.to_vec()}}
    fn manifest()->Manifest{Manifest{format:FORMAT.into(),source_path:PathBuf::from("/fixture"),source_app_id:0x4d525533,
        initial_after:0,initial_hash:None,first_source_id:1,first_source_hash:hex::encode(hash(b"fixture"))}}
    #[test]
    fn exact_binary_roundtrip_and_chain(){
        let dir=tempfile::tempdir().unwrap();let mut a=Archive::open(dir.path(),Some(&manifest())).unwrap();
        let first=encode_body(0,ZERO,&[rec(1,b"line\n\0\xff"),rec(3,b"{}")]).unwrap();
        atomic_create(&a.root,&filename(1,3),&encode_file(&first).unwrap()).unwrap();
        let second=encode_body(3,hash(&first),&[rec(4,b"malformed")]).unwrap();
        atomic_create(&a.root,&filename(4,4),&encode_file(&second).unwrap()).unwrap();
        let orphan=a.scan(true,|_|Ok(())).unwrap();assert_eq!(orphan.uncommitted_segments,2);
        assert!(a.scan(false,|_|Ok(())).is_err());
        a.advance_head(Head::from_scan(&orphan)).unwrap();
        let scan=a.scan(false,|_|Ok(())).unwrap();assert_eq!((scan.records,scan.last_id,scan.segments),(3,4,2));
        drop(a);let mut raw=Vec::new();get(dir.path(),1,&mut raw).unwrap();assert_eq!(raw,b"line\n\0\xff");
    }
    #[test]
    fn pending_file_never_committed_and_corruption_detected(){
        let dir=tempfile::tempdir().unwrap();let mut a=Archive::open(dir.path(),Some(&manifest())).unwrap();
        fs::write(a.root.join(".pending-test"),b"partial").unwrap();
        let body=encode_body(0,ZERO,&[rec(1,b"{}")]).unwrap();let mut data=encode_file(&body).unwrap();
        atomic_create(&a.root,&filename(1,1),&data).unwrap();
        let candidate=a.scan(true,|_|Ok(())).unwrap();a.advance_head(Head::from_scan(&candidate)).unwrap();
        let scan=a.scan(false,|_|Ok(())).unwrap();assert_eq!((scan.records,scan.pending_files),(1,1));
        let last=data.len()-1;data[last]^=1;fs::write(a.root.join(filename(1,1)),data).unwrap();
        assert!(a.scan(false,|_|Ok(())).is_err());
    }
    #[test]
    fn missing_committed_tail_refused(){
        let dir=tempfile::tempdir().unwrap();let mut a=Archive::open(dir.path(),Some(&manifest())).unwrap();
        let body=encode_body(0,ZERO,&[rec(1,b"{}")]).unwrap();
        atomic_create(&a.root,&filename(1,1),&encode_file(&body).unwrap()).unwrap();
        let scan=a.scan(true,|_|Ok(())).unwrap();a.advance_head(Head::from_scan(&scan)).unwrap();
        fs::remove_file(a.root.join(filename(1,1))).unwrap();
        assert!(a.scan(true,|_|Ok(())).is_err());
    }
    #[test]
    fn missing_predecessor_and_bad_hash_refused(){
        let dir=tempfile::tempdir().unwrap();let a=Archive::open(dir.path(),Some(&manifest())).unwrap();
        let body=encode_body(1,[4;32],&[rec(2,b"{}")]).unwrap();
        atomic_create(&a.root,&filename(2,2),&encode_file(&body).unwrap()).unwrap();
        assert!(a.scan(false,|_|Ok(())).is_err());
        let mut r=rec(1,b"{}");r.sha=ZERO;assert!(encode_body(0,ZERO,&[r]).is_err());
    }
    #[test]
    fn sqlite_export_resume_and_source_parity(){
        // Storage control fixtures, not synthetic market research. Include
        // invalid UTF-8 and embedded line breaks to prove exact-byte retention.
        let source_dir=tempfile::tempdir().unwrap();let dest=tempfile::tempdir().unwrap();
        let (mut conn,lock)=super::super::open_database(source_dir.path()).unwrap();
        let records=[b"{\"type\":\"fixture\"}".as_slice(),b"bad\n\0\xff".as_slice(),b"{\"type\":\"other\"}".as_slice()];
        let batch=records.iter().map(|raw|Prepared::from_raw(raw.to_vec()).unwrap()).collect();
        super::super::write_batch(&mut conn,batch).unwrap();
        drop(conn);drop(lock);
        export(source_dir.path(),dest.path(),0,2).unwrap();
        verify_source(source_dir.path(),dest.path()).unwrap();
        export(source_dir.path(),dest.path(),0,2).unwrap();
        verify_source(source_dir.path(),dest.path()).unwrap();
        let archive=Archive::open(dest.path(),None).unwrap();
        let scan=archive.scan(false,|_|Ok(())).unwrap();
        assert_eq!((scan.records,scan.last_id,scan.segments),(3,3,2));
        drop(archive);
        let mut raw=Vec::new();get(dest.path(),2,&mut raw).unwrap();
        assert_eq!(raw,records[1]);
    }
    #[test]
    fn foreign_manifest_and_concurrent_writer_refused(){
        let dir=tempfile::tempdir().unwrap();let a=Archive::open(dir.path(),Some(&manifest())).unwrap();
        assert!(Archive::open(dir.path(),None).is_err());drop(a);
        let mut m=manifest();m.initial_after=1;m.initial_hash=Some(hex::encode(ZERO));
        assert!(Archive::open(dir.path(),Some(&m)).is_err());
    }
}
