//! RUST.7G: bounded observed reserve trends and non-overlapping Mayhem episodes.
use super::{agent,capacity,gross,reserves,Reserves,Trade,AUTHORITY,CURVE};
use serde_json::{json,Value};
use std::collections::BTreeSet;

pub(super) const WINDOWS:[i64;6]=[1000,5000,15000,30000,60000,300000];
const FOLLOW:i64=60_000;
const END_TOLERANCE:i64=5_000;
#[derive(Debug)]
pub(super) struct Launch{
    pub key:String,pub receipt:i64,pub slot:i64,pub chain:i64,pub received:i64,
}
impl Launch{
    pub fn view(&self)->Value{json!({"eventKey":self.key,"receiptId":self.receipt,"slot":self.slot,"chainAtMs":self.chain,"receivedAtMs":self.received})}
}
fn ordered(a:&Trade,b:&Trade)->bool{a.slot<b.slot&&a.chain<=b.chain&&a.received<=b.received&&a.receipt<=b.receipt}
fn timed(a:&Trade,b:&Trade)->bool{ordered(a,b)&&a.chain<b.chain}
fn delta(a:u64,b:u64)->i128{i128::from(b)-i128::from(a)}
fn rate(a:u64,b:u64,ms:i64)->i128{delta(a,b)*1000/i128::from(ms)}
fn mark(a:Reserves,b:Reserves)->i8{
    match (u128::from(b.y)*u128::from(a.x)).cmp(&(u128::from(a.y)*u128::from(b.x))){
        std::cmp::Ordering::Less=>-1,std::cmp::Ordering::Equal=>0,std::cmp::Ordering::Greater=>1
    }
}
fn quote_capacity(r:Reserves)->u64{gross(r,capacity(r),false).unwrap_or(0)}
fn sample(t:&Trade,r:Option<Reserves>)->Value{
    json!({"eventKey":t.key,"slot":t.slot,"chainAtMs":t.chain,"receivedAtMs":t.received,
        "receiptId":t.receipt,"reserves":r.map(Reserves::view),
        "grossSaleCapacityBaseRaw":r.map(|v|capacity(v).to_string()),
        "grossSaleCapacityQuoteRaw":r.map(|v|quote_capacity(v).to_string())})
}
fn window(rows:&[Trade],states:&[Option<Reserves>],asof:i64,w:i64)->Value{
    let start=rows.partition_point(|t|t.chain<=asof-w);
    let rows=&rows[start..];let rs=&states[start..];
    let mut other_buy=0_u64;let mut other_sell=0_u64;let mut other_buy_quote=0_u128;let mut other_sell_quote=0_u128;
    let mut agent_buy=0_u64;let mut agent_sell=0_u64;let mut unknown=0_u64;
    let mut wallets=BTreeSet::new();
    for t in rows{
        if agent(t){if t.side=="buy"{agent_buy+=1;}else{agent_sell+=1;}}
        else if t.wallet==AUTHORITY||t.wallet.is_empty(){unknown+=1;}
        else if t.side=="buy"{other_buy+=1;other_buy_quote+=u128::from(t.amount);wallets.insert(t.wallet.as_str());}
        else{other_sell+=1;other_sell_quote+=u128::from(t.amount);}
    }
    let mut changes=Value::Null;
    if let (Some(first),Some(last),Some(Some(a)),Some(Some(b)))=(rows.first(),rows.last(),rs.first(),rs.last()){
        if timed(first,last){
            let elapsed=last.chain-first.chain;
            let slope=rate(a.rq,b.rq,elapsed);
            let target=first.chain+elapsed/2;
            // A missing or unordered midpoint is unknown, not zero acceleration.
            let middle=rows.partition_point(|t|t.chain<target);
            let acceleration=rows.get(middle).zip(rs.get(middle).copied().flatten()).filter(|(t,_)|timed(first,t)&&timed(t,last))
                .map(|(t,r)|{
                    let left=rate(a.rq,r.rq,t.chain-first.chain);
                    let right=rate(r.rq,b.rq,last.chain-t.chain);
                    // Difference between the two secant slopes, normalized by
                    // the distance between their midpoint timestamps.
                    json!({"middleEventKey":t.key,"firstRateRawPerSecond":left.to_string(),"lastRateRawPerSecond":right.to_string(),
                        "accelerationRawPerSecondSquared":((right-left)*2000/i128::from(elapsed)).to_string()})
                });
            let probe=(a.x/10_000).max(1);
            let q0=gross(*a,probe,false);let q1=gross(*b,probe,false);
            let p0=quote_capacity(*a);let p1=quote_capacity(*b);
            let direction=mark(*a,*b);
            changes=json!({"observedSpanMs":elapsed,"quoteBoundDeltaRaw":delta(a.rq,b.rq).to_string(),
                "quoteBoundRateRawPerSecond":slope.to_string(),"acceleration":acceleration,
                "effectiveQuoteDeltaRaw":delta(a.y,b.y).to_string(),"reserveOffsetDeltaRaw":(delta(a.y,b.y)-delta(a.rq,b.rq)).to_string(),
                "markDirection":direction,"markRisesWhileQuoteBoundFalls":direction>0&&b.rq<a.rq,
                "grossCapacityBaseDeltaRaw":delta(capacity(*a),capacity(*b)).to_string(),
                "grossCapacityQuoteDeltaRaw":delta(p0,p1).to_string(),
                "fixedBaseProbeRaw":probe.to_string(),"firstProbeGrossQuoteRaw":q0.map(|q|q.to_string()),
                "lastProbeGrossQuoteRaw":q1.map(|q|q.to_string()),
                "probeGrossDeltaRaw":q0.zip(q1).map(|(x,y)|delta(x,y).to_string())});
        }
    }
    let mut peak=None::<u64>;let mut trough=None::<u64>;
    for r in rs.iter().flatten(){
        peak=Some(peak.map_or(r.rq,|x|x.max(r.rq)));
        trough=Some(trough.map_or(r.rq,|x|x.min(r.rq)));
    }
    json!({"windowMs":w,"observations":rows.len(),"missingReserveObservations":rs.iter().filter(|r|r.is_none()).count(),
        "nonStrictAdjacentPairs":rows.windows(2).filter(|p|!ordered(&p[0],&p[1])).count(),
        "zeroDurationAdjacentPairs":rows.windows(2).filter(|p|p[0].chain==p[1].chain).count(),
        "first":rows.first().map(|t|sample(t,rs[0])),"last":rows.last().map(|t|sample(t,rs[rs.len()-1])),
        "lastObservationAgeMs":rows.last().map(|t|asof-t.chain),
        "peakQuoteBoundRaw":peak.map(|x|x.to_string()),"minimumQuoteBoundRaw":trough.map(|x|x.to_string()),
        "changes":changes,"agentBuys":agent_buy,"agentSells":agent_sell,"unclassifiedTrades":unknown,
        "otherBuys":other_buy,"otherSells":other_sell,"distinctOtherBuyerWallets":wallets.len(),
        "otherBuyQuoteRaw":other_buy_quote.to_string(),"otherSellQuoteRaw":other_sell_quote.to_string(),
        "otherNetQuoteRaw":(other_buy_quote as i128-other_sell_quote as i128).to_string()})
}
fn endpoint(rows:&[Trade],states:&[Option<Reserves>],anchor:&Trade,asof:i64,h:i64)->Option<(usize,Reserves)>{
    let end=anchor.chain+h;
    if asof<end{return None;}
    let i=rows.partition_point(|t|t.chain<=end).checked_sub(1)?;
    let t=&rows[i];
    if t.chain<end-END_TOLERANCE||!ordered(anchor,t){return None;}
    states[i].map(|r|(i,r))
}
fn episodes(rows:&[Trade],states:&[Option<Reserves>],asof:i64,launch:Option<&Launch>)->Vec<Value>{
    let mut out=Vec::new();let mut i=0;
    while i<rows.len(){
        let t=&rows[i];
        if !agent(t)||t.side!="buy"{i+=1;continue;}
        let launch_support=launch.is_some_and(|l|l.slot<t.slot&&l.received<=t.received&&l.receipt<=t.receipt&&t.chain>=l.chain&&t.chain-l.chain<=60_000);
        let prior=i.checked_sub(1).filter(|p|ordered(&rows[*p],t)).and_then(|p|states[p].map(|r|(p,r)));
        let trend=prior.and_then(|(p,r)|p.checked_sub(1).filter(|j|ordered(&rows[*j],&rows[p])).and_then(|j|states[j].map(|r0|(r0,r))));
        let mark_decline=trend.map(|(a,b)|mark(a,b)<0);
        let real_decline=trend.map(|(a,b)|b.rq<a.rq);
        if !launch_support&&mark_decline!=Some(true)&&real_decline!=Some(true){i+=1;continue;}
        let end=t.chain+FOLLOW;
        let next=rows.partition_point(|v|v.chain<=end);
        let mut first_buyers=BTreeSet::new();let mut later_buyers=BTreeSet::new();
        let(mut early_net,mut late_net)=(0_i128,0_i128);let mut late_authority=0_u64;
        let mut ambiguous=0_u64;
        for v in &rows[i+1..next]{
            if !ordered(t,v){ambiguous+=1;continue;}
            let late=v.chain>t.chain+30_000;
            if v.wallet==AUTHORITY{if late{late_authority+=1;}continue;}
            if v.wallet.is_empty(){continue;}
            let signed=if v.side=="buy"{i128::from(v.amount)}else{-i128::from(v.amount)};
            if late{late_net+=signed;if v.side=="buy"{later_buyers.insert(v.wallet.as_str());}}
            else{early_net+=signed;if v.side=="buy"{first_buyers.insert(v.wallet.as_str());}}
        }
        let e30=endpoint(rows,states,t,asof,30_000);let e60=endpoint(rows,states,t,asof,60_000);
        let outcome=match (states[i],e30,e60){
            (Some(anchor),Some((_,r30)),Some((_,r60))) if ambiguous==0=>{
                if r30.rq>anchor.rq&&r60.rq>=r30.rq&&late_net>0&&!later_buyers.is_empty()&&late_authority==0{"SUSTAINED_OBSERVED_RECOVERY"}
                else if r30.rq>anchor.rq&&r60.rq<=anchor.rq{"TEMPORARY_OBSERVED_RECOVERY"}
                else if r60.rq<anchor.rq{"OBSERVED_DETERIORATION"}
                else{"MIXED_OR_INCONCLUSIVE"}
            }
            _=>"CENSORED_OR_AMBIGUOUS"
        };
        out.push(json!({"anchorEventKey":t.key,"anchorChainAtMs":t.chain,"launchAssociated":launch_support,
            "priorMarkDecline":mark_decline,"priorQuoteBoundDecline":real_decline,
            "prior":prior.map(|(p,r)|sample(&rows[p],Some(r))),"anchor":sample(t,states[i]),
            "followup30s":e30.map(|(p,r)|sample(&rows[p],Some(r))),"followup60s":e60.map(|(p,r)|sample(&rows[p],Some(r))),
            "otherBuyerWalletsFirst30s":first_buyers.len(),"otherBuyerWalletsNext30s":later_buyers.len(),
            "otherNetQuoteFirst30sRaw":early_net.to_string(),"otherNetQuoteNext30sRaw":late_net.to_string(),
            "authorityTradesNext30s":late_authority,"ambiguousFollowupRows":ambiguous,
            "outcome":outcome,"causalityVerified":false}));
        i=next.max(i+1);
    }
    out
}
pub(super) fn view(rows:&[Trade],asof:i64,launch:Option<&Launch>)->Value{
    let states:Vec<_>=rows.iter().map(|t|reserves(&t.fields,&t.kind)).collect();
    let curve=rows.first().is_some_and(|t|t.kind==CURVE);
    let windows:Vec<_>=WINDOWS.iter().map(|w|window(rows,&states,asof,*w)).collect();
    json!({"rules":"RUST.7G_OBSERVED_V1","windows":windows,
        "launchWitness":if curve{launch.map(Launch::view)}else{None},
        "mayhemEpisodes":if curve{episodes(rows,&states,asof,launch)}else{vec![]},
        "episodeHorizonMs":FOLLOW,"endpointToleranceMs":END_TOLERANCE,
        "coverageComplete":false,"orderingVerified":false,"causalityVerified":false,"executionReady":false})
}
#[cfg(test)]
mod tests{
    use super::*;
    fn trade(i:i64,q:u64,y:u64,wallet:&str,side:&str)->Trade{
        Trade{key:i.to_string(),pair:"p".into(),quote:"SOL".into(),kind:CURVE.into(),side:side.into(),wallet:wallet.into(),
            chain:i*1000,received:i*1000+1,slot:i,receipt:i,base:1,amount:3,
            fields:json!({"virtual_token_reserves":"1000","virtual_quote_reserves":y.to_string(),"real_token_reserves":"100","real_quote_reserves":q.to_string(),
                "user":wallet,"mayhem_mode":true,"fee":"0","creator_fee":"0","fee_basis_points":"0","creator_fee_basis_points":"0"})}
    }
    #[test]fn windows_separate_real_and_virtual(){
        let rows=vec![trade(1,100,1000,"a","buy"),trade(3,80,1200,"b","sell"),trade(5,40,1400,"c","sell")];
        let v=view(&rows,5000,None);let w=&v["windows"][1];
        assert_eq!(w["changes"]["quoteBoundDeltaRaw"],"-60");
        assert_eq!(w["changes"]["quoteBoundRateRawPerSecond"],"-15");
        assert_eq!(w["changes"]["acceleration"]["accelerationRawPerSecondSquared"],"-5");
        assert_eq!(w["changes"]["markRisesWhileQuoteBoundFalls"],true);
        assert!(v["windows"][0]["changes"].is_null());
    }
    #[test]fn episode_requires_observed_followup(){
        let rows=vec![trade(1,100,1000,"a","buy"),trade(2,80,900,"a","sell"),trade(3,90,1000,AUTHORITY,"buy"),
            trade(33,100,1000,"b","buy"),trade(63,120,1000,"c","buy")];
        let v=view(&rows,63000,None);
        assert_eq!(v["mayhemEpisodes"][0]["outcome"],"SUSTAINED_OBSERVED_RECOVERY");
        assert_eq!(view(&rows[..4],33000,None)["mayhemEpisodes"][0]["outcome"],"CENSORED_OR_AMBIGUOUS");
    }
    #[test]fn same_slot_not_ordered_and_launch_requires_witness(){
        let mut rows=vec![trade(1,100,1000,"a","buy"),trade(2,90,900,AUTHORITY,"buy")];
        rows[1].slot=1;assert!(view(&rows,2000,None)["windows"][1]["changes"].is_null());
        assert_eq!(view(&rows,2000,None)["mayhemEpisodes"],json!([]));
        let l=Launch{key:"create".into(),receipt:0,slot:0,chain:500,received:501};
        assert_eq!(view(&rows,2000,Some(&l))["mayhemEpisodes"][0]["launchAssociated"],true);
    }
}
