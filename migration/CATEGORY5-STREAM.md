# Category 5 streaming storage correction

The previous full capture exported 4.2 GB NDJSON and grew a second SQLite database to 9.8 GB in under seven minutes (user-observed, not final sizes). It repeated canonical raw evidence and indexed copies. Stop only the research capture, retain its unfinished files; never remove or modify the source archive or its SQLite sidecars.

This update replaces the default operational research command with a read-only Rust compact stream, one wallet at a time, piped to the previously tested Node research algorithms. No projection.ndjson, native.ndjson or wallet.sqlite is created. Persist compressed derived wallet profiles and derived native participant evidence (gzip level 3, not primary archive format), a frozen cohort and hash-bound report. Rust independently sums exact u128 quantities and checks canonical event linkage. Only bounded native-window rows carry event payloads. No RPC or dependencies added. Wallet grouping is a single SQL external sort and can still incur temporary disk I/O; progress every 100k trades and 10k wallets. Source remains authoritative and unchanged. Native transaction reconciliation is limited to retained canonical participants in the bounded scan; absent and conflicting receipts are explicit. Maximum 50k rows per wallet and 250k native-window rows (fail closed rather than silent truncation). Existing old SQLite capture remains for reference, not the recommended path.

Baseline full canonical pass once; subsequent follow reads only frozen cohort wallet rows (source may still scan the trade table because there is no wallet index), verifies per-wallet historical prefix digests and derives forward observations without rebuilding all profiles. Not a fully incremental persistent production wallet index, not a full native Rust rewrite: exact legacy FIFO/fingerprint/attribution methods are reused to minimize regression risk. Full incremental materialized state, full wallet address history, fee/accounting qualification and independent final acceptance remain open. No change to 11 category scope or Category 4 limitations. New command is benchmarkable; do not claim improved measured throughput until AWS runs.

## Build and run

    cargo build --release --locked -p meme-engine --bin meme-wallet-stream
    cargo clippy --locked -p meme-engine --bin meme-wallet-stream -- -D warnings
    node --check scripts/category5-stream.mjs
    BASE="/srv/meme-radar/research/category5-stream-$(date +%Y%m%d-%H%M%S)"
    /usr/bin/time -v node scripts/category5-stream.mjs capture --directory /srv/meme-radar/data/rust3 --root "$BASE" --max-trades 20000000 --native-span 500000

Inspect report.json integrity, timings, counts and compressed sizes. No need to rerun passed old regressions for this storage-only bridge change. New bridge compilation and real-data validation pending. For follow, use a fresh root and --baseline "$BASE" after live data becomes available; no final green from this smoke run.
