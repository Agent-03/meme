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
  bounded bootstrap getMultipleAccounts. Reconnect and budget pauses do not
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

    git pull --ff-only origin feature/mi2b-token-discovery-and-stable-cards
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
The default 256 MiB/day and 512 MiB/session byte caps can pause discovery;
check status instead of assuming there are no launches.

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
