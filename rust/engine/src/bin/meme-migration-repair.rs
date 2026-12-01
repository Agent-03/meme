//! Offline explicit repair. Stop the collector before applying.
use std::path::Path;
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let args:Vec<_>=std::env::args().skip(1).collect();
    if args.len()<3||!matches!(args[1].as_str(),"--check"|"--apply"){return Err("usage: meme-migration-repair DIRECTORY --check|--apply RECEIPT_ID ...".into());}
    let ids=args[2..].iter().map(|s|s.parse::<i64>()).collect::<Result<Vec<_>,_>>()?;
    let result=meme_engine::tokens::repair_migration_receipts(Path::new(&args[0]),&ids,args[1]=="--apply")?;
    println!("{}",serde_json::to_string_pretty(&result)?);Ok(())
}
