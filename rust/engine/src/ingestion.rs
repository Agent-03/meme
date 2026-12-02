//! RUST.4 read-only native Helius intake. Coverage is never asserted complete.
//! Network errors are classified without logging URLs, provider bodies or credentials.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use futures_util::{SinkExt, StreamExt};
use meme_decoder::{PUMPFUN, PUMPSWAP};
use meme_evidence::Signature;
use meme_storage::{Handle, Prepared, MAX_BATCH_BYTES, MAX_BATCH_RECORDS};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::{HashMap, HashSet, VecDeque}, fmt, sync::{Arc, Mutex}, time::{Duration, SystemTime, UNIX_EPOCH}};
use tokio::{sync::{mpsc, watch}, time::{Instant, MissedTickBehavior}};
use tokio_tungstenite::{connect_async_with_config, tungstenite::{Message, protocol::WebSocketConfig}};

const MAX_WIRE: usize = 1024 * 1024;
const INPUT_QUEUE: usize = 256;
const PREPARED_QUEUE:usize=2;
const RPC_QUEUE: usize = 512;
const SOL_ACCOUNT: &str = "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE";
const USDC_ACCOUNT: &str = "Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX";
const RECEIVER: &str = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
const SOL_FEED: &str = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
const USDC_FEED: &str = "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode { Logs, Full }
impl Mode {
    fn label(self) -> &'static str { match self { Self::Logs => "LOGS", Self::Full => "FULL_TRANSACTION" } }
}
#[derive(Clone)]
pub struct Settings {
    pub(crate) key: String,
    pub mode: Mode,
    pub rpc_per_minute: usize,
    pub sample_every: usize,
    pub target_wallets: HashSet<String>,
    pub target_per_minute: usize,
    pub target_max_requests: usize,
}
impl fmt::Debug for Settings {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Settings").field("mode",&self.mode)
            .field("rpc_per_minute",&self.rpc_per_minute).field("sample_every",&self.sample_every)
            .field("target_wallet_count",&self.target_wallets.len())
            .field("target_per_minute",&self.target_per_minute).field("target_max_requests",&self.target_max_requests)
            .finish_non_exhaustive()
    }
}
// Only a frozen v2 activity cohort is admitted; no unbounded address input.
pub(crate) fn load_target_cohort(path:&std::path::Path)->Result<HashSet<String>,()>{
    let file=std::fs::File::open(path).map_err(|_|())?;
    if file.metadata().map_err(|_|())?.len()>1_048_576{return Err(());}
    let v:Value=serde_json::from_reader(std::io::Read::take(file,1_048_577)).map_err(|_|())?;
    if v["version"]!="RUST-CATEGORY5-STREAM-2"||v["selection"]!="FIXED_TOP_OBSERVED_ACTIVITY_NOT_PROFIT_RANKING"||v["deadlineAt"].as_u64().is_none_or(|t|t<=now()){return Err(());}
    let mut wallets=HashSet::new();
    let rows=v["wallets"].as_array().ok_or(())?;
    if rows.is_empty()||rows.len()>64{return Err(());}
    for row in rows{
        let k=row["wallet"].as_str().ok_or(())?;
        if k.len()>44||bs58::decode(k).into_vec().map_err(|_|())?.len()!=32||!wallets.insert(k.to_owned()){return Err(());}
    }
    Ok(wallets)
}
fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis().min(u64::MAX as u128) as u64 }
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct Oracle {
    symbol: &'static str,
    account: &'static str,
    price_raw: String,
    confidence_raw: String,
    exponent: i32,
    published_at_ms: u64,
    received_at_ms: u64,
    price_usd: f64,
    confidence_usd: f64,
}
impl Oracle {
    fn fresh(&self, at: u64) -> bool { self.received_at_ms <= at && self.published_at_ms <= at && at - self.published_at_ms <= 120_000 }
}
fn oracle_account(symbol: &str) -> Option<(&'static str,&'static str,&'static str,u64)> {
    match symbol {
        "SOL" => Some(("SOL",SOL_ACCOUNT,SOL_FEED,200)),
        "USDC" => Some(("USDC",USDC_ACCOUNT,USDC_FEED,50)),
        _ => None,
    }
}
fn decode_oracle(symbol: &str, account: &Value, at: u64) -> Option<Oracle> {
    let (symbol,address,feed,bps) = oracle_account(symbol)?;
    if account["owner"].as_str()? != RECEIVER || account["data"][1].as_str()? != "base64" { return None; }
    let text = account["data"][0].as_str()?;
    if text.len() > 8192 { return None; }
    let b = STANDARD.decode(text).ok()?;
    let disc = Sha256::digest(b"account:PriceUpdateV2");
    if b.len() < 133 || b[..8] != disc[..8] || b[40] != 1 || hex::encode(&b[41..73]) != feed { return None; }
    let raw = i64::from_le_bytes(b[73..81].try_into().ok()?);
    let conf = u64::from_le_bytes(b[81..89].try_into().ok()?);
    let expo = i32::from_le_bytes(b[89..93].try_into().ok()?);
    let published = u64::try_from(i64::from_le_bytes(b[93..101].try_into().ok()?)).ok()?.checked_mul(1000)?;
    if raw <= 0 || !(-18..=0).contains(&expo) || published > at || at-published > 120_000 ||
        u128::from(conf)*10_000 > (raw as u128)*u128::from(bps) { return None; }
    let scale = 10_f64.powi(expo);
    Some(Oracle { symbol, account:address, price_raw:raw.to_string(), confidence_raw:conf.to_string(),
        exponent:expo, published_at_ms:published, received_at_ms:at, price_usd:raw as f64*scale, confidence_usd:conf as f64*scale })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct Snapshot {
    pub enabled: bool,
    pub mode: &'static str,
    pub connection_state: &'static str,
    pub connected: bool,
    pub acknowledged_subscriptions: usize,
    pub expected_subscriptions: usize,
    pub reconnects: u64,
    pub coverage_gaps: u64,
    pub last_issue: Option<&'static str>,
    pub last_message_at_ms: Option<u64>,
    pub last_market_at_ms: Option<u64>,
    pub last_market_commit_at_ms: Option<u64>,
    pub last_slot: Option<u64>,
    pub received_messages: u64,
    pub received_bytes: u64,
    pub market_receipts: u64,
    pub failed_market_receipts: u64,
    pub invalid_messages: u64,
    pub committed_market_receipts: u64,
    pub inserted_receipts: u64,
    pub inserted_events: u64,
    pub rejected_events: u64,
    pub duplicate_receipts: u64,
    pub input_queue_depth: usize,
    pub input_queue_capacity: usize,
    pub input_queue_high_water:usize,
    pub input_queue_full_waits:u64,
    pub input_queue_wait_ms:f64,
    pub max_input_queue_wait_ms:f64,
    pub pipeline_failed: bool,
    pub prepared_queue_depth:usize,
    pub prepared_queue_capacity:usize,
    pub decode_batches:u64,
    pub decoded_receipts:u64,
    pub total_decode_ms:f64,
    pub max_decode_ms:f64,
    pub total_commit_ack_ms:f64,
    pub max_commit_ack_ms:f64,
    pub gap_reasons:HashMap<String,u64>,
    pub last_gap_reason:Option<&'static str>,
    pub last_gap_at_ms:Option<u64>,
    pub last_session_ms:Option<u64>,
    pub max_poll_gap_ms:f64,
    pub rpc_per_minute: usize,
    pub rpc_sample_every: usize,
    pub rpc_queued: u64,
    pub rpc_skipped_queue: u64,
    pub rpc_skipped_sampling: u64,
    pub wallet_target_count: usize,
    pub wallet_target_per_minute: usize,
    pub wallet_target_max_requests: usize,
    pub wallet_target_queued: u64,
    pub wallet_target_budget_skips: u64,
    pub wallet_target_requests: u64,
    pub wallet_target_success: u64,
    pub wallet_target_errors: u64,
    pub rpc_skipped_duplicate: u64,
    pub rpc_abandoned_on_stop: u64,
    pub rpc_requests: u64,
    pub rpc_success: u64,
    pub rpc_errors: u64,
    pub rpc_rate_limited: u64,
    pub oracle_receipts: u64,
    pub oracle_rejected: u64,
    pub sol: Option<Oracle>,
    pub usdc: Option<Oracle>,
    pub sol_fresh: bool,
    pub usdc_fresh: bool,
    pub collection_ready: bool,
    pub coverage_complete: bool,
    pub bandwidth_policy: &'static str,
}
#[derive(Clone)]
pub struct Monitor(Arc<Mutex<Snapshot>>,crate::hot_memory::Monitor);
impl Monitor {
    pub fn new(settings: Option<&Settings>) -> Self {Self::with_hot_limits(settings,crate::hot_memory::Limits::default())}
    pub fn with_hot_limits(settings:Option<&Settings>,limits:crate::hot_memory::Limits)->Self{
        Self(Arc::new(Mutex::new(Snapshot {
            enabled:settings.is_some(), mode:settings.map_or("DISABLED",|s|s.mode.label()),
            connection_state:if settings.is_some() {"STARTING"} else {"DISABLED"}, connected:false,
            acknowledged_subscriptions:0, expected_subscriptions:settings.map_or(0,|s|if s.mode==Mode::Logs {4}else{3}),
            reconnects:0, coverage_gaps:0, last_issue:None, last_message_at_ms:None, last_market_at_ms:None,
            last_market_commit_at_ms:None,last_slot:None,received_messages:0,received_bytes:0,market_receipts:0,
            failed_market_receipts:0,invalid_messages:0,committed_market_receipts:0,inserted_receipts:0,inserted_events:0,
            rejected_events:0,duplicate_receipts:0,input_queue_depth:0,input_queue_capacity:INPUT_QUEUE,input_queue_high_water:0,input_queue_full_waits:0,input_queue_wait_ms:0.0,max_input_queue_wait_ms:0.0,pipeline_failed:false,
            prepared_queue_depth:0,prepared_queue_capacity:PREPARED_QUEUE,decode_batches:0,decoded_receipts:0,total_decode_ms:0.0,max_decode_ms:0.0,total_commit_ack_ms:0.0,max_commit_ack_ms:0.0,
            gap_reasons:HashMap::new(),last_gap_reason:None,last_gap_at_ms:None,last_session_ms:None,max_poll_gap_ms:0.0,
            rpc_per_minute:settings.map_or(0,|s|s.rpc_per_minute),rpc_sample_every:settings.map_or(0,|s|s.sample_every),
            wallet_target_count:settings.map_or(0,|s|s.target_wallets.len()),wallet_target_per_minute:settings.map_or(0,|s|s.target_per_minute),wallet_target_max_requests:settings.map_or(0,|s|s.target_max_requests),
            wallet_target_queued:0,wallet_target_budget_skips:0,wallet_target_requests:0,wallet_target_success:0,wallet_target_errors:0,
            rpc_queued:0,rpc_skipped_queue:0,rpc_skipped_sampling:0,rpc_skipped_duplicate:0,rpc_abandoned_on_stop:0,
            rpc_requests:0,rpc_success:0,rpc_errors:0,rpc_rate_limited:0,oracle_receipts:0,oracle_rejected:0,
            sol:None,usdc:None,sol_fresh:false,usdc_fresh:false,collection_ready:false,coverage_complete:false,
            bandwidth_policy:"UNLIMITED_LOCAL",
        })),crate::hot_memory::Monitor::with_limits(settings.is_some(),limits))
    }
    pub fn hot_memory(&self)->crate::hot_memory::Monitor{self.1.clone()}
    fn update(&self, f: impl FnOnce(&mut Snapshot)) { f(&mut self.0.lock().unwrap_or_else(|p|p.into_inner())); }
    pub fn snapshot(&self) -> Snapshot {
        let mut s = self.0.lock().unwrap_or_else(|p|p.into_inner()).clone();
        let at = now();
        s.sol_fresh = s.sol.as_ref().is_some_and(|o|o.fresh(at));
        s.usdc_fresh = s.usdc.as_ref().is_some_and(|o|o.fresh(at));
        s.collection_ready = s.enabled && s.connected && s.acknowledged_subscriptions == s.expected_subscriptions
            && !s.pipeline_failed && s.last_market_commit_at_ms.is_some_and(|t|at.saturating_sub(t)<=90_000)
            && s.last_market_at_ms.is_some_and(|t|at.saturating_sub(t)<=90_000);
        s
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Subscription { Pumpfun, Pumpswap, Full, Sol, Usdc }
impl Subscription {
    fn symbol(self) -> Option<&'static str> { match self {Self::Sol=>Some("SOL"),Self::Usdc=>Some("USDC"),_=>None} }
}
fn requests(mode: Mode) -> Vec<(Subscription, Value)> {
    let mut list = match mode {
        Mode::Logs => vec![
            (Subscription::Pumpfun, json!({"method":"logsSubscribe","params":[{"mentions":[PUMPFUN]},{"commitment":"confirmed"}]})),
            (Subscription::Pumpswap, json!({"method":"logsSubscribe","params":[{"mentions":[PUMPSWAP]},{"commitment":"confirmed"}]})),
        ],
        Mode::Full => vec![(Subscription::Full,json!({"method":"transactionSubscribe","params":[
            {"accountInclude":[PUMPFUN,PUMPSWAP],"vote":false,"failed":false},
            {"commitment":"confirmed","encoding":"jsonParsed","transactionDetails":"full","showRewards":false,"maxSupportedTransactionVersion":1}
        ]}))],
    };
    list.extend([
        (Subscription::Sol,json!({"method":"accountSubscribe","params":[SOL_ACCOUNT,{"encoding":"base64","commitment":"confirmed"}]})),
        (Subscription::Usdc,json!({"method":"accountSubscribe","params":[USDC_ACCOUNT,{"encoding":"base64","commitment":"confirmed"}]})),
    ]);
    list
}
fn valid_signature(value: &Value) -> Option<String> {
    value.as_str().and_then(|s|Signature::try_from(s.to_owned()).ok()).map(String::from)
}
#[derive(Debug)]
struct Item { raw: Vec<u8>, market: bool, oracle: Option<Oracle> }
impl Item {
    fn from_value(value: Value, market: bool, oracle: Option<Oracle>) -> Self {
        Self {raw:serde_json::to_vec(&value).expect("JSON value serializes"), market, oracle}
    }
}
#[derive(Clone, Debug)]
enum RpcJob { Transaction(String), Targeted(String,u64), Truncated(String,u64), Oracle(&'static str) }
fn sampled(sig: &str, every: usize) -> bool {
    let hash = sig.bytes().fold(2166136261_u32,|h,b|(h^u32::from(b)).wrapping_mul(16777619));
    (hash as usize).checked_rem(every) == Some(0)
}
fn normalize(sub: Subscription, msg: &Value, wire: &str, at: u64) -> Option<(Item,Option<RpcJob>,Option<u64>,bool)> {
    let r = &msg["params"]["result"];
    if let Some(symbol) = sub.symbol() {
        if msg["method"] != "accountNotification" { return None; }
        let slot = r["context"]["slot"].as_u64()?;
        let account = r.get("value")?;
        let price = decode_oracle(symbol,account,at);
        let value = json!({"type":"native_oracle_account","source":"HELIUS_WSS","at":at,"slot":slot,
            "symbol":symbol,"commitment":"confirmed","wire":wire,"account":account,"validatedPrice":price,
            "coverageComplete":false});
        return Some((Item::from_value(value,false,price),None,Some(slot),false));
    }
    if sub == Subscription::Full {
        if msg["method"] != "transactionNotification" { return None; }
        let sig = valid_signature(&r["signature"])?;
        let slot = r["slot"].as_u64()?;
        let tx = r.get("transaction")?;
        // A mismatching embedded signature is never admitted.
        if tx["transaction"]["signatures"][0].as_str().is_some_and(|s|s!=sig.as_str()) { return None; }
        let successful = tx["meta"].get("err").is_some_and(Value::is_null);
        let value = json!({"type":"native_full_transaction","source":"HELIUS_FULL_WSS","signature":sig,"slot":slot,
            "at":at,"commitment":"confirmed","rawTransaction":tx,"wire":wire,"coverageComplete":false});
        return Some((Item::from_value(value,successful,None),None,Some(slot),!successful));
    }
    if msg["method"] != "logsNotification" { return None; }
    let slot = r["context"]["slot"].as_u64()?;
    let v = &r["value"];
    let sig = valid_signature(&v["signature"])?;
    let logs = v["logs"].as_array()?;
    let err = v.get("err")?;
    let success = err.is_null();
    let (program,id) = if sub==Subscription::Pumpfun {("pumpfun",PUMPFUN)}else{("pumpswap",PUMPSWAP)};
    let prefix = format!("Program {id} invoke [");
    let invoked = logs.iter().filter_map(Value::as_str).any(|l|l.starts_with(&prefix));
    let eligible = success && invoked;
    let value = json!({"type":"program_log","source":"HELIUS_STANDARD_WSS","at":at,"program":program,
        "programId":id,"slot":slot,"signature":sig,"observedSuccess":success,"err":err,"logs":logs,
        "logRetention":if eligible {"FULL"}else{"COMPACT_MENTION_OR_FAILURE"},"commitment":"confirmed",
        "providerBlockTime":null,"wire":wire,"coverageComplete":false});
    Some((Item::from_value(value,eligible,None),eligible.then_some(RpcJob::Transaction(sig)),Some(slot),!success))
}
#[derive(Debug, thiserror::Error)]
pub enum IntakeError {
    #[error("storage pipeline failed")]
    Pipeline,
    #[error("collector task failed")]
    Task,
}
async fn enqueue(tx: &mpsc::Sender<Item>, monitor: &Monitor, item: Item) -> Result<(), IntakeError> {
    let full=tx.capacity()==0;
    let started=Instant::now();
    if full{monitor.update(|s|{s.input_queue_full_waits+=1;s.input_queue_high_water=tx.max_capacity();s.input_queue_depth=tx.max_capacity();});}
    tx.send(item).await.map_err(|_|IntakeError::Pipeline)?;
    let elapsed=started.elapsed().as_secs_f64()*1000.0;
    monitor.update(|s|{
        s.input_queue_depth=tx.max_capacity()-tx.capacity();
        s.input_queue_high_water=s.input_queue_high_water.max(s.input_queue_depth);
        if full{s.input_queue_wait_ms+=elapsed;s.max_input_queue_wait_ms=s.max_input_queue_wait_ms.max(elapsed);}
    });
    Ok(())
}
async fn marker(tx: &mpsc::Sender<Item>, m: &Monitor, kind: &str, reason: &str) -> Result<(), IntakeError> {
    enqueue(tx,m,Item::from_value(json!({"type":kind,"source":"RUST_COLLECTOR","at":now(),"reason":reason,"coverageComplete":false}),false,None)).await
}
struct Recent { set:HashSet<String>, order:VecDeque<String>, target_queued:usize, target_times:VecDeque<Instant> }
impl Recent {
    fn new() -> Self { Self {set:HashSet::new(),order:VecDeque::new(),target_queued:0,target_times:VecDeque::new()} }
    fn contains(&self,s:&str)->bool {self.set.contains(s)}
    fn insert(&mut self,s:String) {
        if self.set.insert(s.clone()) {self.order.push_back(s);}
        if self.order.len()>16_384 {if let Some(old)=self.order.pop_front(){self.set.remove(&old);}}
    }
}
fn target_candidate(logs:&[Value],wallets:&HashSet<String>)->bool{
    if wallets.is_empty(){return false;}
    let decoded=meme_decoder::decode_logs(logs.iter().filter_map(Value::as_str));
    !decoded.truncated&&!decoded.failed_invocation&&decoded.rejected==0&&decoded.events.iter().any(|e|
        matches!(e.name.as_str(),"TradeEvent"|"BuyEvent"|"SellEvent")&&e.fields.get("user").and_then(Value::as_str).is_some_and(|w|wallets.contains(w)))
}
fn target_budget(recent:&mut Recent,settings:&Settings,at:Instant)->bool{
    while recent.target_times.front().is_some_and(|old|at.duration_since(*old)>=Duration::from_secs(60)){recent.target_times.pop_front();}
    recent.target_queued<settings.target_max_requests&&recent.target_times.len()<settings.target_per_minute
}
fn schedule(job: RpcJob, settings:&Settings, jobs:&mpsc::Sender<RpcJob>, recent:&mut Recent, m:&Monitor, force:bool) {
    if settings.rpc_per_minute==0 {return;}
    let targeted=matches!(&job,RpcJob::Targeted(_, _));
    let sig=match &job {RpcJob::Transaction(s)|RpcJob::Targeted(s,_)|RpcJob::Truncated(s,_)=>Some(s.clone()),RpcJob::Oracle(_)=>None};
    if let Some(s)=&sig {
        if !force && !sampled(s,settings.sample_every) {m.update(|s|s.rpc_skipped_sampling+=1);return;}
        if recent.contains(s) {m.update(|s|s.rpc_skipped_duplicate+=1);return;}
    }
    let at=Instant::now();
    if targeted&&!target_budget(recent,settings,at){m.update(|s|s.wallet_target_budget_skips+=1);return;}
    if jobs.try_send(job).is_ok() {
        if let Some(s)=sig {recent.insert(s);}
        if targeted{recent.target_queued+=1;recent.target_times.push_back(at);}
        m.update(|s|{s.rpc_queued+=1;if targeted{s.wallet_target_queued+=1;}});
    } else {m.update(|s|s.rpc_skipped_queue+=1);}
}
#[derive(Clone,Copy)]
enum End { Stop, Retry(&'static str), Fatal }
struct Session<'a> {
    settings:&'a Settings, tx:&'a mpsc::Sender<Item>, jobs:&'a mpsc::Sender<RpcJob>,
    monitor:&'a Monitor, recent:&'a mut Recent, stop:&'a mut watch::Receiver<bool>,
}
async fn session(ctx: Session<'_>) -> End {
    let Session {settings,tx,jobs,monitor:m,recent,stop}=ctx;
    if *stop.borrow() {return End::Stop;}
    m.update(|s|{s.connection_state="CONNECTING";s.connected=false;s.acknowledged_subscriptions=0;});
    let url=format!("wss://mainnet.helius-rpc.com/?api-key={}",settings.key);
    let config=WebSocketConfig::default().max_message_size(Some(MAX_WIRE)).max_frame_size(Some(MAX_WIRE));
    let connected=tokio::select!{
        _=stop.changed()=>return End::Stop,
        result=tokio::time::timeout(Duration::from_secs(15),connect_async_with_config(url,Some(config),false))=>result,
    };
    let Ok(Ok((mut ws,_)))=connected else{return End::Retry("CONNECT_FAILED");};
    m.update(|s|s.connection_state="SUBSCRIBING");
    let mut pending=HashMap::new();
    let mut active=HashMap::new();
    for (i,(sub,mut req)) in requests(settings.mode).into_iter().enumerate(){
        let id=i as u64+1;
        pending.insert(id,sub);req["id"]=json!(id);req["jsonrpc"]=json!("2.0");
        if !matches!(tokio::time::timeout(Duration::from_secs(10),ws.send(Message::Text(req.to_string().into()))).await,Ok(Ok(()))){
            return End::Retry("SUBSCRIPTION_SEND_FAILED");
        }
    }
    let started=Instant::now();
    let mut last=Instant::now();
    let mut tick=tokio::time::interval(Duration::from_secs(5));
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        let msg=tokio::select!{
            biased;
            _=stop.changed()=>{let _=tokio::time::timeout(Duration::from_secs(2),ws.close(None)).await;return End::Stop;},
            _=tick.tick()=>{
                if !pending.is_empty() && started.elapsed()>Duration::from_secs(20){return End::Retry("SUBSCRIPTION_ACK_TIMEOUT");}
                if last.elapsed()>Duration::from_secs(90){return End::Retry("WEBSOCKET_IDLE_TIMEOUT");}
                if !matches!(tokio::time::timeout(Duration::from_secs(5),ws.send(Message::Ping(Vec::new().into()))).await,Ok(Ok(()))){
                    return End::Retry("PING_FAILED");
                }
                continue;
            }
            item=ws.next()=>item,
        };
        let msg=match msg{
            Some(Ok(msg))=>msg,
            Some(Err(tokio_tungstenite::tungstenite::Error::Capacity(_)))=>return End::Retry("WEBSOCKET_CAPACITY"),
            Some(Err(tokio_tungstenite::tungstenite::Error::Io(_)))=>return End::Retry("WEBSOCKET_IO"),
            Some(Err(tokio_tungstenite::tungstenite::Error::Protocol(_)))=>return End::Retry("WEBSOCKET_PROTOCOL"),
            Some(Err(_))=>return End::Retry("WEBSOCKET_ERROR"),
            None=>return End::Retry("WEBSOCKET_EOF"),
        };
        let poll_gap=last.elapsed().as_secs_f64()*1000.0;
        m.update(|s|s.max_poll_gap_ms=s.max_poll_gap_ms.max(poll_gap));
        last=Instant::now();
        if matches!(msg,Message::Close(_)){return End::Retry("WEBSOCKET_CLOSED");}
        if matches!(msg,Message::Ping(_)){
            if !matches!(tokio::time::timeout(Duration::from_secs(5),ws.flush()).await,Ok(Ok(()))){return End::Retry("PONG_FAILED");}
            continue;
        }
        let Message::Text(text)=msg else{continue;};
        let at=now();
        m.update(|s|{s.received_messages+=1;s.received_bytes=s.received_bytes.saturating_add(text.len() as u64);s.last_message_at_ms=Some(at);});
        let parsed=serde_json::from_str::<Value>(&text);
        if let Ok(v)=&parsed {
            if let Some(id)=v["id"].as_u64(){
                if let Some(sub)=pending.remove(&id){
                    let Some(remote)=v["result"].as_u64() else{return End::Retry("SUBSCRIPTION_REJECTED");};
                    if active.insert(remote,sub).is_some(){return End::Retry("DUPLICATE_SUBSCRIPTION_ID");}
                    m.update(|s|{s.acknowledged_subscriptions=active.len();if pending.is_empty(){s.connected=true;s.connection_state="ACTIVE";s.last_issue=None;}});
                    if pending.is_empty(){
                        if marker(tx,m,"rust_subscription_active",settings.mode.label()).await.is_err(){return End::Fatal;}
                        for symbol in ["SOL","USDC"]{schedule(RpcJob::Oracle(symbol),settings,jobs,recent,m,true);}
                    }
                    continue;
                }
            }
            if let Some(sub)=v["params"]["subscription"].as_u64().and_then(|id|active.get(&id).copied()){
                if let Some((item,job,slot,failed))=normalize(sub,v,&text,at){
                    let force=v["params"]["result"]["value"]["logs"].as_array().is_some_and(|l|
                        l.iter().filter_map(Value::as_str).any(|s|s.to_ascii_lowercase().contains("log truncated")||matches!(s,
                            "Program log: Instruction: Migrate"|"Program log: Instruction: MigrateV2"|"Program log: Instruction: CreatePool")));
                    m.update(|s|{
                        if item.market {s.market_receipts+=1;s.last_market_at_ms=Some(at);}
                        if failed{s.failed_market_receipts+=1;}
                        if sub.symbol().is_none(){if let Some(slot)=slot{s.last_slot=Some(s.last_slot.map_or(slot,|old|old.max(slot)));}}
                        if sub.symbol().is_some(){s.oracle_receipts+=1;if item.oracle.is_none(){s.oracle_rejected+=1;}}
                    });
                    if enqueue(tx,m,item).await.is_err(){return End::Fatal;}
                    let truncated=v["params"]["result"]["value"]["logs"].as_array().is_some_and(|l|l.iter().filter_map(Value::as_str).any(|s|s.to_ascii_lowercase().contains("log truncated")));
                    if let Some(job)=job.filter(|_|!truncated){
                        // Preserve the original hash-selected sample and exceptional jobs.
                        // Targeted extras use the same bounded queue and RPC worker.
                        let target=match (&job,slot){
                            (RpcJob::Transaction(sig),Some(slot)) if !force&&!sampled(sig,settings.sample_every)&&
                                settings.target_max_requests>0&&!recent.contains(sig)&&
                                v["params"]["result"]["value"]["logs"].as_array().is_some_and(|logs|target_candidate(logs,&settings.target_wallets))=>
                                Some(RpcJob::Targeted(sig.clone(),slot)),
                            _=>None,
                        };
                        if let Some(job)=target{schedule(job,settings,jobs,recent,m,true);}
                        else{schedule(job,settings,jobs,recent,m,force);}
                    }
                    continue;
                }
            }
        }
        m.update(|s|s.invalid_messages+=1);
        if enqueue(tx,m,Item::from_value(json!({"type":"rust_unclassified_wire","source":"HELIUS_WSS","at":at,"wire":text.as_str(),"coverageComplete":false}),false,None)).await.is_err(){return End::Fatal;}
    }
}
async fn produce(settings:&Settings,tx:&mpsc::Sender<Item>,jobs:&mpsc::Sender<RpcJob>,m:&Monitor,mut stop:watch::Receiver<bool>)->Result<(),IntakeError>{
    let mut recent=Recent::new();
    let mut delay=1_u64;
    marker(tx,m,"rust_collection_started",settings.mode.label()).await?;
    loop {
        let started=Instant::now();
        match session(Session{settings,tx,jobs,monitor:m,recent:&mut recent,stop:&mut stop}).await {
            End::Stop=>break,
            End::Fatal=>return Err(IntakeError::Pipeline),
            End::Retry(reason)=>{
                m.update(|s|{s.connected=false;s.acknowledged_subscriptions=0;s.connection_state="RECONNECT_WAIT";s.last_issue=Some(reason);s.last_gap_reason=Some(reason);s.last_gap_at_ms=Some(now());s.last_session_ms=Some(started.elapsed().as_millis() as u64);*s.gap_reasons.entry(reason.to_owned()).or_default()+=1;s.coverage_gaps+=1;s.reconnects+=1;});
                marker(tx,m,"rust_coverage_gap",reason).await?;
                if started.elapsed()>Duration::from_secs(60){delay=1;}
                if *stop.borrow(){break;}
                tokio::select!{_=stop.changed()=>break,_=tokio::time::sleep(Duration::from_secs(delay))=>{}}
                delay=(delay*2).min(60);
            }
        }
    }
    m.update(|s|{s.connected=false;s.connection_state="STOPPING";s.acknowledged_subscriptions=0;});
    marker(tx,m,"rust_collection_stopped","OPERATOR_SHUTDOWN").await
}
async fn rpc_wire(client:&reqwest::Client,key:&str,job:&RpcJob)->Result<(String,Value),&'static str>{
    let (method,params)=match job{
        RpcJob::Transaction(sig)|RpcJob::Targeted(sig,_)|RpcJob::Truncated(sig,_)=>("getTransaction",json!([sig,{"encoding":"jsonParsed","commitment":"confirmed","maxSupportedTransactionVersion":1}])),
        RpcJob::Oracle(symbol)=>("getAccountInfo",json!([oracle_account(symbol).ok_or("INVALID_ORACLE")?.1,{"encoding":"base64","commitment":"confirmed"}])),
    };
    let mut res=client.post("https://mainnet.helius-rpc.com/").query(&[("api-key",key)])
        .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params})).send().await.map_err(|_|"RPC_TRANSPORT")?;
    if res.status().as_u16()==429{return Err("RPC_RATE_LIMITED");}
    if !res.status().is_success(){return Err("RPC_HTTP_ERROR");}
    let mut bytes=Vec::new();
    while let Some(chunk)=res.chunk().await.map_err(|_|"RPC_BODY_ERROR")?{
        if bytes.len()+chunk.len()>MAX_WIRE{return Err("RPC_BODY_LIMIT");}
        bytes.extend_from_slice(&chunk);
    }
    let wire=String::from_utf8(bytes).map_err(|_|"RPC_UTF8")?;
    let v:Value=serde_json::from_str(&wire).map_err(|_|"RPC_JSON")?;
    if v["id"]!=1 || v.get("error").is_some() || v["result"].is_null(){return Err("RPC_RESULT_UNAVAILABLE");}
    Ok((wire,v))
}
fn rpc_item(job:&RpcJob,wire:&str,v:&Value,at:u64)->Option<Item>{
    let result=&v["result"];
    match job{
        RpcJob::Transaction(sig)|RpcJob::Targeted(sig,_)|RpcJob::Truncated(sig,_)=>{
            if valid_signature(&result["transaction"]["signatures"][0]).as_ref()!=Some(sig){return None;}
            let slot=result["slot"].as_u64()?;
            if matches!(job,RpcJob::Truncated(_,expected)|RpcJob::Targeted(_,expected) if *expected!=slot){return None;}
            let market=result["meta"].get("err").is_some_and(Value::is_null);
            Some(Item::from_value(json!({"type":"transaction_detail","source":"HELIUS_JSON_RPC","at":at,
                "signature":sig,"slot":slot,"commitment":"confirmed","rawTransaction":result,"wire":wire,"coverageComplete":false,
                "recoveryKind":match job{RpcJob::Truncated(_,_)=>"truncated_transaction",RpcJob::Targeted(_,_)=>"wallet_targeted",_=>"sampled"}}),market,None))
        }
        RpcJob::Oracle(symbol)=>{
            let slot=result["context"]["slot"].as_u64()?;
            let account=result.get("value")?;
            let price=decode_oracle(symbol,account,at);
            Some(Item::from_value(json!({"type":"native_oracle_account","source":"HELIUS_JSON_RPC","at":at,"slot":slot,
                "symbol":symbol,"account":account,"validatedPrice":price,"wire":wire,"coverageComplete":false}),false,price))
        }
    }
}
fn truncated_error(sig:&str,slot:u64,reason:&str)->Item{
    Item::from_value(json!({"type":"rust_token_recovery_error","source":"RUST_TRUNCATED_RPC_RECOVERY","at":now(),
        "kind":"truncated_transaction","key":format!("{sig}:{slot}"),"reason":reason,"coverageComplete":false}),false,None)
}
async fn rpc_worker(settings:Settings,mut jobs:mpsc::Receiver<RpcJob>,tx:mpsc::Sender<Item>,m:Monitor,mut stop:watch::Receiver<bool>,projection:crate::tokens::Monitor)->Result<(),IntakeError>{
    let client=reqwest::Client::builder().timeout(Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).build().map_err(|_|IntakeError::Task)?;
    let pace=Duration::from_micros(60_000_000/settings.rpc_per_minute.max(1) as u64);
    let mut next=Instant::now();
    let mut attempted=HashMap::<String,Instant>::new();
    let mut prefer_durable=true;
    loop{
        if *stop.borrow(){break;}
        if settings.rpc_per_minute==0{let _=stop.changed().await;break;}
        let at=Instant::now();attempted.retain(|_,until|*until>at);
        let durable=projection.jobs().into_iter().find_map(|j|{
            if j.kind!="truncated_transaction"||attempted.contains_key(&j.key){return None;}
            let (sig,slot)=j.key.rsplit_once(':')?;
            if j.uri.as_deref()!=Some(sig){return None;}
            Some(RpcJob::Truncated(sig.to_owned(),slot.parse::<u64>().ok()?))
        });
        let job=if let Some(job)=durable.clone().filter(|_|prefer_durable){job}
            else if let Ok(job)=jobs.try_recv(){job}
            else if let Some(job)=durable{job}
            else{tokio::select!{biased;_=stop.changed()=>break,j=jobs.recv()=>match j{Some(j)=>j,None=>break},_=tokio::time::sleep(Duration::from_millis(250))=>continue}};
        prefer_durable = !matches!(job,RpcJob::Truncated(_, _));
        if let RpcJob::Truncated(sig,slot)=&job{attempted.insert(format!("{sig}:{slot}"),at+Duration::from_secs(30));}
        if Instant::now()<next{
            tokio::select!{_=stop.changed()=>{m.update(|s|s.rpc_abandoned_on_stop+=1);break;},_=tokio::time::sleep_until(next)=>{}}
        }
        let targeted=matches!(&job,RpcJob::Targeted(_, _));
        m.update(|s|{s.rpc_requests+=1;if targeted{s.wallet_target_requests+=1;}});
        next=Instant::now()+pace;
        match rpc_wire(&client,&settings.key,&job).await{
            Ok((wire,v))=>{
                if let Some(item)=rpc_item(&job,&wire,&v,now()){
                    m.update(|s|{s.rpc_success+=1;if targeted{s.wallet_target_success+=1;}
                        if matches!(job,RpcJob::Oracle(_)){s.oracle_receipts+=1;if item.oracle.is_none(){s.oracle_rejected+=1;}}});
                    enqueue(&tx,&m,item).await?;
                }else{
                    m.update(|s|{s.rpc_errors+=1;if targeted{s.wallet_target_errors+=1;}});
                    if let RpcJob::Truncated(sig,slot)=&job{enqueue(&tx,&m,truncated_error(sig,*slot,"RPC_IDENTITY_MISMATCH")).await?;}
                    enqueue(&tx,&m,Item::from_value(json!({"type":"rust_rpc_identity_mismatch","source":"HELIUS_JSON_RPC",
                        "at":now(),"wire":wire,"coverageComplete":false}),false,None)).await?;
                }
            }
            Err(reason)=>{
                m.update(|s|{s.rpc_errors+=1;if targeted{s.wallet_target_errors+=1;}
                    if reason=="RPC_RATE_LIMITED"{s.rpc_rate_limited+=1;}});
                if reason=="RPC_RATE_LIMITED"{next=Instant::now()+Duration::from_secs(60);}
                if let RpcJob::Truncated(sig,slot)=&job{enqueue(&tx,&m,truncated_error(sig,*slot,reason)).await?;}
                let identity=match &job{RpcJob::Transaction(sig)|RpcJob::Targeted(sig,_)|RpcJob::Truncated(sig,_)=>json!({"signature":sig}),RpcJob::Oracle(symbol)=>json!({"symbol":symbol})};
                enqueue(&tx,&m,Item::from_value(json!({"type":"rust_rpc_recovery_unavailable","source":"HELIUS_JSON_RPC","at":now(),
                    "identity":identity,"reason":reason,"coverageComplete":false}),false,None)).await?;
            }
        }
    }
    m.update(|s|s.rpc_abandoned_on_stop+=jobs.len() as u64);
    Ok(())
}
async fn commit_group(store:&Handle,m:&Monitor,group:Vec<(Prepared,bool,Option<Oracle>)>)->Result<(),IntakeError>{
    let mut prepared=Vec::with_capacity(group.len());
    let mut markets=0_u64;
    let mut prices=Vec::new();
    for (p,market,oracle) in group{prepared.push(p);markets+=u64::from(market);if let Some(o)=oracle{prices.push(o);}}
    let started=Instant::now();
    let result=store.submit(prepared).await.map_err(|_|IntakeError::Pipeline)?;
    let elapsed=started.elapsed().as_secs_f64()*1000.0;
    m.update(|s|{
        s.total_commit_ack_ms+=elapsed;s.max_commit_ack_ms=s.max_commit_ack_ms.max(elapsed);
        s.inserted_receipts+=result.inserted_receipts;s.inserted_events+=result.inserted_events;
        s.rejected_events+=result.rejected_events;s.duplicate_receipts+=result.duplicate_receipts;
        s.committed_market_receipts+=markets;
        if markets>0{s.last_market_commit_at_ms=Some(now());}
        for price in prices{
            let entry=if price.symbol=="SOL"{&mut s.sol}else{&mut s.usdc};
            if entry.as_ref().is_none_or(|old|old.published_at_ms<=price.published_at_ms){*entry=Some(price);}
        }
    });
    Ok(())
}
type DecodedGroup=Vec<(Prepared,bool,Option<Oracle>)>;
struct PendingGroup{batch:u64,items:DecodedGroup}
async fn publish_group(tx:&mpsc::Sender<PendingGroup>,m:&Monitor,items:DecodedGroup)->Result<(),IntakeError>{
    let memory=m.hot_memory();
    let batch=memory.observe(items.iter().map(|(p,_,oracle)|(p,oracle.as_ref().map(|o|crate::hot_memory::Price{symbol:o.symbol,published:o.published_at_ms as i64,received:o.received_at_ms as i64,usd:o.price_usd}))));
    tx.send(PendingGroup{batch,items}).await.map_err(|_|IntakeError::Pipeline)?;
    m.update(|s|s.prepared_queue_depth=tx.max_capacity()-tx.capacity());Ok(())
}
async fn decode_stage(mut rx:mpsc::Receiver<Item>,tx:mpsc::Sender<PendingGroup>,pool:Arc<rayon::ThreadPool>,m:Monitor)->Result<(),IntakeError>{
    use rayon::prelude::*;
    while let Some(first)=rx.recv().await{
        let pressure=rx.len();
        // Catch bursts with larger commits; light traffic keeps short latency.
        let (target,delay)=if pressure>=128{(MAX_BATCH_RECORDS,10)}else if pressure>=32{(MAX_BATCH_RECORDS,20)}else{(128,25)};
        let mut group=vec![first];
        let deadline=Instant::now()+Duration::from_millis(delay);
        let mut bytes=group[0].raw.len();
        while group.len()<target && bytes<4*1024*1024{
            match tokio::time::timeout_at(deadline,rx.recv()).await{
                Ok(Some(item))=>{bytes+=item.raw.len();group.push(item);}
                _=>break,
            }
        }
        m.update(|s|s.input_queue_depth=rx.len());
        let pool=Arc::clone(&pool);
        let started=Instant::now();let count=group.len() as u64;
        let decoded=tokio::task::spawn_blocking(move||pool.install(||group.into_par_iter().map(|item|{
            Prepared::from_raw(item.raw).map(|p|(p,item.market,item.oracle))
        }).collect::<Result<Vec<_>,_>>())).await.map_err(|_|IntakeError::Task)?.map_err(|_|IntakeError::Pipeline)?;
        let ms=started.elapsed().as_secs_f64()*1000.0;
        m.update(|s|{s.decode_batches+=1;s.decoded_receipts+=count;s.total_decode_ms+=ms;s.max_decode_ms=s.max_decode_ms.max(ms);});
        let mut out=Vec::new();let mut weight=0_usize;
        for item in decoded{
            if !out.is_empty() && (out.len()>=MAX_BATCH_RECORDS || weight+item.0.weight()>MAX_BATCH_BYTES){
                publish_group(&tx,&m,std::mem::take(&mut out)).await?;weight=0;
            }
            weight+=item.0.weight();out.push(item);
        }
        if !out.is_empty(){publish_group(&tx,&m,out).await?;}
    }
    Ok(())
}
async fn commit_stage(mut rx:mpsc::Receiver<PendingGroup>,store:Handle,m:Monitor)->Result<(),IntakeError>{
    while let Some(group)=rx.recv().await{
        m.update(|s|s.prepared_queue_depth=rx.len());
        commit_group(&store,&m,group.items).await?;m.hot_memory().ack(group.batch);
    }
    Ok(())
}
async fn pipeline(rx:mpsc::Receiver<Item>,store:Handle,pool:Arc<rayon::ThreadPool>,m:Monitor)->Result<(),IntakeError>{
    let (tx,prepared)=mpsc::channel(PREPARED_QUEUE);
    // Both futures own their channel endpoints. On failure the other endpoint
    // is dropped, and the supervisor records an incomplete coverage interval.
    tokio::try_join!(decode_stage(rx,tx,pool,m.clone()),commit_stage(prepared,store,m))?;
    Ok(())
}
/// Owns every sender and joins the pipeline before returning. On fatal errors
/// the status remains visibly unhealthy. No automatic claim of historical repair.
pub async fn run(settings:Settings,store:Handle,pool:Arc<rayon::ThreadPool>,m:Monitor,mut stop:watch::Receiver<bool>,projection:crate::tokens::Monitor)->Result<(),IntakeError>{
    if *stop.borrow() { m.update(|s|s.connection_state="STOPPED"); return Ok(()); }
    let (tx,rx)=mpsc::channel(INPUT_QUEUE);
    let (rpc_tx,rpc_rx)=mpsc::channel(RPC_QUEUE);
    let (local_stop,local_rx)=watch::channel(*stop.borrow());
    let mut pipe=tokio::spawn(pipeline(rx,store,pool,m.clone()));
    let mut rpc=tokio::spawn(rpc_worker(settings.clone(),rpc_rx,tx.clone(),m.clone(),local_rx.clone(),projection));
    let mut producer=tokio::spawn({
        let settings=settings.clone();let tx=tx.clone();let m=m.clone();
        async move{produce(&settings,&tx,&rpc_tx,&m,local_rx).await}
    });
    drop(tx);
    let (mut p_done,mut r_done,mut w_done)=(false,false,false);
    let mut failed=false;
    tokio::select!{
        biased;
        _=stop.changed()=>{},
        result=&mut producer=>{p_done=true;failed = !matches!(result,Ok(Ok(())));},
        _=&mut pipe=>{w_done=true;failed=true;},
        _=&mut rpc=>{r_done=true;failed=true;},
    }
    let _=local_stop.send(true);
    if !p_done{failed |= !matches!(producer.await,Ok(Ok(())));}
    if !r_done{failed |= !matches!(rpc.await,Ok(Ok(())));}
    if !w_done{failed |= !matches!(pipe.await,Ok(Ok(())));}
    m.update(|s|{s.connected=false;s.acknowledged_subscriptions=0;s.pipeline_failed=failed;
        s.connection_state=if failed{"FAILED"}else{"STOPPED"};
        if failed{s.last_issue=Some("COLLECTION_PIPELINE_FAILED");s.coverage_gaps+=1;}});
    if failed{m.hot_memory().fail("COLLECTION_PIPELINE_FAILED");Err(IntakeError::Pipeline)}else{Ok(())}
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn subscription_modes_and_ack_routing_contract(){
        let l=requests(Mode::Logs);assert_eq!(l.len(),4);
        assert_eq!(l[0].1["params"][0]["mentions"][0],PUMPFUN);
        let f=requests(Mode::Full);assert_eq!(f.len(),3);
        assert_eq!(f[0].1["params"][0]["accountInclude"][1],PUMPSWAP);
        assert_eq!(f[0].1["params"][1]["encoding"],"jsonParsed");
    }
    #[test]
    fn successful_log_and_failed_receipt_remain_distinct(){
        let sig= "1".repeat(64);
        let mut v=json!({"method":"logsNotification","params":{"result":{"context":{"slot":42},
            "value":{"signature":sig,"err":null,"logs":[format!("Program {PUMPFUN} invoke [1]"),format!("Program {PUMPFUN} success")]}}}});
        let (item,job,slot,failed)=normalize(Subscription::Pumpfun,&v,"exact wire",1).unwrap();
        assert!(item.market && !failed && job.is_some());assert_eq!(slot,Some(42));
        let saved:Value=serde_json::from_slice(&item.raw).unwrap();assert_eq!(saved["wire"],"exact wire");
        v["params"]["result"]["value"]["err"]=json!({"InstructionError":[0,1]});
        let (item,job,_,failed)=normalize(Subscription::Pumpfun,&v,"wire",1).unwrap();
        assert!(!item.market && failed && job.is_none());
        assert!(normalize(Subscription::Sol,&v,"wire",1).is_none());
    }
    #[test]
    fn pyth_exact_fields_and_validation(){
        let at=1_800_000_000_000_u64;
        let mut b=vec![0_u8;134];b[..8].copy_from_slice(&Sha256::digest(b"account:PriceUpdateV2")[..8]);
        b[40]=1;b[41..73].copy_from_slice(&hex::decode(SOL_FEED).unwrap());
        b[73..81].copy_from_slice(&100_000_000_i64.to_le_bytes());b[81..89].copy_from_slice(&1000_u64.to_le_bytes());
        b[89..93].copy_from_slice(&(-6_i32).to_le_bytes());b[93..101].copy_from_slice(&(at as i64/1000).to_le_bytes());
        let mut value=json!({"owner":RECEIVER,"data":[STANDARD.encode(&b),"base64"]});
        let o=decode_oracle("SOL",&value,at).unwrap();assert_eq!(o.price_raw,"100000000");assert_eq!(o.price_usd,100.);
        assert!(decode_oracle("SOL",&value,at+120_001).is_none());assert!(decode_oracle("USDC",&value,at).is_none());
        b[40]=0;value["data"][0]=json!(STANDARD.encode(b));assert!(decode_oracle("SOL",&value,at).is_none());
    }
    #[test]
    fn full_and_rpc_signature_mismatch_rejected(){
        let sig="1".repeat(64);
        let v=json!({"method":"transactionNotification","params":{"result":{"signature":sig,"slot":1,
            "transaction":{"meta":{"err":null},"transaction":{"signatures":["bad"]}}}}});
        assert!(normalize(Subscription::Full,&v,"wire",1).is_none());
        assert!(rpc_item(&RpcJob::Transaction(sig), "wire",&json!({"result":{"slot":1,"transaction":{"signatures":["bad"]}}}),1).is_none());
    }
    #[test]
    fn targeted_budget_is_bounded_across_reconnects_and_checks_slot(){
        let settings=Settings{key:"test".into(),mode:Mode::Logs,rpc_per_minute:600,sample_every:512,target_wallets:HashSet::new(),target_per_minute:1,target_max_requests:2};
        let mut recent=Recent::new();let at=Instant::now();
        assert!(target_budget(&mut recent,&settings,at));
        recent.target_times.push_back(at);recent.target_queued=1;
        assert!(!target_budget(&mut recent,&settings,at));
        assert!(target_budget(&mut recent,&settings,at+Duration::from_secs(60)));
        recent.target_queued=2;
        assert!(!target_budget(&mut recent,&settings,at+Duration::from_secs(120)));
        let sig="1".repeat(64);
        let response=json!({"result":{"slot":42,"transaction":{"signatures":[sig]},"meta":{"err":null}}});
        let item=rpc_item(&RpcJob::Targeted(sig.clone(),42),"wire",&response,1).unwrap();
        let saved:Value=serde_json::from_slice(&item.raw).unwrap();
        assert_eq!(saved["recoveryKind"],"wallet_targeted");
        assert!(rpc_item(&RpcJob::Targeted(sig,43),"wire",&response,1).is_none());
    }
    #[test]
    fn readiness_never_implies_full_coverage(){
        let m=Monitor::new(None);let s=m.snapshot();assert!(!s.collection_ready && !s.coverage_complete);
        m.update(|s|{s.enabled=true;s.connected=true;s.expected_subscriptions=4;s.acknowledged_subscriptions=4;s.last_market_at_ms=Some(now());s.last_market_commit_at_ms=Some(now());});
        let s=m.snapshot();assert!(s.collection_ready && !s.coverage_complete);
        m.update(|s|s.pipeline_failed=true);assert!(!m.snapshot().collection_ready);
    }
}
