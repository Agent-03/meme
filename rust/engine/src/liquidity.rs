//! Production observed liquidity intelligence. No order construction or execution.
mod deterioration;
mod migration;
use rusqlite::{params,OptionalExtension};
use serde::Deserialize;
use crate::amm_economics as amm;
use serde_json::{json,Value};
use std::{collections::BTreeMap,path::Path,time::Instant};
type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
const AUTHORITY:&str="BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s";
const CURVE:&str="CURVE_RESERVE_MARK";
const AMM:&str="AMM_EXECUTION_PRICE";
const LIMIT:usize=20_000;
const WINDOW:i64=300_000;
#[derive(Deserialize)]
pub struct Query{pub mint:String}
pub fn valid_query(q:&Query)->bool{crate::token_identity::key(&q.mint).is_some()}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Reserves{x:u64,y:u64,rb:u64,rq:u64}
impl Reserves{
    fn view(self)->Value{json!({"effectiveBaseRaw":self.x.to_string(),"effectiveQuoteRaw":self.y.to_string(),"realBaseRaw":self.rb.to_string(),"quoteBoundRaw":self.rq.to_string()})}
}
fn raw(f:&Value,k:&str)->Option<u64>{f.get(k)?.as_str()?.parse().ok()}
fn reserves(f:&Value,kind:&str)->Option<Reserves>{
    let r=if kind==CURVE{Reserves{x:raw(f,"virtual_token_reserves")?,y:raw(f,"virtual_quote_reserves")?,rb:raw(f,"real_token_reserves")?,rq:raw(f,"real_quote_reserves")?}}
    else if kind==AMM{
        let r=amm::reserves(f)?;Reserves{x:r.x,y:r.y,rb:r.rb,rq:r.rq}
    }else{return None;};
    (r.x>0&&r.y>0).then_some(r)
}
fn gross(r:Reserves,b:u64,buy:bool)->Option<u64>{
    if b==0||r.x==0||r.y==0{return None;}
    let n=u128::from(r.y)*u128::from(b);
    if buy{
        if b>r.rb||b>=r.x{return None;}
        let q=u64::try_from(n.div_ceil(u128::from(r.x-b))).ok()?;
        r.y.checked_add(q)?;r.rq.checked_add(q)?;Some(q)
    }else{
        let q=u64::try_from(n/u128::from(r.x.checked_add(b)?)).ok()?;
        r.rb.checked_add(b)?;
        (q>0&&q<=r.rq).then_some(q)
    }
}
fn capacity(r:Reserves)->u64{
    if r.rq==0||r.x==0||r.y==0{return 0;}
    let mut hi=u64::MAX-r.x.max(r.rb);
    let lim=u128::from(r.rq)+1;
    if u128::from(r.y)>lim{
        let cap=(lim*u128::from(r.x)-1)/(u128::from(r.y)-lim);
        hi=hi.min(u64::try_from(cap).unwrap_or(u64::MAX));
    }
    if gross(r,hi,false).is_some(){hi}else{0}
}
fn fees(q:u64,rates:&[u64])->Option<u64>{
    rates.iter().try_fold(0_u64,|total,r|total.checked_add(u64::try_from((u128::from(q)*u128::from(*r)).div_ceil(10_000)).ok()?))
}
fn buy_cost(r:Reserves,b:u64,rates:&[u64])->Option<(u64,u64)>{
    let q=gross(r,b,true)?;Some((q,q.checked_add(fees(q,rates)?)?))
}
fn max_base(r:Reserves,budget:u64,rates:&[u64])->u64{
    let(mut lo,mut hi)=(0,r.rb.min(r.x.saturating_sub(1)));
    while lo<hi{
        let mid=lo+(hi-lo).div_ceil(2);
        if buy_cost(r,mid,rates).is_some_and(|(_,cost)|cost<=budget){lo=mid;}else{hi=mid-1;}
    }lo
}
fn dec(v:Option<u64>)->Option<String>{v.map(|n|n.to_string())}
fn scenario(r:Reserves,budget:u64,buy_rates:&[u64],sell_rates:&[u64])->Value{
    let b=max_base(r,budget,buy_rates);let p=buy_cost(r,b,buy_rates);
    let q=gross(r,b,false);let net=q.and_then(|q|q.checked_sub(fees(q,sell_rates)?)).filter(|q|*q>0);
    json!({"budgetRaw":budget.to_string(),"baseAmountRaw":b.to_string(),"grossBuyRaw":dec(p.map(|p|p.0)),
        "conditionalBuyCostRaw":dec(p.map(|p|p.1)),"unusedBudgetRaw":(budget-p.map_or(0,|p|p.1)).to_string(),
        "sameStateGrossSaleRaw":dec(q.filter(|_|net.is_some())),"sameStateNetSaleRaw":dec(net)})
}
#[derive(Debug)]
struct Trade{key:String,pair:String,quote:String,kind:String,side:String,wallet:String,chain:i64,received:i64,slot:i64,receipt:i64,base:u64,amount:u64,fields:Value}
fn agent(t:&Trade)->bool{
    t.kind==CURVE&&t.wallet==AUTHORITY&&t.fields["user"]==AUTHORITY&&t.fields["mayhem_mode"]==true
        &&["fee","creator_fee","fee_basis_points","creator_fee_basis_points"].iter().all(|k|raw(&t.fields,k)==Some(0))
}
fn rates(t:&Trade)->Option<Vec<u64>>{
    let f=&t.fields;
    let names:&[&str]=if t.kind==CURVE{
        if t.wallet==AUTHORITY||t.wallet.is_empty()||f["user"]!=t.wallet||!f["mayhem_mode"].is_boolean()
            ||raw(f,"quote_transfer_fee")!=Some(0)||raw(f,"block0_fee")!=Some(0){return None;}
        &["fee_basis_points","creator_fee_basis_points"]
    }else if t.kind==AMM{return amm::rates(f).map(|r|r.to_vec());}else{return None;};
    let r=names.iter().map(|k|raw(f,k)).collect::<Option<Vec<_>>>()?;
    let total=r.iter().try_fold(0_u64,|a,b|a.checked_add(*b))?;
    (total<=10_000&&(t.kind!=CURVE||total>0)).then_some(r)
}
fn fee_witness(rows:&[Trade],last:&Trade,side:&str)->Option<(Value,Vec<u64>)>{
    rows.iter().rev().filter(|t|t.side==side&&t.received<=last.received&&t.receipt<=last.receipt&&(t.slot<last.slot||t.key==last.key)
        &&(last.kind!=CURVE||t.fields["mayhem_mode"]==last.fields["mayhem_mode"])
        &&(last.kind!=AMM||(last.fields["coin_creator"].as_str().is_some_and(|s|!s.is_empty())&&t.fields["coin_creator"]==last.fields["coin_creator"])))
        .find_map(|t|{let r=rates(t)?;Some((json!({"eventKey":t.key,"receiptId":t.receipt,"slot":t.slot,"ratesBps":r}),r))})
}
#[derive(Default)]
struct Flow{buys:u64,sells:u64,buy_quote:u128,sell_quote:u128,buy_base:u128,sell_base:u128}
impl Flow{
    fn add(&mut self,t:&Trade){
        if t.side=="buy"{self.buys+=1;self.buy_quote+=u128::from(t.amount);self.buy_base+=u128::from(t.base);}
        else{self.sells+=1;self.sell_quote+=u128::from(t.amount);self.sell_base+=u128::from(t.base);}
    }
    fn view(&self)->Value{json!({"buys":self.buys,"sells":self.sells,"buyQuoteRaw":self.buy_quote.to_string(),"sellQuoteRaw":self.sell_quote.to_string(),"buyBaseRaw":self.buy_base.to_string(),"sellBaseRaw":self.sell_base.to_string()})}
}
// Observed temporal associations only, never an inferred intention or causal effect.
fn booster(rows:&[Trade])->Value{
    let mut prior:Option<(i64,Reserves)>=None;
    let mut before_prior:Option<(i64,Reserves)>=None;
    let mut last_agent_buy:Option<(i64,i64)>=None;
    let mut after_decline=0_u64;let mut after_real_decline=0_u64;
    let mut comparable=0_u64;let mut follow_buys=0_u64;
    let mut follow_wallets=std::collections::BTreeSet::new();
    for t in rows{
        if agent(t)&&t.side=="buy"{
            if let (Some((s0,r0)),Some((s1,r1)))=(before_prior,prior){
                if s0<s1&&s1<t.slot{
                    comparable+=1;
                    if u128::from(r1.y)*u128::from(r0.x)<u128::from(r0.y)*u128::from(r1.x){after_decline+=1;}
                    if r1.rq<r0.rq{after_real_decline+=1;}
                }
            }
            last_agent_buy=Some((t.slot,t.chain));
        }else if t.side=="buy"&&t.wallet!=AUTHORITY&&!t.wallet.is_empty()&&last_agent_buy.is_some_and(|(slot,chain)|slot<t.slot&&t.chain>=chain&&t.chain-chain<=30_000){
            follow_buys+=1;follow_wallets.insert(t.wallet.as_str());
        }
        before_prior=prior;
        prior=reserves(&t.fields,&t.kind).map(|r|(t.slot,r));
    }
    json!({"firstObservedTradeIsAgent":rows.first().is_some_and(agent),"agentBuysWithComparablePriorTrend":comparable,
        "agentBuysAfterObservedMarkDecline":after_decline,"agentBuysAfterObservedRealQuoteDecline":after_real_decline,
        "otherBuysWithin30sAfterAgentBuy":follow_buys,"distinctOtherBuyersWithin30sAfterAgentBuy":follow_wallets.len(),
        "associationWindowMs":30_000,"launchAssociationVerified":false,"causalityVerified":false,
        "scope":"OBSERVED_TEMPORAL_ASSOCIATIONS_ONLY"})
}
// Normalize only exact historical event observations; unknowns never enter the totals.
fn observed_amm(t:&Trade)->(Option<amm::ResultRow>,&'static str){
    let f=&t.fields;
    let ix=f["ix_name"].as_str().unwrap_or("");
    let buy=t.side=="buy";
    if buy&&!matches!(ix,"buy"|"buy_v2"|"buy_exact_quote_in"|"buy_exact_quote_in_v2"|"multi_hop_swap"){return (None,"UNSUPPORTED_INSTRUCTION");}
    let Some(st)=amm::reserves(f)else{return (None,"RESERVES_UNAVAILABLE");};
    let Some(rates)=amm::rates(f)else{return (None,"RATES_UNAVAILABLE");};
    let Some(v)=amm::calculate(st,rates,t.base,t.amount,buy,ix)else{return (None,"MODEL_UNAVAILABLE");};
    let exact_input=buy&&matches!(ix,"buy_exact_quote_in"|"buy_exact_quote_in_v2"|"multi_hop_swap");
    let gross=if exact_input{raw(f,"user_quote_amount_in")}else{Some(t.amount)};
    let payment=if exact_input{Some(v.payment)}else{raw(f,if buy{"user_quote_amount_in"}else{"user_quote_amount_out"})};
    let fees=["lp_fee","protocol_fee","coin_creator_fee","cashback"];
    if gross.is_none()||payment.is_none()||fees.iter().any(|k|raw(f,k).is_none()){return (None,"EVENT_FIELDS_UNAVAILABLE");}
    if v.base!=t.base||Some(v.gross)!=gross||Some(v.payment)!=payment||!fees.iter().zip(v.fees).all(|(k,n)|raw(f,k)==Some(n)){
        return (None,"EVENT_MISMATCH");
    }
    (Some(v),"EXACT")
}
#[derive(Default)]
struct ObservedAmmTotals{count:u64,gross:u128,payment:u128,fees:[u128;4]}
impl ObservedAmmTotals{
    fn add(&mut self,v:&amm::ResultRow){self.count+=1;self.gross+=u128::from(v.gross);self.payment+=u128::from(v.payment);
        for (total,fee) in self.fees.iter_mut().zip(v.fees){*total+=u128::from(fee);}}
    fn view(&self)->Value{json!({"matchedTrades":self.count,"grossPricingQuoteRaw":self.gross.to_string(),
        "scopedPaymentRaw":self.payment.to_string(),"feeAmountsRaw":self.fees.map(|n|n.to_string())})}
}
fn amm_observed_view(rows:&[Trade])->Value{
    let mut counts=BTreeMap::<&str,u64>::new();let mut buys=ObservedAmmTotals::default();let mut sells=ObservedAmmTotals::default();
    let mut latest=Value::Null;
    for (i,t) in rows.iter().enumerate(){
        let (v,status)=observed_amm(t);*counts.entry(status).or_default()+=1;
        if let Some(v)=v.as_ref(){if t.side=="buy"{buys.add(v);}else{sells.add(v);}}
        if i+1==rows.len(){latest=json!({"eventKey":t.key,"status":status,"economics":v.map(|v|json!({
            "baseRaw":v.base.to_string(),"grossPricingQuoteRaw":v.gross.to_string(),
            "scopedPaymentRaw":v.payment.to_string(),"feeAmountsRaw":v.fees.map(|n|n.to_string())}))});}
    }
    json!({"model":"RUST7CD_R1_3R_REPORTED_RATE_V1","scope":"HISTORICAL_EVENT_RECONCILIATION_ONLY",
        "feeOrder":["lp","protocol","creator","cashback"],"counts":counts,"observedTrades":rows.len(),
        "allObservedEventsReconciled":counts.get("EXACT").copied().unwrap_or(0)==rows.len() as u64,
        "buys":buys.view(),"sells":sells.view(),"latest":latest,"nativeFullTransactionVerified":false,
        "feeRecipientAttributionVerified":false,"feeScheduleVerified":false,"spendableQuoteVerified":false,"executionReady":false})
}

