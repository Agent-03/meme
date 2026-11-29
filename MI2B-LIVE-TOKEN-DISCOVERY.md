# MI.2B — Live Launch Discovery + Compact Token Monitoring

This branch fixes the ten-token bottleneck, flashing card list, and missing
artwork. It preserves previous MI.1 raw journals, MI.2 token records, and
all archived strategy code. No orders or paper strategies run.

## Correct source separation

- PumpDev free subscribeNewToken sends new token reports (name, symbol,
  mint, metadata URI and initial native SOL cap where present). This
  launch source does NOT charge trade-message quota.
- Cards from PumpDev are labeled REPORTED until a successful, sampled
  Helius getTransaction verifies the on-chain program and mint. A launch
  and its later confirmation may share the same signature and are merged.
- Previous verified MI.2 tokens retain VERIFIED status after migration.
- The expensive Helius full-program websocket is DISABLED by default;
  Helius is used for bounded launch-transaction verification.
- DEX Screener supplies separately sourced primary Solana pair USD
  market cap, FDV, liquidity, 5-minute volume, change and buy/sell
  transaction counts. These counts are NOT unique buyers or sellers.
  Early launch cap from PumpDev is labeled SOL, never converted to USD
  using an invented SOL exchange rate.

## UI and images

- Compact black/charcoal Pump.fun-style cards: 44px artwork, ticker, mint,
  market cap, liquidity, volume, FDV, buy/sell counts and Watch.
- Cards and image nodes persist between polls. Only new cards animate.
  No clearing/repainting the grid every 3.5 seconds.
- Image retrieval starts on provider announcement; it no longer waits
  for RPC verification. Metadata IPFS JSON fetches run in bounded groups
  and retry with backoff / alternate trusted IPFS gateway.
- Client also tries trusted IPFS gateways and DEX Screener artwork.
  Unavailable artwork remains a monogram. No generated/fake logos.

## Continuing to monitor a token

Watch persists the selected mint and prioritizes its DEX Screener
snapshot refresh. By default, this does NOT subscribe to metered trades.

Optional live buy/sell trade stream uses PumpDev subscribeTokenTrade on
the SAME websocket as free launch discovery. It requires an explicit
environment opt-in and an individually watched token. Subscriptions must
be acknowledged by the provider before any trade counts are accepted.
Default limits: 3 concurrent mints, 120 received trade messages/session,
and 120/UTC day, persisted across restarts. Trade cap reached causes
automatic unsubscribe while free launches continue.

Keyless PumpDev currently lists 5 concurrent token+wallet subscriptions
and 1,000 monthly trade messages. A free PumpDev API key raises these to
25 and 50,000, respectively. Both are provider limits; our limits are
conservative local guards, not account billing.

## Windows upgrade

Stop the current Meme Radar instance (Ctrl+C):

    cd C:\Users\Nodev\Desktop\social-intelligence-engine\meme
    git fetch origin
    git switch feature/mi2b-token-discovery-and-stable-cards
    git pull --ff-only origin feature/mi2b-token-discovery-and-stable-cards
    notepad .env

Keep HELIUS_API_KEY in your local .env and configure:

    MI_LAUNCH_FEED_ENABLED=1
    MI_HELIUS_PROGRAM_STREAM=0
    MI_DEX_ENABLED=1
    MI_METADATA_ENABLED=1
    MI_RPC_PER_MINUTE=5
    MI_RPC_DAILY_CAP=400
    MI_WSS_DAILY_MB_CAP=256
    MI_WATCH_TRADE_STREAM_ENABLED=0
    MI_WATCH_TRADE_SLOTS=3
    MI_WATCH_TRADE_DAILY_CAP=120
    MI_WATCH_TRADE_SESSION_CAP=120

IMPORTANT: The Watch button refreshes market snapshots even with
MI_WATCH_TRADE_STREAM_ENABLED=0. Only set this flag to 1 after checking
your remaining PumpDev trade-message quota. Optionally set
PUMPDEV_API_KEY=YOUR_OWN_KEY locally for free-tier keyed limits. Never
send your API keys in chat or commit them.

    npm.cmd run mi:test
    npm.cmd test
    npm.cmd start

Open http://127.0.0.1:8788/

To inspect source and token counts:

    $s=Invoke-RestMethod http://127.0.0.1:8788/api/mi/status
    $s.launchFeed
    $s.quota.dailyBudget
    $t=Invoke-RestMethod http://127.0.0.1:8788/api/mi/tokens
    $t.total
    $t.counters

