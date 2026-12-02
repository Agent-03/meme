//! Recover only parent-scoped PumpSwap CPI swap events from successful native
//! transactions with truncated logs. Never clear the decoder's truncation flag.
use super::*;
use meme_decoder::{decode_native_event,Program,PUMPSWAP};
use serde_json::json;
const CPI:[u8;8]=[0xe4,0x45,0xa5,0x2e,0x51,0xcb,0x9a,0x1d];
const PARENTS:[&str;7]=["buy","buy_v2","buy_exact_quote_in","buy_exact_quote_in_v2","sell","sell_v2","multi_hop_swap"];
fn data(ix:&Value)->Option<Vec<u8>>{
    let text=ix["data"].as_str()?.trim();
    if text.is_empty()||text.len()>20_000{return None;}
    bs58::decode(text).into_vec().ok()
}
fn swap_name(e:&Value)->bool{
    e["program"]=="pumpswap"&&matches!(e["name"].as_str(),Some("BuyEvent"|"SellEvent"))
}
fn parent_name(ix:&Value,e:&Value)->Option<&'static str>{
    if ix["programId"]!=PUMPSWAP{return None;}
    let bytes=data(ix)?;
    let disc=bytes.get(..8)?;
    let name=PARENTS.into_iter().find(|name|Sha256::digest(format!("global:{name}").as_bytes())[..8]==*disc)?;
    let f=&e["fields"];let buy=e["name"]=="BuyEvent";
    if (name.starts_with("buy")&&!buy)||(name.starts_with("sell")&&buy){return None;}
    if f["ix_name"].as_str().is_some_and(|v|v!=name){return None;}
    let accounts=ix["accounts"].as_array()?;
    let pool=pk(f,"pool")?;
    if name=="multi_hop_swap"{
        if !accounts.iter().any(|a|a.as_str()==Some(pool)){return None;}
    }else if accounts.len()<9||bytes.len()<24||accounts[0].as_str()!=Some(pool)
        ||accounts[1].as_str()!=pk(f,"user")||accounts[5].as_str()!=pk(f,"user_base_token_account")
        ||accounts[6].as_str()!=pk(f,"user_quote_token_account"){return None;}
    Some(name)
}
#[derive(Debug)]
struct Candidate{event:Value,ordinal:i64,occurrence:u64,group:u64,inner:usize,parent:&'static str}
fn extract(raw:&Value,report:&Value,sig:&str,slot:i64)->Option<Vec<Candidate>>{
    if !matches!(raw["type"].as_str(),Some("transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction"))
        ||raw["signature"].as_str()!=Some(sig)||raw["slot"].as_i64()!=Some(slot)||slot<0
        ||bs58::decode(sig).into_vec().ok()?.len()!=64||report["truncated"]!=true
        ||report["failedInvocation"]!=false||report["mixedOrderUnverified"]!=false||report["rejected"].as_u64()!=Some(0){return None;}
    let t=&raw["rawTransaction"];
    if t["slot"].as_i64().is_some_and(|n|n!=slot)||t["transaction"]["signatures"][0].as_str()!=Some(sig)
        ||!t["meta"].get("err").is_some_and(Value::is_null){return None;}
    // Stored report must reproduce with the existing decoder. This preserves
    // the old event-key multiplicity and rejects log-only extras.
    if serde_json::to_value(meme_decoder::decode_transaction(t)).ok()?.ne(report){return None;}
    let events=report["events"].as_array()?;
    if events.len()>512{return None;}
    let mut expected=Vec::new();let mut counts=HashMap::<&str,u64>::new();
    for (ordinal,e) in events.iter().enumerate(){
        if !swap_name(e){continue;}
        let payload=e["payload"].as_str()?;
        let occurrence=counts.entry(payload).or_default();*occurrence+=1;
        expected.push((ordinal as i64,*occurrence,e));
    }
    if expected.is_empty(){return None;}
    let top=t["transaction"]["message"]["instructions"].as_array()?;
    let groups=t["meta"]["innerInstructions"].as_array()?;
    if top.len()>256||groups.len()>top.len(){return None;}
    let mut found=Vec::new();let mut previous=None;
    for g in groups{
        let group=g["index"].as_u64()?;
        let root=top.get(usize::try_from(group).ok()?)?;
        if previous.is_some_and(|v|group<=v){return None;}
        previous=Some(group);
        let instructions=g["instructions"].as_array()?;
        if instructions.len()>4096{return None;}
        let mut stack=vec![root];
        for (inner,ix) in instructions.iter().enumerate(){
            let height=usize::try_from(ix["stackHeight"].as_u64()?).ok()?;
            if !(2..=64).contains(&height)||height>stack.len()+1{return None;}
            stack.truncate(height-1);
            if ix["programId"]==PUMPSWAP{
                if let Some(bytes)=data(ix){
                    if let Some(payload)=bytes.strip_prefix(&CPI){
                        if let Ok(native)=decode_native_event(Program::Pumpswap,payload){
                            let e=serde_json::to_value(native).ok()?;
                            if swap_name(&e){
                                let (ordinal,occurrence,want)=*expected.get(found.len())?;
                                if &e!=want{return None;}
                                let parent=parent_name(stack.last()?,&e)?;
                                found.push(Candidate{event:e,ordinal,occurrence,group,inner,parent});
                            }
                        }
                    }
                }
            }
            stack.push(ix);
        }
    }
    if found.len()!=expected.len(){return None;}
    Some(found)
}
pub(super) fn recover_swaps(tx:&Transaction<'_>,raw:&Value,report:&Value,sig:&str,slot:i64,receipt:i64,retrospective:bool)->Result<Option<Value>>{
    let Some(candidates)=extract(raw,report,sig,slot)else{return Ok(None);};
    let Some(received)=raw["at"].as_i64().filter(|v|*v>0)else{return Ok(None);};
    let known:Option<i64>=tx.query_row("SELECT slot FROM signature_slots WHERE signature=?1",[sig],|r|r.get(0)).optional()?;
    if known.is_some_and(|s|s!=slot){return Ok(None);}
    // Validate all event timestamps before any insert.
    if candidates.iter().any(|e|stamp(&e.event["fields"],received).is_none()){return Ok(None);}
    tx.execute("INSERT OR IGNORE INTO signature_slots VALUES(?1,?2)",params![sig,slot])?;
    let mut rows=Vec::new();let mut inserted=0u64;
    for c in candidates{
        let mut body=c.event;
        let payload=body["payload"].as_str().expect("decoded payload");
        let key=hex::encode(Sha256::digest(format!("{sig}:{slot}:pumpswap:{payload}:{}",c.occurrence)));
        let name=body["name"].as_str().expect("decoded name").to_owned();
        let chain=stamp(&body["fields"],received).expect("validated timestamp");
        let payload_sha=hex::encode(Sha256::digest(hex::decode(payload)?));
        body["admission"]=json!({"kind":"SCOPED_SUCCESSFUL_TRANSACTION_SWAP_CPI","logTruncated":true,
            "innerGroupIndex":c.group,"innerInstructionIndex":c.inner,"nativeParent":c.parent,
            "retrospectiveRepair":retrospective,"admissionAtMs":now(),"fullTransactionCoverageVerified":false});
        let n=tx.prepare_cached("INSERT OR IGNORE INTO event VALUES(?1,?2,?3,?4,?5,'pumpswap',?6,?7,?8,?9,'NEW',NULL)")?.execute(
            params![key,receipt,sig,slot,c.ordinal,name,body.to_string(),received,chain])?;
        if n>0{
            apply(tx,&Row{key:key.clone(),receipt,slot,ordinal:c.ordinal,program:"pumpswap".into(),name,body,received,chain})?;
            inserted+=1;
        }
        let state:String=tx.query_row("SELECT state FROM event WHERE key=?1",[&key],|r|r.get(0))?;
        rows.push(json!({"eventKey":key,"payloadSha256":payload_sha,"parent":c.parent,"ordinal":c.ordinal,
            "inserted":n>0,"state":state}));
    }
    if inserted>0{bump(tx,"scopedTruncatedSwapCpiEvents",inserted)?;}
    Ok(Some(json!({"receiptId":receipt,"signature":sig,"slot":slot,"insertedEvents":inserted,"events":rows})))
}
/// Bounded explicit offline repair, one SQLite transaction, no cursor change.
pub fn repair(directory:&Path,ids:&[i64],commit:bool)->Result<Value>{
    if ids.is_empty()||ids.len()>64||ids.iter().any(|v|*v<=0)||ids.iter().collect::<std::collections::BTreeSet<_>>().len()!=ids.len(){return Err("invalid receipt list".into());}
    if !safe_path(&directory.join(INDEX))?{return Err("existing canonical projection required".into());}
    let (source,mut db)=open(directory)?;
    let tx=db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let (cursor,hash):(i64,Option<String>)=tx.query_row("SELECT cursor,hash FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    let mut results=Vec::new();
    for &id in ids{
        if id<=source.legacy_boundary()||id>cursor{return Err("receipt outside projected live archive".into());}
        let rec=source.raw_live_receipt(id)?.ok_or("receipt unavailable")?;
        if source.hash_at(id)?.as_deref()!=Some(rec.hash.as_str()){return Err("receipt hash mismatch".into());}
        let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("raw unavailable")?)?;
        if raw["type"].as_str()!=Some(rec.kind.as_str()){return Err("receipt kind mismatch".into());}
        let report:Value=serde_json::from_str(rec.report.as_deref().ok_or("stored decode unavailable")?)?;
        let sig=rec.signature.as_deref().ok_or("signature missing")?;
        let slot=rec.slot.as_deref().ok_or("slot missing")?.parse::<i64>()?;
        let mut result=recover_swaps(&tx,&raw,&report,sig,slot,id,true)?.ok_or_else(||format!("receipt {id}: swap CPI not admissible; rolled back"))?;
        result["receiptHash"]=json!(rec.hash);
        results.push(result);
    }
    if commit{tx.commit()?;}else{tx.rollback()?;}
    Ok(json!({"phase":"RUST.4-FULL-C.1H-REPAIR","committed":commit,"projectionCursor":cursor,
        "checkpointHash":hash,"results":results,"coverageComplete":false,"executionReady":false}))
}

/// Scan a fixed retained live span, using exactly the same recovery path as
/// future live admission. Check rolls back the entire window; apply commits it
/// atomically. No raw archive changes, no cursor movement, no RPC.
pub fn repair_range(directory:&Path,after:i64,through:i64,expected_hash:&str,commit:bool)->Result<Value>{
    if !safe_path(&directory.join(INDEX))?{return Err("existing canonical projection required".into());}
    let (source,mut db)=open(directory)?;
    let tx=db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let (cursor,hash):(i64,Option<String>)=tx.query_row("SELECT cursor,hash FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    if after<source.legacy_boundary()||through<=after||through>cursor||through-after>500_000
        ||source.hash_at(through)?.as_deref()!=Some(expected_hash){return Err("invalid projected range or hash".into());}
    let mut at=after;
    let mut counts=std::collections::BTreeMap::<String,u64>::new();
    let mut states=std::collections::BTreeMap::<String,u64>::new();
    let mut inserted_states=std::collections::BTreeMap::<String,u64>::new();
    let mut results=Vec::new();
    let mut refused=Vec::new();
    while at<through{
        let batch=source.raw_live_after(at)?;
        if batch.is_empty(){return Err("archive ended early".into());}
        for rec in batch.into_iter().take_while(|r|r.id<=through){
            if rec.id!=at+1{return Err("archive discontinuity".into());}
            at=rec.id;
            if !matches!(rec.kind.as_str(),"transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction"){continue;}
            *counts.entry("nativeReceipts".into()).or_default()+=1;
            let Some(encoded)=rec.report.as_deref()else{*counts.entry("nativeWithoutReport".into()).or_default()+=1;continue;};
            let report:Value=serde_json::from_str(encoded)?;
            if report["truncated"]!=true{continue;}
            *counts.entry("truncatedNativeReceipts".into()).or_default()+=1;
            let Some(events)=report["events"].as_array()else{return Err("invalid native event report".into());};
            let swaps=events.iter().filter(|v|swap_name(v)).count();
            if swaps==0{*counts.entry("truncatedWithoutDecodedSwap".into()).or_default()+=1;continue;}
            *counts.entry("candidateReceipts".into()).or_default()+=1;
            *counts.entry("candidateEvents".into()).or_default()+=swaps as u64;
            if counts["candidateReceipts"]>20_000{return Err("candidate limit; use smaller range".into());}
            let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("missing raw")?)?;
            let sig=rec.signature.as_deref().ok_or("signature missing")?;
            let slot=rec.slot.as_deref().ok_or("slot missing")?.parse::<i64>()?;
            if raw["type"].as_str()!=Some(rec.kind.as_str()){return Err("receipt kind mismatch".into());}
            let result=recover_swaps(&tx,&raw,&report,sig,slot,rec.id,true)?;
            match result{
                Some(mut row)=>{
                    *counts.entry("admissibleReceipts".into()).or_default()+=1;
                    let n=row["insertedEvents"].as_u64().ok_or("invalid repair result")?;
                    *counts.entry("insertedEvents".into()).or_default()+=n;
                    for e in row["events"].as_array().ok_or("missing repair events")?{
                        let state=e["state"].as_str().ok_or("missing state")?.to_owned();
                        *states.entry(state.clone()).or_default()+=1;
                        if e["inserted"]==true{*inserted_states.entry(state).or_default()+=1;}
                    }
                    row["receiptHash"]=json!(rec.hash);
                    results.push(row);
                }
                None=>{
                    *counts.entry("refusedReceipts".into()).or_default()+=1;
                    refused.push(json!({"receiptId":rec.id,"receiptHash":rec.hash,"signature":sig,"slot":slot,
                        "decodedSwapCount":swaps,"rejected":report["rejected"],"mixedOrderUnverified":report["mixedOrderUnverified"],
                        "failedInvocation":report["failedInvocation"],"reason":"SCOPED_CPI_OR_IDENTITY_ADMISSION_FAILED"}));
                }
            }
        }
    }
    let checkpoint:(i64,Option<String>)=tx.query_row("SELECT cursor,hash FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    if checkpoint!=(cursor,hash.clone()){return Err("projection cursor changed".into());}
    if commit{tx.commit()?;}else{tx.rollback()?;}
    Ok(json!({"phase":"RUST.4-FULL-C.1I","committed":commit,"afterExclusive":after,"throughInclusive":through,
        "archiveCheckpointHash":expected_hash,"projectionCursor":cursor,"projectionCheckpointHash":hash,
        "receiptsScanned":at-after,"counts":counts,"eventStates":states,"insertedEventStates":inserted_states,
        "results":results,"refused":refused,"rpcRequests":0,"coverageComplete":false,"executionReady":false}))
}

#[cfg(test)]
mod tests{
    use super::*;
    fn key(v:u8)->String{bs58::encode([v;32]).into_string()}
    fn parent(name:&str,accounts:Vec<String>)->Value{
        let mut b=Sha256::digest(format!("global:{name}").as_bytes())[..8].to_vec();b.extend([0;16]);
        json!({"programId":PUMPSWAP,"data":bs58::encode(b).into_string(),"accounts":accounts})
    }
    #[test]fn parent_identity_and_side(){
        let accounts:Vec<_>=(1..=9).map(key).collect();
        let e=json!({"program":"pumpswap","name":"BuyEvent","fields":{"pool":accounts[0],"user":accounts[1],
            "user_base_token_account":accounts[5],"user_quote_token_account":accounts[6],"ix_name":"buy_v2"}});
        assert_eq!(parent_name(&parent("buy_v2",accounts.clone()),&e),Some("buy_v2"));
        assert!(parent_name(&parent("sell_v2",accounts.clone()),&e).is_none());
        let mut wrong=accounts;wrong[0]=key(10);
        assert!(parent_name(&parent("buy_v2",wrong),&e).is_none());
    }
    #[test]fn multihop_requires_pool_and_native_parent(){
        let e=json!({"program":"pumpswap","name":"SellEvent","fields":{"pool":key(1)}});
        assert_eq!(parent_name(&parent("multi_hop_swap",vec![key(1)]),&e),Some("multi_hop_swap"));
        assert!(parent_name(&parent("multi_hop_swap",vec![key(2)]),&e).is_none());
    }
    #[test]fn no_log_only_or_failed_or_unbound_transaction(){
        let sig=bs58::encode([1;64]).into_string();
        let r=json!({"truncated":true,"failedInvocation":false,"mixedOrderUnverified":false,"rejected":0,"events":[]});
        assert!(extract(&json!({"type":"program_log"}),&r,&sig,1).is_none());
        let v=json!({"type":"transaction_detail","signature":sig,"slot":1,"rawTransaction":{"transaction":{"signatures":[sig]},"meta":{"err":{"bad":true}}}});
        assert!(extract(&v,&r,&sig,1).is_none());
        assert!(extract(&v,&r,&sig,2).is_none());
    }
}
