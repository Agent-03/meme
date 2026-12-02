//! Category 5 read-only bridge: frozen canonical trade projection and native receipts.
use meme_storage::archive::live::{EvidenceRead,Reader};
use rusqlite::{Connection,OpenFlags,params};
use serde_json::{json,Value};
use std::{io::{self,Write},path::Path,time::{Duration,SystemTime,UNIX_EPOCH}};
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
fn emit(out:&mut impl Write,value:Value)->Result<()>{serde_json::to_writer(&mut *out,&value)?;writeln!(out)?;Ok(())}
fn now()->Result<i64>{Ok(i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())?)}
fn snapshot(dir:&Path,max:i64,prior:Option<(i64,&str)>,out:&mut impl Write)->Result<()>{
    if !(1..=20_000_000).contains(&max){return Err("invalid row budget".into());}
    let path=dir.join("meme-token-v1.sqlite");
    if !std::fs::symlink_metadata(&path)?.file_type().is_file(){return Err("unsafe projection file".into());}
    let mut db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;db.execute_batch("PRAGMA query_only=ON; PRAGMA temp_store=FILE;")?;
    if db.pragma_query_value(None,"application_id",|r|r.get::<_,i64>(0))?!=1297241397
        || !(5..=6).contains(&db.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0))?){return Err("unsupported projection schema".into());}
    let tx=db.transaction()?;
    let(cursor,hash,source):(i64,String,String)=tx.query_row("SELECT cursor,hash,source FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let reader=Reader::open(dir)?;
    if cursor<=0||reader.hash_at(cursor)?.as_deref()!=Some(hash.as_str()){return Err("checkpoint not bound to archive".into());}
    if let Some((old,old_hash))=prior{
        if old<=0||old>cursor||reader.hash_at(old)?.as_deref()!=Some(old_hash){return Err("prior archive anchor changed".into());}
    }
    let(count,rowid,max_slot):(i64,i64,i64)=tx.query_row("SELECT count(*),coalesce(max(rowid),0),coalesce(max(slot),0) FROM trade",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    if count==0||count>max{return Err(format!("canonical rows {count} outside budget {max}; no truncated profile").into());}
    let invalid:i64=tx.query_row("SELECT count(*) FROM trade t LEFT JOIN event e ON t.key=e.key WHERE e.key IS NULL OR e.state!='TRADE' OR e.receipt_id!=t.receipt_id OR e.slot!=t.slot OR e.ordinal!=t.ordinal OR e.chain_at!=t.chain_at OR e.received!=t.received OR t.receipt_id>?1",[cursor],|r|r.get(0))?;
    if invalid!=0{return Err("canonical projection/event linkage mismatch".into());}
    let mut states=std::collections::BTreeMap::new();
    {let mut s=tx.prepare("SELECT state,n FROM event_state_count ORDER BY state")?;let mut rows=s.query([])?;while let Some(r)=rows.next()?{states.insert(r.get::<_,String>(0)?,r.get::<_,i64>(1)?);}}
    emit(out,json!({"type":"header","phase":"RUST.5-WALLET-SNAPSHOT-1","cursor":cursor,"checkpointHash":hash,"source":source,
        "asOfMs":now()?,"archiveHighWater":reader.high_water()?,"canonicalRowid":rowid,"canonicalRows":count,"maxSlot":max_slot,"eventStates":states,"coverageComplete":false}))?;
    let mut launches=0_i64;
    {let mut s=tx.prepare("SELECT key,receipt_id,slot,chain_at,received,json_extract(body,'$.fields.mint') FROM event WHERE program='pumpfun' AND name='CreateEvent' AND state='IDENTITY' AND receipt_id<=?1 ORDER BY receipt_id,ordinal")?;
    let mut rows=s.query([cursor])?;while let Some(r)=rows.next()?{
        emit(out,json!({"type":"launch","eventKey":r.get::<_,String>(0)?,"receiptId":r.get::<_,i64>(1)?,"slot":r.get::<_,i64>(2)?,"chainAt":r.get::<_,i64>(3)?,"receivedAt":r.get::<_,i64>(4)?,"mint":r.get::<_,String>(5)?}))?;launches+=1;
    }}
    let mut emitted=0_i64;
    {let mut s=tx.prepare("SELECT t.key,t.wallet,t.mint,t.pair,t.side,t.slot,t.chain_at,t.received,t.receipt_id,t.ordinal,t.base_raw,t.quote_raw,t.quote_symbol,t.usd,t.oracle_published,t.price_kind,e.signature,e.program,e.name,e.body FROM trade t JOIN event e ON t.key=e.key WHERE t.rowid<=?1 AND t.receipt_id<=?2 ORDER BY t.rowid")?;
    let mut rows=s.query(params![rowid,cursor])?;while let Some(r)=rows.next()?{
        let body:Value=serde_json::from_str(&r.get::<_,String>(19)?)?;
        let f=&body["fields"];
        let mut fees=serde_json::Map::new();
        for k in ["fee","creator_fee","lp_fee","protocol_fee","coin_creator_fee","cashback","buyback_fee","user_quote_amount_in","user_quote_amount_out","quote_amount_in","quote_amount_out","quote_amount"]{
            if let Some(v)=f.get(k){fees.insert(k.to_owned(),v.clone());}
        }
        emit(out,json!({"type":"trade","eventKey":r.get::<_,String>(0)?,"wallet":r.get::<_,String>(1)?,"mint":r.get::<_,String>(2)?,"pair":r.get::<_,String>(3)?,
            "side":r.get::<_,String>(4)?,"slot":r.get::<_,i64>(5)?,"chainAt":r.get::<_,i64>(6)?,"receivedAt":r.get::<_,i64>(7)?,"receiptId":r.get::<_,i64>(8)?,
            "ordinal":r.get::<_,i64>(9)?,"baseRaw":r.get::<_,String>(10)?,"quoteRaw":r.get::<_,String>(11)?,"quoteSymbol":r.get::<_,String>(12)?,
            "grossUsd":r.get::<_,Option<f64>>(13)?,"oraclePublished":r.get::<_,Option<i64>>(14)?,"priceKind":r.get::<_,String>(15)?,"signature":r.get::<_,String>(16)?,
            "program":r.get::<_,String>(17)?,"name":r.get::<_,String>(18)?,"payload":body["payload"],"eventUser":f["user"],"eventMint":f["mint"],
            "eventBase":if r.get::<_,String>(17)?=="pumpfun"{&f["token_amount"]}else if r.get::<_,String>(4)?=="buy"{&f["base_amount_out"]}else{&f["base_amount_in"]},
            "eventQuote":if r.get::<_,String>(17)?=="pumpfun"{&f["quote_amount"]}else if r.get::<_,String>(4)?=="buy"{&f["quote_amount_in"]}else{&f["quote_amount_out"]},
            "feeFields":fees}))?;emitted+=1;
    }}
    if emitted!=count{return Err("frozen population mismatch".into());}
    tx.commit()?;emit(out,json!({"type":"end","canonicalRows":emitted,"launchRows":launches,"checkpointHash":hash}))?;Ok(())
}
fn native(dir:&Path,after:i64,through:i64,hash:&str,out:&mut impl Write)->Result<()>{
    if after<0||through<=after||through-after>1_000_000{return Err("invalid native receipt span".into());}
    let reader=Reader::open(dir)?;
    if through>reader.high_water()?||reader.hash_at(through)?.as_deref()!=Some(hash){return Err("native cutoff hash mismatch".into());}
    emit(out,json!({"type":"header","phase":"RUST.5-WALLET-NATIVE-1","afterExclusive":after,"throughInclusive":through,"checkpointHash":hash}))?;
    let(mut cursor,mut native_rows,mut refused)=(after,0_i64,0_i64);
    while cursor<through{
        let rows=reader.receipts_after(cursor)?;
        if rows.is_empty(){return Err("evidence ended early".into());}
        for rec in rows.into_iter().take_while(|r|r.id<=through){
            if rec.id!=cursor+1{return Err("evidence discontinuity".into());}
            cursor=rec.id;
            if !matches!(rec.kind.as_str(),"transaction_detail"|"native_full_transaction"|"wallet_reconciliation_transaction"){continue;}
            let raw:Value=serde_json::from_slice(rec.raw.as_deref().ok_or("missing native raw receipt")?)?;
            let tx=&raw["rawTransaction"];
            let sig=rec.signature.as_deref();let slot=rec.slot.as_deref().and_then(|s|s.parse::<i64>().ok());
            if sig.is_none()||slot.is_none()||tx["transaction"]["signatures"][0].as_str()!=sig||tx["slot"].as_i64()!=slot||tx["meta"].get("err").is_none(){
                refused+=1;emit(out,json!({"type":"refused","receiptId":rec.id,"receiptHash":rec.hash,"reason":"NATIVE_IDENTITY_OR_STATUS_UNAVAILABLE"}))?;continue;
            }
            native_rows+=1;emit(out,json!({"type":"transaction","receiptId":rec.id,"receiptHash":rec.hash,"signature":sig,"slot":slot,"transaction":tx}))?;
        }
    }
    emit(out,json!({"type":"end","receiptsScanned":cursor-after,"nativeRows":native_rows,"refused":refused,"checkpointHash":hash}))?;Ok(())
}
fn main()->Result<()>{
    let args:Vec<String>=std::env::args().skip(1).collect();let mut out=io::BufWriter::new(io::stdout().lock());
    match args.first().map(String::as_str){
        Some("snapshot") if args.len()==3||args.len()==5=>{
            let prior=if args.len()==5{Some((args[3].parse()?,args[4].as_str()))}else{None};
            snapshot(Path::new(&args[1]),args[2].parse()?,prior,&mut out)?;
        }
        Some("native") if args.len()==5=>native(Path::new(&args[1]),args[2].parse()?,args[3].parse()?,&args[4],&mut out)?,
        _=>return Err("usage: meme-wallet-evidence snapshot DIRECTORY MAX_ROWS [PRIOR_CURSOR PRIOR_HASH] | native DIRECTORY AFTER THROUGH HASH".into()),
    }
    out.flush()?;Ok(())
}
