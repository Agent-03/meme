//! Conditional, sequential AMM research. Fixed effective rates, no execution.
use crate::amm_economics::{self,Reserves};
use serde_json::{json,Value};
pub const LIMIT:usize=32;
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub struct State{pub base:u64,pub quote:u64,pub protocol:u64,pub creator:u64,pub offset:i128}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Routing{External,RetainedNoBuyback}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum Step{Buy(u64),Sell(u64),SweepProtocol(u64),SweepCreator(u64)}
impl State{
    pub fn from_candidate(v:&Value)->Option<Self>{
        if v["status"]!="CONDITIONAL_ACCOUNT_RESERVE_CANDIDATE"||v["sameRpcResponseContext"]!=true||
            !matches!(v["quoteSymbol"].as_str(),Some("SOL"|"USDC")){return None;}
        let raw=|k:&str|v[k].as_str()?.parse::<u64>().ok();
        let s=Self{base:raw("rawBaseVault")?,quote:raw("rawQuoteVault")?,protocol:raw("protocolCounterRaw")?,
            creator:raw("creatorCounterRaw")?,offset:v["virtualQuoteOffsetRaw"].as_str()?.parse().ok()?};
        let (effective,adjusted)=s.bounds()?;
        if raw("effectiveQuoteRaw")?!=effective||raw("rawLessBothCountersHypothesis")?!=adjusted{return None;}
        Some(s)
    }
    fn bounds(self)->Option<(u64,u64)>{
        let y=u64::try_from(i128::from(self.quote).checked_add(self.offset)?).ok()?;
        let a=self.quote.checked_sub(self.protocol.checked_add(self.creator)?)?;
        (self.base>0&&y>0).then_some((y,a))
    }
    fn view(self)->Value{
        let (y,a)=self.bounds().expect("validated state");
        json!({"baseRaw":self.base.to_string(),"rawQuote":self.quote.to_string(),"protocolCounterRaw":self.protocol.to_string(),
            "creatorCounterRaw":self.creator.to_string(),"virtualOffsetRaw":self.offset.to_string(),
            "effectiveQuoteRaw":y.to_string(),"adjustedQuoteHypothesisRaw":a.to_string()})
    }
}
fn rates_ok(r:[u64;4],routing:Routing)->bool{
    r.iter().try_fold(0u64,|s,x|s.checked_add(*x)).is_some_and(|s|s<10_000)
        && (routing==Routing::External||r[3]==0)
}
fn advance(s:State,step:Step,r:[u64;4],routing:Routing)->Option<(State,Value,i128,i128)>{
    let (y,adjusted)=s.bounds()?;
    if !rates_ok(r,routing){return None;}
    let mut n=s;
    match step{
        Step::SweepProtocol(amount)|Step::SweepCreator(amount)=>{
            if amount==0{return None;}
            if matches!(step,Step::SweepProtocol(_)){n.protocol=n.protocol.checked_sub(amount)?;}
            else{n.creator=n.creator.checked_sub(amount)?;}
            n.quote=n.quote.checked_sub(amount)?;
            n.offset=n.offset.checked_add(i128::from(amount))?;
            if n.bounds()? != (y,adjusted){return None;}
            Some((n,json!({"kind":if matches!(step,Step::SweepProtocol(_)){"SWEEP_PROTOCOL"}else{"SWEEP_CREATOR"},
                "amountRaw":amount.to_string(),"userTradeCashflowRaw":null}),0,0))
        }
        Step::Buy(b)|Step::Sell(b)=>{
            let buy=matches!(step,Step::Buy(_));
            let st=Reserves{x:s.base,y,rb:s.base,rq:s.quote};
            let v=amm_economics::calculate(st,r,b,0,buy,if buy{"buy"}else{"sell"})?;
            // Additional deliberately restrictive research cap, not an executable amount.
            if !buy&&(v.gross>adjusted||v.payment==0){return None;}
            let [lp,protocol,creator,_cashback]=v.fees;
            let (dp,dc)=if routing==Routing::External{(0,0)}else{(protocol,creator)};
            let movement=if routing==Routing::External{
                if buy{v.gross.checked_add(lp)?}else{v.gross.checked_sub(lp)?}
            }else{v.payment};
            n.base=if buy{s.base.checked_sub(b)?}else{s.base.checked_add(b)?};
            n.quote=if buy{s.quote.checked_add(movement)?}else{s.quote.checked_sub(movement)?};
            n.protocol=s.protocol.checked_add(dp)?;
            n.creator=s.creator.checked_add(dc)?;
            n.offset=s.offset.checked_sub(i128::from(dp)+i128::from(dc))?;
            let (ny,na)=n.bounds()?;
            // In both candidate routing cases, price reserve and adjusted reserve
            // move by gross +/- LP. Retained fees change raw vault and offset.
            let delta=if buy{i128::from(v.gross)+i128::from(lp)}else{-i128::from(v.gross)+i128::from(lp)};
            if i128::from(ny)-i128::from(y)!=delta||i128::from(na)-i128::from(adjusted)!=delta{return None;}
            let quote_flow=if buy{-i128::from(v.payment)}else{i128::from(v.payment)};
            let base_flow=if buy{i128::from(b)}else{-i128::from(b)};
            Some((n,json!({"kind":if buy{"BUY"}else{"SELL"},"baseRaw":b.to_string(),"grossQuoteRaw":v.gross.to_string(),
                "feeAmountsRaw":v.fees.map(|x|x.to_string()),"paymentRaw":v.payment.to_string(),
                "userTradeCashflowRaw":quote_flow.to_string(),"baseFlowRaw":base_flow.to_string()}),quote_flow,base_flow))
        }
    }
}
pub fn simulate(initial:State,r:[u64;4],routing:Routing,steps:&[Step])->Option<Value>{
    initial.bounds()?;
    if steps.is_empty()||steps.len()>LIMIT||!rates_ok(r,routing){return None;}
    let mut state=initial;let mut rows=Vec::new();let(mut quote_flow,mut base_flow)=(0i128,0i128);
    let mut rejected=None;
    for (i,&step) in steps.iter().enumerate(){
        let Some((next,detail,q,b))=advance(state,step,r,routing)else{rejected=Some(i);break;};
        quote_flow=quote_flow.checked_add(q)?;base_flow=base_flow.checked_add(b)?;
        rows.push(json!({"index":i,"before":state.view(),"operation":detail,"after":next.view()}));
        state=next;
    }
    Some(json!({"scope":"HYPOTHETICAL_SEQUENTIAL_AMM_STANDARD_BASE_AMOUNT","status":if rejected.is_none(){"COMPLETE_CANDIDATE"}else{"STOPPED_AT_UNSUPPORTED_STEP"},
        "routingHypothesis":match routing{Routing::External=>"EXTERNAL_FEES",Routing::RetainedNoBuyback=>"RETAINED_FEES_NO_BUYBACK_NO_CASHBACK"},
        "effectiveRatesBps":r,"feeOrder":["lp","protocol","creator","cashback"],"requestedSteps":steps.len(),"completedSteps":rows.len(),
        "firstRejectedIndex":rejected,"initial":initial.view(),"final":state.view(),"steps":rows,
        "cumulativeUserTradeQuoteFlowRaw":quote_flow.to_string(),"cumulativeUserTradeBaseFlowRaw":base_flow.to_string(),
        "feeScheduleVerified":false,"feeLiabilitiesVerified":false,"spendableQuoteVerified":false,"executionReady":false,"coverageComplete":false,
        "limitations":["Caller-specified constant effective fee rates; not current or independently verified rates.",
            "Standard base-amount swap arithmetic only. No exact-input, buyback, boost, dynamic rate or external market activity.",
            "Raw-minus-counters cap and routing/offset transitions are conditional hypotheses. No token extension or wallet balance verification.",
            "Trade flows exclude gas, tips, rent, external routes and inventory valuation; not realized profit. A rejected step stops the sequence."]}))
}
#[cfg(test)]
mod tests{
    use super::*;
    fn state()->State{State{base:1000,quote:1000,protocol:100,creator:50,offset:200}}
    #[test]fn sequential_not_same_state(){
        let v=simulate(state(),[0;4],Routing::External,&[Step::Buy(100),Step::Buy(100),Step::Sell(200)]).unwrap();
        assert_eq!(v["steps"][0]["operation"]["grossQuoteRaw"],"134");
        assert_eq!(v["steps"][1]["operation"]["grossQuoteRaw"],"167");
        assert_eq!(v["steps"][2]["operation"]["grossQuoteRaw"],"300");
        assert_eq!(v["cumulativeUserTradeQuoteFlowRaw"],"-1");assert_eq!(v["cumulativeUserTradeBaseFlowRaw"],"0");
    }
    #[test]fn routes_have_same_pricing_and_adjusted_state(){
        let rates=[20,93,50,0];
        let a=advance(state(),Step::Buy(100),rates,Routing::External).unwrap().0;
        let b=advance(state(),Step::Buy(100),rates,Routing::RetainedNoBuyback).unwrap().0;
        assert_eq!(a.bounds(),b.bounds());assert!(b.quote>a.quote);assert!(b.protocol>a.protocol);assert!(b.creator>a.creator);
    }
    #[test]fn sweep_preserves_both_reserves(){
        let s=state();let (n,_,_,_)=advance(s,Step::SweepCreator(50),[0;4],Routing::External).unwrap();
        assert_eq!(n.bounds(),s.bounds());assert_eq!(n.creator,0);assert_eq!(n.offset,250);
        assert!(advance(s,Step::SweepCreator(51),[0;4],Routing::External).is_none());
    }
    #[test]fn caps_and_stop_without_mutation(){
        let s=state();
        assert!(advance(s,Step::Sell(10_000),[0;4],Routing::External).is_none());
        let v=simulate(s,[0;4],Routing::External,&[Step::Buy(1000),Step::Buy(1)]).unwrap();
        assert_eq!(v["completedSteps"],0);assert_eq!(v["firstRejectedIndex"],0);assert_eq!(v["initial"],v["final"]);
        assert!(simulate(s,[0,0,0,1],Routing::RetainedNoBuyback,&[Step::Buy(1)]).is_none());
    }
    #[test]fn bounds_and_budget(){
        assert!(simulate(state(),[10_000,0,0,0],Routing::External,&[Step::Buy(1)]).is_none());
        assert!(simulate(state(),[0;4],Routing::External,&[Step::Buy(1);LIMIT+1]).is_none());
        assert!(simulate(State{offset:i128::MAX,..state()},[0;4],Routing::External,&[Step::Buy(1)]).is_none());
        assert!(simulate(State{protocol:1001,..state()},[0;4],Routing::External,&[Step::Buy(1)]).is_none());
    }
}
