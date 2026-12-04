//! Category 6: evidence-labelled participant relationships, not identity clustering.
use serde::{Serialize,Deserialize};
use serde_json::Value;
use std::collections::{BTreeMap,BTreeSet};
use crate::token_identity::key;
pub const VERSION:&str="RUST-PARTICIPANT-EVIDENCE-1";
pub const MAX_ACCOUNTS:usize=256;
pub const MAX_INSTRUCTIONS:usize=4096;
pub const MAX_SLOT_MEMBERS:usize=8;
pub const SEAL_LAG:i64=64;
pub const MAX_RECENT_SLOTS:i64=512;
pub type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
pub fn require(b:bool,m:&str)->Result<()>{if !b{return Err(m.to_owned().into())}Ok(())}
fn addr(v:&Value)->Option<String>{let s=v.as_str()?;key(s)?;Some(s.to_owned())}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq,PartialOrd,Ord)]
pub struct Link{pub kind:String,pub a:String,pub b:String,pub witness:String,pub amount:Option<u64>}
#[derive(Clone,Debug,Serialize,Deserialize)]
pub struct Native{pub signature:String,pub slot:i64,pub payer:String,pub signers:Vec<String>,pub succeeded:bool,pub links:Vec<Link>,pub skipped_system_instructions:u64}
/// Only parsed native instructions with known accounts, exact integer amounts,
/// successful transaction status and a valid transaction identity are admitted.
/// Transfers are observations, not funding origin or proof of ownership.
pub fn native(tx:&Value,sig:&str,slot:i64)->Result<Native>{
 require(slot>=0&&sig.len()<=88&&bs58::decode(sig).into_vec().is_ok_and(|x|x.len()==64)&&tx["slot"].as_i64()==Some(slot)&&tx["transaction"]["signatures"][0].as_str()==Some(sig),"native identity mismatch")?;
 let meta=&tx["meta"];require(meta.get("err").is_some(),"missing native status")?;
 let ok=meta["err"].is_null();let msg=&tx["transaction"]["message"];
 let keys=msg["accountKeys"].as_array().ok_or("missing accounts")?;require(!keys.is_empty()&&keys.len()<=MAX_ACCOUNTS,"account budget")?;
 let mut accounts=BTreeMap::new();let mut signers=vec![];
 for a in keys{let k=addr(&a["pubkey"]).ok_or("parsed account key unavailable")?;let s=a["signer"].as_bool().ok_or("signer flag unavailable")?;require(accounts.insert(k.clone(),s).is_none(),"duplicate account")?;if s{signers.push(k)}}
 let payer=addr(&keys[0]["pubkey"]).ok_or("missing payer")?;require(accounts.get(&payer)==Some(&true),"payer not signer")?;
 let signatures=tx["transaction"]["signatures"].as_array().ok_or("missing signatures")?;
 require(signatures.len()==signers.len()&&signatures.iter().all(|x|x.as_str().is_some_and(|s|s.len()<=88&&bs58::decode(s).into_vec().is_ok_and(|b|b.len()==64))),"signer/signature count mismatch")?;
 let mut links=vec![];
 for s in &signers{if s!=&payer{links.push(Link{kind:"CO_SIGNED_WITH_PAYER".into(),a:payer.clone(),b:s.clone(),witness:"signer".into(),amount:None});}}
 let mut skipped=0;let mut count=0usize;
 let outer=msg["instructions"].as_array().ok_or("missing instructions")?;
 let mut scan=|i:&Value,w:String|->Result<()>{
  count+=1;require(count<=MAX_INSTRUCTIONS,"instruction budget")?;
  if !ok||i["programId"].as_str()!=Some("11111111111111111111111111111111"){return Ok(())}
  let p=&i["parsed"];if p["type"]!="transfer"{skipped+=1;return Ok(())}
  let info=&p["info"];
  let Some(a)=addr(&info["source"])else{skipped+=1;return Ok(())};
  let Some(b)=addr(&info["destination"])else{skipped+=1;return Ok(())};
  let Some(n)=info["lamports"].as_u64().filter(|x|*x>0)else{skipped+=1;return Ok(())};
  if a==b||!accounts.contains_key(&a)||!accounts.contains_key(&b){skipped+=1;return Ok(())}
  links.push(Link{kind:"OBSERVED_SOL_TRANSFER".into(),a,b,witness:w,amount:Some(n)});Ok(())
 };
 for(i,x)in outer.iter().enumerate(){scan(x,format!("outer:{i}"))?;}
 if let Some(inner)=meta["innerInstructions"].as_array(){let mut seen=BTreeSet::new();for group in inner{
  let i=group["index"].as_u64().ok_or("missing inner index")?;require(i<outer.len() as u64&&seen.insert(i),"invalid inner index")?;
  for(j,x)in group["instructions"].as_array().ok_or("missing inner instructions")?.iter().enumerate(){scan(x,format!("inner:{i}:{j}"))?;}
 }}
 Ok(Native{signature:sig.into(),slot,payer,signers,succeeded:ok,links,skipped_system_instructions:skipped})
}
#[derive(Clone,Debug,PartialEq,Eq)]
pub struct Entry{pub wallet:String,pub signature:String,pub rowid:i64}
/// A single first observed buy per wallet in one token/quote/slot group.
/// Suppress crowded groups entirely, and never count same-signature co-entry.
/// Repeated co-entry does not establish independent ownership or coordination.
pub fn pairs(members:&[Entry])->Result<Vec<(Entry,Entry)>>{
 if members.len()>MAX_SLOT_MEMBERS{return Ok(vec![])}
 let mut unique=BTreeSet::new();require(members.iter().all(|m|unique.insert(&m.wallet)),"duplicate group wallet")?;
 let mut sorted=members.to_vec();sorted.sort_by(|a,b|a.wallet.cmp(&b.wallet));let mut out=vec![];
 for(i,a)in sorted.iter().enumerate(){for b in &sorted[i+1..]{if a.signature!=b.signature{out.push((a.clone(),b.clone()))}}}Ok(out)
}
#[cfg(test)]
mod tests{
 use super::*;use serde_json::json;
 fn k(n:u8)->String{bs58::encode([n;32]).into_string()}
 fn s(n:u8)->String{bs58::encode([n;64]).into_string()}
 fn tx(failed:bool)->Value{json!({"slot":10,"transaction":{"signatures":[s(1),s(2)],"message":{"accountKeys":[{"pubkey":k(1),"signer":true},{"pubkey":k(2),"signer":true},{"pubkey":k(3),"signer":false}],"instructions":[{"programId":"11111111111111111111111111111111","parsed":{"type":"transfer","info":{"source":k(1),"destination":k(3),"lamports":123}}}]}},"meta":{"err":if failed{json!({"InstructionError":[0,"x"]})}else{Value::Null},"innerInstructions":[]}})}
 #[test]fn parsed_transfer_and_signer_evidence(){let x=native(&tx(false),&s(1),10).unwrap();assert_eq!(x.links.len(),2);assert_eq!(x.links[1].amount,Some(123));assert_eq!(x.signers.len(),2);}
 #[test]fn failed_transaction_is_not_funding(){let x=native(&tx(true),&s(1),10).unwrap();assert!(!x.succeeded);assert_eq!(x.links.len(),1);assert_eq!(x.links[0].kind,"CO_SIGNED_WITH_PAYER");}
 #[test]fn reject_mismatched_identity(){assert!(native(&tx(false),&s(3),10).is_err());assert!(native(&tx(false),&s(1),11).is_err());}
 #[test]fn pair_excludes_shared_tx_and_crowded_group(){let mut a=vec![Entry{wallet:k(1),signature:s(1),rowid:1},Entry{wallet:k(2),signature:s(1),rowid:2},Entry{wallet:k(3),signature:s(3),rowid:3}];assert_eq!(pairs(&a).unwrap().len(),2);for i in 4..=9{a.push(Entry{wallet:k(i),signature:s(i),rowid:i as i64})}assert!(pairs(&a).unwrap().is_empty());}
}