The free source should report SUBSCRIBED after provider acknowledgement.
Only a sampled subset will become on-chain VERIFIED. A successful launch
does NOT imply the token is safe, liquid, or profitable.

Capture research receipts including tokens and source budget:

    npm.cmd run audit:export

## Limitations / next phase

- Unknown market values remain unknown. Some art is broken or inaccessible
  on the original IPFS host and cannot safely be repaired.
- Free launches cannot substitute for complete buy/sell tape.
- When live trade watching is enabled, its 5-minute counts cover only
  acknowledged subscription windows; DEX pair counts are a separate source.
- MI.3 should add verified buyer/seller wallets, creator security, supply,
  holder distribution, token lifecycle outcomes, and independent research
  cohorts before any trading strategy is developed.

Docs: https://pumpdev.io/data-api
      https://docs.dexscreener.com/api/reference

## MI.2C — Active token radar (current update)

The dashboard requests /api/mi/tokens?active=1&limit=150. The unfiltered
API and existing append-only journals remain available for research.
Cards are hidden until an actual image loads; failed artwork retries
without replacing the existing card grid.

Admission defaults (all required):
- USD market cap >= 1000, five-minute USD volume >= 250.
- At least 3 five-minute buy transactions from DEX Screener.
- Observed price (or USD market cap) change >= 0.2% between consecutive
  same-pool observations; last qualifying movement within 90 seconds.
- DEX snapshot no older than 30 seconds.
- Same Solana pool and base mint from GeckoTerminal, >= 3 distinct
  provider-reported buyers in 5 minutes, receipt age <= 120 seconds.
- Actual image URL, plus successful browser image load.

Distinct reported buyers are not independently verified human buyers;
bots, wash trades and coordinated wallets remain possible. A missing
provider response is not substituted with a transaction count.

The market collector targets a two-second batch cadence (30 addresses
maximum per request, active and emerging tokens prioritized with reserved
discovery slots). Browser polls every two seconds. GeckoTerminal queries
up to 10 eligible pools per request, at most once per eight seconds,
with rate-limit backoff. These are snapshot cadences, not guaranteed
exchange tick delivery. Tokens lacking provider coverage stay hidden.

Optional local .env overrides:

    MI_DEX_REFRESH_MS=2000
    MI_BUYER_ENABLED=1
    MI_ACTIVE_MIN_CAP_USD=1000
    MI_ACTIVE_MIN_VOL_USD=250
    MI_ACTIVE_MIN_BUYS=3
    MI_ACTIVE_MIN_BUYERS=3

No paid PumpDev trade subscriptions are needed by this update. Disabling
buyer enrichment does not bypass the buyer admission requirement.

Inspect activeTotal, activeSettings, filteredCounts, imageCoverage and
counters from /api/mi/tokens?active=1. No destructive data reset required.

## MI.2D — 100 ms local live delivery

The browser uses /api/mi/live (server-sent events). A shared 100 ms
sampler publishes changed registry snapshots, with heartbeat, bounded
clients and backpressure handling. Browser card age/expiry checks run
at 100 ms; the fallback HTTP poll runs every second when disconnected.
External DEX and buyer request intervals and quotas remain unchanged.
Market/buyer receipt timestamps are displayed separately and are not
advanced by the local transport. This is not a 100 ms exchange feed:
actual market data can only change when a provider supplies observations.

## MI.2E — Throughput and discovery repair

Set MI_DEX_REFRESH_MS=500 in existing .env (old explicit 2000 overrides
the new default). Three non-overlapping market batches may run concurrently,
with at most one new request started every 500 ms, up to 30 mints per call.
Active candidates are revisited at 2 seconds when capacity permits; new
unindexed launches at 4 seconds; older cold tokens at 45 seconds.
Buyer batches grow to 30 pools per request and start before image/movement
qualification, keeping the eight-second request interval. Actual provider
latency, limits and missing coverage remain constraints.
Movement accumulates from a same-pool reference within 30 seconds; no
qualification threshold is relaxed. Free launch capture no longer stops at
the prior 60,000-message local default. Trade-message budgets are unchanged.
Pipeline diagnostics and filteredCounts distinguish market availability,
buyer evidence, artwork and movement. This still does not implement a
complete pre-indexing bonding-curve trade stream.

## Superseded by MI.3A-D

The default npm start now runs the native engine; DEX Screener,
GeckoTerminal and PumpDev are not started. See MI3-NATIVE-INTELLIGENCE.md.
MI.2 implementation and its stored research data remain for regression
and audit, not as a hidden market-data fallback.
