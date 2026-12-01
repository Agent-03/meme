//! RUST.7H: native graduation witnesses, initial capital and post-graduation observations.
use super::{reserves,raw,Reserves,CURVE,AMM,Result};
use crate::token_identity as ident;
use rusqlite::{params,Transaction};
use serde_json::{json,Value};
const HORIZON:i64=300_000;
const MAX_ROWS:usize=20_000;
#[derive(Debug)]
struct Evidence{key:String,signature:String,slot:i64,receipt:i64,chain:i64,received:i64,kind:String,fields:Value}
impl Evidence{
    fn view(&self)->Value{json!({"eventKey":self.key,"signature":self.signature,"slot":self.slot,"receiptId":self.receipt,"chainAtMs":self.chain,"receivedAtMs":self.received,"kind":self.kind,"fields":self.fields})}
}
fn same_tx(a:&Evidence,b:&Evidence)->bool{a.slot==b.slot&&a.signature==b.signature}
fn link(a:&Evidence,b:&Evidence)->bool{
    a.slot<b.slot&&a.chain<=b.chain&&a.receipt<=b.receipt&&a.received<=b.received
}
fn unique<'a>(rows:&'a[Evidence],kind:&str)->Option<&'a Evidence>{
    let mut z=rows.iter().filter(|r|r.kind==kind);
    let first=z.next()?;if z.next().is_some(){None}else{Some(first)}
}
fn valid(e:&Evidence,mint:&str)->bool{
    let f=&e.fields;
    let Some(q)=f["quote_mint"].as_str()else{return false;};
    if ident::quote(q).is_none(){return false;}
    if e.kind=="CANONICAL_POOL_EVENT"{
        f["base_mint"]==mint&&ident::canonical_pool(mint,q).as_deref()==f["pool"].as_str()
            &&f["base_mint_decimals"].as_u64()==Some(6)&&f["quote_mint_decimals"].as_u64()==ident::quote(q).map(|(_,d)|u64::from(d))
    }else{
        f["mint"]==mint&&ident::curve(mint).as_deref()==f["bonding_curve"].as_str()
            &&(e.kind!="NATIVE_MIGRATION_EVENT"||ident::canonical_pool(mint,q).as_deref()==f["pool"].as_str())
    }
}
#[derive(Debug)]
struct Observation{key:String,slot:i64,receipt:i64,chain:i64,received:i64,state:Option<Reserves>}
impl Observation{
    fn view(&self)->Value{json!({"eventKey":self.key,"slot":self.slot,"receiptId":self.receipt,"chainAtMs":self.chain,"receivedAtMs":self.received,
        "reserves":self.state.map(Reserves::view)})}
}
fn mark(r:Reserves)->f64{r.y as f64/r.x as f64}
fn before(o:&Observation,e:&Evidence)->bool{o.slot<e.slot&&o.chain<=e.chain&&o.receipt<=e.receipt&&o.received<=e.received}
fn after(o:&Observation,e:&Evidence)->bool{o.slot>e.slot&&o.chain>=e.chain&&o.receipt>=e.receipt&&o.received>=e.received}
fn read_trades(tx:&Transaction<'_>,mint:&str,market:(&str,&str,&str),e:&Evidence,cursor:i64,asof:i64)->Result<Vec<Observation>>{
    let (pair,kind,quote)=market;
    let mut st=tx.prepare("SELECT t.key,t.slot,t.receipt_id,t.chain_at,t.received,e.body FROM trade t JOIN event e ON e.key=t.key WHERE t.mint=?1 AND t.pair=?2 AND t.price_kind=?3 AND t.quote_symbol=?4 AND t.chain_at>=?5 AND t.chain_at<=?6 AND t.received<=?7 AND t.receipt_id<=?8 ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT ?9")?;
    let mut rows=st.query(params![mint,pair,kind,quote,e.chain-HORIZON,asof.min(e.chain+HORIZON),asof,cursor,MAX_ROWS+1])?;
    let mut out=vec![];
    while let Some(r)=rows.next()?{
        if out.len()==MAX_ROWS{return Err("migration trade row budget exceeded".into());}
        let body:Value=serde_json::from_str(&r.get::<_,String>(5)?)?;
        out.push(Observation{key:r.get(0)?,slot:r.get(1)?,receipt:r.get(2)?,chain:r.get(3)?,received:r.get(4)?,state:reserves(&body["fields"],kind)});
    }Ok(out)
}
fn survival(rows:&[Observation],anchor:&Evidence,asof:i64,initial:Option<u64>,h:i64)->Value{
    let end=anchor.chain+h;
    let z:Vec<_>=rows.iter().filter(|o|after(o,anchor)&&o.chain<=end).collect();
    let mut min=None::<u64>;let mut max=None::<u64>;
    let(mut low,mut high)=(None::<f64>,None::<f64>);
    let(mut sumsq,mut n)=(0.0,0_u64);
    for o in &z{
        if let Some(r)=o.state{
            min=Some(min.map_or(r.rq,|v|v.min(r.rq)));max=Some(max.map_or(r.rq,|v|v.max(r.rq)));
            let p=mark(r);low=Some(low.map_or(p,|v|v.min(p)));high=Some(high.map_or(p,|v|v.max(p)));
        }
    }
    for p in z.windows(2){
        let(a,b)=(p[0],p[1]);
        if a.slot<b.slot&&a.receipt<=b.receipt&&a.received<=b.received{
            if let (Some(x),Some(y))=(a.state,b.state){let r=(mark(y)/mark(x)).ln();sumsq+=r*r;n+=1;}
        }
    }
    let last=z.last().filter(|o|asof>=end&&o.chain>=end-5000&&o.state.is_some());
    let retained=last.and_then(|o|o.state).zip(initial).filter(|(_,q)|*q>0)
        .map(|(r,q)|(u128::from(r.rq)*10_000/u128::from(q)).to_string());
    json!({"horizonMs":h,"observations":z.len(),"missingReserveObservations":z.iter().filter(|o|o.state.is_none()).count(),
        "minimumObservedQuoteBoundRaw":min.map(|v|v.to_string()),"maximumObservedQuoteBoundRaw":max.map(|v|v.to_string()),
        "minEffectiveMarkRaw":low,"maxEffectiveMarkRaw":high,"strictSlotReturnCount":n,
        "logReturnRms":(n>0).then(||(sumsq/n as f64).sqrt()),"endpoint":last.map(|o|o.view()),
        "quoteRetentionBps":retained,"outcome":if asof<end{"HORIZON_NOT_ELAPSED"}else if last.is_none(){"CENSORED_NO_NEAR_ENDPOINT"}else{"OBSERVED_ENDPOINT"}})
}
pub(super) fn read(tx:&Transaction<'_>,mint:&str,cursor:i64,asof:i64)->Result<Value>{
    let mut evidence=Vec::new();
    {
        let mut st=tx.prepare("SELECT e.key,e.signature,e.slot,e.receipt_id,e.chain_at,e.received,CASE e.name WHEN 'CompleteEvent' THEN 'NATIVE_COMPLETE_EVENT' WHEN 'CompletePumpAmmMigrationEvent' THEN 'NATIVE_MIGRATION_EVENT' ELSE 'CANONICAL_POOL_EVENT' END,e.body FROM event e WHERE name IN ('CompleteEvent','CompletePumpAmmMigrationEvent','CreatePoolEvent') AND (CASE WHEN name='CreatePoolEvent' THEN json_extract(body,'$.fields.base_mint') ELSE json_extract(body,'$.fields.mint') END)=?1 AND e.receipt_id<=?2 AND e.received<=?3 AND e.chain_at<=?3 AND ((e.program='pumpfun' AND e.name IN ('CompleteEvent','CompletePumpAmmMigrationEvent') AND e.state='LIFECYCLE') OR (e.program='pumpswap' AND e.name='CreatePoolEvent' AND e.state='POOL')) ORDER BY e.chain_at,e.slot,e.receipt_id,e.key LIMIT 65")?;
        let mut rr=st.query(params![mint,cursor,asof])?;
        while let Some(r)=rr.next()?{
            if evidence.len()==64{return Err("migration lifecycle row budget exceeded".into());}
            let body:Value=serde_json::from_str(&r.get::<_,String>(7)?)?;
            evidence.push(Evidence{key:r.get(0)?,signature:r.get(1)?,slot:r.get(2)?,receipt:r.get(3)?,chain:r.get(4)?,received:r.get(5)?,kind:r.get(6)?,fields:body["fields"].clone()});
        }
    }
    let invalid=evidence.iter().filter(|e|!valid(e,mint)).count();
    let accepted:Vec<_>=evidence.into_iter().filter(|e|valid(e,mint)).collect();
    let complete=unique(&accepted,"NATIVE_COMPLETE_EVENT");
    let migration=unique(&accepted,"NATIVE_MIGRATION_EVENT");
    let pool=unique(&accepted,"CANONICAL_POOL_EVENT");
    let ambiguous=["NATIVE_COMPLETE_EVENT","NATIVE_MIGRATION_EVENT","CANONICAL_POOL_EVENT"].iter().any(|k|accepted.iter().filter(|e|e.kind==*k).count()>1);
    // Account-based facts are useful, but their slot is not a graduation time.
    let facts=tx.query_row("SELECT id,source_cursor,evidence_kind,complete_slot,pool_count FROM lifecycle_history WHERE mint=?1 AND source_cursor<=?2 AND recorded_at_ms<=?3 ORDER BY id DESC LIMIT 1",params![mint,cursor,asof],|r|Ok(json!({"historyId":r.get::<_,i64>(0)?,"sourceCursor":r.get::<_,i64>(1)?,"kind":r.get::<_,String>(2)?,"completeSlotHint":r.get::<_,Option<i64>>(3)?,"poolCount":r.get::<_,i64>(4)?}))).optional()?;
    let same_pool=migration.zip(pool).is_some_and(|(m,p)|m.fields["pool"]==p.fields["pool"]&&ident::same_quote(m.fields["quote_mint"].as_str().unwrap_or(""),p.fields["quote_mint"].as_str().unwrap_or("")));
    let linked=same_pool&&migration.zip(pool).is_some_and(|(m,p)|same_tx(m,p));
    let completion_match=complete.zip(migration).is_some_and(|(c,m)|ident::same_quote(c.fields["quote_mint"].as_str().unwrap_or(""),m.fields["quote_mint"].as_str().unwrap_or(""))&&link(c,m));
    let conflicts=invalid>0||ambiguous||complete.zip(pool).is_some_and(|(c,p)|!ident::same_quote(c.fields["quote_mint"].as_str().unwrap_or(""),p.fields["quote_mint"].as_str().unwrap_or("")))||migration.zip(pool).is_some_and(|_|!same_pool)||complete.zip(migration).is_some_and(|(c,m)|!ident::same_quote(c.fields["quote_mint"].as_str().unwrap_or(""),m.fields["quote_mint"].as_str().unwrap_or("")));
    let anchor=if conflicts{None}else{migration.or(pool)};
    let initial=if conflicts||(migration.is_some()&&!linked){None}else{pool.and_then(|p|raw(&p.fields,"pool_base_amount").zip(raw(&p.fields,"pool_quote_amount"))).filter(|(b,q)|*b>0&&*q>0)};
    let mut before_trade=None;let mut first_trade=None;let mut horizons=vec![];let mut vault=None;let mut quote_symbol=None;
    if let Some(e)=anchor{
        let q=e.fields["quote_mint"].as_str().ok_or("missing quote")?;
        let symbol=ident::quote(q).ok_or("unsupported quote")?.0;quote_symbol=Some(symbol);
        let pair=e.fields["pool"].as_str().ok_or("missing pool")?;
        let curve=ident::curve(mint).ok_or("missing curve")?;
        let pre_anchor=complete.filter(|c|ident::same_quote(c.fields["quote_mint"].as_str().unwrap_or(""),q)&&link(c,e)).unwrap_or(e);
        let pre=read_trades(tx,mint,(&curve,CURVE,symbol),pre_anchor,cursor,asof)?;
        let post=read_trades(tx,mint,(pair,AMM,symbol),e,cursor,asof)?;
        before_trade=pre.iter().rev().find(|o|before(o,pre_anchor)).map(Observation::view);
        first_trade=post.iter().find(|o|after(o,e)).map(Observation::view);
        horizons=[15_000,60_000,300_000].iter().map(|h|survival(&post,e,asof,initial.map(|(_,q)|q),*h)).collect();
        // Earliest retained validated vault account witness, not assumed initial reserve.
        vault=tx.query_row("SELECT receipt_id,slot,received,base_raw,quote_raw FROM vault_history WHERE mint=?1 AND pool=?2 AND quote IN (?3,?4) AND slot>?5 AND receipt_id>=?6 AND receipt_id<=?7 AND received>=?8 AND received<=?9 ORDER BY slot,receipt_id LIMIT 1",params![mint,pair,q,if symbol=="SOL"{if q==ident::ZERO{ident::SOL}else{ident::ZERO}}else{q},e.slot,e.receipt,cursor,e.received,asof.min(e.received+HORIZON)],|r|Ok(json!({"receiptId":r.get::<_,i64>(0)?,"slot":r.get::<_,i64>(1)?,"receivedAtMs":r.get::<_,i64>(2)?,"baseRaw":r.get::<_,String>(3)?,"quoteRaw":r.get::<_,String>(4)?}))).optional()?;
    }
    let mark_from=|v:&Value|->Option<f64>{let x=raw(&v["reserves"],"effectiveBaseRaw")?;let y=raw(&v["reserves"],"effectiveQuoteRaw")?;(x>0).then(||y as f64/x as f64)};
    let jump=before_trade.as_ref().and_then(mark_from).zip(first_trade.as_ref().and_then(mark_from)).filter(|(p,_)|*p>0.0).map(|(p,q)|(q/p-1.0)*100.0);
    let amount_match=if linked&&!conflicts{migration.zip(initial).map(|(m,(b,q))|json!({"baseAmountMatches":raw(&m.fields,"mint_amount").map(|v|v==b),
        "legacySolAmountMatches":if quote_symbol==Some("SOL"){raw(&m.fields,"sol_amount").map(|v|v==q)}else{None}}))}else{None};
    let valuation=if let (Some(p),Some(q),Some(symbol))=(&before_trade,&first_trade,quote_symbol){
        let mut st=tx.prepare("SELECT DISTINCT e.key,e.receipt_id,e.slot,e.received,e.body FROM lifecycle_history h JOIN event e ON e.key=h.evidence_event_key WHERE h.mint=?1 AND h.evidence_kind='NATIVE_CREATE_EVENT' AND e.program='pumpfun' AND e.name='CreateEvent' AND e.state='IDENTITY' AND h.source_cursor<=?2 AND e.receipt_id<=?2 AND e.received<=?3 AND e.chain_at<=?3 ORDER BY e.slot,e.receipt_id,e.key LIMIT 2")?;
        let mut rr=st.query(params![mint,cursor,asof])?;
        let supply=if let Some(r)=rr.next()?{
            let key:String=r.get(0)?;let receipt:i64=r.get(1)?;let slot:i64=r.get(2)?;let received:i64=r.get(3)?;
            let body:Value=serde_json::from_str(&r.get::<_,String>(4)?)?;
            let f=&body["fields"];
            if f["mint"]==mint&&slot<p["slot"].as_i64().unwrap_or(0)&&receipt<=p["receiptId"].as_i64().unwrap_or(0)&&received<=p["receivedAtMs"].as_i64().unwrap_or(0){
                raw(f,"token_total_supply").filter(|v|*v>0).map(|v|(key,v))
            }else{None}
        }else{None};
        if rr.next()?.is_some(){None}else{
            supply.zip(mark_from(p).zip(mark_from(q))).map(|((key,supply),(pre,post))|{
                let scale=if symbol=="SOL"{1e9}else{1e6};
                json!({"launchEventKey":key,"launchSupplyRaw":supply.to_string(),"quoteSymbol":symbol,
                    "priorLaunchSupplyFdvQuote":pre*supply as f64/scale,"laterLaunchSupplyFdvQuote":post*supply as f64/scale,
                    "basis":"FIXED_NATIVE_LAUNCH_SUPPLY_NOT_CURRENT_CIRCULATING_MARKET_CAP"})
            })
        }
    }else{None};
    Ok(json!({"rules":"RUST.7H_NATIVE_V1","status":if conflicts{"CONFLICT_OR_AMBIGUOUS"}else if linked{"NATIVE_MIGRATION_AND_POOL_LINKED"}else if migration.is_some(){"NATIVE_MIGRATION_OBSERVED"}else if pool.is_some(){"CANONICAL_POOL_CREATION_OBSERVED"}else if complete.is_some(){"NATIVE_COMPLETION_OBSERVED"}else if facts.as_ref().is_some_and(|v|!v["completeSlotHint"].is_null()||v["poolCount"].as_i64().unwrap_or(0)>0){"ACCOUNT_OR_BASELINE_HINT_ONLY"}else{"NO_MIGRATION_EVIDENCE"},
        "invalidWitnesses":invalid,"acceptedWitnesses":accepted.iter().map(Evidence::view).collect::<Vec<_>>(),
        "accountOrBaselineFacts":facts,"completion":complete.map(Evidence::view),"migration":migration.map(Evidence::view),"poolCreation":pool.map(Evidence::view),
        "sameTransactionPoolLink":linked&&!conflicts,"completionToMigrationMs":if completion_match&&!conflicts{complete.zip(migration).map(|(c,m)|m.chain-c.chain)}else{None},
        "quoteSymbol":quote_symbol,"initialReportedPoolReserves":initial.map(|(b,q)|json!({"baseRaw":b.to_string(),"quoteRaw":q.to_string(),"source":"NATIVE_CREATE_POOL_EVENT"})),
        "migrationAmountComparison":amount_match,"firstVerifiedVaultObservation":vault,"lastStrictlyPriorCurveTrade":before_trade,
        "firstStrictlyLaterAmmTrade":first_trade,"observedEffectiveMarkChangePct":jump,"launchSupplyValuation":valuation,"postMigrationWindows":horizons,
        "coverageComplete":false,"executionReady":false,"orderingVerified":false,"spendableQuoteVerified":false,
        "markComparisonBasis":"CURVE_REPORTED_POST_VS_AMM_REPORTED_PRE_EFFECTIVE_RAW","quoteRetentionBasis":"RAW_AMM_VAULT_BOUND_NOT_EXECUTABLE_LIQUIDITY"}))
}
use rusqlite::OptionalExtension;
#[cfg(test)]
mod tests{
    use super::*;
    fn e()->Evidence{Evidence{key:"e".into(),signature:"s".into(),slot:10,receipt:10,chain:1000,received:1001,kind:"NATIVE_MIGRATION_EVENT".into(),fields:Value::Null}}
    fn o(slot:i64,chain:i64,q:u64)->Observation{Observation{key:slot.to_string(),slot,receipt:slot,chain,received:chain+1,state:Some(Reserves{x:100,y:q.max(1),rb:100,rq:q})}}
    #[test]fn survival_needs_endpoint(){
        let a=e();let rows=vec![o(11,2000,100),o(12,16000,70)];
        assert_eq!(survival(&rows,&a,16000,Some(100),15000)["quoteRetentionBps"],"7000");
        assert_eq!(survival(&rows,&a,61000,Some(100),60000)["outcome"],"CENSORED_NO_NEAR_ENDPOINT");
        assert_eq!(survival(&rows,&a,15000,Some(100),15000)["outcome"],"HORIZON_NOT_ELAPSED");
    }
    #[test]fn same_slot_never_assumed_ordered(){assert!(!after(&o(10,2000,100),&e()));assert!(!before(&o(10,500,100),&e()));}
    #[test]fn same_signature_slot_link(){let a=e();let mut b=e();assert!(same_tx(&a,&b));b.signature="other".into();assert!(!same_tx(&a,&b));}
}
