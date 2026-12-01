//! RUST.5S.3: bounded shadow hot memory. Live observations are provisional;
//! only durable token-index trade facts are canonical. No execution decisions.
use crate::{token_identity as ident,tokens};
use meme_storage::Prepared;
use rusqlite::{Connection,OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest,Sha256};
use std::{collections::{HashMap,HashSet},sync::{Arc,Mutex},time::Instant};

const RETAIN:i64=330_000;
const MAX_TRADES:usize=100_000;
const MAX_CANDIDATES:usize=50_000;
const MAX_IDENTITIES:usize=20_000;
const MAX_ORACLES:usize=4096;
const RECONCILE_PAGE:usize=8192;
const CHECK_PAGE:usize=2048;
const LATENCY_BOUNDS:[i64;10]=[10,25,50,100,250,500,1000,2000,5000,10000];
fn latency_bucket(ms:i64)->usize{LATENCY_BOUNDS.iter().position(|b|ms<=*b).unwrap_or(LATENCY_BOUNDS.len())}
const WINDOWS:[(&str,i64);6]=[("1s",1000),("5s",5000),("15s",15000),("30s",30000),("1m",60000),("5m",300000)];

#[derive(Clone,Debug)]
struct Identity{mint:String,curve:String,quote:String,slot:i64,launch:Option<i64>,completed:Option<i64>,supply:Option<u64>,supply_source:&'static str,supply_valid_until:Option<i64>,last_seen:i64,name:Option<String>,symbol:Option<String>,image:Option<String>}
#[derive(Clone,Debug)]
struct Pool{mint:String,quote:String,last_seen:i64}
#[derive(Clone,Debug)]
pub struct Price{pub symbol:&'static str,pub published:i64,pub received:i64,pub usd:f64}
#[derive(Clone,Debug)]
struct Candidate{
    key:String,signature:String,receipt_hash:String,slot:i64,chain:i64,received:i64,batch:u64,ordinal:i64,
    mint:Option<String>,pair:String,quote:Option<String>,wallet:String,buy:bool,
    base:u64,amount:u64,curve_mark:Option<f64>,reserve:Option<u64>,
}
#[derive(Clone,Debug)]
struct Fact{
    key:String,mint:String,pair:String,quote:String,wallet:String,buy:bool,slot:i64,chain:i64,received:i64,
    base:u64,amount:u64,mark:f64,is_curve:bool,reserve:Option<f64>,usd:Option<f64>,batch:Option<u64>,receipt:Option<i64>,ordinal:i64,
}
#[derive(Clone,Debug,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Status{
    pub enabled:bool,pub healthy:bool,pub seeded:bool,pub index_cursor:i64,pub canonical_rowid:i64,pub canonical_high_rowid:i64,
    pub observed_batches:u64,pub durable_through_batch:u64,pub observed_candidates:u64,pub duplicate_candidates:u64,
    pub ambiguous_receipts:u64,pub invalid_candidates:u64,pub unsupported_quotes:u64,pub signature_conflicts:u64,
    pub rejected_by_index:u64,pub canonical_trades:usize,pub provisional_candidates:usize,pub unresolved_candidates:usize,pub unresolved_by_reason:HashMap<&'static str,usize>,pub targeted_identity_hits:u64,pub targeted_pool_hits:u64,
    pub provisional_trades:usize,pub raw_durable_unindexed_trades:usize,pub uncommitted_trades:usize,pub tracked_identities:usize,pub tracked_pools:usize,
    pub capacity_evictions:u64,pub expired_candidates:u64,pub expired_canonical:u64,pub canonical_seed_truncated:bool,
    pub last_observed_at_ms:Option<i64>,pub last_reconciled_at_ms:Option<i64>,pub max_observe_ms:f64,pub max_reconcile_ms:f64,pub max_receipt_to_memory_ms:i64,pub last_receipt_to_memory_ms:Option<i64>,
    pub receipt_to_memory_latency_buckets:[u64;11],pub chain_to_memory_latency_buckets:[u64;11],
    pub source_latency:HashMap<&'static str,SourceLatency>,
    pub last_error:Option<&'static str>,pub coverage_complete:bool,pub retained_window_ms:i64,pub max_canonical_trades:usize,pub max_candidates:usize,pub max_identities:usize,
}
#[derive(Clone,Debug,Default,Serialize)]
#[serde(rename_all="camelCase")]
pub struct SourceLatency{
    candidates:u64,event_to_receipt_buckets:[u64;11],receipt_to_memory_buckets:[u64;11],event_to_memory_buckets:[u64;11],
}
#[derive(Default)]
struct Memory{
    status:Status,canonical:HashMap<String,Fact>,candidates:HashMap<String,Candidate>,
    identities:HashMap<String,Identity>,pools:HashMap<String,Pool>,
    // Only relevant rolling-window signature witnesses; canonical projection
    // independently owns the persistent signature/slot authority.
    signatures:HashMap<String,(i64,i64)>,prices:Vec<Price>,pool_scope:HashMap<String,i64>,last_prune:i64,check_offset:usize,
}
#[derive(Clone,Default)]
pub struct Monitor(Arc<Mutex<Memory>>);
impl Monitor{
    pub fn new(enabled:bool)->Self{
        let memory=Memory{status:Status{enabled,healthy:enabled,retained_window_ms:RETAIN,max_canonical_trades:MAX_TRADES,max_candidates:MAX_CANDIDATES,max_identities:MAX_IDENTITIES,..Status::default()},..Memory::default()};
        Self(Arc::new(Mutex::new(memory)))
    }
    pub fn enabled(&self)->bool{self.0.lock().unwrap_or_else(|p|p.into_inner()).status.enabled}
    pub fn status(&self)->Status{
        let m=self.0.lock().unwrap_or_else(|p|p.into_inner());status_at(&m,tokens::now())
    }
    pub fn fail(&self,reason:&'static str){
        let mut m=self.0.lock().unwrap_or_else(|p|p.into_inner());m.status.healthy=false;m.status.last_error=Some(reason);
    }
    pub fn ack(&self,batch:u64){
        let mut m=self.0.lock().unwrap_or_else(|p|p.into_inner());
        if batch==m.status.durable_through_batch+1&&batch<=m.status.observed_batches{m.status.durable_through_batch=batch;}
        else{m.status.healthy=false;m.status.last_error=Some("HOT_MEMORY_ACK_ORDER");}
    }
    pub fn observe<'a>(&self,items:impl IntoIterator<Item=(&'a Prepared,Option<Price>)>)->u64{
        let started=Instant::now();let at=tokens::now();
        let mut m=self.0.lock().unwrap_or_else(|p|p.into_inner());
        m.status.observed_batches+=1;let batch=m.status.observed_batches;
        prune(&mut m,at);
        for (prepared,price) in items{
            if let Some(p)=price{add_price(&mut m,p);}
            let Some(observation)=prepared.preview()else{continue;};
            if !["program_log","native_full_transaction","transaction_detail","wallet_reconciliation_transaction"].contains(&observation.kind){continue;}
            let Ok(report)=serde_json::from_str::<Value>(observation.report)else{m.status.invalid_candidates+=1;continue;};
            if report["truncated"].as_bool()!=Some(false)||report["mixedOrderUnverified"].as_bool()!=Some(false)||report["failedInvocation"].as_bool()==Some(true){
                m.status.ambiguous_receipts+=1;continue;
            }
            if observation.received_at<at-RETAIN||observation.received_at>at||observation.slot<0{continue;}
            if m.signatures.get(observation.signature).is_some_and(|(slot,_)|*slot!=observation.slot){
                m.status.signature_conflicts+=1;continue;
            }
            if m.signatures.len()>=MAX_CANDIDATES&&!m.signatures.contains_key(observation.signature){m.status.capacity_evictions+=1;continue;}
            m.signatures.insert(observation.signature.to_owned(),(observation.slot,observation.received_at));
            let Some(events)=report["events"].as_array()else{continue;};
            let mut occurrences=HashMap::<(&str,&str),u64>::new();
            for (ordinal,event) in events.iter().enumerate(){
                let (Some(program),Some(name),Some(payload))=(event["program"].as_str(),event["name"].as_str(),event["payload"].as_str())else{m.status.invalid_candidates+=1;continue;};
                let f=&event["fields"];
                let Some(chain)=stamp(f,observation.received_at)else{m.status.invalid_candidates+=1;continue;};
                let occurrence=occurrences.entry((program,payload)).or_default();*occurrence+=1;
                let key=hex::encode(Sha256::digest(format!("{}:{}:{program}:{payload}:{occurrence}",observation.signature,observation.slot)));
                if chain<at-RETAIN{continue;}
                if apply_identity(&mut m,program,name,f,observation.slot,chain){continue;}
                if !matches!((program,name),("pumpfun","TradeEvent")|("pumpswap","BuyEvent"|"SellEvent")){continue;}
                if m.canonical.contains_key(&key)||m.candidates.contains_key(&key){m.status.duplicate_candidates+=1;continue;}
                let Some(mut candidate)=candidate(program,name,f)else{m.status.invalid_candidates+=1;continue;};
                if candidate.quote.as_ref().is_some_and(|q|ident::quote(q).is_none()){m.status.unsupported_quotes+=1;continue;}
                if m.candidates.len()>=MAX_CANDIDATES{m.status.capacity_evictions+=1;continue;}
                candidate.key=key.clone();candidate.signature=observation.signature.to_owned();candidate.receipt_hash=observation.sha256.to_owned();candidate.slot=observation.slot;
                candidate.chain=chain;candidate.received=observation.received_at;candidate.batch=batch;candidate.ordinal=ordinal as i64;
                if let Some(mint)=&candidate.mint{if let Some(i)=m.identities.get_mut(mint){i.last_seen=i.last_seen.max(chain);}}
                if let Some(p)=m.pools.get_mut(&candidate.pair){p.last_seen=p.last_seen.max(chain);}
                m.candidates.insert(key,candidate);m.status.observed_candidates+=1;
                m.status.last_observed_at_ms=Some(at);
                let observed=tokens::now();let age=observed.saturating_sub(observation.received_at);
                m.status.last_receipt_to_memory_ms=Some(age);m.status.max_receipt_to_memory_ms=m.status.max_receipt_to_memory_ms.max(age);
                m.status.receipt_to_memory_latency_buckets[latency_bucket(age)]+=1;
                m.status.chain_to_memory_latency_buckets[latency_bucket(observed.saturating_sub(chain))]+=1;
                let source=match observation.kind{"program_log"=>"program_log","native_full_transaction"=>"native_full_transaction",
                    "transaction_detail"=>"transaction_detail",_=>"wallet_reconciliation_transaction"};
                let latency=m.status.source_latency.entry(source).or_default();
                latency.candidates+=1;latency.event_to_receipt_buckets[latency_bucket(observation.received_at.saturating_sub(chain))]+=1;
                latency.receipt_to_memory_buckets[latency_bucket(age)]+=1;
                latency.event_to_memory_buckets[latency_bucket(observed.saturating_sub(chain))]+=1;
            }
        }
        m.status.max_observe_ms=m.status.max_observe_ms.max(started.elapsed().as_secs_f64()*1000.0);
        batch
    }
    pub fn recovery_demands(&self)->HashMap<(String,String),usize>{
        let m=self.0.lock().unwrap_or_else(|p|p.into_inner());
        let at=tokens::now();let mut out=HashMap::new();
        for c in m.candidates.values().filter(|c|c.chain>=at-300_000&&c.chain<=at&&!m.canonical.contains_key(&c.key)){
            if let Some((kind,key))=dependency(&m,c){*out.entry((kind.to_owned(),key.to_owned())).or_default()+=1;}
        }
        out
    }
    pub fn view(&self,limit:usize,mint:Option<&str>,canonical_only:bool)->View{
        let at=tokens::now();
        // Copy bounded facts under the lock, aggregate outside it. No database
        // or network access in an HTTP hot-view request.
        let (status,mut facts,candidates,identities,pools,prices)={
            let m=self.0.lock().unwrap_or_else(|p|p.into_inner());
            let status=status_at(&m,at);
            let facts:Vec<Fact>=m.canonical.values().filter(|f|f.chain>=at-300_000&&f.chain<=at&&mint.is_none_or(|k|k==f.mint)).cloned().collect();
            let candidates:Vec<Candidate>=if canonical_only{vec![]}else{m.candidates.values().filter(|c|c.chain>=at-300_000&&c.chain<=at&&!m.canonical.contains_key(&c.key)).cloned().collect()};
            (status,facts,candidates,m.identities.clone(),m.pools.clone(),m.prices.clone())
        };
        facts.extend(candidates.iter().filter_map(|c|resolve(&identities,&pools,&prices,c)).filter(|f|mint.is_none_or(|k|k==f.mint)));
        facts.sort_unstable_by(|a,b|(a.slot,a.chain,a.received,a.receipt.unwrap_or(i64::MAX),a.batch,a.ordinal,&a.key).cmp(&(b.slot,b.chain,b.received,b.receipt.unwrap_or(i64::MAX),b.batch,b.ordinal,&b.key)));
        let mut grouped=HashMap::<String,Vec<Fact>>::new();
        for f in facts{grouped.entry(f.mint.clone()).or_default().push(f);}
        let mut groups:Vec<_>=grouped.into_iter().collect();
        groups.sort_unstable_by(|a,b|b.1.last().map(|f|f.chain).cmp(&a.1.last().map(|f|f.chain)).then(a.0.cmp(&b.0)));
        let total=groups.len();groups.truncate(limit.clamp(1,500));
        let tokens=groups.into_iter().map(|(mint,rows)|token_view(mint,&rows,&identities,&prices,at,status.durable_through_batch)).collect();
        View{status,as_of_ms:at,total,tokens,canonical_only,coverage_complete:false,execution_ready:false}
    }
}
fn stamp(f:&Value,received:i64)->Option<i64>{let n=f["timestamp"].as_str()?.parse::<i64>().ok()?.checked_mul(1000)?;(n>0&&n<=received).then_some(n)}
fn pk<'a>(f:&'a Value,k:&str)->Option<&'a str>{let s=f[k].as_str()?;ident::key(s)?;Some(s)}
fn amt(f:&Value,k:&str)->Option<u64>{f[k].as_str()?.parse().ok()}
fn pos(f:&Value,k:&str)->Option<u64>{amt(f,k).filter(|n|*n>0)}
fn add_price(m:&mut Memory,p:Price){
    if !["SOL","USDC"].contains(&p.symbol)||!p.usd.is_finite()||p.usd<=0.0||p.published>p.received||p.received-p.published>120_000{return;}
    if m.prices.iter().any(|o|o.symbol==p.symbol&&o.published==p.published&&o.received==p.received){return;}
    if m.prices.len()>=MAX_ORACLES{m.prices.remove(0);m.status.capacity_evictions+=1;}
    m.prices.push(p);
}
fn insert_identity(m:&mut Memory,mut i:Identity){
    if let Some(old)=m.identities.get(&i.mint){
        if !ident::same_quote(&old.quote,&i.quote)||old.curve!=i.curve{return;}
        if old.launch.is_some(){return;}
        i.completed=old.completed.or(i.completed);
        i.last_seen=i.last_seen.max(old.last_seen);
        i.name=i.name.or_else(||old.name.clone());i.symbol=i.symbol.or_else(||old.symbol.clone());i.image=old.image.clone();
    }else if m.identities.len()>=MAX_IDENTITIES{m.status.capacity_evictions+=1;return;}
    m.identities.insert(i.mint.clone(),i);
}
fn insert_pool(m:&mut Memory,address:String,p:Pool){
    if m.pools.len()>=MAX_IDENTITIES&&!m.pools.contains_key(&address){m.status.capacity_evictions+=1;return;}
    m.pools.entry(address).and_modify(|old|{if old.mint==p.mint&&ident::same_quote(&old.quote,&p.quote){old.last_seen=old.last_seen.max(p.last_seen);}}).or_insert(p);
}
fn apply_identity(m:&mut Memory,program:&str,name:&str,f:&Value,slot:i64,chain:i64)->bool{
    match (program,name){
        ("pumpfun","CreateEvent")=>{
            if let (Some(mint),Some(curve),Some(q),Some(supply))=(pk(f,"mint"),pk(f,"bonding_curve"),pk(f,"quote_mint"),pos(f,"token_total_supply")){
                if ident::curve(mint).as_deref()==Some(curve)&&ident::quote(q).is_some(){
                    insert_identity(m,Identity{mint:mint.into(),curve:curve.into(),quote:q.into(),slot,launch:Some(chain),completed:None,supply:Some(supply),supply_source:"NATIVE_LAUNCH_SUPPLY",supply_valid_until:None,last_seen:chain,name:f["name"].as_str().filter(|s|s.len()<=256).map(str::to_owned),symbol:f["symbol"].as_str().filter(|s|s.len()<=64).map(str::to_owned),image:None});
                }
            }true
        }
        ("pumpfun","CompleteEvent"|"CompletePumpAmmMigrationEvent")=>{
            if let (Some(mint),Some(curve),Some(q))=(pk(f,"mint"),pk(f,"bonding_curve"),pk(f,"quote_mint")){
                if ident::curve(mint).as_deref()==Some(curve)&&ident::quote(q).is_some(){
                    if let Some(i)=m.identities.get_mut(mint){
                        if ident::same_quote(&i.quote,q){i.completed=Some(i.completed.map_or(slot,|s|s.min(slot)));}
                    }
                    if let Some(pool)=pk(f,"pool").filter(|p|ident::canonical_pool(mint,q).as_deref()==Some(*p)){
                        insert_pool(m,pool.into(),Pool{mint:mint.into(),quote:q.into(),last_seen:chain});
                    }
                }
            }true
        }
        ("pumpswap","CreatePoolEvent")=>{
            if let (Some(mint),Some(q),Some(pool))=(pk(f,"base_mint"),pk(f,"quote_mint"),pk(f,"pool")){
                if ident::canonical_pool(mint,q).as_deref()==Some(pool)&&f["base_mint_decimals"].as_u64()==Some(6)&&ident::quote(q).is_some_and(|(_,d)|f["quote_mint_decimals"].as_u64()==Some(u64::from(d))){
                    insert_pool(m,pool.into(),Pool{mint:mint.into(),quote:q.into(),last_seen:chain});
                }
            }true
        }
        _=>false
    }
}
fn candidate(program:&str,name:&str,f:&Value)->Option<Candidate>{
    let wallet=pk(f,"user")?.to_owned();
    let (mint,pair,quote,buy,base,amount,curve_mark,reserve)=if program=="pumpfun"{
        let mint=pk(f,"mint")?;let q=pk(f,"quote_mint")?;
        let virtual_quote=pos(f,"virtual_quote_reserves")?;let virtual_base=pos(f,"virtual_token_reserves")?;
        // Unknown quote remains unknown; don't silently assume SOL decimals.
        let mark=ident::quote(q).map(|(_,d)|virtual_quote as f64/10_f64.powi(d as i32)/(virtual_base as f64/1e6));
        (Some(mint.to_owned()),ident::curve(mint)?,Some(q.to_owned()),f["is_buy"].as_bool()?,pos(f,"token_amount")?,pos(f,"quote_amount")?,mark,amt(f,"real_quote_reserves"))
    }else{
        let buy=name=="BuyEvent";
        (None,pk(f,"pool")?.to_owned(),None,buy,pos(f,if buy{"base_amount_out"}else{"base_amount_in"})?,
            pos(f,if buy{"quote_amount_in"}else{"quote_amount_out"})?,None,None)
    };
    Some(Candidate{key:String::new(),signature:String::new(),receipt_hash:String::new(),slot:0,chain:0,received:0,batch:0,ordinal:0,mint,pair,quote,wallet,buy,base,amount,curve_mark,reserve})
}
fn oracle(prices:&[Price],symbol:&str,chain:i64,received:i64)->Option<f64>{
    prices.iter().filter(|p|p.symbol==symbol&&p.published<=chain&&p.published>=chain-120_000&&p.received<=received)
        .max_by_key(|p|(p.published,p.received)).map(|p|p.usd)
}
fn resolve(identities:&HashMap<String,Identity>,pools:&HashMap<String,Pool>,prices:&[Price],c:&Candidate)->Option<Fact>{
    let (mint,q)=if let Some(mint)=&c.mint{(mint,c.quote.as_ref()?)}else{let p=pools.get(&c.pair)?;(&p.mint,&p.quote)};
    let i=identities.get(mint)?;
    if !ident::same_quote(&i.quote,q)||i.supply.is_none()||i.launch.is_some()&&c.slot<i.slot{return None;}
    if c.mint.is_some()&&(i.curve!=c.pair||i.completed.is_some_and(|s|c.slot>s)){return None;}
    let (symbol,dec)=ident::quote(q)?;
    let mark=c.curve_mark.unwrap_or_else(||c.amount as f64/10_f64.powi(dec as i32)/(c.base as f64/1e6));
    if !mark.is_finite()||mark<=0.0{return None;}
    let usd=oracle(prices,symbol,c.chain,c.received).map(|p|c.amount as f64/10_f64.powi(dec as i32)*p);
    Some(Fact{key:c.key.clone(),mint:mint.clone(),pair:c.pair.clone(),quote:symbol.into(),wallet:c.wallet.clone(),buy:c.buy,
        slot:c.slot,chain:c.chain,received:c.received,base:c.base,amount:c.amount,mark,is_curve:c.mint.is_some(),
        reserve:c.reserve.map(|n|n as f64/10_f64.powi(dec as i32)),usd,batch:Some(c.batch),receipt:None,ordinal:c.ordinal})
}
fn prune(m:&mut Memory,at:i64){
    if at-m.last_prune<1000{return;}
    m.last_prune=at;
    let before=m.candidates.len();m.candidates.retain(|_,c|c.chain>=at-RETAIN);m.status.expired_candidates+=(before-m.candidates.len()) as u64;
    let before=m.canonical.len();m.canonical.retain(|_,f|f.chain>=at-RETAIN);m.status.expired_canonical+=(before-m.canonical.len()) as u64;
    m.signatures.retain(|_,(_,received)|*received>=at-RETAIN);
    m.prices.retain(|p|p.received>=at-RETAIN-120_000);
    m.identities.retain(|_,i|i.last_seen>=at-3_600_000);
    m.pools.retain(|_,p|p.last_seen>=at-3_600_000);
    m.pool_scope.retain(|_,until|*until>at);
}
fn status_at(m:&Memory,at:i64)->Status{
    let mut status=m.status.clone();
    status.canonical_trades=m.canonical.values().filter(|f|f.chain>=at-300_000&&f.chain<=at).count();
    status.provisional_candidates=m.candidates.values().filter(|c|c.chain>=at-300_000&&c.chain<=at&&!m.canonical.contains_key(&c.key)).count();
    // Count resolution eligibility without constructing every Fact or looking up
    // historical oracle prices on status requests.
    status.provisional_trades=m.candidates.values().filter(|c|c.chain>=at-300_000&&c.chain<=at&&!m.canonical.contains_key(&c.key)&&resolved_identity(m,c)).count();
    status.raw_durable_unindexed_trades=m.candidates.values().filter(|c|c.chain>=at-300_000&&c.chain<=at&&c.batch<=status.durable_through_batch&&!m.canonical.contains_key(&c.key)&&resolved_identity(m,c)).count();
    status.uncommitted_trades=status.provisional_trades.saturating_sub(status.raw_durable_unindexed_trades);
    status.unresolved_candidates=status.provisional_candidates.saturating_sub(status.provisional_trades);
    for c in m.candidates.values().filter(|c|c.chain>=at-300_000&&c.chain<=at&&!m.canonical.contains_key(&c.key)){
        if let Some(reason)=unresolved_reason(m,c){*status.unresolved_by_reason.entry(reason).or_default()+=1;}
    }
    status.tracked_identities=m.identities.len();status.tracked_pools=m.pools.len();
    status
}
fn dependency<'a>(m:&'a Memory,c:&'a Candidate)->Option<(&'static str,&'a str)>{
    let mint=if let Some(mint)=&c.mint{mint}else if let Some(p)=m.pools.get(&c.pair){&p.mint}else{return Some(("pool",&c.pair));};
    if m.identities.get(mint).is_none_or(|i|i.supply.is_none()){Some(("mint",mint))}else{None}
}
fn unresolved_reason(m:&Memory,c:&Candidate)->Option<&'static str>{
    let (mint,q)=if let Some(mint)=&c.mint{
        let Some(q)=c.quote.as_ref()else{return Some("QUOTE_MISSING");};(mint,q)
    }else if let Some(p)=m.pools.get(&c.pair){(&p.mint,&p.quote)}else{return Some(if m.pool_scope.get(&c.pair).is_some_and(|t|*t>tokens::now()){"POOL_OUTSIDE_CANONICAL_SCOPE"}else{"POOL_MAPPING_MISSING"});};
    let Some(i)=m.identities.get(mint)else{return Some("MINT_IDENTITY_MISSING");};
    if ident::quote(q).is_none(){return Some("UNSUPPORTED_QUOTE");}
    if !ident::same_quote(&i.quote,q){return Some("IDENTITY_QUOTE_CONFLICT");}
    if i.supply.is_none(){return Some("SUPPLY_MISSING_OR_STALE");}
    if i.launch.is_some()&&c.slot<i.slot{return Some("PRE_LAUNCH_SLOT");}
    if c.mint.is_some()&&i.curve!=c.pair{return Some("CURVE_CONFLICT");}
    if c.mint.is_some()&&i.completed.is_some_and(|s|c.slot>s){return Some("POST_MIGRATION_CURVE");}
    None
}
fn resolved_identity(m:&Memory,c:&Candidate)->bool{unresolved_reason(m,c).is_none()}
#[derive(Default,Serialize)]
#[serde(rename_all="camelCase")]
struct Flow{buys:u64,sells:u64,buy_raw:String,sell_raw:String,base_buy_raw:String,base_sell_raw:String}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct Window{buys:u64,sells:u64,unique_buyers:usize,unique_sellers:usize,canonical_trades:u64,provisional_trades:u64,
    raw_durable_unindexed_trades:u64,unpriced_trades:u64,observed_priced_volume_usd:f64,volume_usd:Option<f64>,
    net_observed_usd:Option<f64>,by_quote:HashMap<String,Flow>,volume_quality:VolumeQuality}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct VolumeQuality{
    priced_trades:u64,priced_buys:u64,priced_sells:u64,buy_usd:f64,sell_usd:f64,
    average_trade_usd:Option<f64>,median_trade_usd:Option<f64>,largest_trade_usd:Option<f64>,
    trades_under_1_usd:u64,trades_under_5_usd:u64,buys_at_least_5_usd:u64,sells_at_least_5_usd:u64,
    wallets_on_both_sides:usize,buyer_wallets_at_least_5_usd:usize,seller_wallets_at_least_5_usd:usize,
    top_wallet_priced_volume_share:Option<f64>,top_buyer_priced_notional_share:Option<f64>,
    top_seller_priced_notional_share:Option<f64>,priced_notional_imbalance:Option<f64>,
    all_trades_priced:bool,genuine_participants_verified:bool,
}
#[derive(Default)]
struct FlowSum{buys:u64,sells:u64,buy:u128,sell:u128,base_buy:u128,base_sell:u128}
fn window(rows:&[Fact],at:i64,span:i64,ack:u64)->Window{
    let mut buyers=HashSet::new();let mut sellers=HashSet::new();let mut flows=HashMap::<String,FlowSum>::new();
    let(mut buys,mut sells,mut canonical,mut provisional,mut acknowledged,mut missing)=(0,0,0,0,0,0);
    let(mut volume,mut net)=(0.0,0.0);
    let(mut buy_usd,mut sell_usd)=(0.0,0.0);
    let(mut priced_buys,mut priced_sells,mut buys_ge5,mut sells_ge5,mut under1,mut under5)=(0,0,0,0,0,0);
    let mut sizes=Vec::<f64>::new();
    let mut buyer_usd=HashMap::<&str,f64>::new();let mut seller_usd=HashMap::<&str,f64>::new();
    let mut wallet_usd=HashMap::<&str,f64>::new();
    for f in rows.iter().filter(|f|f.chain>=at-span&&f.chain<=at){
        let flow=flows.entry(f.quote.clone()).or_default();
        if f.buy{buys+=1;buyers.insert(&f.wallet);flow.buys+=1;flow.buy+=u128::from(f.amount);flow.base_buy+=u128::from(f.base);}
        else{sells+=1;sellers.insert(&f.wallet);flow.sells+=1;flow.sell+=u128::from(f.amount);flow.base_sell+=u128::from(f.base);}
        if let Some(batch)=f.batch{provisional+=1;if batch<=ack{acknowledged+=1;}}else{canonical+=1;}
        if let Some(usd)=f.usd.filter(|v|v.is_finite()&&*v>=0.0){
            volume+=usd;net+=if f.buy{usd}else{-usd};sizes.push(usd);
            under1+=u64::from(usd<1.0);under5+=u64::from(usd<5.0);
            *wallet_usd.entry(&f.wallet).or_default()+=usd;
            if f.buy{buy_usd+=usd;priced_buys+=1;buys_ge5+=u64::from(usd>=5.0);*buyer_usd.entry(&f.wallet).or_default()+=usd;}
            else{sell_usd+=usd;priced_sells+=1;sells_ge5+=u64::from(usd>=5.0);*seller_usd.entry(&f.wallet).or_default()+=usd;}
        }else{missing+=1;}
    }
    sizes.sort_unstable_by(f64::total_cmp);
    let n=sizes.len();
    let median=if n==0{None}else if n&1==0{Some((sizes[n/2-1]+sizes[n/2])/2.0)}else{Some(sizes[n/2])};
    let share=|wallets:&HashMap<&str,f64>,total:f64|if total>0.0{wallets.values().copied().reduce(f64::max).map(|n|n/total)}else{None};
    let volume_quality=VolumeQuality{priced_trades:n as u64,priced_buys,priced_sells,buy_usd,sell_usd,
        average_trade_usd:(n>0).then(||volume/n as f64),median_trade_usd:median,largest_trade_usd:sizes.last().copied(),
        trades_under_1_usd:under1,trades_under_5_usd:under5,buys_at_least_5_usd:buys_ge5,sells_at_least_5_usd:sells_ge5,
        wallets_on_both_sides:buyers.intersection(&sellers).count(),
        buyer_wallets_at_least_5_usd:buyer_usd.values().filter(|n|**n>=5.0).count(),
        seller_wallets_at_least_5_usd:seller_usd.values().filter(|n|**n>=5.0).count(),
        top_wallet_priced_volume_share:share(&wallet_usd,volume),top_buyer_priced_notional_share:share(&buyer_usd,buy_usd),
        top_seller_priced_notional_share:share(&seller_usd,sell_usd),priced_notional_imbalance:(volume>0.0).then(||net/volume),
        all_trades_priced:missing==0,genuine_participants_verified:false};
    Window{buys,sells,unique_buyers:buyers.len(),unique_sellers:sellers.len(),canonical_trades:canonical,provisional_trades:provisional,volume_quality,
        raw_durable_unindexed_trades:acknowledged,unpriced_trades:missing,observed_priced_volume_usd:volume,
        volume_usd:(missing==0).then_some(volume),net_observed_usd:(missing==0).then_some(net),
        by_quote:flows.into_iter().map(|(q,f)|(q,Flow{buys:f.buys,sells:f.sells,buy_raw:f.buy.to_string(),sell_raw:f.sell.to_string(),
            base_buy_raw:f.base_buy.to_string(),base_sell_raw:f.base_sell.to_string()})).collect()}
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
struct TokenView{mint:String,name:Option<String>,symbol:Option<String>,image_url:Option<String>,pair:String,quote_symbol:String,price_quote:f64,price_usd:Option<f64>,fdv_usd:Option<f64>,fdv_source:Option<&'static str>,
    price_stale:bool,price_kind:&'static str,quote_reserve:Option<f64>,quote_reserve_usd:Option<f64>,market_cap_usd:Option<f64>,liquidity_usd:Option<f64>,
    last_trade_at_ms:i64,last_received_at_ms:i64,latest_evidence:&'static str,launch_at_ms:Option<i64>,windows:HashMap<&'static str,Window>,
    change_5m_pct:Option<f64>,intra_slot_order_verified:bool,coverage_complete:bool,rug_safety_verified:bool}
fn token_view(mint:String,rows:&[Fact],identities:&HashMap<String,Identity>,prices:&[Price],at:i64,ack:u64)->TokenView{
    let f=rows.last().expect("nonempty token group");
    let identity=identities.get(&mint);
    let is_curve=f.is_curve;
    let stale=at-f.chain>30_000||(is_curve&&identity.is_some_and(|i|i.completed.is_some_and(|s|f.slot<=s)));
    let quote=if stale{None}else{oracle(prices,&f.quote,at,at)};
    let price=quote.map(|p|p*f.mark);
    let fdv=price.zip(identity.and_then(|i|i.supply.filter(|_|i.supply_valid_until.is_none_or(|t|at<=t)))).map(|(p,n)|p*n as f64/1e6);
    let anchor=rows.iter().filter(|a|a.pair==f.pair&&a.quote==f.quote&&a.chain>=at-300_000).min_by_key(|a|(a.chain,a.received,a.ordinal));
    TokenView{mint,name:identity.and_then(|i|i.name.clone()),symbol:identity.and_then(|i|i.symbol.clone()),image_url:identity.and_then(|i|i.image.clone()),pair:f.pair.clone(),quote_symbol:f.quote.clone(),price_quote:f.mark,price_usd:price,fdv_usd:fdv,fdv_source:fdv.and_then(|_|identity.map(|i|i.supply_source)),
        price_stale:stale,price_kind:if is_curve{"CURVE_RESERVE_MARK"}else{"OBSERVED_TRADE_MARK"},
        quote_reserve:f.reserve,quote_reserve_usd:quote.zip(f.reserve).map(|(q,r)|q*r),market_cap_usd:None,liquidity_usd:None,
        last_trade_at_ms:f.chain,last_received_at_ms:f.received,latest_evidence:match f.batch{None=>"CANONICAL_INDEXED",Some(b) if b<=ack=>"RAW_DURABLE_UNINDEXED",_=>"PROVISIONAL_UNCOMMITTED"},
        launch_at_ms:identity.and_then(|i|i.launch),windows:WINDOWS.into_iter().map(|(name,span)|(name,window(rows,at,span,ack))).collect(),
        change_5m_pct:anchor.filter(|a|a.mark>0.0).map(|a|(f.mark/a.mark-1.0)*100.0),intra_slot_order_verified:false,coverage_complete:false,rug_safety_verified:false}
}
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct View{status:Status,as_of_ms:i64,total:usize,tokens:Vec<TokenView>,canonical_only:bool,coverage_complete:bool,execution_ready:bool}

// This runs on the existing read-only snapshot thread, not the decoder path.
// Canonical rowids are append-only in the current token projection. Late
// recovered events get new trade rowids even when chain time is older.
pub fn reconcile(source:&Connection,db:&Connection,monitor:&Monitor,index_cursor:i64)->rusqlite::Result<()>{
    let started=Instant::now();let at=tokens::now();
    let (seeded,previous,mut checks,check_offset)={
        let m=monitor.0.lock().unwrap_or_else(|p|p.into_inner());
        let mut keys:Vec<_>=m.candidates.values().filter(|c|c.batch<=m.status.durable_through_batch).map(|c|(c.key.clone(),c.signature.clone(),c.slot,c.receipt_hash.clone())).collect();
        keys.sort_unstable();(m.status.seeded,m.status.canonical_rowid,keys,m.check_offset)
    };
    let high:i64=db.query_row("SELECT coalesce(max(rowid),0) FROM trade",[],|r|r.get(0))?;
    let mut truncated=false;
    let mut facts=Vec::new();
    let mut next=previous;
    {
        let sql=if seeded{
            "SELECT rowid,key,mint,pair,quote_symbol,wallet,side,slot,chain_at,received,base_raw,quote_raw,price_quote,quote_reserve,usd,receipt_id,ordinal,price_kind FROM trade WHERE rowid>?1 AND rowid<=?2 ORDER BY rowid LIMIT ?3"
        }else{
            "SELECT rowid,key,mint,pair,quote_symbol,wallet,side,slot,chain_at,received,base_raw,quote_raw,price_quote,quote_reserve,usd,receipt_id,ordinal,price_kind FROM trade WHERE chain_at>=?1 AND rowid<=?2 ORDER BY chain_at DESC LIMIT ?3"
        };
        let mut q=db.prepare_cached(sql)?;
        let mut rows=q.query(rusqlite::params![if seeded{previous}else{at-RETAIN},high,if seeded{RECONCILE_PAGE+1}else{MAX_TRADES+1}])?;
        let cap=if seeded{RECONCILE_PAGE}else{MAX_TRADES};let mut count=0;
        while let Some(r)=rows.next()?{
            if count>=cap{truncated=true;break;}
            count+=1;next=r.get(0)?;
            let chain:i64=r.get(8)?;
            if chain<at-RETAIN||chain>at{continue;}
            let base=r.get::<_,String>(10)?.parse::<u64>().ok();
            let amount=r.get::<_,String>(11)?.parse::<u64>().ok();
            let (Some(base),Some(amount))=(base,amount)else{continue;};
            facts.push(Fact{key:r.get(1)?,mint:r.get(2)?,pair:r.get(3)?,quote:r.get(4)?,wallet:r.get(5)?,buy:r.get::<_,String>(6)?=="buy",slot:r.get(7)?,
                chain,received:r.get(9)?,base,amount,mark:r.get(12)?,is_curve:r.get::<_,String>(17)?=="CURVE_RESERVE_MARK",reserve:r.get(13)?,usd:r.get(14)?,batch:None,receipt:Some(r.get(15)?),ordinal:r.get(16)?});
        }
    }
    if !seeded||!truncated{next=high;}
    let mut identities={
        let mut q=db.prepare_cached("SELECT mint,curve,quote,identity_slot,launch_at,complete_slot,supply,mint_supply,supply_read_at,last_seen,name,symbol,image FROM token WHERE curve IS NOT NULL AND quote IS NOT NULL AND last_seen>=?1 ORDER BY last_seen DESC LIMIT ?2")?;
        let rows=q.query_map(rusqlite::params![at-3_600_000,MAX_IDENTITIES],|r|{
            let launch_supply:Option<String>=r.get(6)?;
            let current:Option<String>=r.get(7)?;let read:Option<i64>=r.get(8)?;
            let supply_source=if launch_supply.is_some(){"LAUNCH_OR_CURVE_SUPPLY"}else{"CURRENT_MINT_TOTAL_SUPPLY"};
            let supply_valid_until=if launch_supply.is_some(){None}else{read.map(|t|t.saturating_add(300_000))};
            let supply=launch_supply.or_else(||current.filter(|_|read.is_some_and(|t|t<=at&&at-t<=300_000))).and_then(|n|n.parse().ok());
            Ok(Identity{mint:r.get(0)?,curve:r.get(1)?,quote:r.get(2)?,slot:r.get(3)?,launch:r.get(4)?,completed:r.get(5)?,supply,supply_source,supply_valid_until,last_seen:r.get(9)?,name:r.get(10)?,symbol:r.get(11)?,image:r.get(12)?})
        })?.collect::<rusqlite::Result<Vec<_>>>()?;rows
    };
    let mut pools={
        let mut q=db.prepare_cached("SELECT p.address,p.mint,p.quote,t.last_seen FROM pool p JOIN token t ON t.mint=p.mint WHERE t.last_seen>=?1 ORDER BY t.last_seen DESC LIMIT ?2")?;
        let rows=q.query_map(rusqlite::params![at-3_600_000,MAX_IDENTITIES],|r|Ok((r.get::<_,String>(0)?,Pool{mint:r.get(1)?,quote:r.get(2)?,last_seen:r.get(3)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;rows
    };
    // Direct verified lookup for reactivated tokens, independent of last_seen.
    let mut demands:Vec<_>=monitor.recovery_demands().into_iter().collect();
    demands.sort_unstable_by(|a,b|b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let mut requested_mints=HashMap::<String,usize>::new();
    let mut targeted_pool_hits=0_u64;let mut targeted_identity_hits=0_u64;
    let mut scope=Vec::<(String,i64)>::new();
    {
        let mut q=db.prepare_cached("SELECT mint,quote FROM pool WHERE address=?1")?;
        let mut reason=db.prepare_cached("SELECT next_at FROM recovery WHERE kind='pool' AND key=?1 AND last_reason='POOL_OUTSIDE_CANONICAL_SCOPE' AND next_at>?2")?;
        for ((_,key),count) in demands.iter().filter(|((kind,_),_)|kind=="pool").take(256){
            if let Some((mint,quote))=q.query_row([key],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?{
                *requested_mints.entry(mint.clone()).or_default()+=*count;
                pools.push((key.clone(),Pool{mint,quote,last_seen:at}));targeted_pool_hits+=1;
            }else if let Some(until)=reason.query_row(rusqlite::params![key,at],|r|r.get::<_,i64>(0)).optional()?{scope.push((key.clone(),until));}
        }
        for ((_,key),count) in demands.iter().filter(|((kind,_),_)|kind=="mint").take(256){
            *requested_mints.entry(key.clone()).or_default()+=*count;
        }
    }
    {
        let mut keys:Vec<_>=requested_mints.into_iter().collect();
        keys.sort_unstable_by(|a,b|b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let mut q=db.prepare_cached("SELECT mint,curve,quote,identity_slot,launch_at,complete_slot,supply,mint_supply,supply_read_at,last_seen,name,symbol,image FROM token WHERE mint=?1 AND curve IS NOT NULL AND quote IS NOT NULL")?;
        for (key,_) in keys.into_iter().take(256){
            let i=q.query_row([key],|r|{
                let launch:Option<String>=r.get(6)?;let current:Option<String>=r.get(7)?;let read:Option<i64>=r.get(8)?;
                let supply_source=if launch.is_some(){"LAUNCH_OR_CURVE_SUPPLY"}else{"CURRENT_MINT_TOTAL_SUPPLY"};
                let supply_valid_until=if launch.is_some(){None}else{read.map(|t|t.saturating_add(300_000))};
                let supply=launch.or_else(||current.filter(|_|read.is_some_and(|t|t<=at&&at-t<=300_000))).and_then(|n|n.parse().ok());
                Ok(Identity{mint:r.get(0)?,curve:r.get(1)?,quote:r.get(2)?,slot:r.get(3)?,launch:r.get(4)?,completed:r.get(5)?,supply,supply_source,supply_valid_until,
                    last_seen:at,name:r.get(10)?,symbol:r.get(11)?,image:r.get(12)?})
            }).optional()?;
            if let Some(i)=i{identities.push(i);targeted_identity_hits+=1;}
        }
    }
    let prices={
        let mut q=db.prepare_cached("SELECT symbol,published,received,price FROM oracle WHERE received>=?1 ORDER BY received DESC LIMIT ?2")?;
        let rows=q.query_map(rusqlite::params![at-RETAIN-120_000,MAX_ORACLES],|r|{
            let symbol=if r.get::<_,String>(0)?=="SOL"{"SOL"}else{"USDC"};
            Ok(Price{symbol,published:r.get(1)?,received:r.get(2)?,usd:r.get(3)?})
        })?.collect::<rusqlite::Result<Vec<_>>>()?;rows
    };
    let mut terminal=Vec::new();
    if !checks.is_empty(){
        let len=checks.len();checks.rotate_left(check_offset%len);checks.truncate(CHECK_PAGE);
        let mut q=db.prepare_cached("SELECT state FROM event WHERE key=?1")?;
        let mut sigs=db.prepare_cached("SELECT slot FROM signature_slots WHERE signature=?1")?;
        let mut receipt=source.prepare_cached("SELECT id FROM receipts WHERE sha256=?1")?;
        for (key,signature,slot,sha) in &checks{
            let state:Option<String>=q.query_row([key],|r|r.get(0)).optional()?;
            let known:Option<i64>=sigs.query_row([signature],|r|r.get(0)).optional()?;
            let missing_after_projection=if state.is_none(){
                let id:Option<i64>=receipt.query_row([sha],|r|r.get(0)).optional()?;
                id.is_some_and(|id|id<=index_cursor)
            }else{false};
            if missing_after_projection||known.is_some_and(|s|s!=*slot)||state.as_deref().is_some_and(|s|!["NEW","PENDING","TRADE"].contains(&s)){terminal.push(key.clone());}
        }
    }
    let mut m=monitor.0.lock().unwrap_or_else(|p|p.into_inner());
    prune(&mut m,at);
    for mut i in identities{
        // Canonical identity takes precedence over a provisional observation.
        if let Some(old)=m.identities.get(&i.mint){i.last_seen=i.last_seen.max(old.last_seen);}
        if m.identities.len()<MAX_IDENTITIES||m.identities.contains_key(&i.mint){m.identities.insert(i.mint.clone(),i);}else{m.status.capacity_evictions+=1;}
    }
    for (address,p) in pools{m.pool_scope.remove(&address);insert_pool(&mut m,address,p);}
    for (address,until) in scope{if !m.pools.contains_key(&address)&&(m.pool_scope.len()<MAX_IDENTITIES||m.pool_scope.contains_key(&address)){m.pool_scope.insert(address,until);}}
    for p in prices{add_price(&mut m,p);}
    for f in facts{
        m.candidates.remove(&f.key);
        if m.canonical.len()>=MAX_TRADES&&!m.canonical.contains_key(&f.key){m.status.capacity_evictions+=1;continue;}
        m.canonical.insert(f.key.clone(),f);
    }
    for key in terminal{if m.candidates.remove(&key).is_some(){m.status.rejected_by_index+=1;}}
    m.check_offset=m.check_offset.wrapping_add(checks.len());
    m.status.canonical_rowid=next;m.status.canonical_high_rowid=high;m.status.index_cursor=index_cursor;
    if !seeded{m.status.canonical_seed_truncated=truncated;}
    m.status.targeted_identity_hits+=targeted_identity_hits;m.status.targeted_pool_hits+=targeted_pool_hits;
    m.status.seeded=true;m.status.last_reconciled_at_ms=Some(at);
    m.status.max_reconcile_ms=m.status.max_reconcile_ms.max(started.elapsed().as_secs_f64()*1000.0);
    Ok(())
}

#[cfg(test)]
mod tests{
    use super::*;
    fn fact(key:&str,buy:bool,wallet:&str,chain:i64,batch:Option<u64>,usd:Option<f64>)->Fact{
        Fact{key:key.into(),mint:"mint".into(),pair:"pair".into(),quote:"SOL".into(),wallet:wallet.into(),buy,slot:1,chain,received:chain,base:2,amount:3,mark:1.0,is_curve:false,reserve:None,usd,batch,receipt:None,ordinal:0}
    }
    #[test]
    fn exact_windows_distinct_wallets_and_unknown_usd(){
        let rows=[fact("a",true,"w",1000,None,Some(2.0)),fact("b",true,"w",1500,Some(1),Some(3.0)),fact("c",false,"x",2000,Some(2),None)];
        let w=window(&rows,2000,1000,1);
        assert_eq!((w.buys,w.sells,w.unique_buyers,w.unique_sellers),(2,1,1,1));
        assert_eq!((w.canonical_trades,w.provisional_trades,w.raw_durable_unindexed_trades),(1,2,1));
        assert_eq!(w.volume_usd,None);assert_eq!(w.by_quote["SOL"].buy_raw,"6");
        assert_eq!(window(&rows,2001,1000,1).buys,1);
    }
    #[test]
    fn latency_bucket_bounds_are_inclusive(){assert_eq!(latency_bucket(100),3);assert_eq!(latency_bucket(101),4);assert_eq!(latency_bucket(10001),10);}
    #[test]
    fn volume_quality_distinguishes_dust_and_notional_concentration(){
        let rows=[fact("a",true,"w",1000,None,Some(0.5)),fact("b",true,"x",1500,None,Some(10.0)),fact("c",false,"w",2000,None,Some(20.0)),fact("d",true,"z",2000,None,None)];
        let w=window(&rows,2000,1000,0);
        let q=w.volume_quality;
        assert_eq!((q.priced_trades,q.trades_under_1_usd,q.buyer_wallets_at_least_5_usd,q.wallets_on_both_sides),(3,1,1,1));
        assert_eq!(q.median_trade_usd,Some(10.0));assert_eq!(q.buy_usd,10.5);assert_eq!(q.sell_usd,20.0);
        assert_eq!(q.top_wallet_priced_volume_share,Some(20.5/30.5));
        assert!(!q.all_trades_priced);assert!(!q.genuine_participants_verified);assert_eq!(w.volume_usd,None);
    }
    #[test]
    fn no_future_oracle_and_ack_is_contiguous(){
        let prices=[Price{symbol:"SOL",published:1000,received:1500,usd:10.0},Price{symbol:"SOL",published:1500,received:2000,usd:20.0}];
        assert_eq!(oracle(&prices,"SOL",1500,1700),Some(10.0));assert_eq!(oracle(&prices,"SOL",999,2000),None);
        let m=Monitor::new(true);let b=m.observe(std::iter::empty::<(&Prepared,Option<Price>)>());m.ack(b);assert_eq!(m.status().durable_through_batch,1);
        m.ack(3);assert!(!m.status().healthy);
    }
    #[test]
    fn reconstruction_and_late_trade_reconciliation(){
        let db=Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE trade(key TEXT,mint TEXT,pair TEXT,quote_symbol TEXT,wallet TEXT,side TEXT,slot INTEGER,chain_at INTEGER,received INTEGER,base_raw TEXT,quote_raw TEXT,price_quote REAL,quote_reserve REAL,usd REAL,receipt_id INTEGER,ordinal INTEGER,price_kind TEXT);
        CREATE TABLE token(mint TEXT,curve TEXT,quote TEXT,identity_slot INTEGER,launch_at INTEGER,complete_slot INTEGER,supply TEXT,mint_supply TEXT,supply_read_at INTEGER,last_seen INTEGER,name TEXT,symbol TEXT,image TEXT);
        CREATE TABLE pool(address TEXT,mint TEXT,quote TEXT);
        CREATE TABLE oracle(symbol TEXT,published INTEGER,received INTEGER,price REAL);
        CREATE TABLE event(key TEXT,state TEXT);CREATE TABLE signature_slots(signature TEXT,slot INTEGER);
        CREATE TABLE receipts(id INTEGER,sha256 TEXT);CREATE TABLE recovery(kind TEXT,key TEXT,next_at INTEGER,last_reason TEXT);").unwrap();
        let now=tokens::now();let m=Monitor::new(true);
        db.execute("INSERT INTO trade VALUES('a','mint','pool','SOL','buyer','buy',1,?1,?1,'2','3',1.0,NULL,2.0,1,0,'AMM_EXECUTION_PRICE')",[now]).unwrap();
        reconcile(&db,&db,&m,1).unwrap();
        assert_eq!(m.status().canonical_trades,1);
        // Late recovered trade has older event time but a newer persistent rowid.
        db.execute("INSERT INTO trade VALUES('b','mint','pool','SOL','seller','sell',1,?1,?1,'2','3',1.0,NULL,3.0,2,0,'AMM_EXECUTION_PRICE')",[now-1000]).unwrap();
        reconcile(&db,&db,&m,2).unwrap();
        let view=m.view(10,None,true);
        assert_eq!(view.tokens[0].windows["5m"].canonical_trades,2);
        assert_eq!(view.tokens[0].windows["5m"].volume_usd,Some(5.0));
        reconcile(&db,&db,&m,2).unwrap();
        assert_eq!(m.status().canonical_trades,2);
    }
    #[test]
    fn provisional_and_canonical_are_not_double_counted(){
        let m=Monitor::new(true);let at=tokens::now();
        let mint=bs58::encode([7_u8;32]).into_string();let wallet=bs58::encode([8_u8;32]).into_string();
        let curve=ident::curve(&mint).unwrap();
        let identity=Identity{mint:mint.clone(),curve:curve.clone(),quote:ident::SOL.into(),slot:1,launch:Some(at-1000),
            completed:None,supply:Some(1_000_000),supply_source:"NATIVE_LAUNCH_SUPPLY",supply_valid_until:None,last_seen:at,
            name:None,symbol:None,image:None};
        {
            let mut data=m.0.lock().unwrap();insert_identity(&mut data,identity);
            let candidate=Candidate{key:"key".into(),signature:"fixture".into(),receipt_hash:"fixture".into(),slot:2,chain:at,received:at,batch:1,ordinal:0,
                mint:Some(mint.clone()),pair:curve,quote:Some(ident::SOL.into()),wallet,buy:true,base:1000,amount:2000,curve_mark:Some(1.0),reserve:Some(1000)};
            data.status.observed_batches=1;data.candidates.insert(candidate.key.clone(),candidate);
        }
        let v=m.view(10,Some(&mint),false);assert_eq!(v.tokens[0].latest_evidence,"PROVISIONAL_UNCOMMITTED");
        m.ack(1);assert_eq!(m.view(10,Some(&mint),false).tokens[0].latest_evidence,"RAW_DURABLE_UNINDEXED");
        {
            let mut data=m.0.lock().unwrap();
            let f=resolve(&data.identities,&data.pools,&data.prices,&data.candidates["key"]).unwrap();
            let mut f=f;f.batch=None;f.receipt=Some(1);
            data.canonical.insert(f.key.clone(),f);
        }
        let v=m.view(10,Some(&mint),false);
        assert_eq!(v.tokens[0].windows["5m"].buys,1);assert_eq!(v.tokens[0].latest_evidence,"CANONICAL_INDEXED");
        assert_eq!(m.status().provisional_candidates,0);
    }
    #[test]
    fn expired_memory_does_not_delete_persistent_evidence(){
        let mut m=Memory::default();m.canonical.insert("x".into(),fact("x",true,"w",1,None,None));
        prune(&mut m,RETAIN+2000);assert!(m.canonical.is_empty());assert_eq!(m.status.expired_canonical,1);
    }
}
