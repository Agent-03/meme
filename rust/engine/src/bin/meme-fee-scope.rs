//! Offline bounded raw receipt extraction for fee-event signatures.
use meme_storage::archive::live::{Reader,EvidenceRead};
use serde_json::{json,Value};
use std::{collections::{BTreeSet,BTreeMap},fs::File,io::{self,BufRead,BufReader,Write},path::Path};
const AFTER:i64=11264769;
const THROUGH:i64=11764769;
const HASH:&str="9be76a5272cf26a91c7a3b7d1f2be062fbd4df724079d0cda8c3bd591c406833";
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=2{return Err("usage: meme-fee-scope DIRECTORY FEE_WITNESS_JSONL".into());}
    let mut sigs=BTreeSet::new();let mut wanted=BTreeSet::new();
    for line in BufReader::new(File::open(&a[1])?).lines(){
        let line=line?;if line.len()>2_000_000{return Err("witness line limit".into());}
        let v:Value=serde_json::from_str(&line)?;
        if v["type"]!="FEE_EVENTS"{continue;}
        let id=v["receiptId"].as_i64().ok_or("receipt id unavailable")?;
        if id<=AFTER||id>THROUGH||!wanted.insert(id){return Err("invalid target receipt".into());}
        if let Some(s)=v["signature"].as_str(){sigs.insert(s.to_owned());}
        if wanted.len()>2000{return Err("target count limit".into());}
    }
    if wanted.is_empty(){return Err("no target receipts".into());}
    let reader=Reader::open(Path::new(&a[0]))?;
    if AFTER<reader.legacy_boundary()||reader.high_water()?<THROUGH||reader.hash_at(THROUGH)?.as_deref()!=Some(HASH){return Err("wrong archive checkpoint".into());}
    let mut cursor=AFTER;let mut seen=BTreeSet::new();let mut kinds=BTreeMap::<String,u64>::new();
    let mut out=io::BufWriter::new(io::stdout().lock());let mut bytes=0usize;
    while cursor<THROUGH{
        let rows=reader.raw_live_after(cursor)?;
        if rows.is_empty(){return Err("archive ended early".into());}
        for rec in rows.into_iter().take_while(|r|r.id<=THROUGH){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}cursor=rec.id;
            if !wanted.contains(&rec.id)&&!rec.signature.as_ref().is_some_and(|s|sigs.contains(s)){continue;}
            if wanted.contains(&rec.id){seen.insert(rec.id);}
            let raw=rec.raw.as_deref().ok_or("missing raw")?;
            bytes=bytes.checked_add(raw.len()).ok_or("size overflow")?;
            if bytes>256*1024*1024{return Err("raw extraction byte limit".into());}
            *kinds.entry(rec.kind.clone()).or_default()+=1;
            writeln!(out,"{}",json!({"type":"RAW_RECEIPT","receiptId":rec.id,"receiptHash":rec.hash,"slot":rec.slot,
                "signature":rec.signature,"receiptKind":rec.kind,"raw":std::str::from_utf8(raw)?}))?;
        }
    }
    if seen!=wanted{return Err("target receipts missing".into());}
    writeln!(out,"{}",json!({"type":"SUMMARY","phase":"RUST.7I.1C.2","afterExclusive":AFTER,"throughInclusive":THROUGH,
        "checkpointHash":HASH,"receiptsScanned":cursor-AFTER,"targetReceiptsRecovered":seen.len(),"targetSignatures":sigs.len(),
        "rawBytes":bytes,"receiptKinds":kinds,"rpcRequests":0,"coverageComplete":false}))?;
    out.flush()?;Ok(())
}
