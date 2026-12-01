//! Separate research projection of pinned PumpSwap Deposit/Withdraw events.
//! Does not alter archive decoding or event counts. Program-log receipts only.
use base64::{engine::general_purpose::STANDARD,Engine as _};
use meme_storage::archive::live::{Reader,EvidenceRead};
use serde_json::{json,Value};
use std::{collections::BTreeMap,io::{self,Write},path::Path};
const PROGRAM:&str="pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const BLOB:&str="d907b16a91f035aeb3c3182bfa0972a91bf23a86";
const WITHDRAW:[u8;8]=[22,9,133,26,160,44,71,192];
const DEPOSIT:[u8;8]=[120,248,61,83,31,142,107,144];
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
fn event(bytes:&[u8])->Option<Value>{
    if ![256,264].contains(&bytes.len()){return None;}
    // Observed 264-byte layout: interpret only the pinned 256-byte prefix.
    // The additional eight bytes have no established semantics.
    let withdraw=bytes.starts_with(&WITHDRAW);
    if !withdraw&&!bytes.starts_with(&DEPOSIT){return None;}
    let n=|i:usize|u64::from_le_bytes(bytes[8+i*8..16+i*8].try_into().expect("fixed layout"));
    let key=|i:usize|bs58::encode(&bytes[96+i*32..128+i*32]).into_string();
    let timestamp=i64::from_le_bytes(bytes[8..16].try_into().ok()?);
    Some(json!({"kind":if withdraw{"WITHDRAW"}else{"DEPOSIT"},"timestamp":timestamp,"lpRaw":n(1).to_string(),
        "poolBaseRaw":n(6).to_string(),"poolQuoteRaw":n(7).to_string(),"baseRaw":n(8).to_string(),"quoteRaw":n(9).to_string(),
        "lpSupplyRaw":n(10).to_string(),"pool":key(0),"user":key(1),"userBaseAccount":key(2),"userQuoteAccount":key(3),
        "userLpAccount":key(4),"payloadHex":hex::encode(bytes),"schemaBlob":BLOB,
        "layout":if bytes.len()==264{"OBSERVED_OPAQUE_TAIL_8"}else{"PINNED_EXACT"},
        "opaqueTailHex":if bytes.len()==264{Some(hex::encode(&bytes[256..]))}else{None},
        "extendedLayoutVerified":false}))
}
fn valid_id(s:&str)->bool{!s.is_empty()&&s.len()<=44&&s.bytes().all(|b|b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".contains(&b))}
#[derive(Default)]
struct Diagnostics{
    exclusion_reasons:BTreeMap<&'static str,u64>,
    subscription_counts:BTreeMap<String,u64>,
    candidate_lengths:BTreeMap<usize,u64>,
    successful_swap_invocation_receipts:u64,
    scoped_swap_data_records:u64,
    deposit_candidates:u64,
    withdrawal_candidates:u64,
}
fn scoped(record:&Value,d:&mut Diagnostics)->std::result::Result<Vec<Value>,&'static str>{
    if record["type"]!="program_log"{return Err("NOT_PROGRAM_LOG");}
    if record["observedSuccess"].as_bool()!=Some(true)||!record.get("err").is_some_and(Value::is_null){return Err("FAILED_OR_UNVERIFIED_TRANSACTION");}
    if record["logRetention"]!="FULL"{return Err("NON_FULL_RETENTION");}
    let mut stack:Vec<&str>=Vec::new();let mut events=Vec::new();let mut swap_invoked=false;
    for line in record["logs"].as_array().ok_or("MISSING_LOGS")?{
        let l=line.as_str().ok_or("INVALID_LOG_LINE")?;
        if l.to_ascii_lowercase().contains("log truncated"){return Err("TRUNCATED_LOGS");}
        if let Some(rest)=l.strip_prefix("Program "){
            if let Some((id,depth))=rest.split_once(" invoke ["){
                if !valid_id(id)||depth.strip_suffix(']').and_then(|v|v.parse::<usize>().ok())!=Some(stack.len()+1)||stack.len()>=64{return Err("INVALID_INVOCATION_STACK");}
                swap_invoked|=id==PROGRAM;stack.push(id);continue;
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
            if let Some(data)=l.strip_prefix("Program data: "){
                d.scoped_swap_data_records+=1;
                if data.len()>22000{return Err("OVERSIZED_PROGRAM_DATA");}
                let bytes=STANDARD.decode(data).map_err(|_|"INVALID_BASE64")?;
                if bytes.starts_with(&WITHDRAW)||bytes.starts_with(&DEPOSIT){
                    if bytes.starts_with(&WITHDRAW){d.withdrawal_candidates+=1;}else{d.deposit_candidates+=1;}
                    *d.candidate_lengths.entry(bytes.len()).or_default()+=1;
                    events.push(event(&bytes).ok_or("UNSUPPORTED_LIQUIDITY_LAYOUT")?);
                }
            }
        }
    }
    if !stack.is_empty(){return Err("UNCLOSED_INVOCATION_STACK");}
    if swap_invoked{d.successful_swap_invocation_receipts+=1;}
    Ok(events)
}
fn main()->Result<()>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=3{return Err("usage: meme-risk-replay DIRECTORY AFTER_ID THROUGH_ID".into());}
    let r=Reader::open(Path::new(&a[0]))?;let after=a[1].parse::<i64>()?;let through=a[2].parse::<i64>()?;
    if after<r.legacy_boundary()||through<=after||through>r.high_water()?||through-after>1_000_000{return Err("range must be within live archive and <=1M receipts".into());}
    let mut out=io::BufWriter::new(io::stdout().lock());
    let mut diagnostics=Diagnostics::default();
    let mut cursor=after;let(mut observed,mut rejected,mut other,mut count)=(0_u64,0_u64,0_u64,0_u64);
    while cursor<through{
        let rows=r.raw_live_after(cursor)?;
        if rows.is_empty(){return Err("archive replay ended early".into());}
        for rec in rows.into_iter().take_while(|v|v.id<=through){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}
            cursor=rec.id;
            if rec.kind!="program_log"{other+=1;continue;}
            let raw=rec.raw.ok_or("raw receipt missing")?;
            let value:Value=serde_json::from_slice(&raw)?;
            let subscription=match value["program"].as_str(){Some("pumpfun")=>"pumpfun",Some("pumpswap")=>"pumpswap",_=>"other"};
            *diagnostics.subscription_counts.entry(subscription.to_owned()).or_default()+=1;
            let events=match scoped(&value,&mut diagnostics){
                Ok(events)=>events,
                Err(reason)=>{rejected+=1;*diagnostics.exclusion_reasons.entry(reason).or_default()+=1;continue;}
            };
            observed+=1;
            if events.is_empty(){continue;}
            let sig=rec.signature.ok_or("signature missing")?;
            let slot=rec.slot.ok_or("slot missing")?.parse::<i64>()?;
            let received=value["at"].as_i64().filter(|n|*n>0).ok_or("receive time missing")?;
            for (ordinal,e) in events.into_iter().enumerate(){
                writeln!(out,"{}",json!({"type":"LIQUIDITY_EVENT","receiptId":cursor,"receiptHash":rec.hash,"signature":sig,"slot":slot,"receivedAtMs":received,"ordinal":ordinal,"event":e}))?;
                count+=1;
            }
        }
    }
    writeln!(out,"{}",json!({"type":"SUMMARY","phase":"RUST.6R.4","after":after,"through":through,"fullSuccessfulLogReceipts":observed,"excludedLogReceipts":rejected,"otherReceiptKinds":other,"liquidityEvents":count,"coverageComplete":false,"scope":"PINNED_PROGRAM_LOGS_ONLY","diagnostics":{"exclusionReasons":diagnostics.exclusion_reasons,
        "subscriptionCounts":diagnostics.subscription_counts,"successfulSwapInvocationReceipts":diagnostics.successful_swap_invocation_receipts,
        "scopedSwapDataRecords":diagnostics.scoped_swap_data_records,"withdrawalDiscriminatorCandidates":diagnostics.withdrawal_candidates,
        "depositDiscriminatorCandidates":diagnostics.deposit_candidates,"candidatePayloadLengths":diagnostics.candidate_lengths}}))?;
    out.flush()?;Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn observed_tail_preserves_prefix_for_both_discriminators(){
        for disc in [WITHDRAW,DEPOSIT]{
            let mut bytes=disc.to_vec();bytes.extend([0;248]);
            bytes[80..88].copy_from_slice(&42_u64.to_le_bytes());
            bytes[96..128].fill(7);bytes[128..160].fill(9);
            let old=event(&bytes).unwrap();
            bytes.extend([1,2,3,4,5,6,7,8]);
            let extended=event(&bytes).unwrap();
            for field in ["kind","timestamp","quoteRaw","pool","user","lpRaw","baseRaw"]{
                assert_eq!(extended[field],old[field]);
            }
            assert_eq!(extended["layout"],"OBSERVED_OPAQUE_TAIL_8");
            assert_eq!(extended["opaqueTailHex"],"0102030405060708");
            assert_eq!(extended["extendedLayoutVerified"],false);
            let raw=json!({"type":"program_log","observedSuccess":true,"err":null,"logRetention":"FULL",
                "logs":[format!("Program {PROGRAM} invoke [1]"),format!("Program data: {}",STANDARD.encode(&bytes)),format!("Program {PROGRAM} success")]});
            assert_eq!(scoped(&raw,&mut Diagnostics::default()).unwrap().len(),1);
            bytes.push(0);assert!(event(&bytes).is_none());
        }
    }
    #[test]fn exact_layout_and_scoping(){
        let mut bytes=WITHDRAW.to_vec();bytes.extend([0;248]);
        bytes[80..88].copy_from_slice(&42_u64.to_le_bytes());
        let e=event(&bytes).unwrap();assert_eq!(e["quoteRaw"],"42");
        let data=format!("Program data: {}",STANDARD.encode(&bytes));
        let invoke=format!("Program {PROGRAM} invoke [1]");let success=format!("Program {PROGRAM} success");
        let mut raw=json!({"type":"program_log","observedSuccess":true,"err":null,"logRetention":"FULL","logs":[invoke,data,success]});
        let mut d=Diagnostics::default();
        assert_eq!(scoped(&raw,&mut d).unwrap().len(),1);assert_eq!(d.withdrawal_candidates,1);assert_eq!(d.successful_swap_invocation_receipts,1);
        raw["logs"][2]=json!(format!("Program {PROGRAM} failed: error"));assert_eq!(scoped(&raw,&mut d).unwrap_err(),"FAILED_INVOCATION");
        bytes.push(0);assert!(event(&bytes).is_none());
        raw["logs"][2]=json!(format!("Program {PROGRAM} success"));
        raw["logs"][1]=json!(format!("Program data: {}",STANDARD.encode(&bytes)));
        assert_eq!(scoped(&raw,&mut d).unwrap_err(),"UNSUPPORTED_LIQUIDITY_LAYOUT");
        assert_eq!(d.candidate_lengths.get(&257),Some(&1));
    }
}
