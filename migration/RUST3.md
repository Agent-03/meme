# RUST.3 — isolated asynchronous storage

Revised sequence: RUST.3 storage, RUST.4 live ingestion, RUST.5 token intelligence, RUST.6 dashboard, RUST.7 replay, RUST.8 wallet intelligence, RUST.9 history recovery, RUST.10 accounting, RUST.11 warehouse, RUST.12 validation, RUST.13 cutover.

One dedicated SQLite writer OS thread, bounded Tokio channel (8 batches by default, 1–32 configurable), caller-built batches up to 128 records or 32 MiB of approximate raw/decoded content, awaited backpressure, atomic raw receipt + event transaction, acknowledged only after commit, WAL with FULL synchronous and foreign keys enabled. No cumulative network byte cutoff. A failed batch rolls back and the writer stops; failed/unacknowledged records must be retried from retained input. Exact SHA-256 duplicate receipts are ignored; distinct observations of the same signature/slot are intentionally retained. Event ordinals identify receipt-level occurrences, not canonical unique trades. A later reconciliation phase must resolve cross-receipt duplicates and partial coverage. A raw BLOB inside SQLite is the durable evidence journal; there is no second independently written NDJSON file. Malformed nonempty records are stored as MALFORMED, derived or unsupported records as NOT_ELIGIBLE, eligible records with full decode report and events. Exact bytes excluding the NDJSON separator are hashed. No market research inference.

Default .data/rust3/meme-rust-v1.sqlite, configurable RUST_STORAGE_DIR (dedicated directory) and RUST_STORAGE_QUEUE_BATCHES. Existing mi1/mi2/mi3/mi4 data untouched. Fixed filename, application ID/version checks, advisory process lock, symlink and hardlink rejection on DB/sidecars. Trusted local filesystem only; no guarantee against external programs ignoring the lock. On startup only new schema is created; unknown databases rejected. On shutdown handles drop and accepted work drains, then passive checkpoint. SQLite automatic recovery uses its own WAL; never remove WAL files manually. Queue memory is bounded by configured batches and payload weights plus producer-side memory and allocator overhead. No live collector yet.

## Build and test

    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release

## Real-data acceptance (run while engine stopped)

Select the identical RUST.2 input.ndjson. Use a new directory outside production data:

    AUDIT=$(find /srv/meme-radar/research -maxdepth 2 -name input.ndjson -printf '%T@ %h\n' | sort -nr | head -1 | cut -d' ' -f2-)
    test -s "$AUDIT/input.ndjson"
    DB=$(mktemp -d /srv/meme-radar/research/rust3-XXXXXX)
    ./target/release/meme-store import "$DB" < "$AUDIT/input.ndjson"
    ./target/release/meme-store import "$DB" < "$AUDIT/input.ndjson"
    ./target/release/meme-store verify "$DB"

Second import must insert zero receipts/events, report duplicate receipts for all nonempty input lines. First import can contain exact duplicates; compare occurrence counts after exact raw deduplication, not blindly to the RUST.2 total. Verify checks SQLite quick_check, foreign keys, receipt/event counts, stored report-to-event equality and every raw SHA-256. Verify refuses an absent database. It does not independently re-decode every report or validate market semantics. Use a separate directory for the runtime; never test against the legacy data.

    ./target/release/meme-engine
    # second terminal
    curl -fsS http://127.0.0.1:8788/api/mi/storage

Status: storage healthy, readiness still false until live ingestion. No HTTP writes/import route; offline CLI owns the storage lock and cannot run against the same directory as an active engine. Tests use isolated temporary directories. CI/build and real-data results are required to accept. RUST.0 backup and full parity remain pending.
