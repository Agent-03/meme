//! Standalone Rust runtime. Native read-only live intake with isolated Rust storage.
pub mod config;
pub mod ingestion;
pub mod tokens;
pub mod hot_memory;
pub mod wallet_hot_memory;
pub mod wallet_rolling;
pub mod wallet_runtime;
pub mod participant;
pub mod participant_runtime;
pub mod participant_assessment;
pub mod lifecycle;
pub mod activity;
pub mod liquidity;
pub mod amm_economics;
pub mod fee_research;
mod reserve_research;
pub mod sequential_research;
pub mod quote_research;
mod token_identity;
pub mod token_recovery;

use axum::{extract::State, http::StatusCode, routing::get, Json, Router};
use config::Config;
use serde::Serialize;
use std::{sync::Arc, time::Instant};

#[derive(Clone)]
pub struct EngineState {
    inner: Arc<Inner>,
}
struct Inner {
    started: Instant,
    async_workers: usize,
    // Retain a dedicated CPU pool for future decoding and replay; no fake workload.
    compute: Arc<rayon::ThreadPool>,
    ingestion: ingestion::Monitor,
    tokens: Option<tokens::Monitor>,
    wallet: wallet_runtime::Monitor,
    wallet_directory: Option<std::path::PathBuf>,
    participant: participant_runtime::Monitor,
    participant_directory: Option<std::path::PathBuf>,
    participant_gate: Arc<tokio::sync::Semaphore>,
    storage: Option<meme_storage::Handle>,
    storage_directory: std::path::PathBuf,
    activity_gate: Arc<tokio::sync::Semaphore>,
}
impl EngineState {
    pub fn new(config: &Config, storage: Option<meme_storage::Handle>) -> Result<Self, rayon::ThreadPoolBuildError> {
        let compute = rayon::ThreadPoolBuilder::new()
            .num_threads(config.compute_workers)
            .thread_name(|i| format!("meme-compute-{i}"))
            .build()?;
        Ok(Self { inner: Arc::new(Inner { started: Instant::now(), async_workers: config.async_workers, compute: Arc::new(compute), ingestion: ingestion::Monitor::with_hot_limits(config.live.as_ref(),config.hot_limits), tokens: storage.as_ref().map(|_|tokens::Monitor::default()), wallet:wallet_runtime::Monitor::new(storage.is_some()&&config.wallet_state_directory.is_some(),true),wallet_directory:config.wallet_state_directory.clone(),participant:participant_runtime::Monitor::default(),participant_directory:config.participant_state_directory.clone(),participant_gate:Arc::new(tokio::sync::Semaphore::new(1)), storage,storage_directory:config.storage_directory.clone(),activity_gate:Arc::new(tokio::sync::Semaphore::new(1)) }) })
    }
    pub fn compute(&self) -> Arc<rayon::ThreadPool> { Arc::clone(&self.inner.compute) }
    pub fn ingestion(&self) -> ingestion::Monitor { self.inner.ingestion.clone() }
    pub fn tokens(&self) -> Option<tokens::Monitor> { self.inner.tokens.clone() }
    pub fn wallet(&self)->wallet_runtime::Monitor{self.inner.wallet.clone()}
    pub fn participant(&self)->participant_runtime::Monitor{self.inner.participant.clone()}
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    version: &'static str,
    runtime: &'static str,
    phase: &'static str,
    mode: &'static str,
    alive: bool,
    ready: bool,
    uptime_seconds: f64,
    async_workers: usize,
    compute_workers: usize,
    ingestion_enabled: bool,
    collection_ready: bool,
    coverage_complete: bool,
    token_index_healthy: bool,
    wallet_intelligence_enabled: bool,
    participant_intelligence_enabled: bool,
    storage_enabled: bool,
    trading_enabled: bool,
    bandwidth_policy: &'static str,
    reason: &'static str,
}
async fn status(State(s): State<EngineState>) -> Json<Status> {
    Json(Status {
        version: env!("CARGO_PKG_VERSION"),
        runtime: "rust",
        phase: "RUST.5S.3R-ARCHIVE",
        mode: if s.inner.ingestion.snapshot().enabled { "LIVE_COLLECTION" } else { "STORAGE_FOUNDATION" },
        alive: true,
        ready: false,
        uptime_seconds: s.inner.started.elapsed().as_secs_f64(),
        async_workers: s.inner.async_workers,
        compute_workers: s.inner.compute.current_num_threads(),
        ingestion_enabled: s.inner.ingestion.snapshot().enabled,
        collection_ready: s.inner.ingestion.snapshot().collection_ready && s.inner.storage.as_ref().is_some_and(|h|h.status().metrics.healthy),
        coverage_complete: false,
        token_index_healthy: s.tokens().is_some_and(|m|m.status().healthy),
        wallet_intelligence_enabled:s.wallet().enabled(),
        participant_intelligence_enabled:s.inner.participant_directory.is_some()&&s.inner.storage.is_some(),
        storage_enabled: s.inner.storage.as_ref().is_some_and(|h| h.status().metrics.healthy),
        trading_enabled: false,
        bandwidth_policy: "UNLIMITED_LOCAL",
        reason: "Collection readiness is separate from full application readiness; dashboard integration pending",
    })
}
async fn readiness() -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({
        "ready": false, "reason": "DASHBOARD_INTEGRATION_PENDING"
    })))
}
async fn ingestion_status(State(s): State<EngineState>) -> Json<ingestion::Snapshot> {
    Json(s.inner.ingestion.snapshot())
}
#[derive(serde::Deserialize)]
struct TokenQuery { q:Option<String>,active:Option<String>,sort:Option<String>,limit:Option<usize> }
async fn token_list(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<TokenQuery>)->(StatusCode,Json<serde_json::Value>){
    let Some(m)=s.tokens()else{return (StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"TOKEN_INDEX_NOT_OPEN"})));};
    let (status,mut list)=m.token_snapshot();
    if !status.healthy{return (StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"TOKEN_INDEX_NOT_READY","status":status}))); }
    let search=q.q.unwrap_or_default().to_lowercase();
    list.retain(|t|(q.active.as_deref()!=Some("1")||t.active)&&(search.is_empty()||t.mint.to_lowercase().contains(&search)||t.name.as_ref().is_some_and(|n|n.to_lowercase().contains(&search))||t.symbol.as_ref().is_some_and(|n|n.to_lowercase().contains(&search))));
    match q.sort.as_deref(){
        Some("marketcap"|"fdv")=>list.sort_by(|a,b|b.fdv_usd.unwrap_or(-1.0).total_cmp(&a.fdv_usd.unwrap_or(-1.0))),
        Some("volume")=>list.sort_by(|a,b|b.windows["5m"].observed_priced_volume_usd.total_cmp(&a.windows["5m"].observed_priced_volume_usd)),
        _=>list.sort_by(|a,b|b.last_seen_at.cmp(&a.last_seen_at).then(a.mint.cmp(&b.mint))),
    }
    let total=list.len();list.truncate(q.limit.unwrap_or(100).clamp(1,500));
    (StatusCode::OK,Json(serde_json::json!({"tokens":list,"total":total,"status":status,"coverageComplete":false})))
}
#[derive(serde::Deserialize)]
struct HotQuery{mint:Option<String>,limit:Option<usize>,canonical:Option<String>}
async fn hot_status(State(s):State<EngineState>)->Json<hot_memory::Status>{Json(s.inner.ingestion.hot_memory().status())}
async fn hot_tokens(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<HotQuery>)->(StatusCode,Json<serde_json::Value>){
    let m=s.inner.ingestion.hot_memory();
    if !m.enabled(){return (StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"HOT_MEMORY_DISABLED"})));}
    if q.mint.as_ref().is_some_and(|k|token_identity::key(k).is_none()){return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_MINT"})));}
    let result=tokio::task::spawn_blocking(move||m.view(q.limit.unwrap_or(100),q.mint.as_deref(),q.canonical.as_deref()==Some("1"))).await;
    match result{Ok(view)=>(StatusCode::OK,Json(serde_json::json!(view))),Err(_)=>(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"HOT_VIEW_FAILED"})))}
}
#[derive(serde::Deserialize)]
struct WalletQuery{mint:Option<String>,quote:Option<String>,wallet:Option<String>}
fn unavailable(reason:&str)->(StatusCode,Json<serde_json::Value>){(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":reason,"executionReady":false})))}
fn valid_wallet_query(q:&WalletQuery)->bool{
 q.mint.as_ref().is_none_or(|x|token_identity::key(x).is_some())&&q.wallet.as_ref().is_none_or(|x|token_identity::key(x).is_some())&&matches!(q.quote.as_deref().unwrap_or("SOL"),"SOL"|"USDC")
}
async fn wallet_status(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<WalletQuery>)->(StatusCode,Json<serde_json::Value>){
 if !valid_wallet_query(&q)||q.wallet.is_some(){return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_WALLET_QUERY"})))}
 let Some(v)=s.wallet().view(q.mint.as_deref(),q.quote.as_deref().unwrap_or("SOL"))else{return unavailable("WALLET_COMMIT_IN_PROGRESS")};
 (if v["current"]==true{StatusCode::OK}else{StatusCode::SERVICE_UNAVAILABLE},Json(v))
}
async fn wallet_profile(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<WalletQuery>)->(StatusCode,Json<serde_json::Value>){
 if !valid_wallet_query(&q)||q.wallet.is_none()||q.mint.is_some(){return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_WALLET_PROFILE_QUERY"})))}
 if !s.wallet().enabled(){return unavailable("WALLET_INTELLIGENCE_DISABLED")}
 let Some(root)=s.inner.wallet_directory.clone()else{return unavailable("WALLET_STATE_NOT_CONFIGURED")};
 let Ok(permit)=s.inner.activity_gate.clone().try_acquire_owned()else{return (StatusCode::TOO_MANY_REQUESTS,Json(serde_json::json!({"error":"INTELLIGENCE_QUERY_BUSY"})))};
 match tokio::task::spawn_blocking(move||{let _permit=permit;wallet_runtime::profile(&root,&q.wallet.unwrap())}).await{
  Ok(Ok(Some(v)))=>(StatusCode::OK,Json(v)),Ok(Ok(None))=>(StatusCode::NOT_FOUND,Json(serde_json::json!({"error":"WALLET_NOT_OBSERVED"}))),_=>unavailable("WALLET_PROFILE_UNAVAILABLE")
 }
}
async fn combined_market(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<WalletQuery>)->(StatusCode,Json<serde_json::Value>){
 if !valid_wallet_query(&q)||q.mint.is_none()||q.wallet.is_some(){return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_COMBINED_MARKET_QUERY"})))}
 let mint=q.mint.unwrap();let quote=q.quote.unwrap_or_else(||"SOL".into());let hot=s.ingestion().hot_memory();
 if !hot.enabled(){return unavailable("TOKEN_HOT_MEMORY_DISABLED")}
 let Ok(permit)=s.inner.activity_gate.clone().try_acquire_owned()else{return (StatusCode::TOO_MANY_REQUESTS,Json(serde_json::json!({"error":"INTELLIGENCE_QUERY_BUSY"})))};
 let wallet=s.wallet();
 match tokio::task::spawn_blocking(move||{
  let _permit=permit;let before=tokens::now();let token=hot.view(1,Some(&mint),true);let token_health=hot.status();
  let w=wallet.view(Some(&mint),&quote);let after=tokens::now();
  let ready=token_health.healthy&&token_health.seeded&&w.as_ref().is_some_and(|x|x["current"]==true&&x["caughtUp"]==true);
  (ready,serde_json::json!({"mint":mint,"walletQuote":quote,"tokenIntelligence":token,"walletIntelligence":w,"componentsCurrent":ready,"sampleStartedAtMs":before,"sampleEndedAtMs":after,"atomicCrossComponentSnapshot":false,"coverageComplete":false,"executionReady":false}))
 }).await{Ok((ok,v))=>(if ok{StatusCode::OK}else{StatusCode::SERVICE_UNAVAILABLE},Json(v)),Err(_)=>unavailable("COMBINED_VIEW_FAILED")}
}
#[derive(serde::Deserialize)]
struct ParticipantQuery{wallet:Option<String>,mint:Option<String>,limit:Option<usize>}
async fn participant_read(s:EngineState,q:ParticipantQuery,route:u8)->(StatusCode,Json<serde_json::Value>){
 let limit=q.limit.unwrap_or(20);
 if !(1..=100).contains(&limit)||q.wallet.as_ref().is_some_and(|x|token_identity::key(x).is_none())||q.mint.as_ref().is_some_and(|x|token_identity::key(x).is_none())||match route{0=>q.wallet.is_some()||q.mint.is_some(),1=>q.wallet.is_none()||q.mint.is_some(),_=>q.mint.is_none()||q.wallet.is_some()}{return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_PARTICIPANT_QUERY"})))}
 let Some(root)=s.inner.participant_directory.clone()else{return unavailable("PARTICIPANT_INTELLIGENCE_DISABLED")};
 let Ok(permit)=s.inner.participant_gate.clone().try_acquire_owned()else{return (StatusCode::TOO_MANY_REQUESTS,Json(serde_json::json!({"error":"PARTICIPANT_QUERY_BUSY"})))};
 let dir=s.inner.storage_directory.clone();let health=s.participant().status();
 let result=tokio::task::spawn_blocking(move||{let _permit=permit;let mut v=match route{0=>participant_runtime::status(&dir,&root,false)?,1=>participant_runtime::wallet(&root,&q.wallet.unwrap(),limit)?,_=>participant_runtime::token(&root,&q.mint.unwrap(),limit)?};v["workerHealth"]=health;Ok::<_,Box<dyn std::error::Error+Send+Sync>>(v)}).await;
 match result{Ok(Ok(v))=>(StatusCode::OK,Json(v)),_=>unavailable("PARTICIPANT_READ_UNAVAILABLE")}
}
#[derive(serde::Deserialize)]
struct AssessmentQuery{wallet:Option<String>,peer:Option<String>,mint:Option<String>,quote:Option<String>}
async fn participant_assess(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<AssessmentQuery>)->(StatusCode,Json<serde_json::Value>){
 let valid=|x:&Option<String>|x.as_ref().map_or(true,|w|token_identity::key(w).is_some());
 if !valid(&q.wallet)||!valid(&q.peer)||!valid(&q.mint)||q.quote.as_deref().is_some_and(|x|!matches!(x,"SOL"|"USDC"))||!(q.wallet.is_some()&&q.mint.is_none()&&q.quote.is_none()&&q.peer!=q.wallet||q.wallet.is_none()&&q.peer.is_none()&&q.mint.is_some()){
  return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_PARTICIPANT_ASSESSMENT_QUERY"})))
 }
 let Some(root)=s.inner.participant_directory.clone()else{return unavailable("PARTICIPANT_INTELLIGENCE_DISABLED")};
 let Ok(permit)=s.inner.participant_gate.clone().try_acquire_owned()else{return (StatusCode::TOO_MANY_REQUESTS,Json(serde_json::json!({"error":"PARTICIPANT_QUERY_BUSY"})))};
 let health=s.participant().status();let wallet=s.wallet();
 let result=tokio::task::spawn_blocking(move||{
  let _permit=permit;
  let mut v=if let Some(w)=q.wallet{if let Some(peer)=q.peer{participant_assessment::relationship(&root,&w,&peer)?}else{participant_assessment::wallet(&root,&w)?}}else{
   let mint=q.mint.unwrap();let quote=q.quote.unwrap_or_else(||"SOL".into());let now=tokens::now();
   let current=health["canonicalAlive"]==true&&health["nativeAlive"]==true&&health["failed"]==false&&["canonicalHeartbeatMs","nativeHeartbeatMs"].iter().all(|k|health[*k].as_i64().is_some_and(|at|at<=now&&now-at<=10000));
   if !current{serde_json::json!({"available":false,"reason":"PARTICIPANT_WORKERS_NOT_CURRENT","executionReady":false})}
   else if let Some(w)=wallet.view(Some(&mint),&quote){participant_assessment::convergence(&root,&mint,&w)?}
   else{serde_json::json!({"available":false,"reason":"WALLET_VIEW_BUSY","executionReady":false})}
  };v["workerHealth"]=health;Ok::<_,Box<dyn std::error::Error+Send+Sync>>(v)
 }).await;
 match result{Ok(Ok(v))=>(if v["available"]==false{StatusCode::SERVICE_UNAVAILABLE}else{StatusCode::OK},Json(v)),_=>unavailable("PARTICIPANT_ASSESSMENT_UNAVAILABLE")}
}
async fn participant_status(State(s):State<EngineState>)->(StatusCode,Json<serde_json::Value>){participant_read(s,ParticipantQuery{wallet:None,mint:None,limit:None},0).await}
async fn participant_wallet(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<ParticipantQuery>)->(StatusCode,Json<serde_json::Value>){participant_read(s,q,1).await}
async fn participant_token(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<ParticipantQuery>)->(StatusCode,Json<serde_json::Value>){participant_read(s,q,2).await}
async fn token_status(State(s):State<EngineState>)->(StatusCode,Json<serde_json::Value>){
    match s.tokens(){Some(m)=>{let v=m.status();(if v.healthy{StatusCode::OK}else{StatusCode::SERVICE_UNAVAILABLE},Json(serde_json::json!(v)))},
        None=>(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"TOKEN_INDEX_NOT_OPEN"})))}
}
async fn storage_status(State(s): State<EngineState>) -> (StatusCode, Json<serde_json::Value>) {
    match &s.inner.storage {
        Some(h) => {
            let status = h.status();
            let code = if status.metrics.healthy { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE };
            (code, Json(serde_json::json!(status)))
        }
        None => (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({"error":"STORAGE_NOT_OPEN"}))),
    }
}

async fn lifecycle_read(s:EngineState,route:lifecycle::Route,q:lifecycle::Query)->(StatusCode,Json<serde_json::Value>){
    if !lifecycle::valid_query(&q)||matches!(route,lifecycle::Route::History)&&q.mint.is_none(){
        return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_LIFECYCLE_QUERY"})));
    }
    if !s.tokens().is_some_and(|m|m.status().healthy){
        return (StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"LIFECYCLE_INDEX_NOT_READY"})));
    }
    let directory=s.inner.storage_directory.clone();
    match tokio::task::spawn_blocking(move||lifecycle::read(&directory,route,q)).await{
        Ok(Ok(Some(v)))=>(StatusCode::OK,Json(v)),
        Ok(Ok(None))=>(StatusCode::NOT_FOUND,Json(serde_json::json!({"error":"TOKEN_NOT_REGISTERED"}))),
        _=>(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"LIFECYCLE_READ_FAILED"}))),
    }
}
async fn lifecycle_status(State(s):State<EngineState>)->(StatusCode,Json<serde_json::Value>){
    lifecycle_read(s,lifecycle::Route::Status,lifecycle::Query::default()).await
}
async fn lifecycle_registry(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<lifecycle::Query>)->(StatusCode,Json<serde_json::Value>){
    lifecycle_read(s,lifecycle::Route::Registry,q).await
}
async fn lifecycle_history(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<lifecycle::Query>)->(StatusCode,Json<serde_json::Value>){
    lifecycle_read(s,lifecycle::Route::History,q).await
}


