# MI.1R + MI.2 — Verified Token Intelligence

This branch makes decoded tokens the only main-screen content. Previous
strategy and paper systems remain archived and are never imported by npm start.

## What qualifies as a decoded token

A token appears ONLY after Helius getTransaction returns a successful
transaction involving a verified Pump.fun or PumpSwap invocation and either:

- A verified Pump.fun create/create_v2 Anchor instruction with the mint
  account and bounded Borsh-decoded name, symbol and metadata URI, or
- A changed token-account mint balance in the successfully executed program
  transaction.

A successful balance change proves an association with a program transaction,
not a uniquely identified buyer/seller wallet or directional purchase/sale.

This remains a SAMPLED token population, not full-market coverage.

## Token-only dashboard fields

- Name, symbol and exact mint; one token card per verified identity.
- Genuine token image from an approved off-chain URI or DEX market source.
  Missing artwork has a simple monogram; no invented logos.
- Provider-reported market cap, FDV, USD liquidity, USD volume last 5 minutes,
  price change last 5 minutes.
- Buys and sells last 5 minutes are transaction counts for the selected
  primary DEX Screener pair, NOT unique buyer or seller wallets.
- Primary pair is the matching Solana base mint with most observed liquidity.
  Other pools are not summed; unavailable values remain unknown.
- Source provenance, snapshot recency, on-chain identity type and risk caveat.
- No raw-log, order entry, modeled P/L or strategy sections on main screen.

DEX Screener supplies independent market snapshot values. These are not
independently calculated from all on-chain transactions, executable swap
quotes, or validated risk-screen results. Fresh tokens may not yet be listed.

## Engineering repairs

- Separate program mentions, actual invocation, and successful invocation.
- Compact failed/unrelated mention receipts; keep full logs for successful
  target-program invocations. This reduces disk usage but NOT Helius WSS cost.
- getTransaction now uses Solana maxSupportedTransactionVersion: 1.
- Prioritize Pump create hints for RPC sampling, maintain a small fresh queue,
  expire old work and count explicit skips, failures and over-cap decisions.
- Persist a UTC-day bandwidth + RPC-attempt budget in .data/mi2/daily-usage.json
  so restarting the collector does NOT reset the daily cap.
- Persist decoded tokens and attributed market snapshots in
  .data/mi2/tokens.json (old .data/mi1 journals are retained).
- Append token identity and market snapshot evidence to MI.1 NDJSON journals.
- Retain daily raw journal ZIP exporter, with allowlisted MI.2 snapshot files.
- No transaction signing, actual fills, paper orders or model execution.

## Windows update

Stop the old server, then:

    cd C:\Users\Nodev\Desktop\social-intelligence-engine\meme
    git fetch origin
    git switch feature/mi2-token-intelligence-cost-repair
    git pull --ff-only origin feature/mi2-token-intelligence-cost-repair
    notepad .env

Keep your real HELIUS_API_KEY private; update these .env values:

    PORT=8788
    MI_TX_SAMPLE_EVERY=512
    MI_CREATE_SAMPLE_EVERY=16
    MI_RPC_PER_MINUTE=5
    MI_RPC_DAILY_CAP=400
    MI_RPC_QUEUE_CAP=30
    MI_WSS_DAILY_MB_CAP=256
    MI_WSS_SESSION_MB_CAP=512
    MI_DEX_ENABLED=1
    MI_METADATA_ENABLED=1

Replace the old MI_TX_SAMPLE_EVERY=64 value with 512.
All values are local research defaults; do not increase RPC or byte budgets
without confirming the Helius subscription's usage allowance.

    npm.cmd run mi:test
    npm.cmd test
    npm.cmd start

Open http://127.0.0.1:8788/

Token API: GET /api/mi/tokens
Quality API: GET /api/mi/status
ZIP export: npm.cmd run audit:export

The UI may show an empty token feed initially until a successful sampled
transaction yields a mint. Do not treat this as zero market activity.

## Provider cost caution

The earlier audit received 44.9 MB WSS data in 26 seconds. The new default
256 MiB per-UTC-day received-byte budget may stop collection after only a few
minutes at that observed rate. This is intentional to control the trial cost.
It is a local byte count, NOT your provider's actual billed credits.
Check the Helius dashboard. Parsed Streams may reduce unnecessary transfer
volume, but Helius currently describes it as available on paid plans. This
branch does not activate any paid service automatically.

The daily meter fails closed if its saved usage file is unreadable and keeps
the budget after restarts. Existing sessions and recorded gaps are not
backfilled.

## Acceptance

- MI test and full Node test suites pass; actual Helius feed verified locally.
- Only confirmed target-program-associated mint identities are displayed.
- A decoded create_v2 shows real name/symbol/mint.
- DEX market cap and 5-minute buy/sell counts only appear with provider
  evidence, not synthesized from raw log notifications.
- Missing market fields stay unknown; no invented images or marketcaps.
- Daily bytes/RPC cap persists after Node restart.
- Updated MI.1 ZIP contains raw journals plus allowlisted token/usage files.
- The new screen contains tokens only; older strategy endpoints remain absent.

## Next: MI.3

Independent wallet-level buy/sell decoding, verified holder/creator risk,
token lifecycle checkpoints, and research cohorts. No strategy is validated.

References:
https://solana.com/docs/core/transactions/versioned-transactions
https://docs.dexscreener.com/api/reference
https://github.com/pump-fun/pump-public-docs/blob/main/docs/instructions/COIN_CREATION.md
https://www.helius.dev/blog/parsed-events-and-streams
