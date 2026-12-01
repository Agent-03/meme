# RUST.6B — observed activity and inactivity intelligence

RUST.6A passed 15/15 registry checks and 53/53 five-minute archive/memory checks. No strategy, token removal, or monitoring-priority changes. No schema migration, external market source, extra RPC request, or canonical write added by 6B.

## Design
The existing hot-tokens endpoint remains unchanged for low-latency 1s–5m provisional/live intelligence. The new research endpoint deliberately reads **all nine windows from one canonical SQLite snapshot** for comparable and independently auditable measurements, including 15m/30m/1h. It is not a replacement for the fast RAM feed. Every response includes asOfMs, projectionCursor, canonicalRowid, separately sampled ingestion/hot/source context, and coverageComplete=false. No data confidence score is fabricated. A missing trade is not evidence of market-wide inactivity.

GET /api/mi/lifecycle/activity?mint=MINT
GET /api/mi/lifecycle/activity?limit=10&after=MINT

Pages default 10, max 20, keyset pagination; one concurrent activity calculation; aggregate 200k canonical rows per request, reject rather than truncate. The budget is a resource safety bound, not a filter on which tokens qualify. Query one mint when a page exceeds the budget. If an individual mint exceeds it, report unavailable, do not approximate. SQLite read snapshots are held only for the request, and actual latency/WAL effects need measurement. No continuous polling of all registry tokens in this phase.

## Measurements
- 1s,5s,15s,30s,1m,5m,15m,30m,1h. Current (T-W,T], prior (T-2W,T-W]. Existing hot endpoint uses inclusive boundaries; do not compare the two without aligning boundary and watermark.
- Trades/second, buy/sell count, rate delta and ratio. Ratio null if prior count zero. Observed priced buy/sell volume, full priced volume/net only if all observed trades priced, exact integer raw flows by quote, dust and >=$5 counts. Empty observed window yields zero observed volume, not proof of zero market volume.
- Distinct wallets, buyers, sellers, overlap, prior wallets, returning intersection, new relative to prior window (not new lifetime wallets), retention = returning/prior. No claim wallet equals person or genuine participant.
- Equal-window volume delta/ratio (null when incomplete pricing or zero denominator for ratio).
- Active one-second buckets aligned backward from T, fraction of span, max observed gap between trades. Native chain time is second-resolution; no fabricated subsecond execution order.
- Mark first/last/min/max/change; sample standard deviation of adjacent log returns (not annualized). Suppress all price metrics for mixed pair, quote or price-kind windows; at least two marks for return and three for sample stddev. Deterministic order chain_at,slot,receipt_id,ordinal,key is not verified transaction ordering.
- Last canonical trade at or before T, silence duration, observation state: no canonical trade ever observed, observed in 5m, no trade observed in 5m but in 1h, no trade observed in 1h. These labels describe evidence only, not monitoring states or verified inactivity. last_seen can include lifecycle events, never substituted for last trade.
- Canonical identity availability, supported quote, connection, coverage gaps, hot health and capacity loss, separate source high-water sampling. Not a coverage guarantee.

## Verification
Build all Rust workspace tests, strict Clippy, release, existing Python tests and test-rust6b-audit.py.
Stop collector cleanly after build; refresh verified prefix using meme-archive checkpoint-live while stopped if desired. Start normally. No schema migration in 6B.
Run rust6b-audit.py --research --output PATH. It stratifies real registry samples by recent activity, older observed trades, and no observed trades. Compares all nine windows against independent Python calculations at exact response rowid/time, including exact raw flows and null semantics. Empty cohorts reported, not fabricated; recent cohort required. Optional research uses one full-registry snapshot to describe recent population distributions, with zeros and active-only cohorts separated. It is retrospective rather than causal. Run archive/memory five-minute regression with activity requests as a concurrent read workload. Historical activity episodes, repeated distributions and threshold fitting remain 6H. No live timing or acceptance claimed before AWS results.
