# RUST.5S.3 — Short-term memory (shadow architecture)

5S.2 accepted on real 10,000-receipt offline sample: 44 workspace tests, Clippy and release build passed; 3,006,903 stored Zstd bytes for 34,989,548 original bytes; 2,078 events reproduced exactly; all mismatch counts zero. Offline acceptance is not live archive cutover.

## Scope
Existing UI and durable databases remain unchanged. No new provider request, no trades, no simulated research. Hot memory is a shadow view only, not a replacement for the current token API. It is fed by the decoded batch before SQLite submit, with exact occurrence hash (signature/slot/program/payload/occurrence), strict receipt admission, timestamp/quote/identity checks. Same-slot order is not verified. The collector still uses bounded raw and prepared queues: storage backpressure can delay decoding. Full decoupling awaits live archive/compact storage integration; don't describe this as eliminating disk pressure.

- 5S.3A: RAM registry, validated native launch, migration and pool events; durable verified account identity/pool mappings read from the existing index. Canonical index provides name/symbol/image where known.
- 5S.3B: precommit observation; sequential batch ack watermark only advances after raw storage confirms commit. Provisional uncommitted, raw durable unindexed, canonical indexed labels. Canonical replaces the same occurrence; no duplicate counting. Identity-conflicted and missing-after-projection candidates removed when reconciliation checks them. Provisional identity can differ from durable state and is not finalized. Unknown identity candidates stay unresolved, not fabricated.
- 5S.3C: 1s/5s/15s/30s/1m/5m event-time windows, inclusive bounds. Native event timestamps have one-second resolution; windows aren't subsecond execution history. 330s retention buffer.
- 5S.3D: observed distinct buyer/seller wallets, exact u128 integer quote/base flow totals serialized as decimal strings per quote. USD gross volume and signed observed buy-minus-sell notional; not actual net external capital entering token, not profit. Unknown oracle yields null full USD volume and priced subtotal separately.
- 5S.3E: native curve reserve mark or observed AMM trade mark; oracle known by observation time for trade volume, fresh oracle for current mark. FDV labeled supply provenance; current mint total supply valuation used only within freshness interval. Current circulating market cap and total liquidity are null in hot view; existing durable endpoint retains verified liquidity estimate. Rug safety unknown. Latest mark stale after 30s or completed curve. Five-minute observed mark change is not an exact return across missing observations.
- 5S.3F: count bounds: 100k canonical facts, 50k candidates/signature witnesses, 20k identities and pools each, 4096 oracle observations; identity/pool expiry 1h. No persistent deletion. Bounded caches report capacity loss or truncated seed; actual byte/RSS overhead and HTTP copy cost must be profiled. Snapshot clones bounded data, aggregates outside lock; no database queries on hot HTTP view.
- 5S.3G: seed from recent durable trade rows on existing reader thread, then read new rowids (including late identity recovery). Index cursor and canonical rowid watermark explicit. Bounded reconciliation checks up to 2048 acked candidates per pass; canonical scan page 8192. Restart loses uncommitted candidates by design; raw-durable events reconstruct as projection catches up. No finalized rollback or complete coverage claim. No schema change.
- 5S.3H: regression fixtures for exact windows, unknown USD, ack ordering, expiry, reconstruction, late-arriving facts and no double counting. Real audit verifies canonical windows against SQLite using same asOfMs and canonicalRowid, including exact base/quote amounts, distinct wallets and USD values. No provider calls by audit. Existing storage pressure evaluated separately.

## Build and run
    cd /srv/meme-radar/app
    git pull --ff-only origin rust/native-intelligence-engine
    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release

Stop previous collector only after successful build; then same data directory:
    mountpoint /srv/meme-radar && RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 ./target/release/meme-engine

New endpoints (loopback):
    curl -s http://127.0.0.1:8788/api/mi/hot-memory | jq
    curl -s 'http://127.0.0.1:8788/api/mi/hot-tokens?limit=5' | jq
    curl -s 'http://127.0.0.1:8788/api/mi/hot-tokens?canonical=1&limit=5' | jq
    curl -s 'http://127.0.0.1:8788/api/mi/hot-tokens?mint=VALID_MINT&limit=1' | jq

Existing /api/mi/tokens remains authoritative as before. /api/mi/status reports phase RUST.5S.3; old RUST.5P audit hardcodes its phase and should not be run against this version without adaptation.

After seed completed and trades appear, run:
    python3 scripts/rust5s3-audit.py --seconds 300 --interval 5 --output "/srv/meme-radar/research/rust5s3-audit-$(date +%Y%m%d-%H%M%S).json"

Inspect hotMemoryPassed and all window parity results. Any capacity loss, unhealthy state, reset, canonical mismatch or missing sustained progress fails hot acceptance. A successful hot audit does not establish full pipeline acceptance; uncommitted lead may be missed by sampling, existing gaps and input queue pressure remain review flags. Source data remains intact. Compilation and AWS acceptance pending.
