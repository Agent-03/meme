//! Bounded retained archive research for frozen reserve discontinuities.
use meme_storage::archive::live::{Reader,EvidenceRead,Receipt};
use meme_decoder::{Program,DecodeReport};
use serde_json::{json,Value};
use std::{collections::{BTreeMap,BTreeSet},io::{self,Write},path::Path};
const AFTER:i64=11264769;
const THROUGH:i64=11764769;
const HASH:&str="9be76a5272cf26a91c7a3b7d1f2be062fbd4df724079d0cda8c3bd591c406833";
#[derive(Debug,Clone)]
struct Gap { lo:u64, hi:u64, pool:String }
fn valid_gap(lo:u64,hi:u64,parent_lo:u64,parent_hi:u64)->bool{
    parent_lo<=lo && lo<hi && hi<=parent_hi
}
fn target_pools(gaps:&[Gap],slot:u64)->BTreeSet<String>{
    gaps.iter().filter(|g|g.lo<=slot&&slot<=g.hi).map(|g|g.pool.clone()).collect()
}
// Count the inclusive union without materializing each slot.
fn target_slot_count(gaps:&[Gap])->u128{
    let mut spans:Vec<_>=gaps.iter().map(|g|(g.lo,g.hi)).collect();
    spans.sort_unstable();
    let mut current:Option<(u64,u64)>=None;
    let mut total=0u128;
    for (lo,hi) in spans{
        match current{
            Some((a,b)) if lo<=b.saturating_add(1)=>current=Some((a,b.max(hi))),
            Some((a,b))=>{total+=u128::from(b)-u128::from(a)+1;current=Some((lo,hi));}
            None=>current=Some((lo,hi)),
        }
    }
    if let Some((a,b))=current{total+=u128::from(b)-u128::from(a)+1;}
    total
}
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=2{return Err("usage: meme-reserve-gap DIRECTORY DIAGNOSTICS_JSON".into());}
    let diag:Value=serde_json::from_reader(std::fs::File::open(&a[1])?)?;
    if diag["phase"]!="RUST.7I.1C.3D"||diag["replaySha256"]!="4a38071b92e4a5abc5b6c411c05222d759a614aa97ac897eca0064e64e8415eb"{return Err("wrong diagnostic source".into());}
    let failed=diag["failures"].as_array().ok_or("missing failures")?;
    if failed.len()!=65{return Err("wrong failure count".into());}
    let mut targets:Vec<Gap>=Vec::new();
    for f in failed{
        let pool=f["pool"].as_str().ok_or("pool missing")?;
        let parent_lo=f["previous"]["slot"].as_u64().ok_or("previous slot missing")?;
        let parent_hi=f["current"]["slot"].as_u64().ok_or("current slot missing")?;
        if f["previous"]["pool"].as_str()!=Some(pool)||f["current"]["pool"].as_str()!=Some(pool){return Err("gap pool identity mismatch".into());}
        for g in f["localGaps"].as_array().ok_or("gaps missing")?{
            if g["rawReservesExact"]==true{continue;}
            let lo=g["fromSlot"].as_u64().ok_or("from slot missing")?;
            let hi=g["toSlot"].as_u64().ok_or("to slot missing")?;
            if !valid_gap(lo,hi,parent_lo,parent_hi){
                return Err(format!("invalid gap span: pool={pool} from={lo} to={hi} parent={parent_lo}..={parent_hi}").into());
            }
            targets.push(Gap{lo,hi,pool:pool.to_owned()});
            if targets.len()>66{return Err("gap count limit".into());}
        }
    }
    let gap_count=targets.len();
    if gap_count!=66{return Err("wrong gap population".into());}
    let target_slots=target_slot_count(&targets);
    let longest_gap=targets.iter().map(|g|g.hi-g.lo).max().unwrap_or(0);
    let wide_gaps=targets.iter().filter(|g|g.hi-g.lo>5000).count();
    let target_slots=u64::try_from(target_slots).map_err(|_|"slot union overflow")?;
    eprintln!("gap ranges: {gap_count}; slot union: {target_slots}; longest span: {longest_gap}; spans over 5000: {wide_gaps}");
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
            let pools=target_pools(&targets,slot);
            if pools.is_empty(){continue;}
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
                emit(&mut out,&rec,slot,&pools,(source,&report),&mut counts,&mut matches)?;
            }
        }
    }
    writeln!(out,"{}",json!({"type":"SUMMARY","phase":"RUST.7I.1C.3G","afterExclusive":AFTER,"throughInclusive":THROUGH,"checkpointHash":HASH,
        "receiptsScanned":cursor-AFTER,"gapCount":gap_count,"targetSlots":target_slots,"longestGapSlotSpan":longest_gap,"gapsOver5000Slots":wide_gaps,
        "observedTargetSlotCount":slot_quality.len(),"receiptsInTargetSlots":slot_receipts,
        "marketReceiptQuality":quality,"slotQuality":slot_quality,"targetReportRows":matches,"eventOccurrences":counts,
        "coverageComplete":false,"executionReady":false,"rpcRequests":0}))?;
    out.flush()?;Ok(())
}
fn emit(out:&mut impl Write,receipt:&Receipt,slot:u64,pools:&BTreeSet<String>,decoded:(&str,&DecodeReport),
        counts:&mut BTreeMap<String,u64>,matches:&mut u64)->io::Result<()>{
    let (source,report)=decoded;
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
    writeln!(out,"{}",json!({"type":"GAP_EVENTS","receiptId":receipt.id,"receiptHash":receipt.hash,"signature":receipt.signature,"slot":slot,"source":source,
        "truncated":report.truncated,"mixedOrderUnverified":report.mixed_order_unverified,"failedInvocation":report.failed_invocation,
        "rejected":report.rejected,"events":events}))
}

#[cfg(test)]
mod tests{
    use super::*;
    fn gap(lo:u64,hi:u64,pool:&str)->Gap{Gap{lo,hi,pool:pool.to_owned()}}
    #[test]fn wide_spans_supported_without_expansion(){
        let gs=[gap(100,100_100,"a"),gap(90_000,110_000,"b")];
        assert!(valid_gap(100,100_100,50,110_000));
        assert_eq!(target_slot_count(&gs),109_901);
        assert_eq!(target_pools(&gs,90_000),BTreeSet::from(["a".to_owned(),"b".to_owned()]));
        assert!(target_pools(&gs,99).is_empty());
        assert_eq!(target_pools(&gs,110_000),BTreeSet::from(["b".to_owned()]));
    }
    #[test]fn invalid_and_outside_parent_rejected(){
        assert!(!valid_gap(11,10,1,20));
        assert!(!valid_gap(10,10,1,20));
        assert!(!valid_gap(0,10,1,20));
        assert!(!valid_gap(10,21,1,20));
        assert!(valid_gap(1,20,1,20));
    }
    #[test]fn union_counts_disjoint_adjacent_and_duplicate_spans(){
        let gs=[gap(1,3,"a"),gap(4,5,"b"),gap(1,3,"a"),gap(9,10,"a")];
        assert_eq!(target_slot_count(&gs),7);
        assert_eq!(target_pools(&gs,2).len(),1);
        assert_eq!(target_slot_count(&[gap(u64::MAX-1,u64::MAX,"a")]),2);
    }
}
