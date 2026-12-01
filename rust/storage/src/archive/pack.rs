//! Bounded append-only containers. Every frame uses the existing segment
//! codec and chain; the durable head still anchors the acknowledged prefix.
use super::*;
use std::io::{Seek,SeekFrom};
const PACK_MAGIC:&[u8;8]=b"MEPACK01";
const FRAME_MAGIC:&[u8;8]=b"MEFRAME1";
const PREFIX:u64=16;
const HEADER:u64=24;
pub(super) const TARGET_BYTES:u64=64*1024*1024;
const TARGET_FRAMES:u64=1024;
const MAX_FRAME:u64=(MAX_COMPRESSED+FILE_HEADER) as u64;
#[derive(Clone,Debug,PartialEq,Eq)]
pub(super) struct Location{pub name:String,pub offset:u64,pub length:u64}
fn name(first:u64,generation:u64)->String{format!("pack-{first:020}-{generation:020}.zpack")}
pub(super) fn parse_name(s:&str)->Option<(u64,u64)>{
    let rest=s.strip_prefix("pack-")?.strip_suffix(".zpack")?;
    let (a,b)=rest.split_once('-')?;
    if a.len()!=20||b.len()!=20{return None;}
    let first=a.parse().ok()?;let generation=b.parse().ok()?;
    if name(first,generation)!=s||first==0||generation==0{return None;}
    Some((first,generation))
}
fn header(f:&mut File,path:&Path)->Result<(u64,u64)>{
    let parsed=parse_name(&path.file_name().ok_or_else(||invalid("pack filename"))?.to_string_lossy()).ok_or_else(||invalid("pack filename"))?;
    require(array::<8>(f)?==*PACK_MAGIC,"bad pack magic")?;
    require((number(f)?,number(f)?)==parsed,"pack header mismatch")?;
    Ok(parsed)
}
pub(super) fn read(root:&Path,loc:&Location,previous:u64,prev_hash:[u8;32])->Result<Segment>{
    require(parse_name(&loc.name).is_some()&&loc.offset>=HEADER&&loc.length>=FILE_HEADER as u64&&loc.length<=MAX_FRAME,"pack locator bound")?;
    let path=root.join(&loc.name);regular(&path)?;let mut f=File::open(&path)?;header(&mut f,&path)?;
    let end=loc.offset.checked_add(PREFIX).and_then(|n|n.checked_add(loc.length)).ok_or_else(||invalid("pack offset overflow"))?;
    require(end<=f.metadata()?.len(),"packed frame missing")?;
    f.seek(SeekFrom::Start(loc.offset))?;
    require(array::<8>(&mut f)?==*FRAME_MAGIC&&number(&mut f)?==loc.length,"packed frame header mismatch")?;
    let mut s=decode_segment(f.take(loc.length),previous,prev_hash)?;
    require(s.info.stored_bytes==loc.length,"packed frame length mismatch")?;
    s.packed=Some(loc.clone());Ok(s)
}
pub(super) fn scan(path:&Path,scan:&mut Scan,consume:&mut impl FnMut(Segment,&mut Scan)->Result<()>)->Result<()>{
    regular(path)?;let mut f=File::open(path)?;let size=f.metadata()?.len();
    require((HEADER..=TARGET_BYTES+MAX_FRAME+PREFIX).contains(&size),"pack size outside bound")?;
    let (first,_)=header(&mut f,path)?;
    require(first==scan.last_id.checked_add(1).ok_or_else(||invalid("pack ID overflow"))?,"pack start discontinuity")?;
    scan.pack_files+=1;
    let name=path.file_name().expect("pack").to_string_lossy().into_owned();
    let mut offset=HEADER;let mut frames=0;
    while offset<size{
        // A torn suffix is never counted as evidence. The archive-wide head
        // check fails if this suffix overlaps any acknowledged frame.
        if size-offset<PREFIX{scan.partial_tail_bytes+=size-offset;break;}
        f.seek(SeekFrom::Start(offset))?;
        require(array::<8>(&mut f)?==*FRAME_MAGIC,"corrupt pack frame magic")?;
        let len=number(&mut f)?;
        require((FILE_HEADER as u64..=MAX_FRAME).contains(&len),"corrupt packed frame length")?;
        let end=offset+PREFIX+len;
        if end>size{scan.partial_tail_bytes+=size-offset;break;}
        let mut s=decode_segment((&mut f).take(len),scan.last_id,scan.last_hash)?;
        require(s.info.stored_bytes==len&&s.info.first_id==scan.last_id+1,"packed frame continuity")?;
        s.packed=Some(Location{name:name.clone(),offset,length:len});
        consume(s,scan)?;
        scan.packed_frames+=1;frames+=1;offset=end;
        require(frames<=TARGET_FRAMES,"pack frame count bound")?;
    }
    Ok(())
}
pub(super) struct Writer{active:Option<Active>,generation:u64}
struct Active{name:String,file:File,bytes:u64,frames:u64}
impl Writer{
    pub fn open(root:&Path)->Result<Self>{
        let mut generation=0;
        for entry in fs::read_dir(root)?{
            if let Some((_,g))=parse_name(&entry?.file_name().to_string_lossy()){generation=generation.max(g);}
        }
        Ok(Self{active:None,generation})
    }
    #[cfg(test)]
    pub fn append(&mut self,root:&Path,first:u64,data:&[u8])->Result<Location>{Ok(self.append_profiled(root,first,data)?.0)}
    pub fn append_profiled(&mut self,root:&Path,first:u64,data:&[u8])->Result<(Location,bool)>{
        let len=data.len() as u64;require((FILE_HEADER as u64..=MAX_FRAME).contains(&len),"pack append bounds")?;
        let created=self.active.as_ref().is_none_or(|a|a.frames>=TARGET_FRAMES||a.bytes+PREFIX+len>TARGET_BYTES);
        if created{
            self.generation=self.generation.checked_add(1).ok_or_else(||invalid("pack generation overflow"))?;
            let name=name(first,self.generation);
            let mut bytes=Vec::with_capacity(HEADER as usize);bytes.extend_from_slice(PACK_MAGIC);
            bytes.extend_from_slice(&first.to_be_bytes());bytes.extend_from_slice(&self.generation.to_be_bytes());
            // Publish a complete header before any frame. No reopening a
            // prior active container for append after an unclean shutdown.
            atomic_create(root,&name,&bytes)?;
            let file=OpenOptions::new().append(true).open(root.join(&name))?;
            self.active=Some(Active{name,file,bytes:HEADER,frames:0});
        }
        let a=self.active.as_mut().expect("active pack");
        let offset=a.bytes;
        require(a.file.metadata()?.len()==offset,"unexpected pack length")?;
        a.file.write_all(FRAME_MAGIC)?;a.file.write_all(&len.to_be_bytes())?;a.file.write_all(data)?;
        a.file.sync_all()?;
        a.bytes+=PREFIX+len;a.frames+=1;
        Ok((Location{name:a.name.clone(),offset,length:len},created))
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn frames_and_partial_suffix_preserved(){
        let dir=tempfile::tempdir().unwrap();let mut w=Writer::open(dir.path()).unwrap();
        let a=Record{id:1,sha:hash(b"a"),raw:b"a".to_vec()};
        let body=encode_body(0,ZERO,&[a]).unwrap();let file=encode_file(&body).unwrap();
        let loc=w.append(dir.path(),1,&file).unwrap();
        assert_eq!(read(dir.path(),&loc,0,ZERO).unwrap().records[0].raw,b"a");
        let b=Record{id:2,sha:hash(b"b"),raw:b"b".to_vec()};
        let body2=encode_body(1,hash(&body),&[b]).unwrap();let file2=encode_file(&body2).unwrap();
        let loc2=w.append(dir.path(),2,&file2).unwrap();assert_eq!(loc.name,loc2.name);drop(w);
        let mut f=OpenOptions::new().append(true).open(dir.path().join(&loc.name)).unwrap();f.write_all(b"MEF").unwrap();f.sync_all().unwrap();drop(f);
        let mut s=Scan::default();scan(&dir.path().join(&loc.name),&mut s,&mut |seg,s|{
            s.last_id=seg.info.last_id;s.last_hash=seg.digest;Ok(())
        }).unwrap();assert_eq!((s.last_id,s.packed_frames,s.partial_tail_bytes),(2,2,3));
        let mut w=Writer::open(dir.path()).unwrap();let c=Record{id:3,sha:hash(b"c"),raw:b"c".to_vec()};
        let third=w.append(dir.path(),3,&encode_file(&encode_body(2,hash(&body2),&[c]).unwrap()).unwrap()).unwrap();
        assert_ne!(third.name,loc.name);
    }
}
