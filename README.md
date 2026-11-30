# Meme Radar — Native Solana intelligence

Meme Radar is a read-only market and wallet intelligence collector. The active application uses Helius confirmed Solana observations, native Pump.fun and PumpSwap decoders, native quote-oracle observations, persistent identity and wallet stores, and historical wallet research. It does not place orders or run paper strategies. The native server disables external market and buyer enrichment.

## Start

Requires Node.js >=22.13.0 (including built-in SQLite). Copy .env.example to .env only if you do not already have a local configuration. Set HELIUS_API_KEY locally; never commit credentials. Existing environment variables override the local file. Preserve existing settings and database paths when upgrading.

Windows PowerShell:

    npm.cmd run mi:test
    npm.cmd test
    npm.cmd start

Linux:

    npm run mi:test
    npm test
    npm start

Open http://127.0.0.1:8788/ locally. The application binds to loopback. Remote deployments should use an authenticated tunnel or reverse proxy instead of exposing the raw server.

## Active source layout

- mi/server.mjs — application entry point, read-only API and dashboard.
- mi/helius-collector.mjs, mi/native-*.mjs — collection, decoding, oracle pricing, identity recovery, market state and persistence.
- mi/token-intelligence.mjs — shared token identity and artwork registry; native runtime disables historical external enrichment.
- mi/wallet-*.mjs — observed accounting, research, fingerprinting, history, recovery and worker scheduling.
- mi/web/ — market and wallet UI.
- test/mi*.test.mjs — intelligence regression tests.
- scripts/ — native benchmarks, replay, archive and audit export only.

## Evidence and storage

Keep .env and .data intact. Default paths are:

- .data/mi1/journal — raw observations
- .data/mi2/daily-usage.json — usage ledger
- .data/mi3/tokens.json — token checkpoint
- .data/mi3/native.sqlite — native identity and receipt data
- .data/mi4/wallets.sqlite — wallet intelligence

Stop the process before copying SQLite databases and any WAL/SHM sidecars. Back up the entire data directory. Do not reset or overwrite evidence.

The standard logs transport has incomplete coverage; optional full transaction streaming requires appropriate provider access. Missing trades, gaps, unverified identity, oracle freshness and wallet accounting limitations must not be interpreted as zero activity or proof of profitability.

## Diagnostics

    npm run mi:perf:test
    npm run mi:history:test
    npm run mi:wallet:test
    npm run mi:perf:stress

Windows audit exports:

    npm.cmd run audit:export
    npm.cmd run mi:wallet:export

Detailed native and wallet evidence specifications are in MI3-NATIVE-INTELLIGENCE.md and MI4-WALLET-INTELLIGENCE.md.

## Development direction

First validate performance and evidence integrity, deploy to AWS, and establish continuous collection. Strategy discovery and execution are not part of the active implementation. No prior strategy thresholds or paper account settings are carried forward. Older releases remain recoverable through Git history; the cleanup does not delete local data.

## Rust migration (development branch)

See [RUST.0 preservation and benchmark procedure](migration/RUST0.md). The Node collector remains the active runtime. No production database migration is performed in RUST.0.

## Continuous WebSocket collection

Local daily and session WebSocket byte limits have been removed. Existing MI_WSS_DAILY_MB_CAP and MI_WSS_SESSION_MB_CAP values are ignored. Usage bytes remain observable; provider limits, RPC pacing, frame size safeguards, coverage-gap reporting and storage limits remain in force. No usage ledger reset is necessary.

## Native Rust migration (RUST.1)

The standalone Cargo workspace is now available. See [RUST.1](migration/RUST1.md) for configuration, build, health checks and acceptance gates. This foundation has no collector, database access, trading or dashboard parity; Node is not required to build or run it. Keep existing data intact.

## RUST.3 — isolated durable storage

See [RUST.3](migration/RUST3.md) for the storage writer, runtime diagnostics, offline import and real-data acceptance. This phase writes only the new dedicated Rust SQLite database, not the legacy databases. Live collection is RUST.4.

## RUST.4 — Native Helius ingestion

See [RUST.4](migration/RUST4.md) for explicit live enable, subscription modes, diagnostics, and real-data acceptance. No Node server or trade execution.

## RUST.5 — Native token intelligence

See [RUST.5](migration/RUST5.md) for the derived token index, native account recovery, rolling metrics, metadata, and acceptance. UI integration remains RUST.6.

## RUST.5R — Token intelligence refinement

See [RUST.5R](migration/RUST5R.md). Existing frontend files remain unchanged. Runtime acceptance must be performed using actual AWS evidence.

## RUST.5P — Performance hardening

See [RUST.5P](migration/RUST5P.md). Existing UI remains unchanged. Profile and validate real live evidence before RUST.6.

## RUST.5S — Storage and memory architecture

See [RUST.5S](migration/RUST5S.md) for the bounded read-only storage audit and staged archive/memory migration. Existing UI remains unchanged.
