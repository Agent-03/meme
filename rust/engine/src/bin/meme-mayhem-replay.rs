//! Read-only native Mayhem adjustment replay. Original archive/decoder unchanged.
use base64::{engine::general_purpose::STANDARD,Engine as _};
use meme_storage::archive::live::{Reader,EvidenceRead};
use serde_json::{json,Value};
use std::{collections::BTreeMap,io::{self,Write},path::Path};
const PROGRAM:&str="6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const BLOB:&str="62c20458667fe0f1e86bebb683ecb39984dd60b0";
const ADJUST:[u8;8]=[117,123,228,182,161,168,220,214];
const CPI:[u8;8]=[0xe4,0x45,0xa5,0x2e,0x51,0xcb,0x9a,0x1d];
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
fn event(bytes:&[u8])->Option<Value>{
    if bytes.len()!=96||!bytes.starts_with(&ADJUST){return None;}
    let n=|i:usize|u64::from_le_bytes(bytes[48+i*8..56+i*8].try_into().expect("fixed layout")).to_string();
    Some(json!({"timestamp":i64::from_le_bytes(bytes[8..16].try_into().ok()?),
        "mint":bs58::encode(&bytes[16..48]).into_string(),
        "oldVirtualBaseRaw":n(0),"oldVirtualQuoteRaw":n(1),"newVirtualBaseRaw":n(2),"newVirtualQuoteRaw":n(3),
        "realBaseRaw":n(4),"realQuoteRaw":n(5),"payloadHex":hex::encode(bytes),"schemaBlob":BLOB}))
}
fn valid_id(s:&str)->bool{!s.is_empty()&&s.len()<=44&&s.bytes().all(|b|b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".contains(&b))}
#[derive(Default)]
struct Diagnostics{
    exclusion_reasons:BTreeMap<&'static str,u64>,
    subscription_counts:BTreeMap<String,u64>,
    candidate_lengths:BTreeMap<usize,u64>,
    successful_invocation_receipts:u64,
    scoped_data_records:u64,
    adjustment_candidates:u64,
    inner_adjustment_candidates:u64,
    full_transaction_receipts:u64,
    full_transaction_with_inner:u64,
    adjustment_instruction_logs:u64,
}
fn scoped(record:&Value,d:&mut Diagnostics)->std::result::Result<Vec<Value>,&'static str>{
    if record["type"]!="program_log"{return Err("NOT_PROGRAM_LOG");}
    if record["observedSuccess"].as_bool()!=Some(true)||!record.get("err").is_some_and(Value::is_null){return Err("FAILED_OR_UNVERIFIED_TRANSACTION");}
    if record["logRetention"]!="FULL"{return Err("NON_FULL_RETENTION");}
    let mut stack:Vec<&str>=Vec::new();let mut events=Vec::new();let mut pump_invoked=false;
    for line in record["logs"].as_array().ok_or("MISSING_LOGS")?{
        let l=line.as_str().ok_or("INVALID_LOG_LINE")?;
        if l.to_ascii_lowercase().contains("log truncated"){return Err("TRUNCATED_LOGS");}
        if let Some(rest)=l.strip_prefix("Program "){
            if let Some((id,depth))=rest.split_once(" invoke ["){
                if !valid_id(id)||depth.strip_suffix(']').and_then(|v|v.parse::<usize>().ok())!=Some(stack.len()+1)||stack.len()>=64{return Err("INVALID_INVOCATION_STACK");}
                pump_invoked|=id==PROGRAM;stack.push(id);continue;
            }
            if let Some((id,res))=rest.split_once(' '){
                if valid_id(id)&&(res=="success"||res=="failed"||res.starts_with("failed:")){
                    if stack.pop()!=Some(id){return Err("INVALID_INVOCATION_STACK");}
                    if res!="success"{return Err("FAILED_INVOCATION");}
                    continue;
                }
            }
        }
        if stack.last()==Some(&PROGRAM){
            if l=="Program log: Instruction: SetMayhemVirtualParams"{d.adjustment_instruction_logs+=1;}
            if let Some(data)=l.strip_prefix("Program data: "){
                d.scoped_data_records+=1;
                if data.len()>22000{return Err("OVERSIZED_PROGRAM_DATA");}
                let bytes=STANDARD.decode(data).map_err(|_|"INVALID_BASE64")?;
                if bytes.starts_with(&ADJUST){
                    d.adjustment_candidates+=1;
                    *d.candidate_lengths.entry(bytes.len()).or_default()+=1;
                    events.push(event(&bytes).ok_or("UNSUPPORTED_ADJUSTMENT_LAYOUT")?);
                }
            }
        }
    }
    if !stack.is_empty(){return Err("UNCLOSED_INVOCATION_STACK");}
    if pump_invoked{d.successful_invocation_receipts+=1;}
    Ok(events)
}

// Inspect parsed native transaction evidence as well as WebSocket logs.
// Preserve exact event layout and receipt provenance. Do not infer state
// from unknown instructions or silently treat missing inner arrays as empty coverage.
fn inner_events(record:&Value,d:&mut Diagnostics)->std::result::Result<Vec<Value>,&'static str>{
    let tx=record.get("rawTransaction").ok_or("MISSING_RAW_TRANSACTION")?;
    let meta=tx.get("meta").filter(|m|m.get("err").is_some_and(Value::is_null)).ok_or("FAILED_OR_UNVERIFIED_TRANSACTION")?;
    d.full_transaction_receipts+=1;
    if meta["logMessages"].as_array().into_iter().flatten().filter_map(Value::as_str).any(|l|l.starts_with("Program ")&&l.contains(" failed:")){
        return Err("FAILED_INVOCATION");
    }
    let mut events=Vec::new();
    if let Some(groups)=meta["innerInstructions"].as_array(){
        d.full_transaction_with_inner+=1;
        for group in groups{
            for ix in group["instructions"].as_array().into_iter().flatten(){
                if ix["programId"]!=PROGRAM{continue;}
                let Some(data)=ix["data"].as_str().filter(|v|!v.is_empty()&&v.len()<=20000)else{continue;};
                let Ok(bytes)=bs58::decode(data).into_vec()else{continue;};
                let Some(p)=bytes.strip_prefix(&CPI)else{continue;};
                if !p.starts_with(&ADJUST){continue;}
                d.inner_adjustment_candidates+=1;
                *d.candidate_lengths.entry(p.len()).or_default()+=1;
                events.push(event(p).ok_or("UNSUPPORTED_ADJUSTMENT_LAYOUT")?);
            }
        }
    }
    // Full transaction logs can also contain the same event. Merge by
    // payload multiplicity as in the native decoder; retain excess logs.
    let log_record=json!({"type":"program_log","observedSuccess":true,"err":null,"logRetention":"FULL","logs":meta["logMessages"]});
    if let Ok(log_events)=scoped(&log_record,d){
        let mut remaining=BTreeMap::<String,usize>::new();
        for e in &events{*remaining.entry(e["payloadHex"].as_str().unwrap_or_default().to_owned()).or_default()+=1;}
        for e in log_events{
            let count=remaining.entry(e["payloadHex"].as_str().unwrap_or_default().to_owned()).or_default();
            if *count>0{*count-=1;}else{events.push(e);}
        }
    }
    Ok(events)
}
fn main()->Result<()>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=3{return Err("usage: meme-mayhem-replay DIRECTORY AFTER THROUGH".into());}
    let r=Reader::open(Path::new(&a[0]))?;let after=a[1].parse::<i64>()?;let through=a[2].parse::<i64>()?;
    if after<r.legacy_boundary()||through<=after||through>r.high_water()?||through-after>1_000_000{return Err("range must be live archive, <=1M receipts".into());}
    let mut out=io::BufWriter::new(io::stdout().lock());
    let mut d=Diagnostics::default();
    let mut cursor=after;let(mut observed,mut rejected,mut other,mut count)=(0_u64,0_u64,0_u64,0_u64);
    while cursor<through{
        let rows=r.raw_live_after(cursor)?;
        if rows.is_empty(){return Err("archive replay ended early".into());}
        for rec in rows.into_iter().take_while(|v|v.id<=through){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}
            cursor=rec.id;
            let full=matches!(rec.kind.as_str(),"transaction_detail"|"wallet_reconciliation_transaction"|"native_full_transaction");
            if rec.kind!="program_log"&&!full{other+=1;continue;}
            let raw=rec.raw.ok_or("raw receipt missing")?;
            let value:Value=serde_json::from_slice(&raw)?;
            let subscription=match value["program"].as_str(){Some("pumpfun")=>"pumpfun",Some("pumpswap")=>"pumpswap",_=>"other"};
            *d.subscription_counts.entry(subscription.to_owned()).or_default()+=1;
            let markers_before=d.adjustment_instruction_logs;
            let events=match if full{inner_events(&value,&mut d)}else{scoped(&value,&mut d)}{
                Ok(events)=>events,
                Err(reason)=>{rejected+=1;*d.exclusion_reasons.entry(reason).or_default()+=1;continue;}
            };
            observed+=1;
            if events.is_empty()&&!full&&markers_before==d.adjustment_instruction_logs{continue;}
            let sig=rec.signature.ok_or("signature missing")?;
            let slot=rec.slot.ok_or("slot missing")?.parse::<i64>()?;
            let received=value["at"].as_i64().filter(|n|*n>0).ok_or("receive time missing")?;
            if full||d.adjustment_instruction_logs>markers_before{
                writeln!(out,"{}",json!({"type":"MAYHEM_SOURCE","receiptId":cursor,"receiptHash":rec.hash,"signature":sig,"slot":slot,
                    "receivedAtMs":received,"sourceKind":rec.kind,"innerInstructionArray":full&&value["rawTransaction"]["meta"]["innerInstructions"].is_array(),
                    "adjustmentInstructionMarker":d.adjustment_instruction_logs>markers_before}))?;
            }
            for (ordinal,e) in events.into_iter().enumerate(){
                writeln!(out,"{}",json!({"type":"MAYHEM_ADJUSTMENT","receiptId":cursor,"receiptHash":rec.hash,"signature":sig,"slot":slot,"receivedAtMs":received,"ordinal":ordinal,"event":e}))?;
                count+=1;
            }
        }
    }
    writeln!(out,"{}",json!({"type":"SUMMARY","phase":"RUST.7M.3-4","after":after,"through":through,"fullSuccessfulLogReceipts":observed,"excludedLogReceipts":rejected,"otherReceiptKinds":other,"adjustmentEvents":count,"coverageComplete":false,"scope":"PINNED_LOGS_AND_PARSED_TRANSACTION_CPI",
        "diagnostics":{"exclusionReasons":d.exclusion_reasons,"subscriptionCounts":d.subscription_counts,
        "successfulInvocationReceipts":d.successful_invocation_receipts,"scopedDataRecords":d.scoped_data_records,
        "adjustmentCandidates":d.adjustment_candidates,"innerAdjustmentCandidates":d.inner_adjustment_candidates,"fullTransactionReceipts":d.full_transaction_receipts,"fullTransactionWithInner":d.full_transaction_with_inner,"adjustmentInstructionLogs":d.adjustment_instruction_logs,"candidatePayloadLengths":d.candidate_lengths}}))?;
    out.flush()?;Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn pinned_event_layout(){
        let mut b=ADJUST.to_vec();b.extend([0;88]);
        b[48..56].copy_from_slice(&123_u64.to_le_bytes());
        b[72..80].copy_from_slice(&456_u64.to_le_bytes());
        let e=event(&b).unwrap();assert_eq!(e["oldVirtualBaseRaw"],"123");assert_eq!(e["newVirtualQuoteRaw"],"456");
        let raw=json!({"type":"program_log","observedSuccess":true,"err":null,"logRetention":"FULL",
            "logs":[format!("Program {PROGRAM} invoke [1]"),format!("Program data: {}",STANDARD.encode(&b)),format!("Program {PROGRAM} success")]});
        assert_eq!(scoped(&raw,&mut Diagnostics::default()).unwrap().len(),1);
        b.push(0);assert!(event(&b).is_none());
    }
    #[test]fn parsed_cpi_event(){
        let mut b=CPI.to_vec();b.extend(ADJUST);b.extend([0;88]);
        let ix=json!({"programId":PROGRAM,"data":bs58::encode(&b).into_string()});
        let record=json!({"rawTransaction":{"meta":{"err":null,"logMessages":[],"innerInstructions":[{"instructions":[ix]}]}}});
        let mut d=Diagnostics::default();
        assert_eq!(inner_events(&record,&mut d).unwrap().len(),1);
        assert_eq!(d.inner_adjustment_candidates,1);
        assert_eq!(d.full_transaction_with_inner,1);
        let mut failed=record;
        failed["rawTransaction"]["meta"]["err"]=json!({"InstructionError":[0,"Custom"]});
        assert!(inner_events(&failed,&mut d).is_err());
    }
    #[test]fn vault_authority_pda(){
        use sha2::{Digest,Sha256};
        use curve25519_dalek::edwards::CompressedEdwardsY;
        let program=[5,42,229,215,167,218,167,36,166,234,176,167,41,84,145,133,90,212,160,103,22,96,103,76,78,3,69,89,128,61,101,163];
        for bump in (0_u8..=255).rev(){
            let mut h=Sha256::new();h.update(b"sol-vault");h.update([bump]);h.update(program);h.update(b"ProgramDerivedAddress");
            let key:[u8;32]=h.finalize().into();
            if CompressedEdwardsY(key).decompress().is_none(){
                assert_eq!(bump,253);assert_eq!(bs58::encode(key).into_string(),"BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s");return;
            }
        }
        panic!("no PDA");
    }
}
