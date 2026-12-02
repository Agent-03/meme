//! Read-only native evidence inventory; separate from frozen Category 5 v2 implementation.
use meme_storage::archive::live::{EvidenceRead,Reader};
use serde_json::{json,Value};
use std::{collections::BTreeMap,io::{self,Write},path::Path};
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
fn emit(out:&mut impl Write,v:Value)->Result<()>{serde_json::to_writer(&mut *out,&v)?;writeln!(out)?;Ok(())}
fn normalized(raw:&Value,kind:&str,sig:&str,slot:i64)->Option<Value>{
    if raw["signature"].as_str()!=Some(sig)||raw["slot"].as_i64()!=Some(slot){return None;}
    let mut tx=raw["rawTransaction"].clone();
    if tx["transaction"]["signatures"][0].as_str()!=Some(sig)||tx["meta"].get("err").is_none(){return None;}
    if tx["slot"].as_i64()==Some(slot){return Some(tx);}
    // Full websocket notifications carry slot at the outer result level.
    // Recover only from the original archived wire, not an assumed slot.
    if kind!="native_full_transaction"||tx.get("slot").is_some(){return None;}
    let wire:Value=serde_json::from_str(raw["wire"].as_str()?).ok()?;
    let result=&wire["params"]["result"];
    if wire["method"]!="transactionNotification"||result["signature"].as_str()!=Some(sig)||result["slot"].as_i64()!=Some(slot)||result["transaction"]!=tx{return None;}
    tx.as_object_mut()?.insert("slot".into(),json!(slot));
    Some(tx)
}
fn target_wire_matches(raw:&Value,tx:&Value)->bool{
    if raw["source"]!="HELIUS_JSON_RPC"||raw["commitment"]!="confirmed"||raw["type"]!="transaction_detail"{return false;}
    let Some(wire)=raw["wire"].as_str().and_then(|s|serde_json::from_str::<Value>(s).ok())else{return false;};
    wire["id"]==1&&wire.get("error").is_none()&&wire["result"]==*tx
}
fn main()->Result<()>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    let pilot=args.len()==5&&args[4]=="--pilot";
    if args.len()!=4&&!pilot{return Err("usage: meme-wallet-native-audit DIRECTORY AFTER THROUGH HASH [--pilot]".into());}
    let reader=Reader::open(Path::new(&args[0]))?;
    let after=args[1].parse::<i64>()?;let through=args[2].parse::<i64>()?;
    if after<reader.legacy_boundary()||through<=after||through-after>(if pilot{5_000_000}else{500_000})||through>reader.high_water()?||reader.hash_at(through)?.as_deref()!=Some(args[3].as_str()){return Err("invalid frozen live archive bounds".into());}
    let mut out=io::BufWriter::new(io::stdout().lock());
    emit(&mut out,json!({"type":"header","after":after,"through":through,"hash":args[3]}))?;
    let mut cursor=after;let mut kinds=BTreeMap::<String,u64>::new();let mut native=0_u64;let mut refused=0_u64;
    while cursor<through{
        let rows=if pilot{reader.raw_live_after(cursor)?}else{reader.receipts_after(cursor)?};
        if rows.is_empty(){return Err("archive ended early".into());}
        for rec in rows.into_iter().take_while(|r|r.id<=through){
            if rec.id!=cursor+1{return Err("archive discontinuity".into());}
            cursor=rec.id;*kinds.entry(rec.kind.clone()).or_default()+=1;
            if pilot&&matches!(rec.kind.as_str(),"rust_collection_started"|"rust_collection_stopped"|"rust_subscription_active"|"rust_coverage_gap"){
                let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("missing marker bytes")?)?;
                if raw["type"]!=rec.kind||raw["source"]!="RUST_COLLECTOR"||raw["at"].as_u64().is_none(){return Err("invalid collector marker".into());}
                emit(&mut out,json!({"type":"marker","kind":rec.kind,"receiptId":rec.id,"receiptHash":rec.hash,"at":raw["at"],"reason":raw["reason"]}))?;
                continue;
            }
            if !matches!(rec.kind.as_str(),"transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction"){continue;}
            let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("missing native receipt bytes")?)?;
            let tx=rec.signature.as_deref().zip(rec.slot.as_deref().and_then(|s|s.parse::<i64>().ok())).and_then(|(sig,slot)|normalized(&raw,&rec.kind,sig,slot));
            let recovery=raw["recoveryKind"].as_str().unwrap_or("unlabeled");
            let tx=tx.filter(|t|recovery!="wallet_targeted"||target_wire_matches(&raw,t));
            match tx{
                Some(tx)=>{native+=1;emit(&mut out,json!({"type":"transaction","kind":rec.kind,"recoveryKind":recovery,"receiptId":rec.id,"receiptHash":rec.hash,"signature":rec.signature,"slot":tx["slot"],"transaction":tx}))?;}
                None=>{refused+=1;emit(&mut out,json!({"type":"refused","kind":rec.kind,"recoveryKind":recovery,"receiptId":rec.id,"receiptHash":rec.hash}))?;}
            }
        }
    }
    emit(&mut out,json!({"type":"end","receiptsScanned":cursor-after,"hash":args[3],"kinds":kinds,"native":native,"refused":refused}))?;
    out.flush()?;Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn full_slot_is_bound_to_archived_wire(){
        let tx=json!({"transaction":{"signatures":["sig"]},"meta":{"err":null}});
        let wire=json!({"method":"transactionNotification","params":{"result":{"signature":"sig","slot":42,"transaction":tx}}});
        let mut raw=json!({"signature":"sig","slot":42,"rawTransaction":tx,"wire":wire.to_string()});
        assert_eq!(normalized(&raw,"native_full_transaction","sig",42).unwrap()["slot"],42);
        assert!(normalized(&raw,"transaction_detail","sig",42).is_none());
        raw["rawTransaction"]["meta"]["err"]=json!("changed");
        assert!(normalized(&raw,"native_full_transaction","sig",42).is_none());
    }
    #[test]
    fn targeted_wire_requires_exact_rpc_result(){
        let tx=json!({"slot":42,"transaction":{"signatures":["sig"]},"meta":{"err":null}});
        let mut raw=json!({"type":"transaction_detail","source":"HELIUS_JSON_RPC","commitment":"confirmed","wire":json!({"id":1,"result":tx}).to_string()});
        assert!(target_wire_matches(&raw,&tx));
        raw["wire"]=json!({"id":1,"result":{"slot":43}}).to_string().into();
        assert!(!target_wire_matches(&raw,&tx));
    }
    #[test]
    fn rpc_slot_and_signature_must_match(){
        let mut raw=json!({"signature":"sig","slot":42,"rawTransaction":{"slot":42,"transaction":{"signatures":["sig"]},"meta":{"err":null}}});
        assert!(normalized(&raw,"transaction_detail","sig",42).is_some());
        raw["rawTransaction"]["slot"]=json!(43);
        assert!(normalized(&raw,"transaction_detail","sig",42).is_none());
    }
}
