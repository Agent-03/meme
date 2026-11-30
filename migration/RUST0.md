# RUST.0 — preservation, migration foundation and real-data baseline

Reference: `d10bc3c20aa4af17ebf61fd207c6bcc284d69dd0` on cleanup/native-intelligence-only. The reference branch, runtime and all existing tests remain unchanged. This development branch adds tools only. No Rust runtime, PostgreSQL migration or strategy logic in this phase.

## Source and data inventory

- reference-source.json pins every tracked source blob of the reference release.
- api-contract.json records the current HTTP/SSE and static UI surface.
- Native database: mi3/native.sqlite, identity, pool, negative cache, pending receipt spool, quote tables.
- Wallet database: mi4/wallets.sqlite, observations/profiles/segments, research/dirty queue/cohorts/watch, reconciliation jobs/raw/evidence, history targets/signatures/jobs/raw/evidence/revisions/analysis, canonical ordering and block jobs, owned accounts/snapshots/candidates/scans, range splits/receipts, replay and failures. Actual complete schema and counts are exported dynamically.
- Original raw journal: mi1/journal; token checkpoint: mi3/tokens.json; usage ledger: mi2/daily-usage.json. Preserve the entire data tree, including sidecars and unknown files.
- Existing IDL references and evidence versions are frozen in the reference commit. Preserve exact integer amounts as decimal strings at JSON boundaries. No conversion of unknown cost basis into zero.
- Node reference uses a 50,000-receipt live wallet research cap, timer-based dispatch, synchronous SQLite writes and a bounded journal queue. Rust migration must measure the impact of each replacement; do not presume a language speedup.

## Safe workflow (Windows PowerShell; Linux use npm instead of npm.cmd)

1. Stop the collector gracefully and ensure no other process is writing .data. Make sure enough free disk space exists for a full backup and a temporary copy of both SQLite databases. Copy .env separately into secure private storage; never upload it. If MI_WALLET_DB, MI_NATIVE_DB, MI_JOURNAL_DIR, MI_USAGE_LEDGER or MI_NATIVE_TOKEN_STATE use custom paths, arrange a separate stopped snapshot with the documented layout; do not silently omit externally stored data. The tool is for the default layout (or an explicitly staged --data root).
2. From repository root, create a unique destination outside .data:

       $backup = "backups/rust0-" + (Get-Date -Format yyyyMMdd-HHmmss)
       npm.cmd run rust0:backup -- $backup
       npm.cmd run rust0:verify -- $backup

   No deletion or overwrite of source or existing destinations. All files are copied and SHA-256 verified; manifest is written last. Interrupted/failed copies have no accepted manifest. The tool cannot prove the collector was stopped, so do not use live file copies. Store the verified backup off-machine too.
3. Run the reference benchmark:

       npm.cmd run rust0:baseline -- $backup --samples 10000

   Use --all instead of --samples for the full retained wallet/signature/raw-pair corpus. Selection is lexicographic by wallet and signature, exact slot join, not randomized or representative of profitability. Benchmark is single process, read-only, using the original deriveLocalReplay and bounded receipt comparison. The original backup is never opened by SQLite; database/WAL files are copied to scratch and removed on completion. Do not mistake this throughput for live ingestion or worker-scheduler throughput. The result includes schema/counts, quick_check, evidence/job groups, timing split, hardware and memory, statuses and deterministic input/output hashes. No raw rows or wallet addresses are exported. Report is under audit-exports/ (gitignored). Retain the original snapshot and identical sample settings for Rust parity comparisons. This is NOT a profitability benchmark.
4. Run npm.cmd run rust0:test and npm.cmd test. Regression fixtures test correctness, never provide market evidence.
5. Resume Node collection as needed (npm.cmd start); all runtime paths remain unchanged. For reference rollback, stop the app and switch to cleanup/native-intelligence-only or check out the pinned SHA in a separate worktree. Do not restore an older snapshot over newer collected data. To recover a damaged database, restore the verified snapshot into a new data directory and verify it there before any controlled switch.

## Acceptance gates

- Source frozen and inventoried, API surface inventoried.
- Both databases and all raw archives preserved; backup hashes verified.
- SQLite quick_check passes on the disposable snapshot copies; complete schema/count report.
- Real-data replay benchmark with nonzero input and stable input/output digests. Repeat same snapshot/sample for parity.
- Existing full suite and new preservation tests pass.
- No production data writes, new RPC calls, or live runtime changes by these tools.
- Actual backup and benchmark reports must be provided before marking RUST.0 accepted. Prior observed 18.96 records/s is a live queue snapshot, not a comparable single-process benchmark.

Next: RUST.1 minimal Cargo workspace and typed evidence contracts, after preservation gates. No dependency on PostgreSQL or new infrastructure yet.
