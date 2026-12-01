//! RUST.7A-C: exact integer constant-product research, no transaction quotes.
//! Native reserve/event evidence only; explicit hypotheses about event timing.
use serde_json::{json,Value};
use rusqlite::{Connection,OpenFlags,params};
use std::{collections::{BTreeMap,HashMap},io::{self,Write},path::Path,time::{SystemTime,UNIX_EPOCH}};
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
const MAX_ROWS:usize=200_000;
const MAX_AGE:i64=300_000;
const SIZES:[u64;4]=[1,10,100,500];

#[derive(Clone,Copy,Debug)]
struct Reserves{x:u64,y:u64,real_base:u64,real_quote:u64}
fn uint(v:&Value,k:&str)->Option<u64>{v.get(k)?.as_str()?.parse().ok()}
fn ceil_div(n:u128,d:u128)->Option<u128>{
    if d==0{return None;}
    Some(n/d+u128::from(n%d!=0))
}
fn gross_buy(r:Reserves,b:u64)->Option<u64>{
    if b==0||r.x==0||r.y==0||b>=r.x||b>r.real_base{return None;}
    let q=u64::try_from(ceil_div(u128::from(r.y)*u128::from(b),u128::from(r.x-b))?).ok()?;
    r.y.checked_add(q)?;r.real_quote.checked_add(q)?;
    Some(q)
}
fn gross_sell(r:Reserves,b:u64)->Option<u64>{
    if b==0||r.x==0||r.y==0{return None;}
    let denominator=r.x.checked_add(b)?;
    r.real_base.checked_add(b)?;
    let q=u64::try_from(u128::from(r.y)*u128::from(b)/u128::from(denominator)).ok()?;
    (q>0&&q<=r.real_quote).then_some(q)
}
fn view(r:Reserves)->Value{
    json!({"effectiveBaseRaw":r.x.to_string(),"effectiveQuoteRaw":r.y.to_string(),
        "realBaseRaw":r.real_base.to_string(),"realQuoteRaw":r.real_quote.to_string()})
}
fn scenarios(r:Reserves)->Vec<Value>{
    SIZES.into_iter().map(|bps|{
        let b=(u128::from(r.x)*u128::from(bps)/10000) as u64;
        let buy=gross_buy(r,b);let sell=gross_sell(r,b);
        json!({"baseReserveBps":bps,"baseAmountRaw":b.to_string(),
            "grossBuyQuoteRaw":buy.map(|n|n.to_string()),"grossSellQuoteRaw":sell.map(|n|n.to_string()),
            "buyImpactBps":buy.map(|q|(q as f64*r.x as f64/(b as f64*r.y as f64)-1.0)*10000.0),
            "sellImpactBps":sell.map(|q|(1.0-q as f64*r.x as f64/(b as f64*r.y as f64))*10000.0)})
    }).collect()
}
fn reserves(f:&Value,kind:&str,side:&str,b:u64,q:u64)->Option<(Reserves,Reserves,&'static str)>{
    if kind=="CURVE_RESERVE_MARK"{
        let post=Reserves{x:uint(f,"virtual_token_reserves")?,y:uint(f,"virtual_quote_reserves")?,
            real_base:uint(f,"real_token_reserves")?,real_quote:uint(f,"real_quote_reserves")?};
        // Candidate reconstruction only: test whether observed gross amounts
        // agree with the post-trade reserve hypothesis. No assumed fee-free fill.
        let pre=if side=="buy"{Reserves{x:post.x.checked_add(b)?,y:post.y.checked_sub(q)?,
            real_base:post.real_base.checked_add(b)?,real_quote:post.real_quote.checked_sub(q)?}}
        else if side=="sell"{Reserves{x:post.x.checked_sub(b)?,y:post.y.checked_add(q)?,
            real_base:post.real_base.checked_sub(b)?,real_quote:post.real_quote.checked_add(q)?}}
        else{return None;};
        if pre.x==0||pre.y==0||post.x==0||post.y==0{return None;}
        Some((pre,post,"CURVE_RECONSTRUCTED_PRE_FROM_REPORTED_POST"))
    }else if kind=="AMM_EXECUTION_PRICE"{
        let x=uint(f,"pool_base_token_reserves")?;
        let raw=uint(f,"pool_quote_token_reserves")?;
        let offset=f.get("virtual_quote_reserves")?.as_str()?.parse::<i128>().ok()?;
        let y=u64::try_from(i128::from(raw).checked_add(offset)?).ok()?;
        if x==0||y==0{return None;}
        let pre=Reserves{x,y,real_base:x,real_quote:raw};
        // Do not manufacture a post-state from uncertain LP fee retention.
        Some((pre,pre,"AMM_REPORTED_PRE_EVENT_RESERVES"))
    }else{None}
}
fn fees(f:&Value,kind:&str,side:&str)->Value{
    let names:&[&str]=if kind=="CURVE_RESERVE_MARK"{
        &["fee_basis_points","fee","creator_fee_basis_points","creator_fee","cashback_fee_basis_points","cashback","buyback_fee_basis_points","buyback_fee","holder_rewards_bps","holder_rewards","creator_fee_unclaimed","quote_transfer_fee","block0_fee"]
    }else{&["lp_fee_basis_points","lp_fee","protocol_fee_basis_points","protocol_fee","coin_creator_fee_basis_points","coin_creator_fee","cashback_fee_basis_points","cashback","buyback_fee_basis_points","buyback_fee","holder_rewards_bps","holder_rewards","creator_fee_unclaimed"]};
    let fields:BTreeMap<_,_>=names.iter().map(|k|(*k,f.get(*k).cloned().unwrap_or(Value::Null))).collect();
    let user=if kind=="AMM_EXECUTION_PRICE"{uint(f,if side=="buy"{"user_quote_amount_in"}else{"user_quote_amount_out"})}else{None};
    json!({"nativeFields":fields,"observedUserQuoteRaw":user.map(|n|n.to_string()),
        "feeScheduleVerified":false,"allInCostVerified":false})
}
fn main()->Result<()>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=1{return Err("usage: meme-liquidity-research DIRECTORY".into());}
    let path=Path::new(&a[0]).join("meme-token-v1.sqlite");
    if !path.is_file()||path.is_symlink(){return Err("unsafe or missing index".into());}
    let mut db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA query_only=ON;")?;
    let app:i64=db.query_row("PRAGMA application_id",[],|r|r.get(0))?;
    let version:i64=db.query_row("PRAGMA user_version",[],|r|r.get(0))?;
    if app!=0x4d525535||version!=6{return Err("canonical v6 required".into());}
    let tx=db.transaction()?;
    let (cursor,hash):(i64,String)=tx.query_row("SELECT cursor,hash FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    let rowid:i64=tx.query_row("SELECT coalesce(max(rowid),0) FROM trade",[],|r|r.get(0))?;
    let at:i64=tx.query_row("SELECT coalesce(max(received),0) FROM trade",[],|r|r.get(0))?;
    if at<=0{return Err("no observed canonical trades".into());}
    let wall=i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis())?;
    if at>wall{return Err("future canonical receipt clock".into());}
    let mut counts=BTreeMap::<String,u64>::new();
    let mut latest=HashMap::<(String,String,String,String),Value>::new();
    let mut n=0_usize;
    let mut out=io::BufWriter::new(io::stdout().lock());
    {
        let mut stmt=tx.prepare("SELECT t.key,t.mint,t.pair,t.quote_symbol,t.price_kind,t.side,t.base_raw,t.quote_raw,t.chain_at,t.received,t.slot,t.receipt_id,t.ordinal,e.body
          FROM trade t JOIN event e ON e.key=t.key WHERE t.chain_at>?1 AND t.chain_at<=?2 AND t.received<=?2 AND t.rowid<=?3 AND t.receipt_id<=?4
          ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT ?5")?;
        let mut rows=stmt.query(params![at-MAX_AGE,at,rowid,cursor,(MAX_ROWS+1) as i64])?;
        while let Some(row)=rows.next()?{
            n+=1;if n>MAX_ROWS{return Err("research row budget exceeded; discard incomplete JSONL".into());}
            let key:String=row.get(0)?;let mint:String=row.get(1)?;let pair:String=row.get(2)?;let quote:String=row.get(3)?;
            let kind:String=row.get(4)?;let side:String=row.get(5)?;let base:String=row.get(6)?;let amount:String=row.get(7)?;
            let chain:i64=row.get(8)?;let received:i64=row.get(9)?;let slot:i64=row.get(10)?;let receipt:i64=row.get(11)?;let ordinal:i64=row.get(12)?;
            let body:Value=serde_json::from_str(&row.get::<_,String>(13)?)?;let f=&body["fields"];
            let b=base.parse::<u64>()?;let q=amount.parse::<u64>()?;
            let series=(mint.clone(),pair.clone(),quote.clone(),kind.clone());
            let mut observation=json!({"type":"RESERVE_SERIES","mint":mint,"pair":pair,"quoteSymbol":quote,"priceKind":kind,
                "eventKey":key,"receiptId":receipt,"slot":slot,"ordinal":ordinal,"chainAtMs":chain,"receivedAtMs":received,
                "side":side,"observedBaseRaw":base,"observedQuoteRaw":amount,"scenarios":[],"executionReady":false,
                "feeEvidence":fees(f,&kind,&side)});
            if let Some((pre,state,basis))=reserves(f,&kind,&side,b,q){
                let expected=if side=="buy"{gross_buy(pre,b)}else{gross_sell(pre,b)};
                let error=expected.map(|v|v.abs_diff(q));
                let label=match error{Some(0)=>"EXACT_GROSS_MATCH",Some(1)=>"ONE_RAW_UNIT_DIFFERENCE",Some(_)=>"GROSS_MISMATCH",None=>"MODEL_OUTSIDE_RESERVE_BOUNDS"};
                *counts.entry(format!("{kind}:{label}")).or_default()+=1;
                observation["reserveBasis"]=json!(basis);
                observation["preTradeReserves"]=view(pre);
                observation["scenarioReserves"]=view(state);
                observation["historicalGrossModel"]=json!({"predictedQuoteRaw":expected.map(|v|v.to_string()),"absoluteErrorRaw":error.map(|v|v.to_string()),"classification":label});
                observation["scenarios"]=json!(scenarios(state));
            }else{
                *counts.entry(format!("{kind}:RESERVE_EVIDENCE_UNAVAILABLE")).or_default()+=1;
                observation["reserveBasis"]=json!("UNAVAILABLE");
            }
            // Include newest observation even if unavailable; never silently
            // substitute an older, apparently better state.
            latest.insert(series,observation);
        }
    }
    // Pair-series only. Never combine pre-event reserves and later vault balances.
    let mut series:Vec<_>=latest.into_iter().collect();series.sort_by(|a,b|a.0.cmp(&b.0));
    for (_,mut v) in series{
        if v["priceKind"]=="AMM_EXECUTION_PRICE"{
            let pool=v["pair"].as_str().unwrap_or_default();
            let vault=tx.query_row("SELECT receipt_id,slot,received,base_raw,quote_raw FROM vault_history WHERE pool=?1 AND received<=?2 AND receipt_id<=?3 ORDER BY received DESC,slot DESC,receipt_id DESC LIMIT 1",
                params![pool,at,cursor],|r|Ok(json!({"receiptId":r.get::<_,i64>(0)?,"slot":r.get::<_,i64>(1)?,"receivedAtMs":r.get::<_,i64>(2)?,"baseRaw":r.get::<_,String>(3)?,"quoteRaw":r.get::<_,String>(4)?})));
            v["separateVaultWitness"]=match vault{Ok(x)=>x,Err(rusqlite::Error::QueryReturnedNoRows)=>Value::Null,Err(e)=>return Err(e.into())};
        }
        writeln!(out,"{v}")?;
    }
    let count:u64=counts.values().sum();
    if count!=n as u64{return Err("row reconciliation failed".into());}
    writeln!(out,"{}",json!({"type":"SUMMARY","phase":"RUST.7A-C","rules":"INTEGER_GROSS_V1","projectionCursor":cursor,
        "checkpointHash":hash,"canonicalRowid":rowid,"asOfMs":at,"wallClockMs":wall,"marketAgeMs":wall-at,"lookbackMs":MAX_AGE,
        "tradeRows":n,"historicalGrossCounts":counts,"coverageComplete":false,"executionReady":false,
        "feeScheduleVerified":false,"scope":"HISTORICAL_RESERVE_RESEARCH_ONLY"}))?;
    out.flush()?;tx.rollback()?;Ok(())
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn exact_gross_and_real_caps(){
        let r=Reserves{x:1000,y:1000,real_base:100,real_quote:50};
        assert_eq!(gross_buy(r,10),Some(11));assert_eq!(gross_sell(r,10),Some(9));
        assert_eq!(gross_buy(r,101),None);assert_eq!(gross_sell(r,100),None);
        assert_eq!(gross_buy(r,0),None);
    }
    #[test]fn rejects_overflow_and_virtual_liquidity(){
        let r=Reserves{x:u64::MAX,y:u64::MAX,real_base:u64::MAX,real_quote:u64::MAX};
        assert_eq!(gross_sell(r,1),None);assert_eq!(gross_buy(r,1),None);
        let r=Reserves{x:1000,y:1000,real_base:1000,real_quote:0};
        assert_eq!(gross_sell(r,10),None);
    }
    #[test]fn signed_virtual_quote(){
        let f=json!({"pool_base_token_reserves":"1000","pool_quote_token_reserves":"500","virtual_quote_reserves":"-100"});
        let (r,_,_)=reserves(&f,"AMM_EXECUTION_PRICE","buy",1,1).unwrap();
        assert_eq!(r.y,400);assert_eq!(r.real_quote,500);
        let f=json!({"pool_base_token_reserves":"1000","pool_quote_token_reserves":"500","virtual_quote_reserves":"-501"});
        assert!(reserves(&f,"AMM_EXECUTION_PRICE","buy",1,1).is_none());
    }
}
