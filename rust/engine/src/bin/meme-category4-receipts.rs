//! Read-only receipt provenance probe for frozen missing native swap signatures.
use meme_storage::archive::live::{EvidenceRead, Reader};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, BTreeSet}, io::{self, Write}, path::Path};

fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() != 5 {
        return Err("usage: meme-category4-receipts DIRECTORY AFTER THROUGH SIGNATURES_JSON HASH".into());
    }
    let reader = Reader::open(Path::new(&args[0]))?;
    let mut cursor = args[1].parse::<i64>()?;
    let through = args[2].parse::<i64>()?;
    let targets: BTreeSet<String> = serde_json::from_reader(std::fs::File::open(&args[3])?)?;
    if targets.is_empty() || targets.len() > 32 || cursor < reader.legacy_boundary()
        || through <= cursor || through - cursor != 500_000 || through > reader.high_water()?
        || reader.hash_at(through)?.as_deref() != Some(args[4].as_str()) {
        return Err("invalid frozen scan bounds".into());
    }
    let start = cursor;
    let mut counts = BTreeMap::<String, u64>::new();
    let mut matched = 0u64;
    let mut out = io::BufWriter::new(io::stdout().lock());
    while cursor < through {
        let batch = reader.raw_live_after(cursor)?;
        if batch.is_empty() { return Err("archive ended early".into()); }
        for rec in batch.into_iter().take_while(|r| r.id <= through) {
            if rec.id != cursor + 1 { return Err("archive discontinuity".into()); }
            cursor = rec.id;
            let Some(sig) = rec.signature.as_ref().filter(|s| targets.contains(*s)) else { continue; };
            matched += 1;
            if matched > 512 { return Err("target receipt limit".into()); }
            *counts.entry(rec.kind.clone()).or_default() += 1;
            let raw: Value = serde_json::from_slice(rec.raw.as_deref().ok_or("raw missing")?)?;
            let decoded = meme_decoder::decode_receipt(&raw);
            writeln!(out, "{}", json!({
                "type":"MATCHED_RECEIPT","receiptId":rec.id,"receiptHash":rec.hash,
                "signature":sig,"slot":rec.slot,"kind":rec.kind,"raw":raw,
                "storedEventCount":rec.events,"storedReport":rec.report,"currentDecode":decoded
            }))?;
        }
    }
    writeln!(out, "{}", json!({"type":"SUMMARY","afterExclusive":start,
        "throughInclusive":through,"checkpointHash":args[4],"receiptsScanned":cursor-start,
        "signatureCount":targets.len(),"matchedReceipts":matched,"receiptKinds":counts,
        "coverageComplete":false,"rpcRequests":0}))?;
    out.flush()?;
    Ok(())
}