async fn activity_read(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<activity::Query>)->(StatusCode,Json<serde_json::Value>){
    if !activity::valid_query(&q){return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_ACTIVITY_QUERY"})));}
    if !s.tokens().is_some_and(|m|m.status().healthy){return (StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"ACTIVITY_INDEX_NOT_READY"})));}
    let Ok(permit)=s.inner.activity_gate.clone().try_acquire_owned()else{return (StatusCode::TOO_MANY_REQUESTS,Json(serde_json::json!({"error":"ACTIVITY_QUERY_BUSY"})));};
    let Some(storage)=s.inner.storage.as_ref()else{return (StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"STORAGE_NOT_OPEN"})));};
    let directory=s.inner.storage_directory.clone();
    let ingestion=s.ingestion().snapshot();let hot=s.ingestion().hot_memory();
    let storage=storage.clone();
    match tokio::task::spawn_blocking(move||{
        let _permit=permit;
        // High-water is explicitly a separately sampled context, not a
        // transactional guarantee of source coverage.
        use meme_storage::archive::live::{Reader,EvidenceRead};
        let source=Reader::open(&directory)?;
        let source_high_water_before_query=source.high_water()?;
        let h=hot.status();
        let context=activity::Context{collection_ready:ingestion.collection_ready&&storage.status().metrics.healthy,connected:ingestion.connected,
            coverage_gaps:ingestion.coverage_gaps,last_gap_at_ms:ingestion.last_gap_at_ms,last_market_at_ms:ingestion.last_market_at_ms,
            hot_healthy:h.healthy,hot_seeded:h.seeded,capacity_evictions:h.capacity_evictions,source_high_water_before_query,sampled_at_ms:tokens::now()};
        activity::read(&directory,q,context)
    }).await{
        Ok(Ok(Some(v)))=>(StatusCode::OK,Json(v)),
        Ok(Ok(None))=>(StatusCode::NOT_FOUND,Json(serde_json::json!({"error":"TOKEN_NOT_REGISTERED"}))),
        Ok(Err(e))=>{tracing::warn!(error=%e,"activity query failed");(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"ACTIVITY_QUERY_UNAVAILABLE"})))},
        Err(_)=>(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"ACTIVITY_QUERY_FAILED"}))),
    }
}

