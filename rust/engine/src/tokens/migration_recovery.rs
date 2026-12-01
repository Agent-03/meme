//! Narrow exception to the log-truncation gate: two native CPI events from
//! a successful, signature/slot-bound parsed transaction, never ordinary trades.
use super::*;
use meme_decoder::{decode_native_event,Program,PUMPFUN,PUMPSWAP};
use serde_json::json;
const CPI:[u8;8]=[0xe4,0x45,0xa5,0x2e,0x51,0xcb,0x9a,0x1d];
const MIGRATION:&str="CompletePumpAmmMigrationEvent";
const POOL:&str="CreatePoolEvent";
#[derive(Debug)]
struct Pair{migration:Value,pool:Value,group:u64}
fn extract(raw:&Value,sig:&str,slot:i64,report:&Value)->Option<Pair>{
    if !matches!(raw["type"].as_str(),Some("transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction"))
        ||raw["signature"].as_str()!=Some(sig)||raw["slot"].as_i64()!=Some(slot)
        ||report["truncated"]!=true||report["failedInvocation"]!=false||report["mixedOrderUnverified"]!=false{return None;}
    let t=&raw["rawTransaction"];
    if t["slot"].as_i64().is_some_and(|n|n!=slot)||t["transaction"]["signatures"][0].as_str()!=Some(sig)
        ||!t["meta"].get("err").is_some_and(Value::is_null){return None;}
    let mut migrations=vec![];let mut pools=vec![];
    for g in t["meta"]["innerInstructions"].as_array()?{
        let index=g["index"].as_u64()?;
        for ix in g["instructions"].as_array()?{
            let program=match ix["programId"].as_str(){Some(PUMPFUN)=>Program::Pumpfun,Some(PUMPSWAP)=>Program::Pumpswap,_=>continue};
            let Some(data)=ix["data"].as_str().filter(|s|s.len()<=20_000)else{continue;};
            let Ok(bytes)=bs58::decode(data).into_vec()else{continue;};
            let Some(payload)=bytes.strip_prefix(&CPI)else{continue;};
            // Only examine the two event discriminators. Other trade events are never recovered.
            let target=match (program,payload.get(..8)){
                (Program::Pumpfun,Some([189,233,93,185,92,148,234,148]))=>MIGRATION,
                (Program::Pumpswap,Some([177,49,12,210,160,118,167,116]))=>POOL,
                _=>continue
            };
            let e=decode_native_event(program,payload).ok()?;
            if e.name!=target{return None;}
            let value=serde_json::to_value(e).ok()?;
            if target==MIGRATION{migrations.push((index,value));}else{pools.push((index,value));}
        }
    }
    if migrations.len()!=1||pools.len()!=1{return None;}
    let (group,migration)=migrations.pop()?;let (pg,pool)=pools.pop()?;
    if group!=pg{return None;}
    let pair=Pair{migration,pool,group};
    validate(&pair)?;
    Some(pair)
}
fn validate(pair:&Pair)->Option<()>{
    let m=&pair.migration["fields"];let p=&pair.pool["fields"];
    let mint=pk(m,"mint")?;let q=pk(m,"quote_mint")?;let pool=pk(m,"pool")?;let curve=pk(m,"bonding_curve")?;
    let pq=pk(p,"quote_mint")?;let (symbol,dec)=ident::quote(q)?;
    if pk(p,"base_mint")?!=mint||pk(p,"pool")?!=pool||!ident::same_quote(q,pq)
        ||ident::curve(mint).as_deref()!=Some(curve)||ident::canonical_pool(mint,q).as_deref()!=Some(pool)
        ||p["index"].as_u64()!=Some(0)||p["base_mint_decimals"].as_u64()!=Some(6)
        ||p["quote_mint_decimals"].as_u64()!=Some(u64::from(dec))
        ||strf(m,"timestamp")?!=strf(p,"timestamp")?
        ||positive(m,"mint_amount")?!=positive(p,"pool_base_amount")?
        ||positive(p,"pool_quote_amount").is_none(){return None;}
    // The legacy field is only verified for SOL; USDC must not borrow its semantics.
    if symbol!="SOL"||positive(m,"sol_amount")?!=positive(p,"pool_quote_amount")?{return None;}
    Some(())
}
fn event_key(sig:&str,slot:i64,e:&Value)->Option<String>{
    let program=e["program"].as_str()?;let payload=e["payload"].as_str()?;
    Some(hex::encode(Sha256::digest(format!("{sig}:{slot}:{program}:{payload}:1"))))
}
pub(super) fn recover_pair(tx:&Transaction<'_>,raw:&Value,report:&Value,sig:&str,slot:i64,receipt:i64)->Result<Option<Value>>{
    let Some(pair)=extract(raw,sig,slot,report)else{return Ok(None);};
    let Some(received)=raw["at"].as_i64().filter(|n|*n>0)else{return Ok(None);};
    let m=&pair.migration["fields"];let p=&pair.pool["fields"];
    let mint=pk(m,"mint").expect("validated");let q=pk(m,"quote_mint").expect("validated");
    let pool=pk(m,"pool").expect("validated");let curve=pk(m,"bonding_curve").expect("validated");
    let Some(chain)=stamp(m,received)else{return Ok(None);};
    if stamp(p,received)!=Some(chain){return Ok(None);}
    let known:Option<i64>=tx.query_row("SELECT slot FROM signature_slots WHERE signature=?1",[sig],|r|r.get(0)).optional()?;
    if known.is_some_and(|s|s!=slot){return Ok(None);}
    if identity(tx,mint)?.is_some_and(|i|i.0.as_deref().is_some_and(|v|v!=curve)||i.1.as_deref().is_some_and(|v|!ident::same_quote(v,q))||i.5.as_deref().is_some_and(|v|v!=pool)){return Ok(None);}
    let existing:Option<(String,String)>=tx.query_row("SELECT mint,quote FROM pool WHERE address=?1",[pool],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    if existing.is_some_and(|(m,q0)|m!=mint||!ident::same_quote(&q0,q)){return Ok(None);}
    // A retrospective completion must not contradict already canonical trades.
    let conflict:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM trade WHERE mint=?1 AND ((price_kind='CURVE_RESERVE_MARK' AND slot>?2) OR (price_kind='AMM_EXECUTION_PRICE' AND pair=?3 AND slot<?2)))",params![mint,slot,pool],|r|r.get(0))?;
    if conflict{return Ok(None);}
    let mut plan=vec![];
    for (e,state) in [(&pair.pool,"POOL"),(&pair.migration,"LIFECYCLE")]{
        let key=event_key(sig,slot,e).expect("decoded event");
        let prior:Option<String>=tx.query_row("SELECT state FROM event WHERE key=?1",[&key],|r|r.get(0)).optional()?;
        if prior.as_deref().is_some_and(|s|s!=state){return Ok(None);}
        plan.push((e,state,key,prior.is_some()));
    }
    tx.execute("INSERT OR IGNORE INTO signature_slots VALUES(?1,?2)",params![sig,slot])?;
    let mut inserted=0_u64;
    // Ordinal is the pair-local deterministic ordering, not a claim of full
    // transaction ordering. Existing event keys use the same payload occurrence.
    for (ordinal,(e,state,key,exists)) in plan.iter().enumerate(){
        if *exists{continue;}
        let mut body=(*e).clone();
        body["admission"]=json!({"kind":"PAIRED_SUCCESSFUL_TRANSACTION_CPI","logTruncated":true,"innerGroupIndex":pair.group,"orderingVerified":false});
        let program=e["program"].as_str().expect("decoded");let name=e["name"].as_str().expect("decoded");
        tx.execute("INSERT INTO event VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'NEW',NULL)",params![key,receipt,sig,slot,ordinal as i64,program,name,body.to_string(),received,chain])?;
        apply(tx,&Row{key:key.clone(),receipt,slot,ordinal:ordinal as i64,program:program.to_owned(),name:name.to_owned(),body,received,chain})?;
        let actual:String=tx.query_row("SELECT state FROM event WHERE key=?1",[key],|r|r.get(0))?;
        if actual!=*state{return Err("paired migration projection rejected after validation".into());}
        inserted+=1;
    }
    if inserted>0{bump(tx,"pairedMigrationCpiEvents",inserted)?;}
    Ok(Some(json!({"receiptId":receipt,"signature":sig,"slot":slot,"mint":mint,"pool":pool,"insertedEvents":inserted,
        "pairEventKeys":plan.iter().map(|(_,_,key,_)|key).collect::<Vec<_>>(),"source":"PAIRED_SUCCESSFUL_TRANSACTION_CPI",
        "initialBaseRaw":p["pool_base_amount"],"initialQuoteRaw":p["pool_quote_amount"]})))
}
/// Explicit offline repair of archived receipts. A single transaction commits
/// all requested pairs or none. Does not move the archive checkpoint.
pub fn repair(directory:&Path,ids:&[i64],commit:bool)->Result<Value>{
    if ids.is_empty()||ids.len()>24||ids.iter().any(|x|*x<=0)||ids.iter().collect::<std::collections::BTreeSet<_>>().len()!=ids.len(){return Err("invalid receipt list".into());}
    if !safe_path(&directory.join(INDEX))?{return Err("existing canonical projection required".into());}
    let (source,mut db)=open(directory)?;
    let tx=db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let (cursor,hash):(i64,Option<String>)=tx.query_row("SELECT cursor,hash FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    let mut results=vec![];
    for &id in ids{
        if id<=source.legacy_boundary()||id>cursor{return Err("receipt outside projected live archive".into());}
        let rec=source.raw_live_after(id-1)?.into_iter().find(|r|r.id==id).ok_or("receipt unavailable")?;
        if source.hash_at(id)?.as_deref()!=Some(&rec.hash){return Err("receipt hash mismatch".into());}
        let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("raw receipt missing")?)?;
        if raw["type"].as_str()!=Some(rec.kind.as_str()){return Err("receipt type mismatch".into());}
        let report=meme_decoder::decode_receipt(&raw).ok_or("receipt not decodable")?;
        let report=serde_json::to_value(report)?;
        let sig=rec.signature.as_deref().ok_or("signature missing")?;
        let slot=rec.slot.as_deref().ok_or("slot missing")?.parse::<i64>()?;
        let mut v=recover_pair(&tx,&raw,&report,sig,slot,id)?.ok_or_else(||format!("receipt {id}: pair not admissible; no changes committed"))?;
        v["receiptHash"]=json!(rec.hash);
        results.push(v);
    }
    if commit{tx.commit()?;}else{tx.rollback()?;}
    Ok(json!({"phase":"RUST.7H-R3-RECOVERY","passed":true,"committed":commit,"projectionCursor":cursor,
        "checkpointHash":hash,"pairsVerified":results.len(),"results":results,"coverageComplete":false,"executionReady":false}))
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn no_log_only_or_failed_transaction(){
        let r=json!({"truncated":true,"failedInvocation":false,"mixedOrderUnverified":false});
        assert!(extract(&json!({"type":"program_log"}),"s",1,&r).is_none());
        let v=json!({"type":"transaction_detail","signature":"s","slot":1,"rawTransaction":{"slot":1,"transaction":{"signatures":["s"]},"meta":{"err":{"bad":true},"innerInstructions":[]}}});
        assert!(extract(&v,"s",1,&r).is_none());
        assert!(extract(&v,"other",1,&r).is_none());
    }
    #[test]fn pair_validation_rejects_amount_and_identity_mismatch(){
        let mint=ident::SOL;let q=ident::ZERO;let pool=ident::canonical_pool(mint,q).unwrap();let curve=ident::curve(mint).unwrap();
        let mut p=Pair{group:0,migration:json!({"fields":{"mint":mint,"quote_mint":q,"pool":pool,"bonding_curve":curve,"timestamp":"1","mint_amount":"100","sol_amount":"50"}}),
            pool:json!({"fields":{"base_mint":mint,"quote_mint":ident::SOL,"pool":pool,"index":0,"base_mint_decimals":6,"quote_mint_decimals":9,"timestamp":"1","pool_base_amount":"100","pool_quote_amount":"50"}})};
        assert!(validate(&p).is_some());p.pool["fields"]["pool_quote_amount"]=json!("51");assert!(validate(&p).is_none());
        p.pool["fields"]["pool_quote_amount"]=json!("50");p.pool["fields"]["pool"]=json!(ident::ZERO);assert!(validate(&p).is_none());
    }
}
