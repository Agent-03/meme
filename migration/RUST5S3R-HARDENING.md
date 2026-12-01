# ARCH.1–7 — live archive hardening

Baseline: RUST.5S.3R-ARCHIVE 100s, 146,390 new receipts, 1,421 segments, zero sampled saturation/gaps, 300 canonical windows zero mismatches, frozen legacy file. P95 local receipt-to-memory upper bound 100ms; P99 500ms (250ms target failed); 302/20,094 candidates exceeded 250ms. Maximum acknowledgement 1028ms. Full operational acceptance false.

## Implemented scope
ARCH.1: per-stage interval histogram, sample count, total and lifetime max for dedup, encode, append+sync (including rotation), readback, durable head, locator insert and locator commit. Audit derives bucket upper-bound p95/p99 (not exact percentiles), locator checkpoint and Linux storage-device metrics when available.
ARCH.2: two 16MiB Bloom filters initialized from all verified legacy/live hashes. Negative membership avoids exact random lookup; positive still checks SQLite. Exact duplicate admission unchanged. Locator passive checkpoints moved to dedicated thread, with a 65536-page emergency autocheckpoint fallback (audit targets sampled WAL below 256 MiB; not an absolute cap). NORMAL remains only for rebuildable locator; archive and canonical projection durability not weakened. No reduction promised until live results. SQLite locator schema migration v1->2 adds packed frame offsets, no rewrite of existing locations.
ARCH.3: new pack-<first id>-<generation>.zpack append-only containers, complete header, each frame prefix includes magic and length followed by original independent compressed segment. Rotate at 64MiB or 1024 frames, and on restart. Existing segment files retained and read unchanged. Frame fsync, readback, durable head, then locator transaction and ACK remain required. No wait for full container. archiveSegments counts logical frames, archivePackedFrames counts packed frames, archivePackFiles physical pack containers, archiveBytes encoded frame bytes (excludes pack header/prefix/partial suffix and allocation). Partial trailing bytes remain on disk, reported; missing acknowledged frame fails closed. Corrupt full frame fails closed. No truncation or deletion. Do not downgrade old binaries or mutate archive files.
ARCH.4: offline checkpoint-live performs full verify-live, then records verified prefix file hashes, frozen legacy manifest, head, event counts, decoder source/schema fingerprint and ordered locator digest in meme-live-verified-prefix-v1.json beside databases. Future restarts rehash every sealed prefix file and check catalog digest; skip decompression/re-decoding only for matching verified prefix, replay suffix. Missing/changed derived locator falls back to full replay (conflicting existing rows fail closed); decoder source changes invalidate optimization. Full byte scan remains intentional, not O(1) restart, local trust root not externally signed. Refresh checkpoint offline after sustained operation. Missing/corrupt sealed prefix file fails closed. No automatic deletion or repair of conflicting evidence.
ARCH.5: read-only full historical pending-event dependency inventory. Distinguishes ready-to-reproject, known pool missing mint, last verified outside scope, unverified pool, missing mapping/identity, unknown dependency; reconcile counts against actual rows and state counter, include recent vs historical and due jobs. This is classification only, not a destructive reclassification of event state or automatic replay repair.
ARCH.6: regressions for mixed standalone/packed history, exact dedup, interrupted suffix, missing locator recovery, acknowledged truncated pack rejection, prefix reuse and corruption refusal. Tests are fixtures, not proof of real power-loss safety. Offline full verification and restart required on AWS.
ARCH.7: existing audit adds packed frame/file checks, checkpoint errors, stage counters, interval latency and disk telemetry. --require-hardening makes failed operational gates nonzero exit. 100s/300s initial validation and >=1800s sustained gate. Full operational acceptance remains false pending identity repair, executable liquidity and wallet/volume behavior research.

## Build, initial verification and cutover
    cd /srv/meme-radar/app
    git pull --ff-only origin rust/native-intelligence-engine
    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release && python3 scripts/test-rust5s3-pending-audit.py

Stop old collector cleanly after build. Confirm no running engine, mounted filesystem and independent consistent backup (archive, locator, canonical and legacy). For an existing v1 locator, first start performs additive migration; checkpoint-live expects v2 locator. Do not run older binary afterwards.
    mountpoint /srv/meme-radar
    pgrep -a -x meme-engine
    df -h /srv/meme-radar
    mountpoint /srv/meme-radar && RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 ./target/release/meme-engine

In second terminal after seed:
    curl -s http://127.0.0.1:8788/api/mi/storage | jq '{backend,healthy,archiveReceipts,archiveSegments,archivePackedFrames,archivePackFiles,archivePartialTailBytes,archiveProfile,locatorCheckpointErrors,locatorWalBytes}'
    python3 scripts/rust5s3-audit.py --seconds 100 --interval 5 --require-hardening --output "/srv/meme-radar/research/archive-hardening-100s-$(date +%Y%m%d-%H%M%S).json"

If initial hardening passes, stop cleanly for offline checks:
    ./target/release/meme-archive checkpoint-live /srv/meme-radar/data/rust3
    python3 scripts/rust5s3-pending-audit.py --output "/srv/meme-radar/research/archive-pending-$(date +%Y%m%d-%H%M%S).json"

checkpoint-live includes full archive verification; no need to also run verify-live unless independent repeat desired. Record archiveHighWater before stopping; next start must retain it. Resume same engine command, verify startupReusedFrames>0, archive receipts increase and canonical parity:
    curl -s http://127.0.0.1:8788/api/mi/storage | jq '{archiveHighWater,archiveProfile,archivePackFiles,archivePackedFrames,healthy}'
    python3 scripts/rust5s3-audit.py --seconds 1800 --interval 5 --require-hardening --output "/srv/meme-radar/research/archive-hardening-30m-$(date +%Y%m%d-%H%M%S).json"

If any test, verification, or audit fails, remain in ARCH remediation; do not reset data or relax gates. Source schema, old receipt IDs, canonical index and existing frontend preserved. No provider changes or trading decisions. Rust build and live validation must be performed on AWS.

## ARCH.8 residual latency remediation
See [RUST5S3R-ARCH8.md](RUST5S3R-ARCH8.md). User reports EBS provisioned performance increase; software changes require AWS validation. New durable head journal and direct projection audit; do not downgrade after activation.
