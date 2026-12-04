//! Stateful Category 5 shadow ledger. Conditional observed FIFO, not net profit.
//! Raw history lives in the existing canonical projection; warm state retains
//! acquisition lots and matched-sale summaries only.
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use std::collections::{BTreeMap,VecDeque};
pub type Result<T>=std::result::Result<T,Box<dyn std::error::Error+Send+Sync>>;
pub const MAYHEM:&str="BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s";
pub const VERSION:&str="RUST-WALLET-HOT-SHADOW-1";
pub fn require(ok:bool,msg:&str)->Result<()>{if !ok{return Err(msg.to_owned().into())}Ok(())}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq,Hash,PartialOrd,Ord)]
pub struct Key{pub wallet:String,pub mint:String,pub quote:String}
#[derive(Clone,Debug)]
pub struct Trade{pub key:Key,pub event:String,pub signature:String,pub rowid:i64,pub slot:i64,pub chain:i64,pub received:i64,pub receipt:i64,pub buy:bool,pub base:u64,pub quote:u64}
#[derive(Clone,Debug,Default,Serialize,Deserialize,PartialEq,Eq)]
pub struct Flow{pub buys:u64,pub sells:u64,pub buy_base:u128,pub sell_base:u128,pub buy_quote:u128,pub sell_quote:u128}
impl Flow{
 pub fn add(&mut self,r:&Trade)->Result<()>{
  let(n,b,q)=if r.buy{(&mut self.buys,&mut self.buy_base,&mut self.buy_quote)}else{(&mut self.sells,&mut self.sell_base,&mut self.sell_quote)};
  *n=n.checked_add(1).ok_or("event overflow")?;*b=b.checked_add(r.base as u128).ok_or("base overflow")?;*q=q.checked_add(r.quote as u128).ok_or("quote overflow")?;Ok(())
 }
 pub fn merge(&mut self,x:&Self){self.buys+=x.buys;self.sells+=x.sells;self.buy_base+=x.buy_base;self.sell_base+=x.sell_base;self.buy_quote+=x.buy_quote;self.sell_quote+=x.sell_quote;}
 pub fn events(&self)->u64{self.buys+self.sells}
 pub fn wire(&self)->Value{json!({"buyCount":self.buys,"sellCount":self.sells,"buyBase":self.buy_base.to_string(),"sellBase":self.sell_base.to_string(),"buyQuote":self.buy_quote.to_string(),"sellQuote":self.sell_quote.to_string()})}
}
#[derive(Clone,Debug,Serialize,Deserialize)]
pub struct Lot{pub n:u64,pub v:u64,pub at:i64}
#[derive(Clone,Debug,Serialize,Deserialize)]
pub struct Outcome{pub event:String,pub slot:i64,pub cost:u128,pub proceeds:u64,pub holding:Option<u128>}
impl Outcome{
 pub fn pnl(&self)->i128{self.proceeds as i128-self.cost as i128}
 pub fn wire(&self,k:&Key)->Value{json!({"mint":k.mint,"quote":k.quote,"slot":self.slot,"eventKey":self.event,"costRaw":self.cost.to_string(),"proceedsRaw":self.proceeds.to_string(),"pnlRaw":self.pnl().to_string(),"holdingMs":self.holding.map(|x|x.to_string())})}
}
#[derive(Clone,Copy,Debug,Serialize,Deserialize,PartialEq,Eq)]
pub enum Status{Clean,Ambiguous,Dirty}
#[derive(Clone,Debug,Serialize,Deserialize)]
pub struct Group{
 pub flow:Flow,pub status:Status,pub max_slot:i64,pub last_rowid:i64,
 pub lots:VecDeque<Lot>,pub qty:u128,pub outcomes:Vec<Outcome>,pub unknown:u128,pub resets:u64,
}
impl Default for Group{fn default()->Self{Self{flow:Flow::default(),status:Status::Clean,max_slot:-1,last_rowid:0,lots:VecDeque::new(),qty:0,outcomes:vec![],unknown:0,resets:0}}}
impl Group{
 fn invalidate(&mut self,status:Status){self.status=status;self.lots=VecDeque::new();self.outcomes=vec![];self.qty=0;self.unknown=0;self.resets=0;}
 /// Live input is rowid ordered; seed/repair input is slot ordered. A lower
 /// slot than the prior group high-water needs independent chronological replay.
 pub fn apply(&mut self,r:&Trade)->Result<()>{
  require(r.base>0&&r.quote>0&&r.slot>=0&&r.chain>0&&r.rowid>0,"invalid trade")?;
  self.flow.add(r)?;self.last_rowid=self.last_rowid.max(r.rowid);
  let prior=self.max_slot;self.max_slot=self.max_slot.max(r.slot);
  if self.status!=Status::Clean{return Ok(())}
  if r.slot==prior{self.invalidate(Status::Ambiguous);return Ok(())}
  if r.slot<prior{self.invalidate(Status::Dirty);return Ok(())}
  if r.buy{self.lots.push_back(Lot{n:r.base,v:r.quote,at:r.chain});self.qty+=r.base as u128;return Ok(())}
  if r.base as u128>self.qty{self.unknown+=r.base as u128;self.resets+=1;self.lots.clear();self.qty=0;return Ok(())}
  let(mut left,mut cost,mut age,mut valid)=(r.base,0u128,0u128,true);
  while left>0{
   let l=self.lots.front_mut().ok_or("missing lot")?;let take=left.min(l.n);
   let part=(l.v as u128*take as u128/l.n as u128) as u64;
   cost+=part as u128;l.v-=part;l.n-=take;left-=take;self.qty-=take as u128;
   if r.chain<l.at{valid=false}else{age=age.checked_add(take as u128*(r.chain-l.at) as u128).ok_or("holding overflow")?;}
   if l.n==0{self.lots.pop_front();}
  }
  self.outcomes.push(Outcome{event:r.event.clone(),slot:r.slot,cost,proceeds:r.quote,holding:valid.then_some(age/r.base as u128)});Ok(())
 }
 pub fn basis(&self)->u128{self.lots.iter().map(|l|l.v as u128).sum()}
 pub fn position(&self,k:&Key)->Value{
  match self.status{
   Status::Clean=>json!({"mint":k.mint,"quote":k.quote,"status":"CONDITIONAL_OBSERVED_TRADE_LOTS","remainingRaw":self.qty.to_string(),"openBasisRaw":self.basis().to_string(),"unmatchedDisposalRaw":self.unknown.to_string(),"resets":self.resets,"matchedSales":self.outcomes.len()}),
   Status::Ambiguous=>json!({"mint":k.mint,"quote":k.quote,"status":"AMBIGUOUS_SLOT_ORDER"}),
   Status::Dirty=>json!({"mint":k.mint,"quote":k.quote,"status":"LATE_REPAIR_PENDING"})
  }
 }
 pub fn estimated_bytes(&self)->usize{std::mem::size_of::<Self>()+self.lots.capacity()*std::mem::size_of::<Lot>()+self.outcomes.capacity()*std::mem::size_of::<Outcome>()+self.outcomes.iter().map(|o|o.event.capacity()).sum::<usize>()}
}
#[derive(Default)]
struct Q{flow:Flow,matched:Vec<(i64,i128)>,cost:u128,proceeds:u128,mints:BTreeMap<String,i128>,dirty:usize}
/// Reproduce the reference candidate gates without floating point rounding
/// except the explicitly truncated 6-decimal concentration convention.
pub fn quality(wallet:&str,excluded:Option<&str>,groups:&[(Key,Group)])->Value{
 let mut by=BTreeMap::<String,Q>::new();
 for(k,g)in groups{
  let q=by.entry(k.quote.clone()).or_default();q.flow.merge(&g.flow);
  if g.status==Status::Dirty{q.dirty+=1;}
  for o in &g.outcomes{q.cost+=o.cost;q.proceeds+=o.proceeds as u128;q.matched.push((o.slot,o.pnl()));*q.mints.entry(k.mint.clone()).or_default()+=o.pnl();}
 }
 let mut quotes=serde_json::Map::new();let mut observations=0;
 for(quote,mut q)in by{
  observations+=q.flow.events();q.matched.sort_unstable_by_key(|x|x.0);
  let n=q.matched.len();let split=q.matched.get(n/2).map(|x|x.0);
  let early=q.matched.partition_point(|x|split.is_some_and(|s|x.0<s));
  let ep=q.matched[..early].iter().map(|x|x.1).sum::<i128>();let lp=q.matched[early..].iter().map(|x|x.1).sum::<i128>();
  let positive:Vec<_>=q.mints.values().copied().filter(|x|*x>0).collect();
  let total=positive.iter().sum::<i128>();let largest=positive.iter().copied().max().unwrap_or(0);
  let concentration=total>0&&largest*1_000_000/total<=500_000;
  let gates=json!({"sample":n>=30,"diversity":q.mints.len()>=10,"matchCoverage":q.flow.sells>0&&(n as u128)*5>=(q.flow.sells as u128)*4,"positiveReturn":q.cost>0&&q.proceeds>q.cost,"chronologicalConsistency":early>=10&&n-early>=10&&ep>0&&lp>0,"concentration":concentration});
  let eligible=gates.as_object().unwrap().values().all(|v|v.as_bool()==Some(true));
  let tier=if excluded.is_some()||wallet==MAYHEM{"EXCLUDED_ROLE"}else if q.dirty>0{"REPAIR_PENDING"}else if eligible{"OBSERVED_POSITIVE_CANDIDATE"}else if n>0{"OBSERVED_NOT_QUALIFIED"}else{"NO_MATCHED_HISTORY"};
  quotes.insert(quote,json!({"buyEvents":q.flow.buys,"sellEvents":q.flow.sells,"buyTurnoverRaw":q.flow.buy_quote.to_string(),"sellTurnoverRaw":q.flow.sell_quote.to_string(),"meanBuyEventRaw":if q.flow.buys>0{Some((q.flow.buy_quote/q.flow.buys as u128).to_string())}else{None},"matchedSales":n,"unmatchedOrAmbiguousSales":q.flow.sells-n as u64,"matchedMints":q.mints.len(),"matchedCostRaw":q.cost.to_string(),"matchedProceedsRaw":q.proceeds.to_string(),"conditionalGrossPnlRaw":if n>0{Some((q.proceeds as i128-q.cost as i128).to_string())}else{None},"positiveMints":positive.len(),"earlyMatched":early,"lateMatched":n-early,"earlyPnlRaw":ep.to_string(),"latePnlRaw":lp.to_string(),"gates":gates,"tier":tier,"dirtyGroups":q.dirty}));
 }
 json!({"wallet":wallet,"observations":observations,"excludedRole":excluded,"quotes":quotes,"netProfitVerified":false,"skillVerified":false})
}
#[cfg(test)]
mod tests{
 use super::*;
 fn r(id:i64,slot:i64,buy:bool,base:u64,quote:u64)->Trade{Trade{key:Key{wallet:"w".into(),mint:"m".into(),quote:"SOL".into()},event:id.to_string(),signature:"s".into(),rowid:id,slot,chain:slot*1000+1000,received:slot*1000+1000,receipt:id,buy,base,quote}}
 #[test] fn partial_lot_remainder_and_reset(){let mut g=Group::default();g.apply(&r(1,1,true,3,10)).unwrap();g.apply(&r(2,2,false,1,5)).unwrap();assert_eq!(g.outcomes[0].cost,3);assert_eq!(g.basis(),7);g.apply(&r(3,3,false,2,8)).unwrap();assert_eq!(g.outcomes[1].cost,7);assert_eq!(g.qty,0);g.apply(&r(4,4,false,1,1)).unwrap();assert_eq!(g.unknown,1);assert_eq!(g.resets,1);}
 #[test] fn same_slot_invalidates_entire_group(){let mut g=Group::default();for x in [r(1,1,true,10,100),r(2,2,false,10,120),r(3,2,true,1,1)]{g.apply(&x).unwrap()}assert_eq!(g.status,Status::Ambiguous);assert!(g.outcomes.is_empty());assert_eq!(g.flow.events(),3);}
 #[test] fn late_row_never_preserves_unproven_basis(){let mut g=Group::default();for x in [r(1,1,true,10,100),r(2,3,false,10,120),r(3,2,true,5,60)]{g.apply(&x).unwrap()}assert_eq!(g.status,Status::Dirty);assert!(g.outcomes.is_empty());assert_eq!(g.flow.events(),3);}
 #[test] fn checkpoint_roundtrip_keeps_cost(){let mut g=Group::default();g.apply(&r(1,1,true,10,123)).unwrap();let mut h:Group=serde_json::from_slice(&serde_json::to_vec(&g).unwrap()).unwrap();h.apply(&r(2,2,false,10,140)).unwrap();assert_eq!(h.outcomes[0].cost,123);}
 #[test] fn quote_separation_and_candidate_gates(){let mut groups=vec![];for i in 0..10{let mut g=Group::default();for j in 0..4{let s=i*10+j*2+1;g.apply(&r(s,s,true,10,100)).unwrap();g.apply(&r(s+1,s+1,false,10,120)).unwrap();}groups.push((Key{wallet:"w".into(),mint:i.to_string(),quote:"SOL".into()},g));}let q=quality("w",None,&groups);assert_eq!(q["quotes"]["SOL"]["tier"],"OBSERVED_POSITIVE_CANDIDATE");assert_eq!(q["quotes"]["SOL"]["matchedSales"],40);groups[0].1.status=Status::Dirty;assert_eq!(quality("w",None,&groups)["quotes"]["SOL"]["tier"],"REPAIR_PENDING");}
}
