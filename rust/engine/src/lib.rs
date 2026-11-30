//! Standalone Rust runtime. No Node process, upstream calls or production writes.
pub mod config;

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
    compute: rayon::ThreadPool,
}
impl EngineState {
    pub fn new(config: &Config) -> Result<Self, rayon::ThreadPoolBuildError> {
        let compute = rayon::ThreadPoolBuilder::new()
            .num_threads(config.compute_workers)
            .thread_name(|i| format!("meme-compute-{i}"))
            .build()?;
        Ok(Self { inner: Arc::new(Inner { started: Instant::now(), async_workers: config.async_workers, compute }) })
    }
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
    storage_enabled: bool,
    trading_enabled: bool,
    bandwidth_policy: &'static str,
    reason: &'static str,
}
async fn status(State(s): State<EngineState>) -> Json<Status> {
    Json(Status {
        version: env!("CARGO_PKG_VERSION"),
        runtime: "rust",
        phase: "RUST.2",
        mode: "FOUNDATION_ONLY",
        alive: true,
        ready: false,
        uptime_seconds: s.inner.started.elapsed().as_secs_f64(),
        async_workers: s.inner.async_workers,
        compute_workers: s.inner.compute.current_num_threads(),
        ingestion_enabled: false,
        storage_enabled: false,
        trading_enabled: false,
        bandwidth_policy: "NO_LOCAL_CUMULATIVE_CAP_PLANNED",
        reason: "Native event decoder library available; storage, ingestion and dashboard parity are not ported yet",
    })
}
async fn readiness() -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({
        "ready": false, "reason": "FOUNDATION_ONLY"
    })))
}
async fn not_implemented() -> (StatusCode, Json<serde_json::Value>) {
    (StatusCode::NOT_FOUND, Json(serde_json::json!({
        "error": "NOT_IMPLEMENTED_IN_CURRENT_PHASE"
    })))
}
pub fn router(state: EngineState) -> Router {
    Router::new()
        .route("/", get(status))
        .route("/health/live", get(status))
        .route("/health/ready", get(readiness))
        .route("/api/mi/health", get(readiness))
        .route("/api/mi/status", get(status))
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
        router(EngineState::new(&config).unwrap())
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
    async fn readiness_is_fail_closed_and_future_routes_unavailable() {
        for (uri, expected) in [("/health/ready", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/health", StatusCode::SERVICE_UNAVAILABLE),
            ("/api/mi/tokens", StatusCode::NOT_FOUND),
            ("/api/mi/live", StatusCode::NOT_FOUND),
            ("/api/mi/wallets", StatusCode::NOT_FOUND)] {
            let response = app().oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(response.status(), expected);
        }
        let response = app().oneshot(Request::builder().method("POST").uri("/api/mi/trade").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
