//! RUST.7CD-R1.4S: isolated historical AMM parity, never used by live pricing.
use serde_json::{json, Value};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,BTreeSet},env,fs::File,io::{BufRead,BufReader}};
const ZERO:&str="11111111111111111111111111111111";
const COUNTS:[u64;3]=[15487,20548,25789];
const POPS:[&str;3]=["ORIGINAL","DEVELOPMENT_HOLDOUT","INDEPENDENT_EVENT_HOLDOUT"];
const MEMBERS:[&str;3]=[
    "b5cfcba7f9f9ade16ecc07e0be25240d024d3b1ac7581116d5c856c4dabd6db9",
    "55d35fd91d1a619004113bc5560781603f1428c6a7cffb23a12f8b7a266eadd9",
    "1f6b1a18951d6d009bdd94a94f0d051f883a2718a58c13c36deb4f4cb603601e"];
const MODEL:&str="e32096de77320ddb8d3a0757731b5103c82bd83877a3a0a4724b3a19c35529a5";
const QUALIFIED:&str="e4565b0f592f2d565fba66ab05fc99f5cc3de533fbedbe0760f5a4b7d0e40881";
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Reserves{x:u64,y:u64,rb:u64,rq:u64}
#[derive(Debug,PartialEq,Eq)]
struct ResultRow{base:u64,gross:u64,fees:[u64;4],payment:u64}
fn raw(v:&Value,k:&str)->Option<u64>{v.get(k)?.as_str()?.parse().ok()}
fn reserves(f:&Value)->Option<Reserves>{
    let x=raw(f,"pool_base_token_reserves")?;
    let rq=raw(f,"pool_quote_token_reserves")?;
    let off=f.get("virtual_quote_reserves")?.as_str()?.parse::<i128>().ok()?;
    let y=u64::try_from(i128::from(rq).checked_add(off)?).ok()?;
    (x>0&&y>0).then_some(Reserves{x,y,rb:x,rq})
}
fn rates(f:&Value)->Option<[u64;4]>{
    let mut r=[raw(f,"lp_fee_basis_points")?,raw(f,"protocol_fee_basis_points")?,raw(f,"coin_creator_fee_basis_points")?,raw(f,"cashback_fee_basis_points")?];
    if r[..3].iter().try_fold(0u64,|s,v|s.checked_add(*v))?>10_000{return None;}
    let creator=f.get("coin_creator")?.as_str()?;
    if creator.is_empty(){return None;}
    if creator==ZERO{r[2]=0;}
    (r.iter().try_fold(0u64,|s,v|s.checked_add(*v))?<=10_000).then_some(r)
}
fn fee_parts(q:u64,r:[u64;4])->Option<[u64;4]>{
    let mut v=[0;4];
    for (i,rate) in r.iter().enumerate(){
        v[i]=u64::try_from((u128::from(q)*u128::from(*rate)).div_ceil(10_000)).ok()?;
    }
    Some(v)
}
fn sum(v:[u64;4])->Option<u64>{v.iter().try_fold(0u64,|s,x|s.checked_add(*x))}
fn calculate(st:Reserves,r:[u64;4],b:u64,q:u64,buy:bool,ix:&str)->Option<ResultRow>{
    if st.x==0||st.y==0||sum(r)?>10_000{return None;}
    if buy&&matches!(ix,"buy_exact_quote_in"|"buy_exact_quote_in_v2"|"multi_hop_swap"){
        if q==0{return None;}
        let initial=u64::try_from(u128::from(q)*10_000/(10_000+u128::from(sum(r)?))).ok()?;
        let fees=fee_parts(initial,r)?;let total=sum(fees)?;
        let cap=q.checked_sub(total)?;
        let net=if ix=="multi_hop_swap"{cap}else{initial.min(cap)};
        let n=net.checked_sub(1)?;
        if n==0{return None;}
        let denominator=st.y.checked_add(n)?;
        let out=u64::try_from(u128::from(st.x)*u128::from(n)/u128::from(denominator)).ok()?;
        if out==0||out>=st.x||out>st.rb{return None;}
        return Some(ResultRow{base:out,gross:net,fees,payment:net.checked_add(total)?});
    }
    if b==0{return None;}
    let numerator=u128::from(st.y)*u128::from(b);
    let gross=if buy{
        if b>=st.x||b>st.rb{return None;}
        let gross=u64::try_from(numerator.div_ceil(u128::from(st.x-b))).ok()?;
        st.y.checked_add(gross)?;st.rq.checked_add(gross)?;gross
    }else{
        st.rb.checked_add(b)?;
        let gross=u64::try_from(numerator/u128::from(st.x.checked_add(b)?)).ok()?;
        if gross==0||gross>st.rq{return None;}
        gross
    };
    let fees=fee_parts(gross,r)?;let total=sum(fees)?;
    let payment=if buy{gross.checked_add(total)?}else{gross.checked_sub(total)?};
    Some(ResultRow{base:b,gross,fees,payment})
}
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
#[cfg(test)]
mod tests{
    use super::*;
    #[test] fn exact_input(){
        let st=Reserves{x:904275069780158,y:19573108196,rb:904275069780158,rq:19573108196};
        let v=calculate(st,[2,93,0,30],0,580800000,true,"buy_exact_quote_in").unwrap();
        assert_eq!(v.base,25747045324118);assert_eq!(v.fees,[114726,5334756,0,1720889]);
    }
    #[test] fn cap_binding_multi(){
        let st=Reserves{x:548807133195290,y:36817449027,rb:548807133195290,rq:19239139013};
        let v=calculate(st,[0,93,0,0],0,27247845,true,"multi_hop_swap").unwrap();
        assert_eq!((v.base,v.gross,v.payment),(402123626027,26996775,27247845));
        assert_eq!(v.fees,[0,251070,0,0]);
        assert_ne!(calculate(st,[0,93,0,0],0,27247845,true,"buy_exact_quote_in").unwrap().base,v.base);
    }
    #[test] fn creator_exemption(){
        let mut f=json!({"lp_fee_basis_points":"20","protocol_fee_basis_points":"5","coin_creator_fee_basis_points":"95","cashback_fee_basis_points":"0","coin_creator":ZERO});
        assert_eq!(rates(&f),Some([20,5,0,0]));
        f["cashback_fee_basis_points"]=Value::Null;assert_eq!(rates(&f),None);
    }
    #[test] fn standard_sell(){
        let st=Reserves{x:900,y:1000,rb:900,rq:1000};
        assert_eq!(calculate(st,[0,100,0,100],100,100,false,"sell").unwrap(),ResultRow{base:100,gross:100,fees:[0,1,0,1],payment:98});
    }
    #[test] fn bounds(){
        let st=Reserves{x:900,y:1000,rb:900,rq:1000};
        assert!(calculate(st,[0,0,0,0],900,0,true,"buy").is_none());
        assert!(calculate(st,[0,0,0,0],0,1,true,"buy_exact_quote_in").is_none());
        assert!(calculate(st,[0,0,0,0],u64::MAX,0,false,"sell").is_none());
        assert!(calculate(st,[0,10_001,0,0],1,0,true,"buy").is_none());
    }
}
