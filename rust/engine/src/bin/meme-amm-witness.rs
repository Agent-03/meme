//! Extract retained successful full transaction evidence by signature over a bounded archive span.
use meme_storage::archive::live::{Reader,EvidenceRead};
use serde_json::{json,Value};
use std::{collections::BTreeSet,io::{self,Write},path::Path};
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=4{return Err("usage: meme-amm-witness DIRECTORY AFTER THROUGH SIGNATURES_JSON".into());}
    let reader=Reader::open(Path::new(&a[0]))?;
    let mut cursor=a[1].parse::<i64>()?;let through=a[2].parse::<i64>()?;
    let wanted:BTreeSet<String>=serde_json::from_str(&std::fs::read_to_string(&a[3])?)?;
    if wanted.is_empty()||wanted.len()>100||cursor<reader.legacy_boundary()||through<=cursor||through>reader.high_water()?||through-cursor>500_000{return Err("invalid bounded archive scan".into());}
    let start=cursor;let mut found=BTreeSet::new();let mut output=io::BufWriter::new(io::stdout().lock());
    while cursor<through{
        let rows=reader.raw_live_after(cursor)?;
        if rows.is_empty(){return Err("archive ended early".into());}
        for rec in rows.into_iter().take_while(|r|r.id<=through){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}cursor=rec.id;
            if !matches!(rec.kind.as_str(),"transaction_detail"|"wallet_reconciliation_transaction"|"native_full_transaction"){continue;}
            let Some(sig)=rec.signature.as_ref().filter(|s|wanted.contains(*s))else{continue;};
            let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("missing raw")?)?;
            let tx=&raw["rawTransaction"];
            if tx["transaction"]["signatures"][0].as_str()!=Some(sig.as_str())||!tx["meta"].get("err").is_some_and(Value::is_null){continue;}
            if found.insert(sig.clone()){
                writeln!(output,"{}",json!({"type":"TRANSACTION","signature":sig,"receiptId":rec.id,"receiptHash":rec.hash,"slot":rec.slot,"transaction":tx}))?;
            }
        }
    }
    writeln!(output,"{}",json!({"type":"SUMMARY","receiptsScanned":cursor-start,"signaturesRequested":wanted.len(),"signaturesRecovered":found.len(),"coverageComplete":false}))?;
    output.flush()?;Ok(())
}
