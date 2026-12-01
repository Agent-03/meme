//! RUST.7CD-R1.4: frozen historical parity using the shared engine arithmetic.
use serde_json::{json, Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},env,fs::File,io::{BufRead,BufReader}};
const COUNTS:[u64;3]=[15487,20548,25789];
const POPS:[&str;3]=["ORIGINAL","DEVELOPMENT_HOLDOUT","INDEPENDENT_EVENT_HOLDOUT"];
const MEMBERS:[&str;3]=[
    "b5cfcba7f9f9ade16ecc07e0be25240d024d3b1ac7581116d5c856c4dabd6db9",
    "55d35fd91d1a619004113bc5560781603f1428c6a7cffb23a12f8b7a266eadd9",
    "1f6b1a18951d6d009bdd94a94f0d051f883a2718a58c13c36deb4f4cb603601e"];
const MODEL:&str="e32096de77320ddb8d3a0757731b5103c82bd83877a3a0a4724b3a19c35529a5";
const QUALIFIED:&str="e4565b0f592f2d565fba66ab05fc99f5cc3de533fbedbe0760f5a4b7d0e40881";
use meme_engine::amm_economics::{calculate,rates,reserves,ResultRow};
fn raw(v:&Value,k:&str)->Option<u64>{v.get(k)?.as_str()?.parse().ok()}
fn value_row(v:&Value)->Option<ResultRow>{
    let a=v.get("fees")?.as_array()?;
    if a.len()!=4{return None;}
    let mut fees=[0;4];
    for (i,x) in a.iter().enumerate(){fees[i]=x.as_str()?.parse().ok()?;}
    Some(ResultRow{base:raw(v,"base")?,gross:raw(v,"gross")?,fees,payment:raw(v,"payment")?})
}
fn check_row(v:&Value)->Option<bool>{
    let f=v.get("fields")?;
    let st=reserves(f)?;let expected=v.get("reserveState")?.as_array()?;
    if expected.len()!=4{return None;}
    let state=[st.x,st.y,st.rb,st.rq];
    if !expected.iter().zip(state).all(|(s,x)|s.as_str().and_then(|x|x.parse::<u64>().ok())==Some(x)){return Some(false);}
    let buy=match v.get("side")?.as_str()?{"buy"=>true,"sell"=>false,_=>return None};
    let ix=f.get("ix_name").and_then(Value::as_str).unwrap_or("");
    let kind=if buy&&matches!(ix,"buy_exact_quote_in"|"buy_exact_quote_in_v2"|"multi_hop_swap"){"EXACT_INPUT"}else if buy{"STANDARD_BUY"}else{"SELL"};
    if v.get("kind")?.as_str()?!=kind||!matches!(v.get("quoteSymbol")?.as_str()?,"SOL"|"USDC"){return Some(false);}
    let got=calculate(st,rates(f)?,raw(v,"baseRaw")?,raw(v,"eventQuoteRaw")?,buy,ix)?;
    Some(got==value_row(v.get("expected")?)?)
}
fn run(path:&str)->Result<bool,Box<dyn std::error::Error>>{
    let mut reader=BufReader::new(File::open(path)?);let mut line=String::new();let mut hash=Sha256::new();
    let mut counts=[0u64;3];let mut matches=[0u64;3];let mut keys=BTreeSet::new();let mut kinds=BTreeMap::<String,u64>::new();
    let mut failures=Vec::new();let mut header=false;let mut end=false;let mut last_pop=0usize;
    while reader.read_line(&mut line)?!=0{
        if line.len()>65536||end{return Err("unexpected line or trailing data".into());}
        let v:Value=serde_json::from_str(&line)?;
        match v.get("type").and_then(Value::as_str){
            Some("HEADER") if !header=>{
                if v["schema"]!="RUST7CD_SHADOW_V1"||v["modelSha256"]!=MODEL||v["qualifiedSha256"]!=QUALIFIED||v["counts"]!=json!(COUNTS)||v["membershipSha256"]!=json!(MEMBERS){return Err("wrong frozen fixture header".into());}
                header=true;hash.update(line.as_bytes());
            }
            Some("ROW") if header=>{
                let pop=POPS.iter().position(|p|v["population"].as_str()==Some(*p)).ok_or("unknown population")?;
                if pop<last_pop{return Err("population ordering".into());}last_pop=pop;
                let key=v["eventKey"].as_str().ok_or("missing key")?;
                if !keys.insert(key.to_owned()){return Err("duplicate event key".into());}
                counts[pop]+=1;if counts[pop]>COUNTS[pop]{return Err("population bound".into());}
                *kinds.entry(v["kind"].as_str().unwrap_or("UNKNOWN").to_owned()).or_default()+=1;
                if check_row(&v)==Some(true){matches[pop]+=1;}else if failures.len()<20{failures.push(key.to_owned());}
                hash.update(line.as_bytes());
            }
            Some("END") if header=>{
                let digest=hex::encode(hash.clone().finalize());
                if v["rows"].as_u64()!=Some(keys.len() as u64)||v["contentSha256"].as_str()!=Some(digest.as_str()){return Err("fixture digest mismatch".into());}
                end=true;
            }
            _=>return Err("invalid fixture order/type".into())
        }
        line.clear();
    }
    let passed=header&&end&&counts==COUNTS&&matches==COUNTS;
    println!("{}",serde_json::to_string_pretty(&json!({
        "phase":"RUST.7CD-R1.4S","modelSha256":MODEL,"qualifiedSha256":QUALIFIED,
        "contentSha256":hex::encode(hash.finalize()),"counts":counts,"matches":matches,"tradeKinds":kinds,
        "rows":keys.len(),"failedEventKeys":failures,"shadowParityPassed":passed,
        "nativeDirectVerified":false,"nativeMultiHopVerified":false,"holdoutVerified":false,
        "feeScheduleVerified":false,"executionReady":false,"coverageComplete":false,
        "limitations":["Historical reported-rate parity only, not prospective quote or spendable reserve verification.",
        "Rust checks fixture integrity and expected values; Python exporter independently rebinds source snapshot membership.",
        "No production API or runtime changes; external route accounting remains unresolved."]
    }))?);
    Ok(passed)
}
fn main(){
    let args:Vec<_>=env::args().collect();
    if args.len()!=2{eprintln!("usage: meme-amm-shadow-parity FIXTURE.jsonl");std::process::exit(2);}
    match run(&args[1]){Ok(true)=>{},Ok(false)=>std::process::exit(1),Err(e)=>{eprintln!("{e}");std::process::exit(2);}}
}
