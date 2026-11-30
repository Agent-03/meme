# RUST.1 — standalone Rust engine foundation

RUST.0 backup and real-data parity acceptance remains pending. The owner elected to stop the Node collector during development. This phase never reads or changes existing databases, journals or usage ledgers, never opens an upstream connection, and does not need Node.js. No market data is fabricated. The old source remains available as the behavioral reference.

## Architecture

- Root Cargo workspace: meme-evidence (typed Solana identities, exact atom quantities and signed deltas, slot, provenance, receipt-level coverage and nullable provider time); meme-engine (Tokio runtime, dedicated Rayon CPU pool, Axum local HTTP, configuration and shutdown).
- AWS eight logical CPU default: four Tokio workers and four Rayon workers; OS and I/O threads are additional. This is a starting allocation, not a throughput claim. CPU pool is reserved, not fed artificial work.
- Internal evidence schema is not the legacy HTTP contract. RUST.2 maps actual wire receipts to these types and later phases must prove parity against real data. No inference of ownership, completeness, profit or cost basis.
- Local .env is read without changing it; only PORT, RUST_BIND, RUST_ASYNC_WORKERS and RUST_COMPUTE_WORKERS are retained. The allowlisted line parser accepts BOM, CRLF, optional export, quoted values and inline comments; unrelated settings are ignored even if their syntax is incompatible. Recognized malformed settings fail with the setting name only. First nonempty file value wins; process environment overrides file. Credentials are not logged or used. Public bind is rejected. Existing storage configuration is deliberately not activated yet.
- No cumulative bandwidth cutoff is designed into this runtime. No live ingestion exists yet.
- Health liveness is distinct from readiness; readiness returns HTTP 503 until the real collector/storage stack is implemented. Future routes return 404, not fabricated empty results. Dashboard parity is RUST.11.

## AWS build and run (Ubuntu, repository root)

    cargo generate-lockfile
    cargo fmt --all
    cargo fmt --all -- --check
    cargo clippy --workspace --all-targets --locked -- -D warnings
    cargo test --workspace --locked
    cargo build --workspace --release --locked

The first dependency resolution generates Cargo.lock. Retain and commit it after successful resolution; do not claim a locked dependency graph before that. Rust 1.85 is the declared minimum for project code, not a verified minimum for every resolved dependency. The installed AWS compiler should be used for the initial build.

    ./target/release/meme-engine

From a second SSH session:

    curl -fsS http://127.0.0.1:8788/api/mi/status
    curl -i http://127.0.0.1:8788/health/ready

Expected: runtime rust, phase RUST.1, alive true, ready false, ingestionEnabled false, storageEnabled false, tradingEnabled false, readiness HTTP 503. Ctrl+C or SIGTERM shuts down. Use PORT=8789 to avoid a port conflict if necessary. No production systemd activation in this phase.

## Acceptance gates

- Cargo formatting, Clippy, tests and optimized build succeed.
- Live endpoint responds on loopback; readiness is 503; unimplemented API routes return 404.
- SIGTERM cleanly exits, port closes; no writes to any production data location, no outbound Helius connections.
- Type tests reject malformed identifiers and unsafe integer JSON, retain exact large signed/unsigned amounts, preserve unknown values.
- No strategy, no trade endpoints, no synthetic market evidence.
- Actual AWS or CI results required before marking accepted. This is not a functioning market collector and cannot yet replace the old dashboard.

Next: RUST.2 — port native decoder with real captured receipt fixtures and reference comparisons; preserve exact raw evidence and decoding failure reasons.
