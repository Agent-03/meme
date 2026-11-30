# MI.3A–D Native Solana Market Intelligence

Default npm start now runs native intelligence rather than external market
aggregators. No PumpDev, DEX Screener or GeckoTerminal runtime requests.
Helius supplies raw confirmed Solana data; the original artwork URI is
resolved over allowlisted IPFS/Arweave gateways. USD conversion reads
Pyth accounts on Solana through the same Helius transport.

## Implemented

- MI.3A: pinned Pump/PumpSwap public IDL blob versions; decode CreateEvent,
  TradeEvent, CompleteEvent, CompletePumpAmmMigrationEvent, CreatePoolEvent,
  BuyEvent and SellEvent from scoped successful log frames and raw Anchor
  self-CPI instructions. Exact supported schemas only; unknown layouts
  retain bounded payload evidence. Duplicate log/CPI events use signature,
  program, payload hash and occurrence, not signature alone.
- MI.3B: standard confirmed logs + existing bounded raw getTransaction
  fallback, optional raw transactionSubscribe, oracle accountSubscribe and
  bounded bootstrap getMultipleAccounts. Reconnects do not
  imply complete coverage. No per-token third-party subscription.
- MI.3C: native quote reserves / token reserves for curve marks; migrated
  pool trades use execution price (not a fabricated reserve mark). SOL and
  USDC quote decimals are explicit. Pyth owner, discriminator, feed ID,
  full verification, confidence and age checks are required. Launch supply
  times token price is a USD FDV estimate, NOT verified circulating cap.
  Unsupported custom quote mints and unknown supplies are not guessed.
- MI.3D: observed 1m/5m gross quote notional in USD, buy/sell volumes and
  transaction counts, distinct observed wallets, chain timestamps and
  receipt provenance. USD amounts use only oracle observations received
  by the time the trade was ingested and published no later than its
  event time. Unpriced/overflow windows report unknown USD totals.
  Disconnection clears transient windows; migration starts a new pool
  window. No prior session is silently treated as live market volume.
- Existing active filters, artwork requirement, 100ms local SSE delivery,
  and compact cards remain. USD FDV/volume, wallets and source ages are
  visible; actual updates arrive at the upstream event cadence.

## Windows

    git pull --ff-only
    npm.cmd run mi:native:test
    npm.cmd run mi:test
    npm.cmd test
    npm.cmd start

Keep the existing local HELIUS_API_KEY. Native program streaming starts
by default; old MI_HELIUS_PROGRAM_STREAM=0, MI_DEX_ENABLED,
MI_BUYER_ENABLED and PumpDev settings are ignored by the native runtime.
No old token state is overwritten: native identities are in
.data/mi3/tokens.json (override MI_NATIVE_TOKEN_STATE), raw journals stay
in the existing configured journal directory, and usage limits are retained.

The default MI_NATIVE_FULL_STREAM=0 is compatible with standard RPC
WebSockets, but may miss inner-CPI-only events and truncated logs.
If you have the required Helius plan and accept bandwidth/credit use,
explicitly set MI_NATIVE_FULL_STREAM=1 for confirmed full raw transactions.
No automatic paid upgrade or cap increase. Confirm the plan with Helius.
WebSocket collection has no local cumulative byte cap; obsolete MI_WSS_DAILY_MB_CAP and MI_WSS_SESSION_MB_CAP settings are ignored. Provider limits, connection failures and frame-size safeguards still apply; check status rather than assuming there are no launches.

## Diagnostics

    $s=Invoke-RestMethod http://127.0.0.1:8788/api/mi/status
    $s.native | ConvertTo-Json -Depth 10
    $s.counters
    $s.quota.dailyBudget
    $t=Invoke-RestMethod http://127.0.0.1:8788/api/mi/tokens
    $t.counters
    $t.filteredCounts
    $t.pipeline
    npm.cmd run audit:export

The retained observations are not a complete feed. Unknown pre-existing
mint identities, missing migration mappings, unsupported quote mints,
schema mismatches, confirmed forks, disconnects, same-slot order ambiguity,
and oracle freshness can affect admission and valuation. Distinct wallets
are not proof of independent humans or genuine non-wash demand.
Pool liquidity, circulating supply verification, complete chain backfill,
and robust wash-trade detection are further work. There are no orders,
strategies or paper trading in this runtime.

The native tests use deterministic schema byte fixtures to exercise
decoder and arithmetic behavior, not simulated market research. Actual
provider receipts and live coverage must be independently validated.

References:
- https://github.com/pump-fun/pump-public-docs/tree/main/idl
- https://github.com/pump-fun/pump-public-docs/issues/54
- https://docs.pyth.network/pro/sponsored-feeds
- https://solana.com/developers/docs/defi/settle-trade/browser
- https://www.helius.dev/docs

## MI.3R.8 — High-throughput native intelligence

Requires Node.js >=22.13 (built-in SQLite). Existing JSON token state is
imported into .data/mi3/native.sqlite, with newer verified identity and
lifecycle evidence preferred on restart. SQLite uses WAL; keep the
database and its sidecars together. Do not delete the usage ledger.

- Recovery packs up to 100 account addresses per RPC call (mint identity
  requires three, pool identity one), with dependency-first prioritization
  and a bounded 4,000-target queue. The existing shared Helius rate and
  daily limits are unchanged. No guarantee that every batch is full.
- Verified native pool/mint identities and negative account checks are
  persisted. Noncanonical pools remain excluded. Missing accounts retry
  sooner than identified noncanonical pools.
- Unresolved observed trade receipts are buffered on disk, default
  250,000 rows. Successful identity recovery replays only the current
  connected observation window, not past-session data. Older rows expire
  after 24h or are trimmed under capacity pressure; active-window drops
  are counted and the original raw journal remains.
- Unknown quote mint accounts are discovered and recorded. This does not
  establish USD pricing. Explicit approved oracle mappings and verified
  decimals remain required before custom quotes can qualify.
- Market aggregates are computed in one pass per changed window rather
  than filtering repeatedly, and stale transient states are reclaimed.
- Existing qualification thresholds remain unchanged.

Optional local settings:
    MI_NATIVE_DB=.data/mi3/native.sqlite
    MI_NATIVE_RECOVERY_TARGETS=4000
    MI_NATIVE_PENDING_ROWS=250000

Validation:
    node --version
    npm.cmd run mi:throughput:test
    npm.cmd run mi:native:test
    npm.cmd run mi:test
    npm.cmd run mi:throughput:benchmark -- ".data/mi1/journal/2026-11-29.ndjson" 50000

The independent local storage benchmark used 14,285 actual captured
PumpSwap payloads, with 14,096 unique receipt keys, 189 duplicates, zero
capacity drops or write errors. All stored rows were retrieved. The
SQLite source was verified against its Git blob SHA. Storage benchmark
does not certify end-to-end live coverage, full test-suite success, or
Helius transport performance. The benchmark script decodes the original
retained payloads and uses a temporary database; it does not touch the
live store.
