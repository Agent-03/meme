//! Offline sequential research, anchored to the historical liquidity reader.
use meme_engine::{liquidity::{self,Query},sequential_research::{self,Routing,State,Step}};
use serde_json::json;
use std::path::Path;
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()<7||a.len()>6+sequential_research::LIMIT{return Err("usage: meme-sequential-research DIRECTORY AS_OF_MS MINT POOL external|retained-no-buyback LP,PROTOCOL,CREATOR,CASHBACK buy:RAW|sell:RAW|sweep-protocol:RAW|sweep-creator:RAW ...".into());}
    let q=Query{mint:a[2].clone()};
    if !liquidity::valid_query(&q){return Err("invalid mint".into());}
    let routing=match a[4].as_str(){"external"=>Routing::External,"retained-no-buyback"=>Routing::RetainedNoBuyback,_=>return Err("invalid routing".into())};
    let rates:[u64;4]=a[5].split(',').map(str::parse::<u64>).collect::<Result<Vec<_>,_>>()?.try_into().map_err(|_|"four effective rates required")?;
    let mut steps=Vec::new();
    for x in &a[6..]{
        let (kind,raw)=x.split_once(':').ok_or("invalid step")?;let amount=raw.parse::<u64>()?;
        if amount==0{return Err("zero step amount".into());}
        steps.push(match kind{"buy"=>Step::Buy(amount),"sell"=>Step::Sell(amount),"sweep-protocol"=>Step::SweepProtocol(amount),
            "sweep-creator"=>Step::SweepCreator(amount),_=>return Err("unsupported step".into())});
    }
    let v=liquidity::read_at(Path::new(&a[0]),q,Some(a[1].parse()?))?.ok_or("token not registered")?;
    let accounts=v["accountReserveCandidates"]["accounts"].as_array().ok_or("no account witnesses")?;
    let w=accounts.iter().find(|w|w["pool"].as_str()==Some(a[3].as_str())).ok_or("pool witness unavailable")?;
    let state=State::from_candidate(w).ok_or("invalid or unsupported reserve candidate")?;
    let result=sequential_research::simulate(state,rates,routing,&steps).ok_or("unsupported scenario")?;
    let complete=result["status"]=="COMPLETE_CANDIDATE";
    println!("{}",serde_json::to_string_pretty(&json!({"phase":"RUST.7I.2A","asOfMs":v["asOfMs"],"projectionCursor":v["projectionCursor"],
        "accountAnchor":w,"scenario":result,"executionReady":false}))?);
    if !complete{return Err("sequence stopped; see partial scenario".into());}
    Ok(())
}
