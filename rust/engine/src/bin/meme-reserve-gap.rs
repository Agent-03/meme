//! Bounded retained archive research for frozen reserve discontinuities.
use meme_storage::archive::live::{Reader,EvidenceRead};
use meme_decoder::{Program,DecodeReport};
use serde_json::{json,Value};
use std::{collections::{BTreeMap,BTreeSet},io::{self,Write},path::Path};
const AFTER:i64=11264769;
const THROUGH:i64=11764769;
const HASH:&str="9be76a5272cf26a91c7a3b7d1f2be062fbd4df724079d0cda8c3bd591c406833";
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=2{return Err("usage: meme-reserve-gap DIRECTORY DIAGNOSTICS_JSON".into());}
    let diag:Value=serde_json::from_reader(std::fs::File::open(&a[1])?)?;
    if diag["phase"]!="RUST.7I.1C.3D"||diag["replaySha256"]!="4a38071b92e4a5abc5b6c411c05222d759a614aa97ac897eca0064e64e8415eb"{return Err("wrong diagnostic source".into());}
    let failed=diag["failures"].as_array().ok_or("missing failures")?;
    if failed.len()!=65{return Err("wrong failure count".into());}
    let mut targets:BTreeMap<u64,BTreeSet<String>>=BTreeMap::new();let mut gap_count=0;
    for f in failed{
        let pool=f["pool"].as_str().ok_or("pool missing")?;
        for g in f["localGaps"].as_array().ok_or("gaps missing")?{
            if g["rawReservesExact"]==true{continue;}
            let lo=g["fromSlot"].as_u64().ok_or("from slot missing")?;
            let hi=g["toSlot"].as_u64().ok_or("to slot missing")?;
            if hi<=lo||hi-lo>5000{return Err("invalid gap span".into());}
            gap_count+=1;
            for slot in lo..=hi{targets.entry(slot).or_default().insert(pool.to_owned());}
        }
    }
    if gap_count!=66||targets.len()>10000{return Err("wrong gap population".into());}
    let reader=Reader::open(Path::new(&a[0]))?;
    if AFTER<reader.legacy_boundary()||reader.high_water()?<THROUGH||reader.hash_at(THROUGH)?.as_deref()!=Some(HASH){return Err("checkpoint mismatch".into());}
    let mut cursor=AFTER;let mut slot_receipts=0u64;let mut matches=0u64;let mut quality=BTreeMap::<String,u64>::new();
    let mut counts=BTreeMap::<String,u64>::new();let mut slot_quality=BTreeMap::<u64,BTreeMap<String,u64>>::new();
    let mut out=io::BufWriter::new(io::stdout().lock());
    while cursor<THROUGH{
        let rows=reader.raw_live_after(cursor)?;
        if rows.is_empty(){return Err("archive ended early".into());}
        for rec in rows.into_iter().take_while(|r|r.id<=THROUGH){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}cursor=rec.id;
            let Some(slot)=rec.slot.as_deref().and_then(|s|s.parse::<u64>().ok())else{continue;};
            let Some(pools)=targets.get(&slot)else{continue;};
            slot_receipts+=1;
            let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("raw unavailable")?)?;
            if !matches!(rec.kind.as_str(),"program_log"|"transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction"){continue;}
            let market=meme_decoder::decode_receipt(&raw);
            let lp=meme_decoder::fee_research::decode_lp_receipt(&raw);
            let fee=meme_decoder::fee_research::decode_receipt(&raw);
            let label=if market.is_none(){"NOT_ELIGIBLE"}else if market.as_ref().is_some_and(|r|r.truncated||r.failed_invocation||r.mixed_order_unverified){"AMBIGUOUS_MARKET_REPORT"}else{"ELIGIBLE_MARKET_REPORT"};
            *quality.entry(label.into()).or_default()+=1;
            *slot_quality.entry(slot).or_default().entry(label.into()).or_default()+=1;
            for (source,report) in [("MARKET",market),("LP",lp),("FEE",fee)]{
                let Some(report)=report else{continue;};
                emit(&mut out,&rec.hash,rec.id,rec.signature.as_deref(),slot,pools,source,&report,&mut counts,&mut matches)?;
            }
        }
    }
    writeln!(out,"{}",json!({"type":"SUMMARY","phase":"RUST.7I.1C.3G","afterExclusive":AFTER,"throughInclusive":THROUGH,"checkpointHash":HASH,
        "receiptsScanned":cursor-AFTER,"gapCount":gap_count,"targetSlots":targets.len(),"receiptsInTargetSlots":slot_receipts,
        "marketReceiptQuality":quality,"slotQuality":slot_quality,"targetReportRows":matches,"eventOccurrences":counts,
        "coverageComplete":false,"executionReady":false,"rpcRequests":0}))?;
    out.flush()?;Ok(())
}
fn emit(out:&mut impl Write,hash:&str,id:i64,sig:Option<&str>,slot:u64,pools:&BTreeSet<String>,source:&str,report:&DecodeReport,
        counts:&mut BTreeMap<String,u64>,matches:&mut u64)->io::Result<()>{
    let mut occurrences=BTreeMap::<&str,u64>::new();let mut events=Vec::new();
    for e in &report.events{
        if e.program!=Program::Pumpswap{continue;}
        let ordinal=occurrences.entry(&e.payload).or_default();*ordinal+=1;
        if !e.fields.get("pool").and_then(Value::as_str).is_some_and(|p|pools.contains(p)){continue;}
        *counts.entry(e.name.clone()).or_default()+=1;
        events.push(json!({"occurrence":*ordinal,"event":e}));
    }
    if events.is_empty(){return Ok(());}
    *matches+=1;
    if *matches>100000{return Err(io::Error::other("target report limit"));}
    writeln!(out,"{}",json!({"type":"GAP_EVENTS","receiptId":id,"receiptHash":hash,"signature":sig,"slot":slot,"source":source,
        "truncated":report.truncated,"mixedOrderUnverified":report.mixed_order_unverified,"failedInvocation":report.failed_invocation,
        "rejected":report.rejected,"events":events}))
}
