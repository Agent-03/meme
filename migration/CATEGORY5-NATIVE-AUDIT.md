# Category 5 native evidence qualification — separate from frozen v2 baseline

The canonical v2 baseline passed 53 JS tests, 252,486 profiles, 2,364,405 trades and exact SOL/USDC raw-flow conservation. Only 90 of 54,924 native participant/signature records had evidence; all were account-changes-only. Collector restart restored acquisition. Logs mode uses deterministic signature sampling (default every 512), plus exceptional recovery. Read actual active sampling and pacing via /api/mi/ingestion; do not infer from defaults. Full mode already exists but may materially increase provider usage, archive bytes and load. Do not enable it or raise RPC rate automatically.

The standalone native audit freezes a post-baseline checkpoint and inspects at most 500,000 live archive receipts, counts all receipt kinds and reconciles the same signature AND slot against canonical participants. It reports missing, conflict, derivation, partial and truncated evidence separately from strict direct/mediated/USDC candidates. Full websocket receipts with an outer slot can be normalized only when archived original wire binds the exact transaction, signature and slot. Missing block time stays missing. This is a qualification tool, not a backfill, inventory proof or net-profit assertion. No provider calls, source writes or raw duplicate exports. Build only the new binary to preserve the frozen v2 implementation files and binaries; no collector restart required. The snapshot covers only the recent bounded window and does not infer continuous provider coverage.

```sh
cargo test -p meme-engine --bin meme-wallet-native-audit --locked
cargo clippy -p meme-engine --bin meme-wallet-native-audit --locked -- -D warnings
cargo build -p meme-engine --bin meme-wallet-native-audit --release --locked
node --check scripts/category5-native-audit.mjs
BASE=/srv/meme-radar/research/category5-stream-v2-20261202-215225
node scripts/category5-native-audit.mjs /srv/meme-radar/data/rust3 "$BASE" "/srv/meme-radar/research/category5-native-$(date +%Y%m%d-%H%M%S).json"
```

Use the audit plus live ingestion counters to choose a bounded evidence capture pilot next; no change to frozen cohort, baseline implementation hashes, or original acceptance scope. A native sample does not establish complete address history or independent net profitability.
