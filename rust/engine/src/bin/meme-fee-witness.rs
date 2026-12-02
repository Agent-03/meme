//! Bounded offline fee research over retained receipts, no RPC or projection writes.
use meme_storage::archive::live::{Reader,EvidenceRead};
use serde_json::{json,Value};
use std::{collections::BTreeMap,io::{self,Write},path::Path};
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=4{return Err("usage: meme-fee-witness DIRECTORY AFTER THROUGH CHECKPOINT_HASH".into());}
    let reader=Reader::open(Path::new(&a[0]))?;
    let mut cursor=a[1].parse::<i64>()?;let through=a[2].parse::<i64>()?;
    if cursor<reader.legacy_boundary()||through<=cursor||through>reader.high_water()?||through-cursor>500_000
        ||reader.hash_at(through)?.as_deref()!=Some(a[3].as_str()){return Err("invalid bounded archive span or checkpoint".into());}
    let start=cursor;let mut kinds=BTreeMap::<String,u64>::new();let mut events=BTreeMap::<String,u64>::new();
    let mut pool_status=BTreeMap::<String,u64>::new();let mut layouts=BTreeMap::<String,u64>::new();
    let(mut eligible,mut rejected,mut truncated,mut failed,mut mixed,mut pool_candidates)=(0u64,0u64,0u64,0u64,0u64,0u64);
    let mut out=io::BufWriter::new(io::stdout().lock());
    while cursor<through{
        let batch=reader.raw_live_after(cursor)?;
        if batch.is_empty(){return Err("archive ended early".into());}
        for rec in batch.into_iter().take_while(|r|r.id<=through){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}cursor=rec.id;
            *kinds.entry(rec.kind.clone()).or_default()+=1;
            if !matches!(rec.kind.as_str(),"program_log"|"transaction_detail"|"wallet_reconciliation_transaction"|"native_full_transaction"|"rust_token_account_recovery"){continue;}
            let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("missing raw")?)?;
            if rec.kind=="rust_token_account_recovery"{
                if raw["kind"]!="vaults"{continue;}
                let witness=meme_engine::fee_research::pool_witness(&raw).unwrap_or_else(||json!({"status":"MALFORMED_VAULT_RESPONSE"}));
                let status=witness["status"].as_str().unwrap_or("UNKNOWN");
                *pool_status.entry(status.to_owned()).or_default()+=1;
                if status=="PINNED_POOL_COUNTER_CANDIDATE"{
                    pool_candidates+=1;
                    let label=witness["poolLayout"]["layout"].as_str().unwrap_or("UNKNOWN");
                    *layouts.entry(label.to_owned()).or_default()+=1;
                }
                writeln!(out,"{}",json!({"type":"POOL_WITNESS","receiptId":rec.id,"receiptHash":rec.hash,"slot":rec.slot,"witness":witness}))?;
                continue;
            }
            let Some(r)=meme_decoder::fee_research::decode_receipt(&raw)else{continue;};eligible+=1;
            rejected+=r.rejected as u64;truncated+=u64::from(r.truncated);failed+=u64::from(r.failed_invocation);mixed+=u64::from(r.mixed_order_unverified);
            for e in &r.events{*events.entry(e.name.clone()).or_default()+=1;}
            if !r.events.is_empty()||r.rejected>0{
                writeln!(out,"{}",json!({"type":"FEE_EVENTS","receiptId":rec.id,"receiptHash":rec.hash,"slot":rec.slot,
                    "signature":rec.signature,"receiptKind":rec.kind,"report":r,"crossReceiptDedupVerified":false,"instructionOrderVerified":false}))?;
            }
        }
    }
    writeln!(out,"{}",json!({"type":"SUMMARY","phase":"RUST.7I.1B","afterExclusive":start,"throughInclusive":through,"checkpointHash":a[3],
        "receiptsScanned":cursor-start,"receiptKinds":kinds,"eligibleEventReceipts":eligible,"feeEventOccurrencesByReceipt":events,
        "rejectedTargetPayloads":rejected,"truncatedEligibleReceipts":truncated,"failedInvocationReceipts":failed,"mixedOrderReceipts":mixed,
        "poolWitnessStatuses":pool_status,"poolLayoutCandidates":pool_candidates,"poolLayoutKinds":layouts,
        "settlementCoverageVerified":false,"feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"feeScheduleVerified":false,
        "executionReady":false,"coverageComplete":false,"rpcRequests":0}))?;
    out.flush()?;Ok(())
}
