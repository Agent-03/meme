# Category 5 — budgeted cohort-targeted acquisition

Free plan explicitly rejected transactionSubscribe. Continue logs collection. Existing deterministic 1-in-512 sampling and exceptional/truncated recovery remain independent. The optional cohort targeting admits a canonical decoded wallet participant in successful nontruncated logs that did not qualify for ordinary random/exceptional sampling. It uses the existing bounded queue and single paced transaction RPC worker, not a second RPC lane. Slot/signature identity is checked; archived raw receipts carry recoveryKind=wallet_targeted. Status reports target configuration, queued requests, budget skips, actual attempts, successes and errors. The cap is admission per rolling minute and per process run (not a persisted billing limit). Queue delays can shift attempt timing; the existing worker pacing and 429 cooldown still apply. Account-recovery lane has separate pacing, so combined provider usage is not guaranteed by the transaction worker limit alone. Targeted recovery is off by default, requires a nonexpired frozen v2 cohort and two explicit positive limits, and cannot prove full history or net profit. It only targets observable decoded successful trades; truncated/failed/unobserved transactions are not a complete address history. No new archive format or primary database.

Build/test while live collector runs; rebuild only meme-engine, preserving frozen research binaries and implementation hashes. After successful checks gracefully stop the collector, then restart with explicit bounded configuration. Pilot example: 6 additional queued targets/minute and at most 120 additional queued targets for the process run. This is an operator-selected pilot cap, not a claim of available plan credits. Review usage before enabling. Reverting to normal logs mode requires removing the three targeting overrides. A restart resets the in-memory target cap and creates an acquisition gap. Keep existing frozen cohort and record gaps; don't call seven elapsed days proof of continuous coverage.

```sh
cargo test -p meme-engine --locked
cargo clippy -p meme-engine --all-targets --locked -- -D warnings
cargo build -p meme-engine --bin meme-engine --release --locked
```

No live validation claimed until AWS reports. Evaluate native audit and counters after collection, and preserve random/targeted acquisition provenance separately in analysis. Full independent wallet history and inventory, mediated venue coverage, net profitability and forward evaluation remain open.
