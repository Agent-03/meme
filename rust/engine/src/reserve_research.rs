//! Same-response historical reserve candidates. No verified spendability or executable quotes.
use meme_storage::archive::live::{Reader,EvidenceRead};
use rusqlite::{params,Transaction};
use serde_json::{json,Value};
use std::{collections::BTreeSet,path::Path};
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
const ROW_LIMIT:usize=128;
const POOL_LIMIT:usize=8;
const WINDOW_MS:i64=300_000;
const LEGACY_TOKEN:&str="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

#[derive(Debug,PartialEq,Eq)]
struct ReserveAmounts{adjusted:u64,effective:u64,liabilities:u64}
fn amounts(base:u64,quote:u64,protocol:u64,creator:u64,offset:i128)->Option<ReserveAmounts>{
    if base==0{return None;}
    let liabilities=protocol.checked_add(creator)?;
    let adjusted=quote.checked_sub(liabilities)?;
    let effective=u64::try_from(i128::from(quote).checked_add(offset)?).ok()?;
    if effective==0{return None;}
    Some(ReserveAmounts{adjusted,effective,liabilities})
}
#[derive(Debug)]
struct Anchor{receipt:i64,pool:String,mint:String,quote:String,base:String,raw_quote:String,slot:i64,received:i64}
fn candidate(a:&Anchor,w:&Value,hash:&str,asof:i64)->Value{
    let mut out=json!({"pool":a.pool,"mint":a.mint,"quoteMint":a.quote,"receiptId":a.receipt,"receiptHash":hash,
        "slot":a.slot,"receivedAtMs":a.received,"ageMs":asof-a.received,"status":"WITNESS_MISMATCH",
        "feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"executionReady":false,
        "rawQuoteVault":null,"rawLessBothCountersHypothesis":null,"effectiveQuoteRaw":null});
    if w["status"]!="PINNED_POOL_COUNTER_CANDIDATE"{
        out["status"]="POOL_LAYOUT_UNAVAILABLE".into();out["witnessStatus"]=w["status"].clone();return out;
    }
    if w["pool"]!=a.pool||w["mint"]!=a.mint||w["quoteMint"]!=a.quote||w["rawBaseVault"]!=a.base||
        w["rawQuoteVault"]!=a.raw_quote||w["slot"].as_i64()!=Some(a.slot)||w["receivedAtMs"].as_i64()!=Some(a.received)||
        w["sameRpcResponseContext"]!=true{return out;}
    let parsed=(||Some((a.base.parse::<u64>().ok()?,a.raw_quote.parse::<u64>().ok()?,
        w["protocolCounterRaw"].as_str()?.parse::<u64>().ok()?,w["creatorCounterRaw"].as_str()?.parse::<u64>().ok()?,
        w["poolLayout"]["fields"]["virtual_quote_reserves"].as_str()?.parse::<i128>().ok()?)))();
    let Some((base,quote,protocol,creator,offset))=parsed else{out["status"]="RAW_AMOUNT_UNAVAILABLE".into();return out;};
    out["rawBaseVault"]=base.to_string().into();out["rawQuoteVault"]=quote.to_string().into();
    out["protocolCounterRaw"]=protocol.to_string().into();out["creatorCounterRaw"]=creator.to_string().into();
    out["virtualQuoteOffsetRaw"]=offset.to_string().into();
    out["poolLayout"]=w["poolLayout"]["layout"].clone();
    out["schemaBlob"]=w["poolLayout"]["schemaBlob"].clone();
    out["baseTokenProgram"]=w["baseTokenProgram"].clone();out["quoteTokenProgram"]=w["quoteTokenProgram"].clone();
    out["tokenProgramSemanticsUnverified"]=true.into();
    out["bothLegacyTokenPrograms"]=(w["baseTokenProgram"]==LEGACY_TOKEN&&w["quoteTokenProgram"]==LEGACY_TOKEN).into();
    out["sameRpcResponseContext"]=true.into();
    out["quoteSymbol"]=match a.quote.as_str(){crate::token_identity::SOL=>json!("SOL"),crate::token_identity::USDC=>json!("USDC"),_=>Value::Null};
    let Some(v)=amounts(base,quote,protocol,creator,offset)else{out["status"]="RESERVE_ARITHMETIC_UNAVAILABLE".into();return out;};
    out["status"]="CONDITIONAL_ACCOUNT_RESERVE_CANDIDATE".into();
    out["combinedFeeCounterRaw"]=v.liabilities.to_string().into();
    out["rawLessBothCountersHypothesis"]=v.adjusted.to_string().into();
    out["effectiveQuoteRaw"]=v.effective.to_string().into();
    // Deliberately separate raw-minus-liabilities from pricing reserves; never feed this value into live pricing or trade sizing.
    out
}
/// Latest receipt-time account observations, separately from trade-event pricing reserves.
/// The query is retrospective when requested; it does not reconstruct bank state at asof.
pub(crate) fn read(tx:&Transaction<'_>,directory:&Path,mint:&str,cursor:i64,asof:i64)->Result<Value>{
    let anchors={
        let mut stmt=tx.prepare("SELECT receipt_id,pool,mint,quote,base_raw,quote_raw,slot,received FROM vault_history WHERE mint=?1 AND received>?2 AND received<=?3 AND receipt_id<=?4 ORDER BY received DESC,slot DESC,receipt_id DESC LIMIT ?5")?;
        let rows=stmt.query_map(params![mint,asof-WINDOW_MS,asof,cursor,ROW_LIMIT+1],|r|Ok(Anchor{receipt:r.get(0)?,pool:r.get(1)?,mint:r.get(2)?,quote:r.get(3)?,base:r.get(4)?,raw_quote:r.get(5)?,slot:r.get(6)?,received:r.get(7)?}))?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let row_truncated=anchors.len()>ROW_LIMIT;
    let mut seen=BTreeSet::new();let mut selected=Vec::new();
    for a in anchors.into_iter().take(ROW_LIMIT){
        if seen.insert(a.pool.clone()){selected.push(a);}
    }
    let pool_truncated=selected.len()>POOL_LIMIT;
    let mut results=Vec::new();
    if !selected.is_empty(){
        let reader=Reader::open(directory)?;
        for a in selected.into_iter().take(POOL_LIMIT){
            let unavailable=|status:&str|json!({"pool":a.pool,"mint":a.mint,"quoteMint":a.quote,"receiptId":a.receipt,
                "slot":a.slot,"receivedAtMs":a.received,"ageMs":asof-a.received,"status":status,
                "feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"executionReady":false});
            let Some(rec)=reader.raw_live_receipt(a.receipt)?else{results.push(unavailable("LIVE_RECEIPT_UNAVAILABLE"));continue;};
            if rec.kind!="rust_token_account_recovery"||rec.slot.as_deref().and_then(|s|s.parse::<i64>().ok())!=Some(a.slot)||
                reader.hash_at(a.receipt)?.as_deref()!=Some(rec.hash.as_str()){results.push(unavailable("RECEIPT_PROVENANCE_MISMATCH"));continue;}
            let Some(raw)=rec.raw.as_deref()else{results.push(unavailable("RAW_RECEIPT_UNAVAILABLE"));continue;};
            let raw:Value=serde_json::from_slice(raw)?;
            let Some(w)=crate::fee_research::pool_witness(&raw)else{results.push(unavailable("POOL_WITNESS_UNAVAILABLE"));continue;};
            results.push(candidate(&a,&w,&rec.hash,asof));
        }
    }
    Ok(json!({"scope":"CONDITIONAL_SAME_RESPONSE_ACCOUNT_RESERVES","status":if results.is_empty(){"NO_RECENT_ACCOUNT_WITNESS"}else{"ACCOUNT_WITNESSES"},
        "windowMs":WINDOW_MS,"rowBudget":ROW_LIMIT,"poolBudget":POOL_LIMIT,"rowBudgetTruncated":row_truncated,"poolBudgetTruncated":pool_truncated,
        "asOfMs":asof,"accounts":results,"feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"coverageComplete":false,
        "executionReady":false,"limitations":["Raw vault minus both fee counters is an accounting hypothesis, not a verified spendable balance.",
        "Effective pricing reserve includes the signed virtual offset and is not an available token balance.",
        "Account response slot is not atomic with trade observations; no roll-forward, mint extension, fee schedule or executable quote validation.",
        "Latest observed receipt per pool within five minutes, not a guarantee of contemporaneous state. Unsupported quote amounts are raw units only."]}))
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn separates_pricing_from_liability_candidate(){
        assert_eq!(amounts(100,1000,100,150,500),Some(ReserveAmounts{adjusted:750,effective:1500,liabilities:250}));
        assert_eq!(amounts(100,900,0,150,600),Some(ReserveAmounts{adjusted:750,effective:1500,liabilities:150}));
    }
    #[test]fn invalid_amounts_fail_closed(){
        assert!(amounts(1,100,101,0,0).is_none());
        assert!(amounts(1,u64::MAX,u64::MAX,1,0).is_none());
        assert!(amounts(1,100,0,0,-100).is_none());
        assert!(amounts(1,100,0,0,i128::MAX).is_none());
        assert!(amounts(0,100,0,0,0).is_none());
        assert_eq!(amounts(1,100,100,0,0).unwrap().adjusted,0);
    }
    fn fixture()->(Anchor,Value){
        let a=Anchor{receipt:11,pool:"pool".into(),mint:"mint".into(),quote:crate::token_identity::SOL.into(),
            base:"100".into(),raw_quote:"1000".into(),slot:20,received:30};
        let w=json!({"status":"PINNED_POOL_COUNTER_CANDIDATE","pool":a.pool,"mint":a.mint,"quoteMint":a.quote,
            "rawBaseVault":a.base,"rawQuoteVault":a.raw_quote,"slot":20,"receivedAtMs":30,"sameRpcResponseContext":true,
            "protocolCounterRaw":"100","creatorCounterRaw":"150","poolLayout":{"fields":{"virtual_quote_reserves":"500"}},
            "baseTokenProgram":LEGACY_TOKEN,"quoteTokenProgram":LEGACY_TOKEN});
        (a,w)
    }
    #[test]fn matched_witness_is_not_execution_ready(){
        let (a,w)=fixture();let v=candidate(&a,&w,"hash",40);
        assert_eq!(v["rawLessBothCountersHypothesis"],"750");assert_eq!(v["effectiveQuoteRaw"],"1500");
        assert_eq!(v["ageMs"],10);assert_eq!(v["executionReady"],false);assert_eq!(v["spendableQuoteVerified"],false);
    }
    #[test]fn wrong_account_and_slot_rejected(){
        let (a,mut w)=fixture();w["rawQuoteVault"]="1001".into();
        assert_eq!(candidate(&a,&w,"hash",40)["status"],"WITNESS_MISMATCH");
        let (a,mut w)=fixture();w["slot"]=21.into();
        assert_eq!(candidate(&a,&w,"hash",40)["rawLessBothCountersHypothesis"],Value::Null);
    }
}
