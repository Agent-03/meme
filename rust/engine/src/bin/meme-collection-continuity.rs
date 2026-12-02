//! Bounded collection continuity audit; never asserts complete chain coverage.
use meme_storage::archive::live::{Reader,EvidenceRead};
use serde_json::{json,Value};
use std::{collections::BTreeMap,path::Path};
const AFTER:i64=11264769;
const THROUGH:i64=11764769;
const HASH:&str="9be76a5272cf26a91c7a3b7d1f2be062fbd4df724079d0cda8c3bd591c406833";
const SILENCE_MS:u64=5000;
fn marker_kind(kind:&str)->bool{
    matches!(kind,"rust_collection_started"|"rust_collection_stopped"|"rust_subscription_active"|"rust_coverage_gap")
}
fn intersects(a:u64,b:u64,c:u64,d:u64)->bool{a<d&&c<b}
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    if args.len()!=2{return Err("usage: meme-collection-continuity DIRECTORY ALIGNMENT_JSON".into());}
    let input=std::fs::read(&args[1])?;
    if input.len()>64*1024*1024{return Err("alignment input size limit".into());}
    let a:Value=serde_json::from_slice(&input)?;
    if a["phase"]!="RUST.7I.1C.3T"||a["checkpointHash"]!=HASH||
        a["replaySha256"]!="4a38071b92e4a5abc5b6c411c05222d759a614aa97ac897eca0064e64e8415eb"||
        a["gapAuditSha256"]!="710455cbe360e7ed6dec506bf85af514e3d9d11bcb35105c74f9457bdaf66594"{
        return Err("wrong alignment input".into());
    }
    let accounts=a["accountWitnesses"].as_array().ok_or("account witnesses missing")?;
    let pairs=a["replayPairs"].as_array().ok_or("replay pairs missing")?;
    if accounts.len()!=1900||pairs.len()!=289{return Err("wrong alignment population".into());}
    let mut anchor=BTreeMap::new();
    for w in accounts{
        let rid=w["receipt"].as_i64().ok_or("receipt missing")?;
        let at=w["receivedAtMs"].as_u64().ok_or("receive time missing")?;
        let slot=w["slot"].as_u64().ok_or("slot missing")?;
        let pool=w["pool"].as_str().ok_or("pool missing")?;
        if rid<=AFTER||rid>THROUGH||anchor.insert(rid,(at,slot,pool)).is_some(){return Err("invalid account anchor".into());}
    }
    let reader=Reader::open(Path::new(&args[0]))?;
    if AFTER<reader.legacy_boundary()||reader.high_water()?<THROUGH||reader.hash_at(THROUGH)?.as_deref()!=Some(HASH){return Err("checkpoint mismatch".into());}
    let mut cursor=AFTER;let mut markers=Vec::new();let mut times=Vec::<u64>::new();
    let mut kinds=BTreeMap::<String,u64>::new();let mut feed_quality=BTreeMap::<String,u64>::new();
    while cursor<THROUGH{
        let rows=reader.raw_live_after(cursor)?;
        if rows.is_empty(){return Err("archive ended early".into());}
        for rec in rows.into_iter().take_while(|r|r.id<=THROUGH){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}
            cursor=rec.id;
            *kinds.entry(rec.kind.clone()).or_default()+=1;
            if !marker_kind(&rec.kind)&&!matches!(rec.kind.as_str(),"program_log"|"native_full_transaction"){continue;}
            let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("raw unavailable")?)?;
            if raw["type"].as_str()!=Some(rec.kind.as_str()){return Err("raw type mismatch".into());}
            let at=raw["at"].as_u64().filter(|n|*n>0).ok_or("receipt time missing")?;
            if marker_kind(&rec.kind){
                if raw["source"]!="RUST_COLLECTOR"{return Err("unexpected marker source".into());}
                markers.push(json!({"receipt":rec.id,"receiptHash":rec.hash,"kind":rec.kind,"at":at,"reason":raw["reason"]}));
                continue;
            }
            // All retained WSS transaction notifications, including compact mentions and failures.
            // Excludes sampled RPC transaction recovery. Silence is evidence of no retained receipt, not proof of network outage.
            times.push(at);
            let quality=if rec.kind=="program_log"{raw["logRetention"].as_str().unwrap_or("UNKNOWN")}else{"FULL_TRANSACTION"};
            *feed_quality.entry(quality.to_owned()).or_default()+=1;
        }
    }
    times.sort_unstable();times.dedup();
    if times.is_empty(){return Err("no retained WSS timing reference".into());}
    let silence:Vec<_>=times.windows(2).filter(|w|w[1]-w[0]>SILENCE_MS).map(|w|(w[0],w[1])).collect();
    let mut counts=BTreeMap::<String,u64>::new();let mut details=Vec::new();
    let mut seen=std::collections::BTreeSet::new();
    for p in pairs{
        let left=p["previousReceipt"].as_i64().ok_or("previous receipt missing")?;
        let right=p["currentReceipt"].as_i64().ok_or("current receipt missing")?;
        let (t0,s0,pool0)=*anchor.get(&left).ok_or("previous anchor unavailable")?;
        let (t1,s1,pool1)=*anchor.get(&right).ok_or("current anchor unavailable")?;
        if left>=right||t0>t1||s0>=s1||pool0!=pool1||p["pool"].as_str()!=Some(pool0)||
            p["slotSpan"].as_u64()!=Some(s1-s0)||p["receiveSpanMs"].as_u64()!=Some(t1-t0)||!seen.insert((left,right)){
            return Err("pair identity or order mismatch".into());
        }
        let label=p["classification"].as_str().filter(|s|matches!(*s,"EXACT"|"FAILED")).ok_or("invalid classification")?;
        let crossed:Vec<_>=markers.iter().filter(|v|{
            let id=v["receipt"].as_i64().expect("validated marker receipt");
            let at=v["at"].as_u64().expect("validated marker time");
            (left<=id&&id<=right)||(t0<=at&&at<=t1)
        }).collect();
        let quiet:Vec<_>=silence.iter().filter(|(l,h)|intersects(t0,t1,*l,*h)).map(|(l,h)|json!({"fromMs":l,"toMs":h,"durationMs":h-l,"overlapMs":t1.min(*h)-t0.max(*l)})).collect();
        let category=if !crossed.is_empty(){"MARKER_BOUNDARY"}else if !quiet.is_empty(){"RETAINED_FEED_SILENCE"}else if t0<times[0]||t1>*times.last().unwrap(){"TIMING_REFERENCE_EDGE"}else{"NO_OBSERVED_BOUNDARY"};
        *counts.entry(format!("{label}:{category}")).or_default()+=1;
        details.push(json!({"pool":pool0,"previousReceipt":left,"currentReceipt":right,"classification":label,
            "continuityDiagnostic":category,"slotSpan":s1-s0,"receiveSpanMs":t1-t0,
            "markers":crossed,"silenceOverlaps":quiet,"continuousExecutionVerified":false}));
    }
    let total_for=|prefix:&str|counts.iter().filter(|(k,_)|k.starts_with(prefix)).map(|(_,v)|*v).sum::<u64>();
    if total_for("EXACT:")!=224||total_for("FAILED:")!=65{return Err("replay outcome population changed".into());}
    println!("{}",serde_json::to_string_pretty(&json!({
        "phase":"RUST.7I.1C.3C","afterExclusive":AFTER,"throughInclusive":THROUGH,"checkpointHash":HASH,
        "receiptsScanned":cursor-AFTER,"receiptKinds":kinds,"markerTimeline":markers,
        "wssReceiptQuality":feed_quality,"distinctWssReceiveTimes":times.len(),
        "firstWssReceiveMs":times[0],"lastWssReceiveMs":times.last(),
        "silenceThresholdMs":SILENCE_MS,"retainedFeedSilenceIntervals":silence.iter().map(|(l,h)|json!({"fromMs":l,"toMs":h,"durationMs":h-l})).collect::<Vec<_>>(),
        "replayContinuityCounts":counts,"pairs":details,"diagnosticCompleted":true,
        "coverageComplete":false,"feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"executionReady":false,"rpcRequests":0,
        "limitations":["Marker crossing identifies a collection boundary, not its complete slot-level coverage.",
            "Receipt-time gaps in retained WSS notifications are diagnostic, not proof of a network outage.",
            "No observed boundary does not establish complete event history or bank-state continuity.",
            "All original replay outcomes are preserved; no model acceptance or repair."]
    }))?);
    Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn overlap_not_touching(){
        assert!(intersects(10,20,15,25));
        assert!(intersects(10,20,11,19));
        assert!(!intersects(10,20,20,30));
        assert!(!intersects(10,20,1,10));
    }
    #[test]fn only_collection_markers(){
        assert!(marker_kind("rust_collection_started"));
        assert!(marker_kind("rust_collection_stopped"));
        assert!(marker_kind("rust_subscription_active"));
        assert!(marker_kind("rust_coverage_gap"));
        assert!(!marker_kind("rust_token_account_recovery"));
    }
}
