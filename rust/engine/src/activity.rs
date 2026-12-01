//! RUST.6B: exact observed canonical activity at a single read snapshot.
//! No trading, monitoring classification, priority or recovery changes.
use rusqlite::{params,Connection,OptionalExtension};
use serde::{Deserialize,Serialize};
use std::{collections::{BTreeMap,HashSet},path::Path,time::Instant};
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
const WINDOWS:[(&str,i64);9]=[("1s",1000),("5s",5000),("15s",15000),("30s",30000),("1m",60000),("5m",300000),("15m",900000),("30m",1800000),("1h",3600000)];
const MAX_PAGE:usize=20;
const MAX_ROWS:usize=200_000;
#[derive(Default,Deserialize)]
pub struct Query{pub mint:Option<String>,pub after:Option<String>,pub limit:Option<usize>}
pub fn valid_query(q:&Query)->bool{
    q.mint.as_ref().is_none_or(|m|crate::token_identity::key(m).is_some())
        &&q.after.as_ref().is_none_or(|m|crate::token_identity::key(m).is_some())
        &&!(q.mint.is_some()&&q.after.is_some())&&q.limit.is_none_or(|n|(1..=MAX_PAGE).contains(&n))
}
#[derive(Debug)]
struct Trade{chain:i64,wallet:String,buy:bool,quote:String,pair:String,kind:String,mark:f64,usd:Option<f64>,quote_raw:u64,base_raw:u64}
#[derive(Default,Serialize)]
#[serde(rename_all="camelCase")]
struct Flow{buys:u64,sells:u64,buy_quote_raw:String,sell_quote_raw:String,buy_base_raw:String,sell_base_raw:String}
#[derive(Default)]
struct RawFlow{buys:u64,sells:u64,buy_quote:u128,sell_quote:u128,buy_base:u128,sell_base:u128}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct Price{
    samples:usize,series_comparable:bool,pair:Option<String>,quote_symbol:Option<String>,price_kind:Option<String>,
    first_mark:Option<f64>,last_mark:Option<f64>,low_mark:Option<f64>,high_mark:Option<f64>,change_pct:Option<f64>,
    log_return_stddev:Option<f64>,ordering_verified:bool,
}
fn price(rows:&[&Trade])->Price{
    let first=rows.first();let last=rows.last();
    let comparable=first.is_some_and(|a|rows.iter().all(|b|a.pair==b.pair&&a.quote==b.quote&&a.kind==b.kind&&b.mark.is_finite()&&b.mark>0.0));
    let anchor=first.filter(|_|comparable);let end=last.filter(|_|comparable);
    let change_pct=if rows.len()>=2{anchor.zip(end).map(|(a,b)|(b.mark/a.mark-1.0)*100.0).filter(|v|v.is_finite())}else{None};
    let log_return_stddev=if comparable&&rows.len()>=3{
        let logs:Vec<_>=rows.windows(2).map(|p|p[1].mark.ln()-p[0].mark.ln()).collect();
        let mean=logs.iter().sum::<f64>()/logs.len() as f64;
        let sd=(logs.iter().map(|r|(r-mean).powi(2)).sum::<f64>()/(logs.len()-1) as f64).sqrt();
        sd.is_finite().then_some(sd)
    }else{None};
    Price{samples:rows.len(),series_comparable:comparable,pair:anchor.map(|v|v.pair.clone()),quote_symbol:anchor.map(|v|v.quote.clone()),
        price_kind:anchor.map(|v|v.kind.clone()),first_mark:anchor.map(|v|v.mark),last_mark:end.map(|v|v.mark),
        low_mark:if comparable{rows.iter().map(|v|v.mark).reduce(f64::min)}else{None},
        high_mark:if comparable{rows.iter().map(|v|v.mark).reduce(f64::max)}else{None},
        change_pct,log_return_stddev,ordering_verified:false}
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct Window{
    span_ms:i64,trades:usize,buys:u64,sells:u64,trades_per_second:f64,prior_trades:usize,trade_rate_delta_per_second:f64,trade_rate_ratio:Option<f64>,
    unique_wallets:usize,unique_buyers:usize,unique_sellers:usize,wallets_on_both_sides:usize,prior_unique_wallets:usize,
    returning_wallets:usize,new_to_prior_window_wallets:usize,wallet_retention:Option<f64>,
    unpriced_trades:usize,prior_unpriced_trades:usize,observed_buy_usd:f64,observed_sell_usd:f64,observed_volume_usd:f64,
    buy_usd:Option<f64>,sell_usd:Option<f64>,volume_usd:Option<f64>,net_usd:Option<f64>,prior_volume_usd:Option<f64>,
    volume_delta_usd:Option<f64>,volume_ratio:Option<f64>,
    trades_under_1_usd:usize,trades_under_5_usd:usize,buys_at_least_5_usd:usize,sells_at_least_5_usd:usize,
    active_one_second_buckets:usize,observed_second_fraction:f64,max_observed_intertrade_gap_ms:Option<i64>,
    by_quote:BTreeMap<String,Flow>,price:Price,
}
fn window(rows:&[Trade],asof:i64,span:i64)->Window{
    // Disjoint equal-length intervals (start,end], not overlapping endpoints.
    let boundary=asof-span;
    let current:Vec<_>=rows.iter().filter(|t|t.chain>boundary&&t.chain<=asof).collect();
    let prior:Vec<_>=rows.iter().filter(|t|t.chain>boundary-span&&t.chain<=boundary).collect();
    let mut wallets=HashSet::new();let mut buyers=HashSet::new();let mut sellers=HashSet::new();
    let mut prior_wallets=HashSet::new();let mut buckets=HashSet::new();
    let mut flow=BTreeMap::<String,RawFlow>::new();
    let(mut buy,mut sell,mut missing,mut prior_missing)=(0_u64,0_u64,0_usize,0_usize);
    let(mut buy_usd,mut sell_usd,mut prior_usd)=(0.0,0.0,0.0);
    let(mut under1,mut under5,mut buy5,mut sell5)=(0,0,0,0);
    for t in &current{
        wallets.insert(t.wallet.as_str());buckets.insert((asof-t.chain)/1000);
        let f=flow.entry(t.quote.clone()).or_default();
        if t.buy{buy+=1;buyers.insert(t.wallet.as_str());f.buys+=1;f.buy_quote+=u128::from(t.quote_raw);f.buy_base+=u128::from(t.base_raw);}
        else{sell+=1;sellers.insert(t.wallet.as_str());f.sells+=1;f.sell_quote+=u128::from(t.quote_raw);f.sell_base+=u128::from(t.base_raw);}
        if let Some(v)=t.usd{
            if t.buy{buy_usd+=v;buy5+=usize::from(v>=5.0);}else{sell_usd+=v;sell5+=usize::from(v>=5.0);}
            under1+=usize::from(v<1.0);under5+=usize::from(v<5.0);
        }else{missing+=1;}
    }
    for t in &prior{
        prior_wallets.insert(t.wallet.as_str());if let Some(v)=t.usd{prior_usd+=v;}else{prior_missing+=1;}
    }
    let returning=wallets.intersection(&prior_wallets).count();
    let total=buy_usd+sell_usd;let volume=(missing==0).then_some(total);let prior_volume=(prior_missing==0).then_some(prior_usd);
    let seconds=span as f64/1000.0;
    let gap=current.windows(2).map(|p|p[1].chain-p[0].chain).max();
    Window{span_ms:span,trades:current.len(),buys:buy,sells:sell,trades_per_second:current.len() as f64/seconds,
        prior_trades:prior.len(),trade_rate_delta_per_second:(current.len() as f64-prior.len() as f64)/seconds,
        trade_rate_ratio:(!prior.is_empty()).then(||current.len() as f64/prior.len() as f64),
        unique_wallets:wallets.len(),unique_buyers:buyers.len(),unique_sellers:sellers.len(),wallets_on_both_sides:buyers.intersection(&sellers).count(),
        prior_unique_wallets:prior_wallets.len(),returning_wallets:returning,new_to_prior_window_wallets:wallets.len()-returning,
        wallet_retention:(!prior_wallets.is_empty()).then(||returning as f64/prior_wallets.len() as f64),
        unpriced_trades:missing,prior_unpriced_trades:prior_missing,observed_buy_usd:buy_usd,observed_sell_usd:sell_usd,observed_volume_usd:total,
        buy_usd:(missing==0).then_some(buy_usd),sell_usd:(missing==0).then_some(sell_usd),volume_usd:volume,
        net_usd:(missing==0).then_some(buy_usd-sell_usd),prior_volume_usd:prior_volume,
        volume_delta_usd:volume.zip(prior_volume).map(|(a,b)|a-b),
        volume_ratio:volume.zip(prior_volume).filter(|(_,b)|*b>0.0).map(|(a,b)|a/b).filter(|v|v.is_finite()),
        trades_under_1_usd:under1,trades_under_5_usd:under5,buys_at_least_5_usd:buy5,sells_at_least_5_usd:sell5,
        active_one_second_buckets:buckets.len(),observed_second_fraction:buckets.len() as f64/seconds,max_observed_intertrade_gap_ms:gap,
        by_quote:flow.into_iter().map(|(k,f)|(k,Flow{buys:f.buys,sells:f.sells,buy_quote_raw:f.buy_quote.to_string(),sell_quote_raw:f.sell_quote.to_string(),buy_base_raw:f.buy_base.to_string(),sell_base_raw:f.sell_base.to_string()})).collect(),
        price:price(&current)}
}
#[derive(Clone,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Context{
    pub collection_ready:bool,pub connected:bool,pub coverage_gaps:u64,pub last_gap_at_ms:Option<u64>,pub last_market_at_ms:Option<u64>,
    pub hot_healthy:bool,pub hot_seeded:bool,pub capacity_evictions:u64,
    pub source_high_water_before_query:i64,pub sampled_at_ms:i64,
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct TokenActivity{
    mint:String,monitoring_state:String,registered_at_ms:i64,registration_cursor:i64,identity_source:Option<String>,launch_at_ms:Option<i64>,
    last_observed_trade_at_ms:Option<i64>,observed_trade_silence_ms:Option<i64>,last_canonical_seen_at_ms:Option<i64>,
    observation_state:&'static str,identity_evidence_available:bool,quote_supported:Option<bool>,
    windows:BTreeMap<&'static str,Window>,coverage_complete:bool,retirement_eligible:bool,
}
struct Registration{
    monitoring:String,
    registered:i64,
    registration:i64,
    source:Option<String>,
    launch:Option<i64>,
    last_seen:Option<i64>,
    quote:Option<String>,
}
fn read_token(db:&Connection,mint:String,asof:i64,rowid:i64,remaining:&mut usize)->Result<TokenActivity>{
    let Registration{monitoring,registered,registration,source,launch,last_seen,quote}=
        db.query_row("SELECT r.monitoring_state,r.registered_at_ms,r.registration_cursor,t.identity_source,t.launch_at,t.last_seen,t.quote FROM lifecycle_registry r LEFT JOIN token t ON t.mint=r.mint WHERE r.mint=?1",[&mint],
        |r|Ok(Registration{monitoring:r.get(0)?,registered:r.get(1)?,registration:r.get(2)?,source:r.get(3)?,launch:r.get(4)?,last_seen:r.get(5)?,quote:r.get(6)?}))?;
    let last:Option<i64>=db.query_row("SELECT max(chain_at) FROM trade WHERE mint=?1 AND chain_at<=?2 AND rowid<=?3",params![mint,asof,rowid],|r|r.get(0))?;
    let mut stmt=db.prepare_cached("SELECT chain_at,wallet,side,quote_symbol,pair,price_kind,price_quote,usd,quote_raw,base_raw FROM trade
        WHERE mint=?1 AND chain_at>?2 AND chain_at<=?3 AND rowid<=?4 ORDER BY chain_at,slot,receipt_id,ordinal,key LIMIT ?5")?;
    let mut query=stmt.query(params![mint,asof-7_200_000,asof,rowid,*remaining+1])?;
    let mut rows=Vec::new();
    while let Some(r)=query.next()?{
        if *remaining==0{return Err("activity query row budget exceeded; no partial statistics returned".into());}
        *remaining-=1;
        let side:String=r.get(2)?;if !["buy","sell"].contains(&side.as_str()){return Err("invalid canonical trade side".into());}
        let usd:Option<f64>=r.get(7)?;let mark:f64=r.get(6)?;
        if usd.is_some_and(|v|!v.is_finite()||v<0.0)||!mark.is_finite()||mark<=0.0{return Err("invalid canonical price".into());}
        rows.push(Trade{chain:r.get(0)?,wallet:r.get(1)?,buy:side=="buy",quote:r.get(3)?,pair:r.get(4)?,kind:r.get(5)?,mark,usd,
            quote_raw:r.get::<_,String>(8)?.parse()?,base_raw:r.get::<_,String>(9)?.parse()?});
    }
    let observation_state=match last{None=>"NO_CANONICAL_TRADE_OBSERVED",Some(t) if t>asof-300_000=>"TRADES_OBSERVED_LAST_5M",Some(t) if t>asof-3_600_000=>"NO_TRADES_OBSERVED_5M",Some(_)=>"NO_TRADES_OBSERVED_1H"};
    let windows=WINDOWS.into_iter().map(|(key,span)|(key,window(&rows,asof,span))).collect();
    let identity_evidence_available=matches!(source.as_deref(),Some("NATIVE_CREATE_EVENT"|"VERIFIED_ACCOUNT_READ"));
    Ok(TokenActivity{mint,monitoring_state:monitoring,registered_at_ms:registered,registration_cursor:registration,identity_source:source,launch_at_ms:launch,
        last_observed_trade_at_ms:last,observed_trade_silence_ms:last.map(|t|asof-t),last_canonical_seen_at_ms:last_seen.filter(|t|*t>0),
        observation_state,identity_evidence_available,quote_supported:quote.as_deref().map(|q|crate::token_identity::quote(q).is_some()),
        windows,coverage_complete:false,retirement_eligible:false})
}
pub fn read(directory:&Path,q:Query,context:Context)->Result<Option<serde_json::Value>>{
    let started=Instant::now();
    let mut db=crate::lifecycle::open_read(directory)?;let tx=db.transaction()?;
    let cursor:i64=tx.query_row("SELECT cursor FROM checkpoint WHERE id=1",[],|r|r.get(0))?;
    let rowid:i64=tx.query_row("SELECT coalesce(max(rowid),0) FROM trade",[],|r|r.get(0))?;
    let asof=crate::tokens::now();
    let limit=q.limit.unwrap_or(10);
    let keys:Vec<String>=if let Some(mint)=q.mint{
        let key=tx.query_row("SELECT mint FROM lifecycle_registry WHERE mint=?1",[mint],|r|r.get(0)).optional()?;
        let Some(key)=key else{return Ok(None);};vec![key]
    }else{
        let mut stmt=tx.prepare("SELECT mint FROM lifecycle_registry WHERE mint>?1 ORDER BY mint LIMIT ?2")?;
        let rows=stmt.query_map(params![q.after.unwrap_or_default(),limit+1],|r|r.get(0))?.collect::<rusqlite::Result<Vec<_>>>()?;rows
    };
    let mut remaining=MAX_ROWS;
    let more=keys.len()>limit;
    let tokens=keys.into_iter().take(limit).map(|mint|read_token(&tx,mint,asof,rowid,&mut remaining)).collect::<Result<Vec<_>>>()?;
    let next=if more{tokens.last().map(|t|t.mint.clone())}else{None};
    tx.commit()?;
    Ok(Some(serde_json::json!({"phase":"RUST.6B","scope":"OBSERVED_CANONICAL_ACTIVITY","asOfMs":asof,"projectionCursor":cursor,"canonicalRowid":rowid,
        "context":context,"tokens":tokens,"nextAfter":next,"rowsRead":MAX_ROWS-remaining,"rowBudget":MAX_ROWS,
        "queryMs":started.elapsed().as_secs_f64()*1000.0,"coverageComplete":false,"executionReady":false,"monitoringClassificationEnabled":false})))
}
#[cfg(test)]
mod tests{
    use super::*;
    fn trade(chain:i64,wallet:&str,buy:bool,usd:Option<f64>,mark:f64)->Trade{
        Trade{chain,wallet:wallet.into(),buy,quote:"SOL".into(),pair:"p".into(),kind:"CURVE_RESERVE_MARK".into(),mark,usd,quote_raw:3,base_raw:2}
    }
    #[test]
    fn disjoint_boundaries_and_returning_wallets(){
        let rows=[trade(0,"x",true,Some(1.0),1.0),trade(1000,"a",true,Some(2.0),1.0),
            trade(1001,"a",true,Some(5.0),1.0),trade(2000,"b",false,Some(2.0),2.0)];
        let w=window(&rows,2000,1000);
        assert_eq!((w.trades,w.prior_trades,w.returning_wallets,w.new_to_prior_window_wallets),(2,1,1,1));
        assert_eq!(w.wallet_retention,Some(1.0));assert_eq!(w.volume_ratio,Some(3.5));
        assert_eq!(w.net_usd,Some(3.0));assert_eq!(w.by_quote["SOL"].buy_quote_raw,"3");
        assert_eq!(w.active_one_second_buckets,1);assert_eq!(w.price.change_pct,Some(100.0));
    }
    #[test]
    fn unknown_price_and_zero_baseline_are_not_invented(){
        let rows=[trade(2000,"a",true,None,1.0)];
        let w=window(&rows,2000,1000);
        assert_eq!(w.volume_usd,None);assert_eq!(w.volume_ratio,None);assert_eq!(w.trade_rate_ratio,None);
        assert_eq!(w.wallet_retention,None);assert_eq!(w.price.change_pct,None);assert_eq!(w.unpriced_trades,1);
        let empty=window(&[],2000,1000);assert_eq!(empty.volume_usd,Some(0.0));assert_eq!(empty.price.first_mark,None);
    }
    #[test]
    fn canonical_silence_is_not_registry_last_seen_and_budget_is_exact(){
        let db=Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE lifecycle_registry(mint TEXT PRIMARY KEY,monitoring_state TEXT,registered_at_ms INTEGER,registration_cursor INTEGER);
            CREATE TABLE token(mint TEXT PRIMARY KEY,identity_source TEXT,launch_at INTEGER,last_seen INTEGER,quote TEXT);
            CREATE TABLE trade(key TEXT,mint TEXT,chain_at INTEGER,wallet TEXT,side TEXT,quote_symbol TEXT,pair TEXT,price_kind TEXT,price_quote REAL,usd REAL,quote_raw TEXT,base_raw TEXT,slot INTEGER,receipt_id INTEGER,ordinal INTEGER);
            INSERT INTO lifecycle_registry VALUES('a','UNCLASSIFIED',100,1),('b','UNCLASSIFIED',100,1);
            INSERT INTO token VALUES('a','NATIVE_CREATE_EVENT',100,8000000,'11111111111111111111111111111111');
            INSERT INTO trade VALUES('k','a',1000000,'w','buy','SOL','p','CURVE_RESERVE_MARK',1.0,2.0,'3','2',1,1,0);
            INSERT INTO trade VALUES('late','a',7999000,'w','buy','SOL','p','CURVE_RESERVE_MARK',1.0,2.0,'3','2',2,1,0);").unwrap();
        let mut budget=1;
        let a=read_token(&db,"a".into(),8000000,1,&mut budget).unwrap();
        assert_eq!(a.last_observed_trade_at_ms,Some(1000000));assert_eq!(a.last_canonical_seen_at_ms,Some(8000000));
        assert_eq!(a.observed_trade_silence_ms,Some(7000000));assert_eq!(a.observation_state,"NO_TRADES_OBSERVED_1H");
        assert_eq!(a.windows["1h"].trades,0);assert_eq!(budget,0);assert!(!a.retirement_eligible);
        let b=read_token(&db,"b".into(),8000000,2,&mut budget).unwrap();
        assert_eq!(b.last_observed_trade_at_ms,None);assert_eq!(b.observed_trade_silence_ms,None);
        assert_eq!(b.observation_state,"NO_CANONICAL_TRADE_OBSERVED");
        assert!(read_token(&db,"a".into(),8000000,2,&mut budget).is_err());
    }
    #[test]
    fn mixed_price_marks_and_volatility(){
        let mut rows=[trade(1001,"a",true,Some(1.0),1.0),trade(1500,"a",true,Some(1.0),2.0),trade(2000,"a",true,Some(1.0),1.0)];
        let w=window(&rows,2000,1000);assert!((w.price.log_return_stddev.unwrap()-2_f64.sqrt()*2_f64.ln()).abs()<1e-12);
        rows[1].kind="AMM_EXECUTION_PRICE".into();
        let w=window(&rows,2000,1000);assert!(!w.price.series_comparable);assert_eq!(w.price.change_pct,None);
    }
}
