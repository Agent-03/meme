use std::path::Path;
fn main()->Result<(),Box<dyn std::error::Error+Send+Sync>>{
    let args:Vec<String>=std::env::args().skip(1).collect();
    if !(1..=3).contains(&args.len()){
        return Err("usage: meme-memory-replay DIRECTORY [AFTER_RECEIPT_ID [THROUGH_RECEIPT_ID]]".into());
    }
    let config=meme_engine::config::Config::load(Path::new(".env"))?;
    let after=args.get(1).map(|v|v.parse::<i64>()).transpose()?;
    let through=args.get(2).map(|v|v.parse::<i64>()).transpose()?;
    let result=meme_engine::hot_memory::replay_capacity(Path::new(&args[0]),after,through,config.hot_limits)?;
    println!("{}",serde_json::to_string_pretty(&result)?);
    if result["passed"].as_bool()!=Some(true){std::process::exit(1);}
    Ok(())
}
