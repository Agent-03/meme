//! Offline RUST.7G snapshot reader; never starts the collector.
use meme_engine::liquidity::{read_at,valid_query,Query};
use std::{path::Path,io::{self,Write}};
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    if args.len()!=3{return Err("usage: meme-liquidity-history DIRECTORY AS_OF_MS MINT".into());}
    let q=Query{mint:args[2].clone()};
    if !valid_query(&q){return Err("invalid mint".into());}
    let result=read_at(Path::new(&args[0]),q,Some(args[1].parse()?))?.ok_or("token not registered")?;
    let stdout=io::stdout();let mut out=stdout.lock();
    serde_json::to_writer(&mut out,&result)?;writeln!(out)?;Ok(())
}
