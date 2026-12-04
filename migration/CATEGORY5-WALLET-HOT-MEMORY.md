# Category 5 Rust Wallet Hot Memory — shadow integration

Supersedes the synchronous Node service as the proposed live architecture, not as the independent reference. Existing Node research, original frozen cohort, all accounting and canonical data remain unchanged.

## Data and operating model

- Standalone Rust shadow binary (no change to the collector commit path). It reads canonical insertion rowids in bounded pages and keeps active wallet/mint/quote groups in a revision-checked RAM LRU. Canonical events, not provisional logs, drive conditional accounting.
- FIFO acquisition lots, per-sale conditional outcomes, quote flows, group high-water and role/quality summaries live in a **separate derived warm SQLite database**. It contains no full raw transactions or duplicate canonical trade table. This is deliberately a warm-state database, not a new primary evidence store. The per-sale summaries and observation journal still grow with use; measure footprint.
- Group updates, wallet pending flags, observation batch and cursor commit atomically. Evicted state reloads exact acquisition lots. Restart resumes the durable cursor without re-running the historical seed. Cache entries are checked against group revisions so a maintenance repair cannot be overwritten by stale cached state.
- Same-slot ordering ambiguity invalidates the entire group, matching the Node FIFO reference. Late older-slot rows invalidate the group and enqueue repair; a separate maintenance process reconstructs only that group at its recorded rowid and uses revision CAS before publishing. No source history query in the live update loop.
- Separate maintenance computes quality from derived state, not canonical history. Prior published quality can be used for fresh observations with an explicit stale-quality flag. Wallets with pending late repairs cannot qualify in the pre-batch view. Rich behavioral fingerprints/native accounting remain in the reference research lane and are not reimplemented here.
- Native observation batches use **pre-batch published quality**, exact base/quote flows, relative buy-size inputs and shared-transaction exclusion. Only chain/receive timestamps within 30 seconds are considered fresh. This is a canonical insertion-page observation, not the prior fixed-slot window or a network-time trading signal. Do not compare candidate counts across those different definitions as like-for-like.
- Hard group/wallet/batch logical limits; cache estimated bytes 512 MiB and 100k entries. These are not process RSS guarantees. Warm main DB page limit roughly 16 GiB at 4 KiB pages, WAL guard 1 GiB on live writes, 100k observation batches. Explicit stop on exhausted budget; no silent eviction of durable state. Journal rotation/retention and automatic supervisor deployment remain follow-up work.

## Validation

Use the existing quality-v2 index. Stop collector for initial seed and full reference parity (one-time canonical sort). Run Rust unit tests and unchanged Node regression suite. Seed full parity compares every wallet's exact quote/base flow, conditional position state/open basis, matched-sale identity/cost/proceeds/holding and candidate gates against original artifacts. The Node validator writes the seed gate only on success. Both live processes require that gate.

```sh
cargo test -p meme-engine --lib wallet_hot_memory
cargo build --release -p meme-engine --bin meme-wallet-hot
bash scripts/category5-wallet-hot.sh seed DIRECTORY INDEX ROOT
node scripts/category5-wallet-hot-verify.mjs seed DIRECTORY INDEX ROOT
```

Start collector before live test. In separate terminals run maintenance and observer against same root:

```sh
bash scripts/category5-wallet-hot.sh maintain DIRECTORY ROOT 240
bash scripts/category5-wallet-hot.sh run DIRECTORY ROOT 180
```

Resume same ROOT with maintenance active for another 120 seconds, then stop collector, stop both workers, drain outstanding source rows offline if required, run maintenance offline to settle pending work and audit:

```sh
bash scripts/category5-wallet-hot.sh status DIRECTORY ROOT
node scripts/category5-wallet-hot-verify.mjs current DIRECTORY INDEX ROOT 32
```

Current parity is a bounded sample of most recently revised wallets, not full market verification. Dirty groups/stale quality are reported; clean scope is independently compared. Judge throughput against source rowid distance, quality/repair backlog, cache/RSS, database/WAL growth, resume continuity and exact reference checks. No real-money execution. AWS build/test, full seed parity, throughput, maintenance concurrency, crash recovery, and current-state audit all pending. Do not mark Category 5 green before validation. 
