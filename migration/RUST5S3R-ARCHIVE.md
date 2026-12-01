# RUST.5S.3R — Live archive-first cutover

Implementation committed; AWS compile, runtime, crash and sustained performance validation pending. No frontend changes, no strategy changes. The engine executable now defaults to ZSTD_ARCHIVE_FIRST; no automatic fallback to raw SQLite writes. Existing initialized rust3 evidence directory is required.

## Storage layout
- meme-rust-v1.sqlite: frozen historical raw evidence. Open read-only. Original path, first receipt/hash, final receipt/hash anchored in live archive manifest. Original raw database is not deleted, rewritten, vacuumed or reset.
- live-evidence-v1/: original new receipt bytes in immutable Zstandard level 3 segments, original raw hash, continuous new receipt IDs starting immediately after legacy max(id), checksum chain, manifest and fsynced head. New live format distinct from historical export. Each segment read back before head advancement.
- meme-live-locator-v1.sqlite: derived compact location index: receipt ID/hash and segment reference, segment range/digest/event count. No raw bytes, event JSON or payload hex. WAL NORMAL because it is rebuildable; raw evidence retains file and directory fsync durability. Locator commit is after durable archive head. Commit ack is after both. Existing exact hash dedup against old and new receipts and within batch.
- meme-token-v1.sqlite: existing canonical projection and schema unchanged, WAL FULL. Source reader spans legacy receipts and committed archive segments. Replays pinned native decoder and validates source hashes. Checkpoint ID and hash retain continuity; reads up to 512 records / bounded 32MiB decoded weights across segments. Hot memory canonical reconciliation uses same combined receipt lookup.
- Existing legacy SQLite raw writer in current build rejects live archive/locator directories. Older binaries do NOT know this guard: never restart an older engine in the cutover directory. Do not use raw import/restore over this directory. No downgrade until a deliberate verified migration tool exists.

## Crash protocol
Raw segment write -> file fsync -> rename -> directory fsync -> exact readback -> durable head -> locator transaction -> acknowledgement.
Crash before publication: pending file never counted as committed; retain for evidence investigation.
Crash after complete segment publication but before head: on restart, verify complete contiguous segment hash chain and adopt the valid orphan, since live segment is the original evidence (not a copy from SQLite).
Crash after head but before locator commit: replay missing derived locator entries from archive on startup. Existing locator entries checked against every segment; inconsistent locator fails closed. All archived bytes retained even if partial batch was not acknowledged. Retried exact receipt hashes dedup. Upstream events never received or not durably published are not guaranteed recoverable; record coverage gaps. No claim of chain finality.
Startup scans complete archive and re-decodes events to verify locator. This is conservative and will become expensive as archive grows. Decoder changes may change event counts and require migration. Segment-per-batch files will accumulate; future validated pack/partition and incremental recovery needed before unrestricted production. No destructive cleanup in this phase.

## Cutover commands
Compile while old collector runs:
    cd /srv/meme-radar/app
    git pull --ff-only origin rust/native-intelligence-engine
    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release

Only after all pass, finish existing audit, stop old collector cleanly, confirm no old engine remains. Ensure correct mount and free space:
    mountpoint /srv/meme-radar
    df -h /srv/meme-radar
    pgrep -a -x meme-engine

Before cutover, retain an independent consistent backup of legacy evidence and token index if not already done. No online file copying of an active SQLite database. No automatic rollback. Use the same directory:
    mountpoint /srv/meme-radar && RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 ./target/release/meme-engine

Check:
    curl -s http://127.0.0.1:8788/api/mi/storage | jq
    curl -s http://127.0.0.1:8788/api/mi/token-intelligence | jq
    curl -s http://127.0.0.1:8788/api/mi/hot-memory | jq

Expected backend=ZSTD_ARCHIVE_FIRST, journalMode=APPEND_ONLY_SEGMENTS, synchronous=FULL, healthy=true. Archive receipt and segment counts increase, legacyHighWater fixed. SQLite-specific raw WAL fields are zero/not applicable; totalArchivePublishMs and totalLocatorWriteMs report separate timings. CommittedReceipts is combined legacy count + live archive count, not max ID. Locator WAL still exists but no redundant raw JSON. Token index remains a potential contention source.

After seed and live progress:
    python3 scripts/rust5s3-audit.py --seconds 300 --interval 5 --output "/srv/meme-radar/research/rust5s3r-archive-$(date +%Y%m%d-%H%M%S).json"

Audit recognizes runtime RUST.5S.3R-ARCHIVE and verifies frozen legacy file size/mtime and max ID, archive growth and continuous IDs, projection crossed boundary and lag, backend, no batch failures, original volume parity and freshness. archiveCutoverPassed and archiveOperationalGatePassed separate. Full operational acceptance deliberately false pending identity/liquidity/wallet research and sustained tests. Five-minute test is initial acceptance only; repeat with --seconds 1800 after passing.

Offline integrity and restart test (after initial live test, stop engine cleanly):
    ./target/release/meme-archive verify-live /srv/meme-radar/data/rust3

This verifies all new segment hashes, exact record framing and continuous IDs, event count replay, frozen legacy boundary and locator. It does not rescan the entire legacy raw database or establish provider coverage. Does not modify or repair the archive. Resume current binary using same start command, confirm increasing archiveHighWater and canonical parity. Actual unexpected power-loss and long-running disk performance remain unverified. Do not use historical verify-source for new live archive (no duplicate source raw database exists).

## Acceptance gates
- workspace tests and Clippy release build.
- No legacy raw growth; archived receipts and canonical projection progress; verify-live passes and restart retains acknowledged receipts.
- Prior thresholds: receipt-to-memory P95 <=100ms/P99 <=250ms, live event-to-memory P99 <=5s preliminary, <5% full input samples and producer queue wait bound, zero new gaps/reconnects in audit, zero canonical/volume mismatches and capacity loss. Compare with old 96.72% saturation and 9.22s max ack. No claim of improved sustained throughput until measured.
- Next: isolate compact token projection storage and benchmark database alternatives, verified pool resolution, executable liquidity, artificial volume and wallet research. Maintain all remediation blockers; no trading/execution.
