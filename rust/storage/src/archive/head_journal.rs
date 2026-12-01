//! Durable head journal. The original JSON head is an immutable migration
//! anchor; each new head is a fixed-size checksummed, chained record.
//! A malformed/torn journal fails closed: never infer an acknowledged
//! boundary from the archive tail if the independent witness is damaged.
use super::*;
const LOG:&str="head-v2.log";
const REQUIRED:&str="head-v2.required";
const MAGIC:&[u8;8]=b"MEHEAD02";
const HEADER:u64=40;
const RECORD:u64=120;
fn head_bytes(h:&Head)->Result<Vec<u8>>{
    let mut b=Vec::with_capacity(56);
    b.extend_from_slice(&h.last_id.to_be_bytes());
    b.extend_from_slice(&h.records.to_be_bytes());
    b.extend_from_slice(&h.segments.to_be_bytes());
    b.extend_from_slice(&parse_hash(&h.plain_sha256)?);
    Ok(b)
}
fn transition(old:&Head,new:&Head)->Result<()>{
    require(new.last_id>old.last_id&&new.last_id<=i64::MAX as u64&&new.records>old.records&&new.segments>old.segments
        &&new.last_id-old.last_id==new.records-old.records&&new.segments-old.segments<=new.records-old.records,"invalid durable head transition")
}
pub(super) struct Journal{digest:[u8;32],bytes:u64,active:Option<File>}
impl Journal{
    pub fn load(root:&Path,anchor:Head)->Result<(Head,Option<Self>)>{
        let path=root.join(LOG);let marker=root.join(REQUIRED);
        let has_log=crate::safe_file(&path)?;let required=crate::safe_file(&marker)?;
        require(!required||has_log,"required head journal missing")?;
        if !has_log{return Ok((anchor,None));}
        let anchor_hash=hash(&head_bytes(&anchor)?);
        let mut f=File::open(&path)?;let bytes=f.metadata()?.len();
        require(bytes>=HEADER&&(bytes-HEADER)%RECORD==0,"torn durable head journal; offline investigation required")?;
        require(array::<8>(&mut f)?==*MAGIC&&array::<32>(&mut f)?==anchor_hash,"head journal anchor mismatch")?;
        if required{
            require(fs::metadata(&marker)?.len()==32&&fs::read(&marker)?.as_slice()==anchor_hash,"head journal activation mismatch")?;
        }else{
            // Crash between the initial file and marker publication is safe
            // only when no new acknowledgement witness exists yet.
            require(bytes==HEADER,"unactivated head journal has records")?;
            return Ok((anchor,None));
        }
        let mut digest=anchor_hash;let mut head=anchor;
        for _ in 0..(bytes-HEADER)/RECORD{
            let record=array::<120>(&mut f)?;
            require(record[56..88]==digest&&hash(&record[..88])==record[88..120],"head journal checksum or chain mismatch")?;
            let mut r=Cursor::new(&record[..56]);
            let next=Head{last_id:number(&mut r)?,records:number(&mut r)?,segments:number(&mut r)?,plain_sha256:hex::encode(array::<32>(&mut r)?)};
            transition(&head,&next)?;
            digest=hash(&record[..88]);head=next;
        }
        Ok((head,Some(Self{digest,bytes,active:None})))
    }
    pub fn initialize(root:&Path,anchor:&Head)->Result<Self>{
        let digest=hash(&head_bytes(anchor)?);let path=root.join(LOG);
        let mut header=Vec::with_capacity(HEADER as usize);header.extend_from_slice(MAGIC);header.extend_from_slice(&digest);
        if crate::safe_file(&path)?{
            require(fs::metadata(&path)?.len()==HEADER&&fs::read(&path)?==header,"unexpected inactive head journal")?;
        }else{atomic_create(root,LOG,&header)?;}
        atomic_create(root,REQUIRED,&digest)?;
        Ok(Self{digest,bytes:HEADER,active:None})
    }
    pub fn append(&mut self,root:&Path,old:&Head,new:&Head)->Result<()>{
        transition(old,new)?;
        let mut bytes=head_bytes(new)?;bytes.extend_from_slice(&self.digest);
        let digest=hash(&bytes);bytes.extend_from_slice(&digest);
        if self.active.is_none(){let path=root.join(LOG);regular(&path)?;self.active=Some(OpenOptions::new().append(true).open(path)?);}
        let f=self.active.as_mut().expect("head journal");
        require(f.metadata()?.len()==self.bytes,"head journal length changed")?;
        f.write_all(&bytes)?;f.sync_all()?;
        self.bytes+=RECORD;self.digest=digest;
        Ok(())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn append_reload_and_fail_closed_on_missing_or_torn_journal(){
        let dir=tempfile::tempdir().unwrap();let anchor=Head::initial(100);
        let next=Head{last_id:102,records:2,segments:1,plain_sha256:hex::encode(hash(b"frame"))};
        let mut j=Journal::initialize(dir.path(),&anchor).unwrap();
        j.append(dir.path(),&anchor,&next).unwrap();drop(j);
        let (loaded,j)=Journal::load(dir.path(),anchor.clone()).unwrap();
        assert_eq!(loaded,next);assert!(j.is_some());drop(j);
        let mut f=OpenOptions::new().append(true).open(dir.path().join(LOG)).unwrap();
        f.write_all(b"torn").unwrap();f.sync_all().unwrap();drop(f);
        assert!(Journal::load(dir.path(),anchor.clone()).is_err());
        fs::remove_file(dir.path().join(LOG)).unwrap();
        assert!(Journal::load(dir.path(),anchor).is_err());
    }
}