async fn liquidity_read(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<liquidity::Query>)->(StatusCode,Json<serde_json::Value>){
    if !liquidity::valid_query(&q){return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_LIQUIDITY_QUERY"})));}
    if !s.tokens().is_some_and(|m|m.status().healthy){return (StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"LIQUIDITY_INDEX_NOT_READY"})));}
    let Ok(permit)=s.inner.activity_gate.clone().try_acquire_owned()else{return (StatusCode::TOO_MANY_REQUESTS,Json(serde_json::json!({"error":"INTELLIGENCE_QUERY_BUSY"})));};
    let directory=s.inner.storage_directory.clone();
    match tokio::task::spawn_blocking(move||{let _permit=permit;liquidity::read(&directory,q)}).await{
        Ok(Ok(Some(v)))=>(StatusCode::OK,Json(v)),
        Ok(Ok(None))=>(StatusCode::NOT_FOUND,Json(serde_json::json!({"error":"TOKEN_NOT_REGISTERED"}))),
        Ok(Err(e))=>{tracing::warn!(error=%e,"liquidity query failed");(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"LIQUIDITY_QUERY_UNAVAILABLE"})))},
        Err(_)=>(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"LIQUIDITY_QUERY_FAILED"}))),
    }
}


async fn quote_research_read(State(s):State<EngineState>,axum::extract::Query(q):axum::extract::Query<quote_research::Query>)->(StatusCode,Json<serde_json::Value>){
    if !quote_research::valid_query(&q){return (StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":"INVALID_QUOTE_RESEARCH_QUERY"})));}
    if !s.tokens().is_some_and(|m|m.status().healthy){return (StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"LIQUIDITY_INDEX_NOT_READY"})));}
    let Ok(permit)=s.inner.activity_gate.clone().try_acquire_owned()else{return (StatusCode::TOO_MANY_REQUESTS,Json(serde_json::json!({"error":"INTELLIGENCE_QUERY_BUSY"})));};
    let directory=s.inner.storage_directory.clone();
    match tokio::task::spawn_blocking(move||{let _permit=permit;quote_research::read(&directory,q)}).await{
        Ok(Ok(Some(v)))=>(StatusCode::OK,Json(v)),
        Ok(Ok(None))=>(StatusCode::NOT_FOUND,Json(serde_json::json!({"error":"TOKEN_NOT_REGISTERED"}))),
        Ok(Err(e))=>{tracing::warn!(error=%e,"quote research unavailable");(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"QUOTE_RESEARCH_UNAVAILABLE"})))},
        Err(_)=>(StatusCode::SERVICE_UNAVAILABLE,Json(serde_json::json!({"error":"QUOTE_RESEARCH_FAILED"}))),
    }
}

