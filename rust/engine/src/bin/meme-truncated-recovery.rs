//! Explicit historical truncated-log recovery job seed. Collector stopped.
use std::path::Path;
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    if args.len()<3||!matches!(args[1].as_str(),"--check"|"--apply"){return Err("usage: meme-truncated-recovery DIRECTORY --check|--apply RECEIPT...".into());}
    let ids=args[2..].iter().map(|s|s.parse::<i64>()).collect::<Result<Vec<_>,_>>()?;
    let report=meme_engine::tokens::seed_truncated_recovery(Path::new(&args[0]),&ids,args[1]=="--apply")?;
    println!("{}",serde_json::to_string_pretty(&report)?);Ok(())
}
