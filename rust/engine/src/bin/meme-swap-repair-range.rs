//! Bounded offline historical swap repair. Collector must be stopped.
use std::path::Path;
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let a:Vec<_>=std::env::args().skip(1).collect();
    if a.len()!=5||!matches!(a[1].as_str(),"--check"|"--apply"){return Err("usage: meme-swap-repair-range DIRECTORY --check|--apply AFTER THROUGH HASH".into());}
    let result=meme_engine::tokens::repair_swap_range(Path::new(&a[0]),a[2].parse()?,a[3].parse()?,&a[4],a[1]=="--apply")?;
    println!("{}",serde_json::to_string_pretty(&result)?);Ok(())
}
