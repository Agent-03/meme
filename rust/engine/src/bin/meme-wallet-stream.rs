//! Category 5 compact projection stream. No new database or raw evidence export.
use meme_storage::archive::live::{EvidenceRead,Reader};
use rusqlite::{Connection,OpenFlags,params};
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},io::{self,Write},path::Path,time::{Duration,SystemTime,UNIX_EPOCH,Instant}};
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
fn emit(out:&mut impl Write,v:&Value)->Result<()>{serde_json::to_writer(&mut *out,v)?;writeln!(out)?;Ok(())}
fn now()->Result<i64>{Ok(i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())?)}
fn amount(s:&str)->Result<u64>{let n=s.parse::<u64>()?;if n==0||n.to_string()!=s{return Err("invalid canonical raw amount".into());}Ok(n)}
#[derive(Default)]
struct Flow{events:u64,base:u128,quote:u128}
fn main()->Result<()>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    if args.len()!=3&&args.len()!=6{return Err("usage: meme-wallet-stream DIRECTORY MAX_ROWS NATIVE_SPAN [COHORT_JSON PRIOR_CURSOR PRIOR_HASH]".into());}
    let dir=Path::new(&args[0]);let max=args[1].parse::<i64>()?;let span=args[2].parse::<i64>()?;
    if !(1..=20_000_000).contains(&max)||!(1..=1_000_000).contains(&span){return Err("invalid row/receipt budget".into());}
    let selected=if args.len()==6{
        let v:Value=serde_json::from_reader(std::fs::File::open(&args[3])?)?;
        let mut set=BTreeSet::new();
        for w in v["wallets"].as_array().ok_or("invalid cohort")?{
            let k=w["wallet"].as_str().ok_or("invalid wallet")?;
            if k.len()>44||bs58::decode(k).into_vec()?.len()!=32||!set.insert(k.to_owned()){return Err("invalid or duplicate cohort wallet".into());}
        }
        if set.is_empty()||set.len()>64{return Err("invalid cohort size".into());}Some(set)
    }else{None};
    let path=dir.join("meme-token-v1.sqlite");
    if !std::fs::symlink_metadata(&path)?.file_type().is_file(){return Err("unsafe projection path".into());}
    let mut db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA temp_store=FILE; PRAGMA cache_size=-131072;")?;
    if db.pragma_query_value(None,"application_id",|r|r.get::<_,i64>(0))?!=1297241397||!(5..=6).contains(&db.pragma_query_value(None,"user_version",|r|r.get::<_,i64>(0))?){return Err("wrong projection schema".into());}
    let tx=db.transaction()?;
    let(cursor,hash,source):(i64,String,String)=tx.query_row("SELECT cursor,hash,source FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let reader=Reader::open(dir)?;
    if cursor<=0||reader.hash_at(cursor)?.as_deref()!=Some(hash.as_str()){return Err("source checkpoint mismatch".into());}
    if selected.is_some(){
        let old=args[4].parse::<i64>()?;
        if old<=0||old>cursor||reader.hash_at(old)?.as_deref()!=Some(args[5].as_str()){return Err("prior checkpoint mismatch".into());}
    }
    let(count,rowid,max_slot):(i64,i64,i64)=tx.query_row("SELECT count(*),coalesce(max(rowid),0),coalesce(max(slot),0) FROM trade",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    if count<=0||count>max{return Err(format!("canonical population {count} exceeds configured budget {max} or is empty").into());}
    let after=(cursor-span).max(0);
    let asof=now()?;
    let started=Instant::now();
    let mut out=io::BufWriter::with_capacity(256*1024,io::stdout().lock());
    emit(&mut out,&json!({"type":"header","phase":"RUST.5-WALLET-STREAM-1","cursor":cursor,"checkpointHash":hash,"source":source,"asOfMs":asof,"canonicalRows":count,"canonicalRowid":rowid,"maxSlot":max_slot,"nativeAfterExclusive":after,"archiveHighWater":reader.high_water()?,"selection":if selected.is_some(){"FROZEN_COHORT"}else{"ALL_CANONICAL_WALLETS"},"coverageComplete":false}))?;
    out.flush()?;
    // Only causal, independently identified CreateEvent witnesses; conflicting
    // launch rows are withheld by the consumer. No token first-seen substitution.
    let mut launches=0_u64;
    {let mut q=tx.prepare("SELECT key,receipt_id,slot,chain_at,received,json_extract(body,'$.fields.mint') FROM event WHERE program='pumpfun' AND name='CreateEvent' AND state='IDENTITY' AND receipt_id<=?1 ORDER BY receipt_id,ordinal")?;
    let mut rows=q.query([cursor])?;while let Some(r)=rows.next()?{
        emit(&mut out,&json!({"type":"launch","eventKey":r.get::<_,String>(0)?,"receiptId":r.get::<_,i64>(1)?,"slot":r.get::<_,i64>(2)?,"chainAt":r.get::<_,i64>(3)?,"receivedAt":r.get::<_,i64>(4)?,"mint":r.get::<_,String>(5)?}))?;launches+=1;
    }}
    // Fresh marks only. No full mint-wide secondary materialization.
    let mut marks=0_u64;
    {let mut q=tx.prepare("SELECT key,mint,quote_symbol,slot,chain_at,received,base_raw,quote_raw FROM trade WHERE chain_at BETWEEN ?1 AND ?2 AND received BETWEEN ?1 AND ?2 AND receipt_id<=?3")?;
    let mut rows=q.query(params![asof-120000,asof,cursor])?;while let Some(r)=rows.next()?{
        let base:String=r.get(6)?;let quote:String=r.get(7)?;amount(&base)?;amount(&quote)?;
        emit(&mut out,&json!({"type":"mark","eventKey":r.get::<_,String>(0)?,"mint":r.get::<_,String>(1)?,"quoteSymbol":r.get::<_,String>(2)?,"slot":r.get::<_,i64>(3)?,"chainAt":r.get::<_,i64>(4)?,"receivedAt":r.get::<_,i64>(5)?,"baseRaw":base,"quoteRaw":quote}))?;marks+=1;
    }}
    eprintln!("wallet stream: {launches} launch witnesses, {marks} fresh marks; sorting compact source rows");
    let filter=selected.as_ref().map_or(String::new(),|s|format!(" AND t.wallet IN ({})",s.iter().map(|_|"?").collect::<Vec<_>>().join(",")));
    // No event body is selected into the large sort. Fetch body only for the
    // bounded native witness window via the primary key, after the sort.
    let sql=format!("SELECT t.rowid,t.key,t.wallet,t.mint,t.pair,t.side,t.slot,t.chain_at,t.received,t.receipt_id,t.ordinal,t.base_raw,t.quote_raw,t.quote_symbol,t.usd,t.oracle_published,t.price_kind,e.signature,e.program,e.name,e.state,e.receipt_id,e.slot,e.ordinal,e.chain_at,e.received FROM trade t LEFT JOIN event e ON t.key=e.key WHERE t.rowid<=? AND t.receipt_id<=?{filter} ORDER BY t.wallet,t.slot,t.key");
    let mut bound:Vec<rusqlite::types::Value>=vec![rowid.into(),cursor.into()];
    if let Some(s)=&selected{bound.extend(s.iter().cloned().map(Into::into));}
    let mut totals=BTreeMap::<String,Flow>::new();let mut digest=Sha256::new();
    let(mut n,mut wallets,mut recent)=(0_u64,0_u64,0_u64);
    let mut last_wallet=String::new();
    {let mut q=tx.prepare(&sql)?;let mut bodyq=tx.prepare("SELECT body FROM event WHERE key=?1")?;
    let mut rows=q.query(rusqlite::params_from_iter(bound.iter()))?;
    while let Some(r)=rows.next()?{
        let wallet:String=r.get(2)?;let event_key:String=r.get(1)?;let mint:String=r.get(3)?;let side:String=r.get(5)?;let sym:String=r.get(13)?;
        let(slot,chain,received,receipt,ordinal):(i64,i64,i64,i64,i64)=(r.get(6)?,r.get(7)?,r.get(8)?,r.get(9)?,r.get(10)?);
        let state:Option<String>=r.get(20)?;
        if state.as_deref()!=Some("TRADE")||r.get::<_,i64>(21)?!=receipt||r.get::<_,i64>(22)?!=slot||r.get::<_,i64>(23)?!=ordinal||r.get::<_,i64>(24)?!=chain||r.get::<_,i64>(25)?!=received||chain<=0||received<=0||slot<0||ordinal<0||receipt<=0{return Err("canonical event linkage mismatch".into());}
        if !matches!(sym.as_str(),"SOL"|"USDC")||!matches!(side.as_str(),"buy"|"sell"){return Err("unknown side or quote".into());}
        let base:String=r.get(11)?;let quote:String=r.get(12)?;let a=amount(&base)?;let b=amount(&quote)?;
        let usd:Option<f64>=r.get(14)?;let oracle:Option<i64>=r.get(15)?;
        if usd.is_some_and(|v|!v.is_finite()||v<0.0||oracle.is_none_or(|p|p>chain||p<0)){return Err("noncausal USD projection".into());}
        let program:String=r.get(18)?;let name:String=r.get(19)?;
        if !(program=="pumpfun"&&name=="TradeEvent"||program=="pumpswap"&&name==if side=="buy"{"BuyEvent"}else{"SellEvent"}){return Err("unsupported event".into());}
        let signature:String=r.get(17)?;
        let mut v=json!({"type":"trade","rowid":r.get::<_,i64>(0)?,"eventKey":event_key,"wallet":wallet,"mint":mint,"pair":r.get::<_,String>(4)?,"side":side,"slot":slot,"chainAt":chain,"receivedAt":received,"receiptId":receipt,"ordinal":ordinal,"baseRaw":base,"quoteRaw":quote,"quoteSymbol":sym,"grossUsd":usd,"oraclePublished":oracle,"priceKind":r.get::<_,String>(16)?,"signature":signature,"program":program,"name":name});
        // A stable digest excludes window-dependent native payload attachment.
        digest.update(serde_json::to_vec(&v)?);digest.update(b"\n");
        if receipt>after{
            let raw:String=bodyq.query_row([&event_key],|row|row.get(0))?;
            let body:Value=serde_json::from_str(&raw)?;let f=&body["fields"];
            let (bk,qk)=if program=="pumpfun"{("token_amount","quote_amount")}else if side=="buy"{("base_amount_out","quote_amount_in")}else{("base_amount_in","quote_amount_out")};
            if f["user"]!=wallet||f[bk]!=base||f[qk]!=quote||(program=="pumpfun"&&f["mint"]!=mint)||body["payload"].as_str().is_none(){return Err("native-window event payload mismatch".into());}
            v["payload"]=body["payload"].clone();recent+=1;
        }
        if wallet!=last_wallet{wallets+=1;last_wallet=wallet;}
        let f=totals.entry(format!("{sym}:{side}")).or_default();f.events+=1;f.base+=u128::from(a);f.quote+=u128::from(b);
        emit(&mut out,&v)?;n+=1;
        if n%100000==0{out.flush()?;eprintln!("wallet stream: {n}/{count} canonical trades, {wallets} wallets, {:.1}s",started.elapsed().as_secs_f64());}
    }}
    if selected.is_none()&&n!=count as u64{return Err("full source population mismatch".into());}
    let totals:BTreeMap<_,_>=totals.into_iter().map(|(k,v)|(k,json!({"events":v.events,"base":v.base.to_string(),"quote":v.quote.to_string()}))).collect();
    tx.commit()?;
    emit(&mut out,&json!({"type":"end","checkpointHash":hash,"canonicalRows":n,"wallets":wallets,"launchRows":launches,"markRows":marks,"nativeWindowRows":recent,"rawFlows":totals,"compactSourceSha256":hex::encode(digest.finalize()),"elapsedSeconds":started.elapsed().as_secs_f64()}))?;
    out.flush()?;Ok(())
}
