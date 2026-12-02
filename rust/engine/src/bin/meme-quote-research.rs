//! Offline conditional quote research. Never starts collection.
use meme_engine::quote_research::{self,Query};
use std::path::Path;
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=8{return Err("usage: meme-quote-research DIRECTORY AS_OF_MS MINT POOL buy_budget|sell_base AMOUNT_RAW LP,PROTOCOL,CREATOR,CASHBACK external|retained-no-buyback".into());}
    let q=Query{as_of_ms:Some(a[1].parse()?),mint:a[2].clone(),pool:a[3].clone(),side:a[4].clone(),amount_raw:a[5].clone(),rates:a[6].clone(),routing:a[7].clone()};
    if !quote_research::valid_query(&q){return Err("invalid query".into());}
    let result=quote_research::read(Path::new(&a[0]),q)?.ok_or("token not registered")?;
    println!("{}",serde_json::to_string_pretty(&result)?);
    if result["status"]!="CONDITIONAL_RESEARCH_QUOTE"{return Err("research quote unavailable".into());}
    Ok(())
}
