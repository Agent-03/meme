# RUST.5R — token intelligence refinement

Existing mi/web HTML/CSS/JS unchanged. No new UI. RUST.6 will reconnect existing interface after acceptance.

- 5R.1: prioritize recently traded pending identities by observed five-minute pending event frequency within the 512 most recent due candidates, independently reserve vault and metadata slots. Bounded recent dispatch suppression, persistent retries. A hot queue can still delay cold identities.
- 5R.2: independent account/metadata lanes, up to two 24-job account batches (72 account addresses each) and eight concurrent metadata jobs. Batched durable writes. Existing sampled RPC pacing retained, separate account lane has its own pace and 429 cooldown. No cumulative bandwidth caps.
- 5R.3: historical curve layouts require explicit native event or canonical pool quote corroboration; no assumption of SOL. A closed curve may be recovered using known canonical pool evidence plus validated six-decimal mint and metadata; launch supply stays unknown. Noncanonical pools remain excluded. Invalid/rejected account counters separate mint/pool/vault; no fabricated identity.
- 5R.4: prepared statement cache for raw storage inserts, 512 receipt projection batches, shorter dependency replay chunks, independent read-only snapshot thread, incremental event-state counters and additional indexes. Preserve WAL FULL durability. Measured queue high-water/full wait count and cumulative/max wait latency. EBS contention still requires live test.
- 5R.5: additional fixed IPFS gateways and previously supported metadata hosts (public IPv4 pinned, no redirects/proxy, 128 KiB JSON limit). Image URL extraction, not image content verification. Existing recent missing-image and missing-supply records are requeued without reset. Untrusted arbitrary URLs stay unsupported.
- 5R.6: per-token rejectionReasons and aggregate rejectionCounts, recoveryByKind, eventStates, snapshotMs. Existing screening thresholds unchanged. Fresh price and actual known USD volume still required. Unknown circulating market cap and rug safety remain unknown.
- 5R.7: verified native mint supply with read timestamp/slot, separately labeled currentSupplyValueUsd; FDV uses launch/curve supply or fresh mint total supply if no launch supply exists. Verified canonical pool account + both vault accounts at same context slot, owner/mint/authority checks; liquidityUsd is two-sided reserve-mark estimate (2 * observed quote vault balance * fresh quote oracle), not executable liquidity, capped at 30s receipt age. Curve quote reserves separate. No verified circulating supply.
- 5R.8: scripts/rust5r-audit.py captures a timed sequence of real API snapshots, reports operational checks and explicit unresolved coverage. No live audit performed by commit alone.

Token index schema v1 -> v2 -> v3 transactional migration; checkpoint preserved. New index schema created by same path. No legacy database writes; no data reset. Before deployment compile while old engine runs, then stop old executable, preserve token DB + WAL sidecars (backup if desired), start new binary against same directory.

    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release
    mountpoint /srv/meme-radar && RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 ./target/release/meme-engine

From another terminal:
    python3 scripts/rust5r-audit.py --seconds 300 --interval 5 --output /srv/meme-radar/research/rust5r-audit.json
    curl -fsS 'http://127.0.0.1:8788/api/mi/tokens?active=1&limit=5' | jq

Audit requires active subscriptions, healthy source and index, increasing receipts/trades, no new pipeline/batch failures, no sustained queue saturation or sustained excessive index lag. Qualified token count depends on real activity; zero is a review flag, not evidence of a broken decoder or reason to fabricate data. Report acceptance still requires review of prices, images, recovery errors, freshness and data provenance. Longer stability/reconnect/finalization remain later.