fn series(rows:&[Trade],asof:i64,launch:Option<&deterioration::Launch>)->Value{
    let last=rows.last().expect("nonempty group");
    let mut bot=Flow::default();let mut other=Flow::default();let mut unknown=Flow::default();
    let mut peak=None::<u64>;let mut low=None::<u64>;let mut first=None::<u64>;let mut missing=0;
    for t in rows{
        if agent(t){bot.add(t);}else if t.wallet==AUTHORITY||t.wallet.is_empty(){unknown.add(t);}else{other.add(t);}
        if let Some(r)=reserves(&t.fields,&t.kind){
            peak=Some(peak.map_or(r.rq,|v|v.max(r.rq)));low=Some(low.map_or(r.rq,|v|v.min(r.rq)));first=first.or(Some(r.rq));
        }else{missing+=1;}
    }
    let state=reserves(&last.fields,&last.kind);
    let mayhem=if last.kind==CURVE{last.fields["mayhem_mode"].as_bool()}else{None};
    let buy=fee_witness(rows,last,"buy");let sell=fee_witness(rows,last,"sell");
    let budgets:&[u64]=match last.quote.as_str(){"SOL"=>&[100_000_000,250_000_000,500_000_000,1_000_000_000],"USDC"=>&[10_000_000,25_000_000,50_000_000,100_000_000],_=>&[]};
    let extra_ok=last.kind!=CURVE||(raw(&last.fields,"quote_transfer_fee")==Some(0)&&raw(&last.fields,"block0_fee")==Some(0));
    let scenarios=match (state,&buy,&sell){
        (Some(r),Some((_,b)),Some((_,s))) if extra_ok&&!budgets.is_empty()=>budgets.iter().map(|budget|scenario(r,*budget,b,s)).collect::<Vec<_>>(),
        _=>vec![]
    };
    let cap=state.map(capacity);
    let depletion=state.zip(peak).filter(|(_,p)|*p>0).map(|(r,p)|((u128::from(p-r.rq)*10_000)/u128::from(p)) as u64);
    json!({"pair":last.pair,"quoteSymbol":last.quote,"priceKind":last.kind,"mayhemMode":mayhem,
        "latestEventKey":last.key,"latestReceiptId":last.receipt,"latestSlot":last.slot,"latestChainAtMs":last.chain,"latestReceivedAtMs":last.received,
        "observationAgeMs":asof.saturating_sub(last.received),"observedTrades":rows.len(),"reserveWitnessesMissing":missing,
        "reserveBasis":if last.kind==CURVE{"CURVE_REPORTED_POST_EVENT"}else{"AMM_REPORTED_PRE_EVENT"},
        "quoteBoundKind":if last.kind==CURVE{"REPORTED_REAL_QUOTE_RESERVE"}else{"RAW_VAULT_PROVISIONAL_UPPER_BOUND"},
        "reserves":state.map(Reserves::view),"grossSaleCapacityBaseRaw":dec(cap),
        "grossSaleCapacityQuoteRaw":dec(state.zip(cap).and_then(|(r,b)|gross(r,b,false))),
        "agentFlow":bot.view(),"otherObservedFlow":other.view(),"unclassifiedFlow":unknown.view(),
        "mayhemBooster":if last.kind==CURVE{Some(booster(rows))}else{None},
        "flowQuoteSemantics":"CANONICAL_OBSERVED_AMOUNTS_NOT_NORMALIZED_AMM_EXACT_INPUT",
        "ammObservedEconomics":if last.kind==AMM{Some(amm_observed_view(rows))}else{None},
        "scenarioSemantics":"STANDARD_BASE_AMOUNT_SAME_STATE_CONDITIONAL_REPORTED_RATES",
        "scenarioFeeModel":if last.kind==AMM{"AMM_FOUR_COMPONENT_CREATOR_EXEMPT"}else{"CURVE_TWO_COMPONENT"},
        "deterioration":deterioration::view(rows,asof,launch),
        "firstQuoteBoundRaw":dec(first),"peakQuoteBoundRaw":dec(peak),"minimumQuoteBoundRaw":dec(low),
        "quoteBoundDepletionFromObservedPeakBps":depletion,
        "buyFeeWitness":buy.as_ref().map(|(v,_)|v),"sellFeeWitness":sell.as_ref().map(|(v,_)|v),
        "scenarios":scenarios,"feeScheduleVerified":false,"spendableQuoteVerified":false,"executionReady":false})
}
pub fn read(directory:&Path,q:Query)->Result<Option<Value>>{
    read_at(directory,q,None)
}
/// Retrospective read-only snapshot; the current canonical cursor bounds all rows.
pub fn read_at(directory:&Path,q:Query,historical_at:Option<i64>)->Result<Option<Value>>{
    let started=Instant::now();let mut db=crate::lifecycle::open_read(directory)?;let tx=db.transaction()?;
    let (cursor,hash):(i64,Option<String>)=tx.query_row("SELECT cursor,hash FROM checkpoint WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
    let registered=tx.query_row("SELECT mint FROM lifecycle_registry WHERE mint=?1",[&q.mint],|r|r.get::<_,String>(0)).optional()?;
    if registered.is_none(){return Ok(None);}
    let rowid:i64=tx.query_row("SELECT coalesce(max(rowid),0) FROM trade",[],|r|r.get(0))?;
    let now=crate::tokens::now();
    let asof=historical_at.unwrap_or(now);
    if asof<WINDOW||asof>now{return Err("invalid historical observation time".into());}
    let launch={
        let mut st=tx.prepare("SELECT DISTINCT e.key,e.receipt_id,e.slot,e.chain_at,e.received FROM lifecycle_history h JOIN event e ON e.key=h.evidence_event_key WHERE h.mint=?1 AND h.evidence_kind='NATIVE_CREATE_EVENT' AND e.program='pumpfun' AND e.name='CreateEvent' AND e.state='IDENTITY' AND h.source_cursor<=?2 AND e.receipt_id<=?2 AND e.received<=?3 AND e.chain_at<=?3 ORDER BY e.chain_at,e.slot,e.receipt_id,e.key LIMIT 2")?;
        let mut rr=st.query(params![q.mint,cursor,asof])?;
        let first=rr.next()?.map(|r|Ok::<_,rusqlite::Error>(deterioration::Launch{key:r.get(0)?,receipt:r.get(1)?,slot:r.get(2)?,chain:r.get(3)?,received:r.get(4)?})).transpose()?;
        if rr.next()?.is_some(){None}else{first}
    };
    let mut groups=BTreeMap::<(String,String,String),Vec<Trade>>::new();let mut n=0;
    {
        let mut stmt=tx.prepare("SELECT t.key,t.pair,t.quote_symbol,t.price_kind,t.side,t.wallet,t.chain_at,t.received,t.slot,t.receipt_id,t.base_raw,t.quote_raw,e.body FROM trade t JOIN event e ON e.key=t.key WHERE t.mint=?1 AND t.chain_at>?2 AND t.chain_at<=?3 AND t.received<=?3 AND t.rowid<=?4 AND t.receipt_id<=?5 ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT ?6")?;
        let mut rows=stmt.query(params![q.mint,asof-WINDOW,asof,rowid,cursor,LIMIT+1])?;
        while let Some(r)=rows.next()?{
            n+=1;if n>LIMIT{return Err("liquidity query row budget exceeded".into());}
            let body:String=r.get(12)?;let value:Value=serde_json::from_str(&body)?;
            let t=Trade{key:r.get(0)?,pair:r.get(1)?,quote:r.get(2)?,kind:r.get(3)?,side:r.get(4)?,wallet:r.get(5)?,
                chain:r.get(6)?,received:r.get(7)?,slot:r.get(8)?,receipt:r.get(9)?,base:r.get::<_,String>(10)?.parse()?,amount:r.get::<_,String>(11)?.parse()?,fields:value["fields"].clone()};
            if !matches!(t.side.as_str(),"buy"|"sell"){return Err("unsupported trade side".into());}
            groups.entry((t.pair.clone(),t.quote.clone(),t.kind.clone())).or_default().push(t);
        }
    }
    let markets:Vec<_>=groups.values().map(|v|series(v,asof,launch.as_ref())).collect();
    let migration=migration::read(&tx,&q.mint,cursor,asof)?;
    // Optional research enrichment must not change the existing trade-derived model or suppress its results.
    let account_reserve_candidates=match crate::reserve_research::read(&tx,directory,&q.mint,cursor,asof){
        Ok(v)=>v,Err(e)=>{tracing::warn!(error=%e,"account reserve research unavailable");
            json!({"status":"ACCOUNT_RESERVE_RESEARCH_UNAVAILABLE","accounts":[],"feeLiabilitiesVerified":false,
                "spendableQuoteVerified":false,"coverageComplete":false,"executionReady":false})}
    };
    tx.commit()?;
    Ok(Some(json!({"phase":"RUST.7-PRODUCTION","scope":"OBSERVED_LIQUIDITY_INTELLIGENCE","mint":q.mint,"asOfMs":asof,
        "projectionCursor":cursor,"checkpointHash":hash,"canonicalRowid":rowid,"windowMs":WINDOW,"rowsRead":n,"rowBudget":LIMIT,
        "retrospective":historical_at.is_some(),"observationState":if n==0{"NO_RECENT_TRADE_EVIDENCE"}else{"OBSERVED"},
        "series":markets,"migration":migration,"accountReserveCandidates":account_reserve_candidates,"queryMs":started.elapsed().as_secs_f64()*1000.0,"coverageComplete":false,"executionReady":false,
        "reserveAdjustmentVerified":false,"feeScheduleVerified":false,"orderingVerified":false})))
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn mayhem_post_state_and_real_cap(){
        let f=json!({"virtual_token_reserves":"994200559433173","virtual_quote_reserves":"2000000000000","real_token_reserves":"714300559433173","real_quote_reserves":"3700215983"});
        let r=reserves(&f,CURVE).unwrap();assert_eq!(r.y,2_000_000_000_000);
        let cap=capacity(r);assert!(gross(r,cap,false).is_some());assert!(gross(r,cap+1,false).is_none());
    }
    #[test]fn amm_observed_fails_closed(){
        let mut t=Trade{key:"k".into(),pair:"p".into(),quote:"SOL".into(),kind:AMM.into(),side:"sell".into(),wallet:"w".into(),
            chain:1,received:1,slot:1,receipt:1,base:100,amount:100,
            fields:json!({"pool_base_token_reserves":"900","pool_quote_token_reserves":"1000","virtual_quote_reserves":"0",
                "coin_creator":"creator","lp_fee_basis_points":"0","protocol_fee_basis_points":"100",
                "coin_creator_fee_basis_points":"0","cashback_fee_basis_points":"100","lp_fee":"0","protocol_fee":"1",
                "coin_creator_fee":"0","cashback":"1","user_quote_amount_out":"98"})};
        assert_eq!(observed_amm(&t).1,"EXACT");
        assert_eq!(amm_observed_view(std::slice::from_ref(&t))["sells"]["scopedPaymentRaw"],"98");
        t.fields["cashback"]="2".into();assert_eq!(observed_amm(&t).1,"EVENT_MISMATCH");
        assert_eq!(amm_observed_view(std::slice::from_ref(&t))["sells"]["matchedTrades"],0);
        t.fields["cashback_fee_basis_points"]=Value::Null;assert_eq!(observed_amm(&t).1,"RATES_UNAVAILABLE");
    }
    #[test]fn signed_offset(){
        let f=json!({"pool_base_token_reserves":"1000","pool_quote_token_reserves":"500","virtual_quote_reserves":"-100"});
        assert_eq!(reserves(&f,AMM).unwrap().y,400);
    }
    #[test]fn user_fee_sizing(){
        let r=Reserves{x:1000,y:1000,rb:100,rq:50};
        assert_eq!(capacity(r),53);assert_eq!(max_base(r,13,&[95,30]),10);
        let s=scenario(r,13,&[95,30],&[95,30]);assert_eq!(s["sameStateNetSaleRaw"],"7");
    }
    #[test]fn authority_requires_native_fields(){
        let mut t=Trade{key:"k".into(),pair:"p".into(),quote:"SOL".into(),kind:CURVE.into(),side:"buy".into(),wallet:AUTHORITY.into(),chain:1,received:1,slot:1,receipt:1,base:1,amount:1,
            fields:json!({"user":AUTHORITY,"mayhem_mode":true,"fee":"0","creator_fee":"0","fee_basis_points":"0","creator_fee_basis_points":"0"})};
        assert!(agent(&t));assert!(rates(&t).is_none());t.fields["fee"]="1".into();assert!(!agent(&t));
    }
}
