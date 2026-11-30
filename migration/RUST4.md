# RUST.4 — native Helius ingestion

Live collection is opt-in (RUST_LIVE_ENABLED=1). Existing HELIUS_API_KEY is parsed privately, not printed, not returned by HTTP, and not committed. Only fixed Helius mainnet hosts are used. TLS verified, HTTP redirects disabled. No signing, wallet transactions, external market aggregator, Node runtime, or cumulative local bandwidth cap.

Modes: logs (default, two confirmed logsSubscribe program subscriptions) or full (one confirmed transactionSubscribe including both programs, jsonParsed, full, failed false, version <=1; requires provider entitlement). Both use pinned SOL/USDC Pyth accountSubscribe. A rejected subscription is visible and reconnects with bounded backoff; no silent mode switch. RPC getTransaction samples successful invoked log receipts using deterministic signature hash, prioritizes explicit log truncation, deduplicates recent scheduled signatures, and bootstraps oracle account snapshots on connection. RUST_RPC_PER_MINUTE=600 (0 disables RPC), RUST_RPC_SAMPLE_EVERY=512. One paced RPC worker, bounded 512 job queue, 429 cooldown; skipped/abandoned requests counted, not presented as coverage. No historical gap backfill yet.

Wire notifications are stored in exact UTF-8 text within receipt envelopes (raw JSON and normalized receipt fields together). Successful full/log receipts are decoded by shared RUST.2 code. All valid failed log receipts, mentions and unclassified text frames are retained without treating them as successful trades. Subscription/connection and RPC failure markers persist. RPC response on successful valid identity retained; mismatched result identity is retained unclassified. RPC errors classified with requested identity without secret-bearing error bodies. Binary/control frames and subscription ACK bodies are not journaled. Explicit per-message 1 MiB safety limit, 128 queued receipts, 50ms/128-record groups, dedicated Rayon pool, awaited storage writer. Reader backpressure may delay network polling; reconnect gaps are tracked, never described as fully recovered. In-memory queued data is not guaranteed durable before COMMIT; an abrupt crash can lose unacknowledged frames. No canonical cross-receipt trade dedup yet. SOL/USDC oracle price is published only after commit, with verified owner/discriminator/feed/verification variant, positive price, confidence and age checks; exact signed/unsigned integers stored as strings. No token valuation yet.

## Build and real acceptance
    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release

Run on the mounted AWS data volume, in repository root. Existing legacy DBs untouched. Use explicit environment overrides initially:
    mountpoint /srv/meme-radar && RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs ./target/release/meme-engine

From second terminal:
    curl -fsS http://127.0.0.1:8788/api/mi/ingestion | jq
    curl -fsS http://127.0.0.1:8788/api/mi/storage | jq
    curl -fsS http://127.0.0.1:8788/api/mi/status | jq

Require active, all ACKs (4 logs, 3 full), increasing committed market receipts and inserted events, zero pipeline failure, storage healthy, raw oracle evidence and fresh validated oracle price where available. Compare two snapshots. coverageComplete stays false, and application /health/ready remains 503 until later token/dashboard phases. collectionReady tracks acknowledged recent live/committed market evidence, not complete market coverage or oracle freshness. Test full mode separately only if entitled; do not run two writers on same directory. Ctrl+C drains producer, RPC and storage, then verify offline:
    ./target/release/meme-store verify /srv/meme-radar/data/rust3

Tests use protocol fixtures, not simulated research. Live verification and test/Clippy output required. RPC recovery is selective, not a durable retry queue; gap repair, canonical wallet accounting, custom quote feeds and dashboard are later phases.
