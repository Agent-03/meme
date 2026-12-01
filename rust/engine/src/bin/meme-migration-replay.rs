//! Bounded read-only migration source audit. No projection mutation.
use base64::{engine::general_purpose::STANDARD,Engine as _};
use meme_storage::archive::live::{Reader,EvidenceRead};
use serde_json::{json,Value};
use std::{collections::BTreeMap,io::{self,Write},path::Path};
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
fn event_name(b:&[u8])->Option<&'static str>{
    match b.get(..8)?{
        [95,114,97,156,212,46,152,8]=>Some("CompleteEvent"),
        [189,233,93,185,92,148,234,148]=>Some("CompletePumpAmmMigrationEvent"),
        [177,49,12,210,160,118,167,116]=>Some("CreatePoolEvent"),
        _=>None
    }
}
fn interesting(n:&str)->bool{matches!(n,"CompleteEvent"|"CompletePumpAmmMigrationEvent"|"CreatePoolEvent")}
fn bump(c:&mut BTreeMap<String,u64>,k:String){*c.entry(k).or_default()+=1;}
fn main()->Result<()>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=3{return Err("usage: meme-migration-replay DIRECTORY AFTER THROUGH".into());}
    let reader=Reader::open(Path::new(&a[0]))?;let after=a[1].parse::<i64>()?;let through=a[2].parse::<i64>()?;
    if after<reader.legacy_boundary()||through<=after||through>reader.high_water()?||through-after>500_000{return Err("range must be live archive, <=500k receipts".into());}
    let mut out=io::BufWriter::new(io::stdout().lock());
    let mut counts=BTreeMap::new();let mut lengths=BTreeMap::new();let mut examples=BTreeMap::<String,u64>::new();
    let mut cursor=after;
    while cursor<through{
        let rows=reader.raw_live_after(cursor)?;
        if rows.is_empty(){return Err("archive replay ended early".into());}
        for rec in rows.into_iter().take_while(|r|r.id<=through){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}
            cursor=rec.id;
            bump(&mut counts,format!("receipt:{}",rec.kind));
            let full=matches!(rec.kind.as_str(),"transaction_detail"|"wallet_reconciliation_transaction"|"native_full_transaction");
            if rec.kind!="program_log"&&!full{continue;}
            let raw=rec.raw.ok_or("missing raw receipt")?;
            let v:Value=serde_json::from_slice(&raw)?;
            let logs=if full{&v["rawTransaction"]["meta"]["logMessages"]}else{&v["logs"]};
            let mut markers=vec![];let mut payloads=vec![];
            for line in logs.as_array().into_iter().flatten().filter_map(Value::as_str){
                if let Some(name)=line.strip_prefix("Program log: Instruction: "){
                    let name_lower=name.to_ascii_lowercase();
                    if name_lower.contains("migrate")||name_lower.contains("createpool")||name_lower.contains("create_pool"){
                        bump(&mut counts,format!("instructionMarker:{name}"));markers.push(name);
                    }
                }
                if let Some(s)=line.strip_prefix("Program data: "){
                    if s.len()>22000{continue;}
                    if let Ok(bytes)=STANDARD.decode(s){
                        if let Some(name)=event_name(&bytes){
                            bump(&mut counts,format!("unscopedLogCandidate:{name}"));
                            bump(&mut lengths,format!("{name}:{}",bytes.len()));
                            payloads.push(json!({"name":name,"length":bytes.len(),"payloadHex":hex::encode(bytes)}));
                        }
                    }
                }
            }
            // Full parsed transaction CPI evidence is checked even if logs lack markers.
            if !full&&markers.is_empty()&&payloads.is_empty(){continue;}
            let report=meme_decoder::decode_receipt(&v);
            let mut categories=vec![];
            if !markers.is_empty(){categories.push("INSTRUCTION_MARKER".to_owned());}
            if !payloads.is_empty(){categories.push("UNSCOPED_PAYLOAD".to_owned());}
            let mut decoded=vec![];let mut rejected=vec![];
            if let Some(r)=&report{
                for e in &r.events{
                    if interesting(&e.name){
                        bump(&mut counts,format!("decoded:{}",e.name));
                        if !r.truncated&&!r.failed_invocation&&!r.mixed_order_unverified{bump(&mut counts,format!("projectionAdmissible:{}",e.name));}
                        categories.push(format!("DECODED:{}",e.name));decoded.push(json!(e));
                    }
                }
                for e in &r.unknown{
                    if let Ok(b)=hex::decode(&e.payload){
                        if let Some(name)=event_name(&b){
                            bump(&mut counts,format!("rejected:{name}:{}",e.reason));
                            bump(&mut lengths,format!("{name}:{}",b.len()));
                            categories.push(format!("REJECTED:{name}:{}",e.reason));rejected.push(json!(e));
                        }
                    }
                }
                if !categories.is_empty(){
                    if r.truncated{bump(&mut counts,"candidateReceiptTruncated".into());}
                    if r.failed_invocation{bump(&mut counts,"candidateReceiptFailedInvocation".into());}
                    if r.mixed_order_unverified{bump(&mut counts,"candidateReceiptMixedOrder".into());}
                }
            }else if !categories.is_empty(){bump(&mut counts,"candidateReceiptIneligible".into());}
            categories.sort();categories.dedup();
            if categories.is_empty(){continue;}
            bump(&mut counts,"candidateReceipts".into());
            let mut keep=false;
            for k in &categories{let n=examples.entry(k.clone()).or_default();if *n<8{keep=true;*n+=1;}}
            if keep{
                writeln!(out,"{}",json!({"type":"MIGRATION_SOURCE","receiptId":rec.id,"receiptHash":rec.hash,"signature":rec.signature,"slot":rec.slot,
                    "sourceKind":rec.kind,"receivedAtMs":v["at"],"markers":markers,"unscopedLogCandidates":payloads,"decoded":decoded,"rejected":rejected,
                    "categories":categories,"decoderFlags":report.as_ref().map(|r|json!({"truncated":r.truncated,"failedInvocation":r.failed_invocation,"mixedOrderUnverified":r.mixed_order_unverified}))}))?;
            }
        }
    }
    writeln!(out,"{}",json!({"type":"SUMMARY","phase":"RUST.7H-SOURCE-REPLAY","after":after,"through":through,"receiptsScanned":cursor-after,
        "counts":counts,"payloadLengths":lengths,"examplesByCategory":examples,"coverageComplete":false,
        "limitations":["Instruction markers and unscoped payload discriminators are candidate evidence, not proof of successful migration.",
          "Reuses current decoder for comparison; full transaction details only when previously retained. Rejected payload list is decoder bounded. No RPC or writes."]}))?;
    out.flush()?;Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn migration_discriminators(){
        assert_eq!(event_name(&[189,233,93,185,92,148,234,148]),Some("CompletePumpAmmMigrationEvent"));
        assert_eq!(event_name(&[177,49,12,210,160,118,167,116]),Some("CreatePoolEvent"));
        assert_eq!(event_name(&[95,114,97,156,212,46,152,8]),Some("CompleteEvent"));
        assert_eq!(event_name(&[0;8]),None);assert_eq!(event_name(&[1;7]),None);
    }
}
