# RUST.5S.3R — Blocking remediation, not advancement

5S.3 audit: 660 canonical windows, zero mismatches; RAM accepted for measured scope. Overall acceptance failed: two coverage gaps, 93.44% full input queue samples, lifetime max 8.445s receipt-to-memory and 8.730s commit ack. 10,649/10,729 remaining provisional candidates unresolved. These are not all observed trades. No strategy promotion.

## Implemented in this update
- Hot identity reason breakdown, bounded demand-ranked direct canonical lookups of dormant mints and pools (up to 256 each per reconciliation), prioritize current unresolved demands among already due native account jobs. Does not weaken account ownership, canonical pool or quote verification, change RPC caps or promise every pool is eligible.
- Six-window volumeQuality: priced trade count, buy and sell notional, mean/median/largest trade, under $1/$5 counts, >=$5 trades and per-wallet cumulative notional, wallet overlap, largest wallet share, imbalance. All metrics describe observed priced subset; missing USD stays unknown. Thresholds are diagnostics, not strategy rules. Wallet addresses are not necessarily distinct humans; no wash-trading proof, no verified genuine participant label. Canonical audit independently recomputes each metric.
- Offline durable storage bakeoff (meme-archive benchmark) with exact same real receipts, archive publication at 256 or fewer records and original SQLite FULL schema in separate new directories. Source lock requires collector stopped. Compares per-batch p50/p95/p99/max and throughput, final checkpoint and bytes; source parity checked. No live cutover. Benchmark does not include PostgreSQL/RocksDB; next evaluate compact canonical DB alternatives separately under same workload and durability.

## Commands
    cd /srv/meme-radar/app
    git pull --ff-only origin rust/native-intelligence-engine
    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release

Stop collector cleanly before bakeoff:
    SOURCE=/srv/meme-radar/data/rust3
    DEST=/srv/meme-radar/research/rust5s3r-bakeoff-$(date +%Y%m%d-%H%M%S)
    ./target/release/meme-archive benchmark "$SOURCE" "$DEST" 1277082 10000 256

Resume same collector:
    mountpoint /srv/meme-radar && RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 ./target/release/meme-engine

In second terminal:
    curl -s http://127.0.0.1:8788/api/mi/hot-memory | jq
    curl -s 'http://127.0.0.1:8788/api/mi/hot-tokens?limit=5' | jq '.tokens[] | {name,fdvUsd,windows:{"15s":.windows["15s"].volumeQuality,"5m":.windows["5m"].volumeQuality}}'
    python3 scripts/rust5s3-audit.py --seconds 300 --interval 5 --output "/srv/meme-radar/research/rust5s3r-audit-$(date +%Y%m%d-%H%M%S).json"

## Gates before moving on
1. Compile and all tests pass; volume parity zero mismatches, reason counts reconcile.
2. Storage selection: actual same-receipt durable benchmark; candidate archive-first writer, compact index and alternatives (PostgreSQL/RocksDB) compared with live-shaped workloads; no source deletion, no weakening sync. Compare p95/p99 latency, physical disk writes, backlog and restart integrity; investigate EBS provisioned IOPS and throughput. Offline results do not establish sustained live throughput.
3. Implement and validate live archive-first path and replayable canonical projection. Preserve existing SQLite as immutable historical source; no migration cutover without parity and crash-recovery verification.
4. Run ≥30-minute sustained audit: no new gaps/reconnects within test, queue full samples <5%, target receipt-to-memory p95 <=100ms and p99 <=250ms, no capacity loss, no sustained projection backlog. New bounded interval histograms for admitted unique live candidates report conservative p95/p99 bucket upper bounds and overflow; both receipt-to-memory and native chain-time-to-memory reported. These are not all network messages, and chain time has one-second granularity. Queue/gap/latency gate stays separate from volume parity.
5. Identity audit: split supported unresolved vs invalid/noncanonical/unsupported; measure time to verified identity, backlog ages and resolution rate by cohort. Never target 100% coverage through weakened validation.
6. Volume research: trade-size distribution, participant concentration, repeated wallet patterns, creator/linked wallet and wash-trade hypotheses, reserve depth and realistic executable liquidity; actual forward evidence and no lookahead. Need historical tests and out-of-sample validation before using these as a strategy.
7. Only then progress to later lifecycle and strategy phases. Existing UI unchanged; no live trading. This update is not complete remediation; actual compilation and AWS results pending.

## Follow-up: scope and delivery-age remediation
Actual five-minute audit: 660 canonical comparisons, zero mismatches; 96.72% full input samples; 45,514 admitted candidates, all native event ages >10s. Zero new recorded gaps/reconnects does not establish freshness. 13,841 of 13,901 unresolved candidates lacked pool mappings. Distinguish a verified noncanonical PumpSwap PDA (confirmed account owner, discriminator, layout, actual PDA) from absent/unverified account evidence. Outside-scope records stay pending and archived, with one-hour recovery cooldown and explicit hot status reason; no new eligibility or trading rule. Unknown layouts are not classified outside scope. Direct lookup checks only bounded demanded keys. Source-specific latency histograms separate event-to-receipt from receipt-to-memory and distinguish direct live feeds from transaction-detail recovery. New preliminary direct-feed event age gate p99 upper <=5s (not final production latency target); check host time synchronization. No schema change or live storage cutover. Test and actual measurements pending. Continue archive-first storage and compact index implementation before operational acceptance.

## Live archive cutover implementation
See [RUST5S3R-ARCHIVE.md](RUST5S3R-ARCHIVE.md). The raw writer is replaced in the engine executable, pending AWS build and measured operational acceptance. Original SQLite evidence remains read-only; locator and existing canonical projection are not replaced by a new database engine yet.

## ARCH.1–7 hardening
See [RUST5S3R-HARDENING.md](RUST5S3R-HARDENING.md). Packed frames, profiling, verified restart prefix and pending-event classification implemented; actual AWS build, latency gates, offline checkpoint, restart and sustained acceptance pending.
