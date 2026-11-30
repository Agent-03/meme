# RUST.5P — performance hardening

Existing frontend unchanged. No Node server, no simulated research, no cumulative network cap, no raw receipt deletion. RUST.5R 300s baseline: 705.14 persisted receipts/s, 96.72% input queue full samples, 366784 ms summed producer wait, lifetime max commit 666.69 ms, coverage gaps increased, median index lag 0. Exact cause not proven.

## Changes
- 5P.1: ingestion decode-stage counts/time, acknowledgement time, prepared queue depth, poll gap; storage queue wait, SQL-write time, commit time, lane counts, checkpoint statistics. Linux audit reads process CPU/RSS/I/O, mounted-volume diskstats, host CPU/iowait and PSI, WAL file sizes. Sampled last-commit p95 is not a transaction histogram; lifetime maxima aren't interval maxima.
- 5P.2: two bounded stages, raw queue 256, two prepared groups; preserve ordered decoding and live commit acknowledgement. No dropping on queue pressure. In-memory uncommitted data remains vulnerable to process failure.
- 5P.3: adaptive batch target 128/256 and collection window 25/50/75ms according to raw queue depth; 4 MiB input grouping target, 32 MiB prepared batch hard bound. Storage max records 256. Not a claim of guaranteed capacity.
- 5P.4: separate two-batch enrichment lane; live priority with a fairness opportunity after 16 live commands. No concurrent raw SQLite writer. Enrichment reduced to 12 account jobs and two metadata jobs per round during pressure, optional vault refresh deferred; identities are not permanently discarded.
- 5P.5: routine passive checkpoint on separate connection, 2-second interval when physical WAL >=8 MiB; writer autocheckpoint threshold 32768 pages remains as fallback. FULL synchronous, WAL, foreign keys and atomic raw+events unchanged. WAL may still grow during long reader snapshots or blocked checkpoint, monitored not guaranteed bounded.
- 5P.6: token index v4 migration retains checkpoint and records persistent retry count/reason; exponential backoff bounded to 1 hour, successful reads reset attempts. Vault refresh target 25s instead of 15s; 30s freshness unchanged. Under pressure optional refresh may become stale. No invented price or coverage.
- 5P.7: persistent gap counters by safe classification (EOF, I/O, protocol, capacity etc.), last reason/time, session elapsed and max inter-frame poll gap. Existing reconnect backoff and durable gap markers retained. No automatic historical gap recovery.
- 5P.8: scripts/rust5p-audit.py produces actual read-only 5-minute performance and host report. No secret/config/env printing. Tests use protocol/control fixtures only. No live acceptance claimed until AWS runs.

## Upgrade
Compile while old engine runs:
    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release

Then stop previous executable cleanly and start same config:
    mountpoint /srv/meme-radar && RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 ./target/release/meme-engine

Do not delete DBs/WAL files. Token schema v3 -> v4 migration is transactional. Older binaries may refuse new token schema; preserve a consistent offline backup if rollback is needed. No raw DB schema change.

In second terminal:
    python3 scripts/rust5p-audit.py --seconds 300 --interval 5 --output "/srv/meme-radar/research/rust5p-audit-$(date +%Y%m%d-%H%M%S).json"

Require subscriptions remain active, no new coverage gaps or reconnects, healthy storage and index, continuous progress, <5% full queue sample frequency and <5% aggregate producer wait / elapsed time, controlled backlog, checkpoint health and FULL durability. Lifetime maximum commit target <100ms is a review flag; don't confuse with sustained failure. Evaluate CPU/disk saturation, pending identity coverage and token quality separately. A passing operational audit doesn't prove complete market coverage, zero data loss, verified circulating supply or finalized trading records. If still saturated, use actual per-stage and host metrics before modifying storage architecture or EBS provisioning.
