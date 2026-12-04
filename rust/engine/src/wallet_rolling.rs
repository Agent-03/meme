//! Event-wise rolling canonical wallet observations. Storage page boundaries
//! are not signal boundaries. All quality context is pinned at admission.
use crate::wallet_hot_memory::{Flow,Trade,Result,require,MAYHEM};
use serde::{Serialize,Deserialize};
use serde_json::{json,Value};
use std::{collections::{BTreeMap,BTreeSet},sync::Arc};
pub const STREAM_VERSION:&str="RUST-WALLET-ROLLING-1";
pub const WINDOWS:[i64;6]=[1_000,5_000,15_000,30_000,60_000,300_000];
pub const MAX_FACTS:usize=100_000;
pub const ADMISSION_AGE_MS:i64=30_000;
type Token=(String,String);
#[derive(Clone,Debug,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Fact{
 pub rowid:i64,pub event:String,pub signature:String,pub wallet:String,pub mint:String,pub quote:String,
 pub slot:i64,pub chain:i64,pub received:i64,pub observed:i64,pub buy:bool,pub base:u64,pub amount:u64,
 pub known:bool,pub candidate:bool,pub stale:bool,pub quality_revision:Option<i64>,pub prior_mean:Option<String>,
}
impl Fact{
 pub fn from_trade(r:&Trade,at:i64,q:Option<&(i64,i64,i64,Value)>)->Option<Self>{
  if r.chain>at||r.received>at||at-r.chain>ADMISSION_AGE_MS||at-r.received>ADMISSION_AGE_MS{return None}
  let p=q.map(|x|&x.3["quotes"][r.key.quote.as_str()]);
  let known=p.is_some_and(|x|x.is_object());
  Some(Self{rowid:r.rowid,event:r.event.clone(),signature:r.signature.clone(),wallet:r.key.wallet.clone(),mint:r.key.mint.clone(),quote:r.key.quote.clone(),slot:r.slot,chain:r.chain,received:r.received,observed:at,buy:r.buy,base:r.base,amount:r.quote,known,
   candidate:known&&r.key.wallet!=MAYHEM&&q.is_some_and(|x|x.2==0&&x.1>=0)&&p.is_some_and(|x|x["tier"]=="OBSERVED_POSITIVE_CANDIDATE"),stale:known&&q.is_some_and(|x|x.0!=x.1),quality_revision:q.filter(|x|x.1>=0).map(|x|x.1),prior_mean:p.and_then(|x|x["meanBuyEventRaw"].as_str()).map(str::to_owned)})
 }
 pub fn stamp(&self)->i64{self.chain.min(self.received)}
 fn token(&self)->Token{(self.mint.clone(),self.quote.clone())}
 pub fn validate(&self,at:i64)->Result<()>{
  require(self.rowid>0&&self.slot>=0&&self.chain>0&&self.received>0&&self.chain<=self.observed&&self.received<=self.observed&&self.observed<=at&&self.observed-self.stamp()<=ADMISSION_AGE_MS&&self.base>0&&self.amount>0&&matches!(self.quote.as_str(),"SOL"|"USDC")&&(!self.candidate||self.known&&self.wallet!=MAYHEM&&self.quality_revision.is_some())&&(!self.stale||self.known),"invalid rolling fact")
 }
}
fn adjust(n:&mut u64,add:bool)->Result<()>{*n=if add{n.checked_add(1)}else{n.checked_sub(1)}.ok_or("rolling count overflow/underflow")?;Ok(())}
fn flow(f:&mut Flow,r:&Fact,add:bool)->Result<()>{
 let(n,b,q)=if r.buy{(&mut f.buys,&mut f.buy_base,&mut f.buy_quote)}else{(&mut f.sells,&mut f.sell_base,&mut f.sell_quote)};
 adjust(n,add)?;*b=if add{b.checked_add(r.base as u128)}else{b.checked_sub(r.base as u128)}.ok_or("rolling base overflow/underflow")?;
 *q=if add{q.checked_add(r.amount as u128)}else{q.checked_sub(r.amount as u128)}.ok_or("rolling quote overflow/underflow")?;Ok(())
}
#[derive(Default)]
struct Member{flow:Flow,noncandidate:u64,unknown:u64,stale:u64,sigs:BTreeMap<String,u64>,buy_sizes:BTreeMap<(u64,i64),Option<String>>}
impl Member{
 fn accumulating(&self)->bool{self.flow.events()>0&&self.noncandidate==0&&self.flow.buy_quote>self.flow.sell_quote&&self.flow.buy_base>self.flow.sell_base}
 fn distributing(&self)->bool{self.flow.events()>0&&self.noncandidate==0&&self.flow.sell_quote>self.flow.buy_quote&&self.flow.sell_base>self.flow.buy_base}
 fn update(&mut self,r:&Fact,add:bool)->Result<()>{
  flow(&mut self.flow,r,add)?;
  if !r.candidate{adjust(&mut self.noncandidate,add)?}if !r.known{adjust(&mut self.unknown,add)?}if r.stale{adjust(&mut self.stale,add)?}
  if add{adjust(self.sigs.entry(r.signature.clone()).or_default(),true)?}else{
   let n=self.sigs.get_mut(&r.signature).ok_or("missing rolling signature")?;adjust(n,false)?;if *n==0{self.sigs.remove(&r.signature);}
  }
  if r.buy{let k=(r.amount,r.rowid);if add{require(self.buy_sizes.insert(k,r.prior_mean.clone()).is_none(),"duplicate buy fact")?}else{require(self.buy_sizes.remove(&k).is_some(),"missing buy fact")?}}
  Ok(())
 }
}
#[derive(Default)]
struct Group{flow:Flow,members:BTreeMap<String,Member>,accum:BTreeSet<String>,dist:BTreeSet<String>,unknown:u64,stale:u64}
impl Group{
 fn update(&mut self,r:&Fact,add:bool)->Result<()>{
  flow(&mut self.flow,r,add)?;if !r.known{adjust(&mut self.unknown,add)?}if r.stale{adjust(&mut self.stale,add)?}
  let m=self.members.entry(r.wallet.clone()).or_default();m.update(r,add)?;
  if m.accumulating(){self.accum.insert(r.wallet.clone());}else{self.accum.remove(&r.wallet);}
  if m.distributing(){self.dist.insert(r.wallet.clone());}else{self.dist.remove(&r.wallet);}
  if m.flow.events()==0{self.members.remove(&r.wallet);}
  Ok(())
 }
 // As in the original reference, shared signatures among accumulating
 // candidate addresses are excluded. Independent ownership is not inferred.
 fn distinct(&self)->usize{
  if self.accum.len()<2{return self.accum.len()}
  let mut counts=BTreeMap::<&str,usize>::new();
  for w in &self.accum{for s in self.members[w].sigs.keys(){*counts.entry(s.as_str()).or_default()+=1;}}
  self.accum.iter().filter(|w|self.members[*w].sigs.keys().all(|s|counts[s.as_str()]==1)).count()
 }
 fn view(&self)->Value{
  let mut sig_counts=BTreeMap::<&str,usize>::new();for w in &self.accum{for sig in self.members[w].sigs.keys(){*sig_counts.entry(sig.as_str()).or_default()+=1;}}
  let mut net=0u128;let members:Vec<_>=self.accum.iter().map(|w|{
   let m=&self.members[w];let n=m.flow.buy_quote-m.flow.sell_quote;net+=n;
   let max=m.buy_sizes.last_key_value();
   json!({"wallet":w,"distinctTransactionEligible":m.sigs.keys().all(|s|sig_counts[s.as_str()]==1),"netQuoteBuyRaw":n.to_string(),"netBaseRaw":(m.flow.buy_base-m.flow.sell_base).to_string(),"staleQuality":m.stale>0,"maxBuyEventRaw":max.map(|(k,_)|k.0.to_string()),"priorMeanAtMaxBuyRaw":max.and_then(|(_,v)|v.as_ref())})
  }).collect();
  let distinct=self.distinct();
  json!({"flow":self.flow.wire(),"addresses":self.members.len(),"unknownEvents":self.unknown,"staleQualityEvents":self.stale,"candidateAccumulatingAddresses":self.accum.len(),"candidateDistributingAddresses":self.dist.len(),"distinctTransactionCandidateAddresses":distinct,"candidateNetAccumulationRaw":net.to_string(),"candidateMembers":members,"convergenceCandidate":distinct>=2,"independentOwnershipVerified":false})
 }
}
struct Window{width:i64,expiry:BTreeMap<(i64,i64),Arc<Fact>>,groups:BTreeMap<Token,Group>,converged:BTreeSet<Token>}
impl Window{
 fn new(width:i64)->Self{Self{width,expiry:BTreeMap::new(),groups:BTreeMap::new(),converged:BTreeSet::new()}}
 fn refresh(&mut self,k:&Token,at:i64,rowid:Option<i64>,changes:&mut Vec<Value>,emit:bool){
  let before=self.converged.contains(k);let after=self.groups.get(k).is_some_and(|g|g.distinct()>=2);
  if after{self.converged.insert(k.clone());}else{self.converged.remove(k);}
  if emit&&before!=after{changes.push(json!({"windowMs":self.width,"mint":k.0,"quote":k.1,"kind":if after{"CONVERGENCE_ENTER"}else{"CONVERGENCE_EXIT"},"cause":if rowid.is_some(){"EVENT"}else{"EXPIRY"},"triggerRowid":rowid,"observedAtMs":at,"state":self.groups.get(k).map(Group::view),"executionReady":false}));}
 }
 fn insert(&mut self,r:Arc<Fact>,at:i64,changes:&mut Vec<Value>,emit:bool)->Result<()>{
  if r.stamp()<=at-self.width{return Ok(())}
  let k=r.token();require(self.expiry.insert((r.stamp(),r.rowid),r.clone()).is_none(),"duplicate rolling event")?;
  self.groups.entry(k.clone()).or_default().update(&r,true)?;self.refresh(&k,at,Some(r.rowid),changes,emit);Ok(())
 }
 fn expire(&mut self,at:i64,changes:&mut Vec<Value>)->Result<usize>{
  let mut touched=BTreeSet::new();let mut n=0;
  while self.expiry.first_key_value().is_some_and(|(k,_)|k.0<=at-self.width){
   let(_,r)=self.expiry.pop_first().unwrap();let k=r.token();let g=self.groups.get_mut(&k).ok_or("missing expiry group")?;
   g.update(&r,false)?;if g.flow.events()==0{self.groups.remove(&k);}touched.insert(k);n+=1;
  }
  for k in touched{self.refresh(&k,at,None,changes,true)}Ok(n)
 }
}
pub struct Rolling{windows:Vec<Window>,last_at:i64,last_rowid:i64}
impl Rolling{
 pub fn new(at:i64)->Self{Self{windows:WINDOWS.iter().map(|w|Window::new(*w)).collect(),last_at:at,last_rowid:0}}
 pub fn advance(&mut self,at:i64,changes:&mut Vec<Value>)->Result<usize>{
  require(at>=self.last_at,"rolling clock regressed")?;self.last_at=at;let mut expired=0;
  for w in &mut self.windows{expired=w.expire(at,changes)?;}Ok(expired)
 }
 pub fn restore(&mut self,r:Fact,at:i64)->Result<()>{
  r.validate(at)?;self.push(r,at,&mut vec![],false)
 }
 pub fn admit(&mut self,r:Fact,at:i64,changes:&mut Vec<Value>)->Result<()>{
  r.validate(at)?;self.push(r,at,changes,true)
 }
 fn push(&mut self,r:Fact,at:i64,changes:&mut Vec<Value>,emit:bool)->Result<()>{
  require(at==self.last_at&&r.rowid>self.last_rowid,"rolling event order regression")?;self.last_rowid=r.rowid;
  if r.stamp()<=at-WINDOWS[5]{return Ok(())}
  require(self.retained()<MAX_FACTS,"rolling capacity exhausted; no silent event eviction")?;
  let r=Arc::new(r);for w in &mut self.windows{w.insert(r.clone(),at,changes,emit)?;}Ok(())
 }
 pub fn retained(&self)->usize{self.windows.last().unwrap().expiry.len()}
 pub fn summary(&self)->Value{json!({"version":STREAM_VERSION,"scope":"ROLLING_CANONICAL_EVENT_OBSERVATIONS","asOfMs":self.last_at,"retainedFacts":self.retained(),"maxFacts":MAX_FACTS,"windows":self.windows.iter().map(|w|json!({"windowMs":w.width,"events":w.expiry.len(),"tokenQuoteGroups":w.groups.len(),"convergenceTokenGroups":w.converged.len()})).collect::<Vec<_>>(),"coverageComplete":false,"executionReady":false})}
 pub fn view(&self,mint:&str,quote:&str)->Value{let k=(mint.to_owned(),quote.to_owned());json!({"version":STREAM_VERSION,"mint":mint,"quote":quote,"asOfMs":self.last_at,"windows":self.windows.iter().map(|w|json!({"windowMs":w.width,"state":w.groups.get(&k).map(Group::view)})).collect::<Vec<_>>(),"executionReady":false})}
}
#[cfg(test)]
mod tests{
 use super::*;
 fn f(id:i64,w:&str,sig:&str,buy:bool,at:i64)->Fact{Fact{rowid:id,event:format!("e{id}"),signature:sig.into(),wallet:w.into(),mint:"m".into(),quote:"SOL".into(),slot:id,chain:at,received:at,observed:at,buy,base:10,amount:100,known:true,candidate:true,stale:false,quality_revision:Some(0),prior_mean:Some("50".into())}}
 #[test]fn cross_page_entry_and_exit_on_sale(){
  let mut r=Rolling::new(10000);let mut changes=vec![];r.admit(f(1,"a","s1",true,10000),10000,&mut changes).unwrap();assert!(changes.is_empty());
  r.advance(10250,&mut changes).unwrap();r.admit(f(2,"b","s2",true,10250),10250,&mut changes).unwrap();assert_eq!(changes.len(),6);assert_eq!(changes[0]["kind"],"CONVERGENCE_ENTER");
  r.admit(f(3,"a","s3",false,10250),10250,&mut changes).unwrap();assert_eq!(changes.len(),12);assert_eq!(changes[6]["kind"],"CONVERGENCE_EXIT");
 }
 #[test]fn shared_signature_and_unknown_context_fail_closed(){
  let mut r=Rolling::new(10000);let mut c=vec![];r.admit(f(1,"a","s",true,10000),10000,&mut c).unwrap();r.admit(f(2,"b","s",true,10000),10000,&mut c).unwrap();assert!(c.is_empty());
  let mut x=f(3,"a","s3",true,10000);x.candidate=false;x.known=false;r.admit(x,10000,&mut c).unwrap();assert!(c.is_empty());
 }
 #[test]fn expiry_and_restart_reproduce_state_without_false_entry(){
  let mut r=Rolling::new(10000);let mut c=vec![];let a=f(1,"a","s1",true,10000);let b=f(2,"b","s2",true,10000);r.admit(a.clone(),10000,&mut c).unwrap();r.admit(b.clone(),10000,&mut c).unwrap();
  let mut restored=Rolling::new(10000);restored.restore(a,10000).unwrap();restored.restore(b,10000).unwrap();assert_eq!(r.summary(),restored.summary());assert_eq!(r.view("m","SOL"),restored.view("m","SOL"));
  c.clear();restored.advance(11000,&mut c).unwrap();assert_eq!(c.len(),1);assert_eq!(c[0]["kind"],"CONVERGENCE_EXIT");assert_eq!(c[0]["cause"],"EXPIRY");assert_eq!(restored.retained(),2);restored.advance(310000,&mut c).unwrap();assert_eq!(restored.retained(),0);
 }
 #[test]fn currencies_and_late_admission_separate(){
  let mut r=Rolling::new(10000);let mut c=vec![];r.admit(f(1,"a","s1",true,10000),10000,&mut c).unwrap();let mut x=f(2,"b","s2",true,10000);x.quote="USDC".into();r.admit(x,10000,&mut c).unwrap();assert!(c.is_empty());
  assert!(r.admit(f(2,"c","s3",true,10000),10000,&mut c).is_err());assert!(r.advance(9999,&mut c).is_err());
 }
}
