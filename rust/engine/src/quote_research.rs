//! Read-only conditional quote research. Not an executable or live fee quote.
use crate::{liquidity,sequential_research::{self,State,Step,Routing}};
use serde::Deserialize;
use serde_json::{json,Value};
use std::path::Path;
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
const MAX_AGE_MS:i64=5000;
#[derive(Debug,Clone,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Query{
    pub mint:String,pub pool:String,pub side:String,pub amount_raw:String,pub rates:String,pub routing:String,
    pub as_of_ms:Option<i64>,
}
fn inputs(q:&Query)->Option<(u64,[u64;4],Routing)>{
    if crate::token_identity::key(&q.mint).is_none()||crate::token_identity::key(&q.pool).is_none()||
       !matches!(q.side.as_str(),"buy_budget"|"sell_base")||q.amount_raw.len()>20||q.rates.len()>24||
       q.as_of_ms.is_some_and(|t|t<300_000||t>crate::tokens::now()){return None;}
    let amount=q.amount_raw.parse::<u64>().ok()?;
    if amount==0||amount.to_string()!=q.amount_raw{return None;}
    let rates:[u64;4]=q.rates.split(',').map(str::parse::<u64>).collect::<std::result::Result<Vec<_>,_>>().ok()?.try_into().ok()?;
    if rates.iter().try_fold(0u64,|s,x|s.checked_add(*x))?>=10_000{return None;}
    let routing=match q.routing.as_str(){"external"=>Routing::External,"retained-no-buyback" if rates[3]==0=>Routing::RetainedNoBuyback,_=>return None};
    Some((amount,rates,routing))
}
pub fn valid_query(q:&Query)->bool{inputs(q).is_some()}
fn single(s:State,r:[u64;4],route:Routing,step:Step)->Option<Value>{
    let v=sequential_research::simulate(s,r,route,&[step])?;
    (v["status"]=="COMPLETE_CANDIDATE").then_some(v)
}
fn payment(v:&Value)->Option<u64>{v["steps"][0]["operation"]["paymentRaw"].as_str()?.parse().ok()}
fn buy_budget(s:State,r:[u64;4],route:Routing,budget:u64)->Option<(u64,Value)>{
    // Positive standard buy cost and checked state bounds are monotone in base size.
    // The upper endpoint excludes exhausting the entire base vault.
    let(mut lo,mut hi)=(0,s.base.checked_sub(1)?);
    while lo<hi{
        let mid=lo+(hi-lo).div_ceil(2);
        if single(s,r,route,Step::Buy(mid)).and_then(|v|payment(&v)).is_some_and(|p|p<=budget){lo=mid;}
        else{hi=mid-1;}
    }
    if lo==0{return None;}
    let v=single(s,r,route,Step::Buy(lo))?;
    (payment(&v)?<=budget).then_some((lo,v))
}
fn unavailable(reason:&str)->Value{
    json!({"status":reason,"quote":null,"executionReady":false,"feeScheduleVerified":false,
        "feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"coverageComplete":false})
}
fn estimate(q:&Query,anchor:&Value,asof:i64)->Value{
    let Some((amount,rates,route))=inputs(q)else{return unavailable("INVALID_QUERY");};
    if anchor["mint"]!=q.mint||anchor["pool"]!=q.pool{return unavailable("ACCOUNT_IDENTITY_MISMATCH");}
    let Some(received)=anchor["receivedAtMs"].as_i64()else{return unavailable("ACCOUNT_TIME_UNAVAILABLE");};
    let Some(age)=asof.checked_sub(received)else{return unavailable("ACCOUNT_TIME_UNAVAILABLE");};
    if !(0..=MAX_AGE_MS).contains(&age){return unavailable("ACCOUNT_WITNESS_OUTSIDE_RESEARCH_AGE_LIMIT");}
    let Some(s)=State::from_candidate(anchor)else{return unavailable("UNSUPPORTED_ACCOUNT_WITNESS");};
    let result=if q.side=="buy_budget"{buy_budget(s,rates,route,amount)}
        else{single(s,rates,route,Step::Sell(amount)).map(|v|(amount,v))};
    let Some((base,v))=result else{return unavailable("NO_SUPPORTED_CONDITIONAL_AMOUNT");};
    let Some(p)=payment(&v)else{return unavailable("PAYMENT_UNAVAILABLE");};
    let unused=if q.side=="buy_budget"{Some((amount-p).to_string())}else{None};
    json!({"status":"CONDITIONAL_RESEARCH_QUOTE","quote":{"side":q.side,"requestedRaw":q.amount_raw,
        "baseAmountRaw":base.to_string(),"scopedPaymentRaw":p.to_string(),"unusedBudgetRaw":unused,
        "quoteSymbol":anchor["quoteSymbol"],"scenario":v},
        "executionReady":false,"feeScheduleVerified":false,"feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"coverageComplete":false})
}
pub fn read(directory:&Path,q:Query)->Result<Option<Value>>{
    if !valid_query(&q){return Err("invalid quote research query".into());}
    let Some(v)=liquidity::read_at(directory,liquidity::Query{mint:q.mint.clone()},q.as_of_ms)?else{return Ok(None);};
    let asof=v["asOfMs"].as_i64().ok_or("missing as-of")?;
    let anchor=v["accountReserveCandidates"]["accounts"].as_array().and_then(|a|a.iter().find(|w|w["pool"]==q.pool));
    let mut out=anchor.map_or_else(||unavailable("ACCOUNT_WITNESS_UNAVAILABLE"),|w|estimate(&q,w,asof));
    out["phase"]="RUST.7I.3A".into();out["asOfMs"]=asof.into();out["retrospective"]=q.as_of_ms.is_some().into();
    out["projectionCursor"]=v["projectionCursor"].clone();out["checkpointHash"]=v["checkpointHash"].clone();
    out["accountAnchor"]=anchor.cloned().unwrap_or(Value::Null);
    out["accountMaxAgeMs"]=MAX_AGE_MS.into();
    out["feeAssumptionSource"]="CALLER_SUPPLIED_EFFECTIVE_RATES_AND_ROUTING".into();
    out["limitations"]=json!(["Research only; no current fee schedule, actual spendable balance, wallet inventory, transaction costs or token extension checks.",
        "Buy budget selects a standard base-amount buy under the conditional model, not a protocol exact-input instruction.",
        "Five-second receipt age is a research screen relative to as-of, not proof of bank freshness or continuous execution.",
        "No transaction construction, RPC simulation, signing or submission."]);
    Ok(Some(out))
}
#[cfg(test)]
mod tests{
    use super::*;
    fn s()->State{State{base:1000,quote:1000,protocol:100,creator:50,offset:200}}
    fn q()->Query{Query{mint:crate::token_identity::SOL.into(),pool:crate::token_identity::USDC.into(),side:"buy_budget".into(),
        amount_raw:"100".into(),rates:"20,93,0,0".into(),routing:"external".into(),as_of_ms:None}}
    fn anchor()->Value{json!({"mint":crate::token_identity::SOL,"pool":crate::token_identity::USDC,
        "status":"CONDITIONAL_ACCOUNT_RESERVE_CANDIDATE","sameRpcResponseContext":true,"quoteSymbol":"SOL",
        "rawBaseVault":"1000","rawQuoteVault":"1000","protocolCounterRaw":"100","creatorCounterRaw":"50",
        "virtualQuoteOffsetRaw":"200","effectiveQuoteRaw":"1200","rawLessBothCountersHypothesis":"850","receivedAtMs":10000})}
    #[test]fn maximal_budget_matches_exhaustive(){
        for route in [Routing::External,Routing::RetainedNoBuyback]{
            for budget in [1,10,100,1000,10000]{
                let rates=[20,93,50,0];
                let best=(1..s().base).filter(|b|single(s(),rates,route,Step::Buy(*b)).and_then(|v|payment(&v)).is_some_and(|p|p<=budget)).max();
                assert_eq!(buy_budget(s(),rates,route,budget).map(|(b,_)|b),best);
            }
        }
    }
    #[test]fn fresh_anchor_and_exact_budget(){
        let v=estimate(&q(),&anchor(),15000);
        assert_eq!(v["status"],"CONDITIONAL_RESEARCH_QUOTE");
        assert_eq!(v["executionReady"],false);
        let p=v["quote"]["scopedPaymentRaw"].as_str().unwrap().parse::<u64>().unwrap();
        let u=v["quote"]["unusedBudgetRaw"].as_str().unwrap().parse::<u64>().unwrap();
        assert_eq!(p+u,100);
    }
    #[test]fn stale_future_and_wrong_pool_rejected(){
        assert_eq!(estimate(&q(),&anchor(),15001)["quote"],Value::Null);
        assert_eq!(estimate(&q(),&anchor(),9999)["quote"],Value::Null);
        let mut a=anchor();a["pool"]="wrong".into();
        assert_eq!(estimate(&q(),&a,10000)["status"],"ACCOUNT_IDENTITY_MISMATCH");
    }
    #[test]fn sell_cap_and_invalid_parameters(){
        let mut q=q();q.side="sell_base".into();q.amount_raw="10000".into();
        assert_eq!(estimate(&q,&anchor(),10000)["quote"],Value::Null);
        q.amount_raw="0".into();assert!(!valid_query(&q));
        q.amount_raw="100".into();q.routing="retained-no-buyback".into();q.rates="20,93,0,1".into();
        assert!(!valid_query(&q));
    }
}
