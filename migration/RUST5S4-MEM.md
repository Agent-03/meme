# RUST.5S.4 — MEM.1–8

Real five-minute ARCH.8 baseline: 367,522 archived receipts, 42,678 admitted unique candidates, 50,474 new canonical rowids, 660 sampled window comparisons zero mismatches, P95/P99 local receipt-to-memory bounds 50ms, final persisted projection lag zero. Verified-prefix startup reused 15,187 frames in 3.72s. Only noCapacityLoss failed, 34,086 lifetime capacity events. Previous single counter cannot identify which structure was responsible. No archive/data deletion and no token lifecycle or selection changes.

## Implementation
MEM.1: per-structure cumulative rejected capacity attempts (signatures, candidates, canonical, identities, pools, oracles, pool scope). Current/peak entry counts, normal expiry counts separate. Capacity events are attempts, not necessarily distinct omitted trades.
MEM.2: bounded default limits 500k signatures, 200k provisional candidates, 250k canonical trades, 50k token identities, 50k pools (and 50k pool scope), 16,384 oracle observations; 330s signature/trade/candidate retention unchanged, identity/pool expiry 1h, oracle 450s, scope expiry unchanged. Strict optional config RUST_HOT_SIGNATURES, RUST_HOT_CANDIDATES, RUST_HOT_CANONICAL, RUST_HOT_IDENTITIES, RUST_HOT_POOLS, RUST_HOT_ORACLES. Bounded allocation grows on demand. No hard memory byte cap promised.
MEM.3: exact one-entry time index for signatures, canonical and candidates, identities, pools and pool scope, no stale timestamp heap entries. Oracle vector still uses bounded retain. Normal expiry only; no early token retirement. Replacement updates index. 
MEM.4: projection remains durable authority; new canonical rows are admitted even if no provisional candidate existed. Count canonicalWithoutCandidate (includes seed, late recovery and other causes, not evidence of a specific prior omission). Capacity-denied canonical admission no longer removes provisional counterpart or advances rowid through omitted rows; schedules full retained-window reseed. Capacity losses remain cumulative and fail acceptance even after recovery. Not a backfill of missing unverified provisional observations; original bytes stay archived.
MEM.5: Linux process RSS and VmHWM, current/lifetime peak entry counts, structural allocation lower-bound estimate (not actual heap size; excludes String buffers, tree nodes, allocator overhead and copies). No fixed RAM budget assumed. 
MEM.6: exact per-mint canonical index and candidate mint/pool index plus reverse pool-mint lookup. Targeted view uses only relevant facts/identity/pools; all-token view still aggregates and sorts globally outside lock; no approximation to windows, raw flows or wallet counts. Status candidate pass consolidated.
MEM.7: read-only real archive receipt replay, includes zero-event receipts, same exact archived bytes and recorded receipt clock for both original and new capacities. Default last 600k live receipts; explicit after/through IDs supported. No canonical promotion/recovery polling during replay (conservative raw candidate stress); final retrospective canonical count at historical watermark independently compared to new canonical cap, not a historical causal projection or maximum. Replay report requires >=330s timestamp span, no new-limit capacity loss, consistent indexes, projection through selected range. No live-latency claim or simulated market prices/trades.
MEM.8: --require-mem requires all ARCH.8 gates unchanged plus >=300s requested duration, agreed capacity minima, zero lifetime loss, reconciled reason counters, bounds and monotonic occupancy, time-index cardinality, no outstanding reseed, independent 300s and 330s counts at exact canonical rowid/time from SQLite, existing sampled detailed window parity, RSS telemetry. The count comparisons alone do not prove all key/value parity. Full provider coverage and full operational acceptance remain false; 30-minute gate not relaxed.

## Build
    cd /srv/meme-radar/app
    git pull --ff-only origin rust/native-intelligence-engine
    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release && python3 scripts/test-rust5s3-pending-audit.py && python3 scripts/test-rust5s4-memory-audit.py
Do not restart on failure. After build, stop collector cleanly; check mount and no process. Existing archive formats/schema unchanged.
    mountpoint /srv/meme-radar
    pgrep -a -x meme-engine
Optional offline real-evidence capacity replay, preferably during stopped collector to avoid I/O interference:
    ./target/release/meme-memory-replay /srv/meme-radar/data/rust3 | tee "/srv/meme-radar/research/mem7-replay-$(date +%Y%m%d-%H%M%S).json"
Use bash pipefail to preserve exit status. If the default sample spans less than 330s, provide earlier after ID and fixed through ID from report; do not lower duration gate. If projection cursor lags through, choose through at or below persisted cursor. No RPC, no edits.
Restart:
    mountpoint /srv/meme-radar && RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 ./target/release/meme-engine
    curl -s http://127.0.0.1:8788/api/mi/hot-memory | jq '{memoryRevision,healthy,seeded,limits,occupancy,peakOccupancy,capacityByStructure,capacityEvictions,rssBytes,peakRssBytes,canonicalReseedRequired}'
After seeded/connected, do not wait for an arbitrary time or reset counters:
    python3 scripts/rust5s3-audit.py --seconds 300 --interval 5 --require-mem --output "/srv/meme-radar/research/mem8-5m-$(date +%Y%m%d-%H%M%S).json"
Require mem5mPassed and arch8Passed. SustainedHardeningGatePassed remains false for 300s by design. Send offline replay and full audit result. No claim of compilation or measured RAM/performance until AWS tests.