async fn not_implemented() -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::NOT_FOUND, Json(serde_json::json!({
        "error": "NOT_IMPLEMENTED_IN_CURRENT_PHASE"
    })))
}
// Same-origin read-only observer; embedded assets require no Node process.
fn observer_asset(content_type:&'static str,body:&'static str)->impl axum::response::IntoResponse{
    ([(axum::http::header::CONTENT_TYPE,content_type),(axum::http::header::CACHE_CONTROL,"no-store"),(axum::http::header::CONTENT_SECURITY_POLICY,"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' https://pump.mypinata.cloud https://ipfs.io https://gateway.pinata.cloud https://dweb.link https://ipfs.filebase.io https://arweave.net https://j7m.io https://meta.uxento.io https://cdn.tokencdn.xyz https://gateway.irys.xyz https://turbo-gateway.com; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"),(axum::http::header::X_CONTENT_TYPE_OPTIONS,"nosniff")],body)
}
async fn observer_html()->impl axum::response::IntoResponse{observer_asset("text/html; charset=utf-8",include_str!("../../../mi/web/observer/index.html"))}
async fn observer_css()->impl axum::response::IntoResponse{observer_asset("text/css; charset=utf-8",include_str!("../../../mi/web/observer/style.css"))}
async fn observer_js()->impl axum::response::IntoResponse{observer_asset("text/javascript; charset=utf-8",include_str!("../../../mi/web/observer/app.js"))}
async fn observer_ecosystem()->impl axum::response::IntoResponse{observer_asset("text/javascript; charset=utf-8",include_str!("../../../mi/web/observer/ecosystem.mjs"))}
pub fn router(state: EngineState) -> Router {
    Router::new()
        .route("/", get(status))
        .route("/observer",get(observer_html))
        .route("/observer/",get(observer_html))
        .route("/observer/style.css",get(observer_css))
        .route("/observer/app.js",get(observer_js))
        .route("/observer/ecosystem.mjs",get(observer_ecosystem))
        .route("/health/live", get(status))
        .route("/health/ready", get(readiness))
        .route("/api/mi/health", get(readiness))
        .route("/api/mi/status", get(status))
        .route("/api/mi/storage", get(storage_status))
        .route("/api/mi/ingestion", get(ingestion_status))
        .route("/api/mi/tokens", get(token_list))
        .route("/api/mi/token-intelligence", get(token_status))
        .route("/api/mi/hot-memory",get(hot_status))
        .route("/api/mi/hot-tokens",get(hot_tokens))
        .route("/api/mi/wallet-intelligence",get(wallet_status))
        .route("/api/mi/wallets",get(wallet_profile))
        .route("/api/mi/market-intelligence",get(combined_market))
        .route("/api/mi/participants/status",get(participant_status))
        .route("/api/mi/participants",get(participant_wallet))
        .route("/api/mi/participants/token",get(participant_token))
        .route("/api/mi/participants/assessment",get(participant_assess))
        .route("/api/mi/lifecycle/status",get(lifecycle_status))
        .route("/api/mi/lifecycle/registry",get(lifecycle_registry))
        .route("/api/mi/lifecycle/history",get(lifecycle_history))
        .route("/api/mi/lifecycle/activity",get(activity_read))
        .route("/api/mi/liquidity",get(liquidity_read))
        .route("/api/mi/liquidity/quote-research",get(quote_research_read))
        .fallback(not_implemented)
        .with_state(state)
}
#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::{Body, to_bytes}, http::Request};
    use tower::ServiceExt;
    fn app() -> Router {
        let config = Config::from_map(&Default::default(), 2).unwrap();
        router(EngineState::new(&config, None).unwrap())
    }
    #[tokio::test]
    async fn observer_assets_are_read_only_and_same_origin(){
        for (uri,kind) in [("/observer","text/html"),("/observer/style.css","text/css"),("/observer/app.js","text/javascript"),("/observer/ecosystem.mjs","text/javascript")]{
            let response=app().oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(response.status(),StatusCode::OK);
            assert!(response.headers()[axum::http::header::CONTENT_TYPE].to_str().unwrap().starts_with(kind));
            assert!(response.headers()[axum::http::header::CONTENT_SECURITY_POLICY].to_str().unwrap().contains("connect-src 'self'"));
            assert!(!to_bytes(response.into_body(),128*1024).await.unwrap().is_empty());
            let post=app().oneshot(Request::builder().method("POST").uri(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(post.status(),StatusCode::METHOD_NOT_ALLOWED);
        }
    }
    #[tokio::test]
    async fn status_is_live_but_never_claims_ingestion_ready() {
        let response = app().oneshot(Request::builder().uri("/api/mi/status").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(v["runtime"], "rust");
        assert_eq!(v["ready"], false);
        assert_eq!(v["ingestionEnabled"], false);
        assert_eq!(v["storageEnabled"], false);
        assert_eq!(v["tradingEnabled"], false);
    }
    #[tokio::test]
    async fn research_quote_route_is_read_only_and_fails_closed(){
        let valid="/api/mi/liquidity/quote-research?mint=So11111111111111111111111111111111111111112&pool=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&side=buy_budget&amount_raw=1000000000&rates=20%2C93%2C0%2C0&routing=external";
        for (method,uri,status) in [
            ("GET",valid,StatusCode::SERVICE_UNAVAILABLE),
            ("GET","/api/mi/liquidity/quote-research",StatusCode::BAD_REQUEST),
            ("POST",valid,StatusCode::METHOD_NOT_ALLOWED),
        ]{
            let response=app().oneshot(Request::builder().method(method).uri(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(response.status(),status);
        }
    }
    #[tokio::test]
    async fn readiness_is_fail_closed_and_future_routes_unavailable() {
        for (uri, expected) in [("/health/ready", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/health", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/tokens", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/lifecycle/status", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/lifecycle/registry", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/lifecycle/history", StatusCode::BAD_REQUEST),
            ("/api/mi/lifecycle/activity", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/lifecycle/activity?limit=21", StatusCode::BAD_REQUEST),
            ("/api/mi/liquidity?mint=bad", StatusCode::BAD_REQUEST),
            ("/api/mi/liquidity?mint=So11111111111111111111111111111111111111112", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/live", StatusCode::NOT_FOUND),
            ("/api/mi/wallets", StatusCode::BAD_REQUEST),
            ("/api/mi/wallet-intelligence",StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/market-intelligence?mint=bad",StatusCode::BAD_REQUEST)] {
            let response = app().oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(response.status(), expected);
        }
        let response = app().oneshot(Request::builder().method("POST").uri("/api/mi/trade").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
