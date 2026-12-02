# Category 5 — targeted pilot consolidation

Run the separate read-only audit after the 120-admission pilot drains, or provisionally during the pilot. Preserve the frozen cohort and original baseline. The auditor verifies the cohort artifact hash, pins a canonical checkpoint, checks the archive through that hash, locates the most recent live logs session marker and counts target-labeled native receipts from that session only. Targeted RPC payloads must match original archived wire. It joins canonical participants by signature/slot, retains per-receipt provenance and conditional wallet accounting, and compares durable target receipts to the independently sampled collector counters. Existing "sampled" label includes exceptional jobs and is not an unbiased random stratum. Counter mismatches fail the pilot gate rather than inventing completeness. This is not independent finalized address-history verification.

Build only the audit binary; do not restart the engine or rebuild frozen baseline binaries. Use the known pre-pilot cursor 18902654 from the previous native audit. Scan hard cap 5 million receipts and cohort row budget 500,000; if exceeded, use a verified closer pre-pilot anchor. Report paths must be new and outside the source/baseline. No RPC or raw transaction exports.

```sh
cargo test -p meme-engine --bin meme-wallet-native-audit --locked
cargo clippy -p meme-engine --bin meme-wallet-native-audit --locked -- -D warnings
cargo build -p meme-engine --bin meme-wallet-native-audit --release --locked
node --check scripts/category5-pilot-audit.mjs
BASE=/srv/meme-radar/research/category5-stream-v2-20261202-215225
RUN=/srv/meme-radar/research/category5-pilot-$(date +%Y%m%d-%H%M%S)
mkdir "$RUN"
curl -fsS http://127.0.0.1:8788/api/mi/ingestion > "$RUN/status.json"
node scripts/category5-pilot-audit.mjs /srv/meme-radar/data/rust3 "$BASE" "$RUN/report.json" 18902654 "$RUN/status.json"
```

A passed pilot qualifies bounded acquisition, not Category 5 full coverage. Full transaction streaming remains unavailable under the free plan; independent inventory, net profit, mediated coverage and seven-day forward qualification remain open. Do not redefine acceptance gates to pass. No provider upgrade is required to perform this audit.
