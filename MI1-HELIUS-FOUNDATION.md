# Meme Radar 2.0 — MI.1 Helius foundation

**Replaces the default dashboard with a read-only market-intelligence collector.**
All earlier strategies remain available in the old branch, but are not imported
or executed by MI.1. Your existing .data journal and paper files are untouched.

## Windows setup

Stop the old Meme Radar instance before starting MI.1 (both use port 8788).

    cd C:\Users\Nodev\Desktop\social-intelligence-engine\meme
    git fetch origin
    git switch feature/mi1-helius-intelligence-foundation
    git pull --ff-only origin feature/mi1-helius-intelligence-foundation
    notepad .env

Put the following in the existing local .env, replacing the placeholder with
your own secret key, which MUST NOT be committed or pasted into chat:

    HELIUS_API_KEY=YOUR_REAL_HELIUS_API_KEY
    PORT=8788
    MI_TX_SAMPLE_EVERY=64
    MI_RPC_PER_MINUTE=5
    MI_RPC_DAILY_CAP=400
    MI_WSS_SESSION_MB_CAP=512

If a shell environment variable is already defined, it takes precedence over
the same name in .env. The API key stays exclusively in the backend process.
.env is Git-ignored.

    npm.cmd run mi:test
    npm.cmd test
    npm.cmd start

Open http://127.0.0.1:8788/ and verify that both Pump.fun and PumpSwap
show SUBSCRIBED, with genuine observed signature counts increasing.

## What data this version actually captures

* Helius standard Solana WebSocket logsSubscribe, one program-address filter
  per Pump.fun and PumpSwap. This does NOT require a subscription per token.
* Original confirmed transaction signature, slot, provider success/failure,
  full provider program log lines, and local receive time, in an append-only
  UTC-day NDJSON journal under .data/mi1/journal.
* Instruction-name LOG HINTS. These are not independently decoded buys,
  sells, creates, amounts, prices or wallet identities.
* A deterministic subset of getTransaction JSON-parsed transaction records,
  including raw response, block time, signer fields and observed token mints.
  This is a bounded research sample, not a complete history or trade decoder.
* Provider subscription acknowledgments, failure/reconnect coverage gaps,
  journal backlog and lost observation counts, local WSS byte counts, RPC calls,
  errors, retry attempts and enforced local RPC budget.

The application does NOT claim complete Solana history or observe token
market caps, P&L, executable quotes, buyer ownership or trading safety.

Coverage is limited by provider capacity, WebSocket delivery, disconnects and
journal write bandwidth. A missing receipt is unknown, never a zero-volume event.

## API and export

* GET /api/mi/status — live feed quality, program counts and bounded recent events
* GET /api/mi/health — read-only availability
* GET /api/mi/archives — available UTC journal dates and file size
* GET /api/mi/export?day=YYYY-MM-DD — download the selected NDJSON day

The browser offers the same UTC-day export directly. For sharing ALL
retained MI.1 observation days and the local status snapshot as one ZIP,
keep the MI.1 server running on 8788 and execute:

    npm.cmd run audit:export

The ZIP appears in audit-exports/meme-mi1-helius-audit-*.zip, with SHA256 file
checksums, provenance, and explicitly non-atomic snapshot warnings. This
new script does not include .env, old paper accounts or old strategy exports.

Archive files remain
append-only between restarts. Stop capture when you need a stable final
snapshot; copying while writing is a non-atomic snapshot.

MI.1 does not run the old audit exporter endpoints. The legacy export script
is kept for the old branch, and a separate MI.1 archive API provides raw data.

## Credit usage — verify in Helius dashboard

The Helius Free plan lists 1M credits monthly and standard WebSockets.
Helius announced WSS metering at **20 credits per MB** beginning May 2026;
program-wide streams can consume a meaningful amount of bandwidth even when
RPC transaction enrichment is tightly limited. The app reports received
WSS bytes but does not have access to actual provider-billed credits. Monitor
usage in your Helius account, particularly on the first day of live capture.

Safety control: MI_WSS_SESSION_MB_CAP=512 means that the server pauses the
stream after approximately 512 MiB of received WSS data in one process
(about 10,000 credits at the published 20 credits/MB rate, before
provider-specific billing differences). This is NOT a total credit limit and
the per-process counter resets when the server restarts. The dashboard shows
the pause and records it in the journal. Do not assume it prevents exceeding
your actual monthly Helius plan allowance.

Defaults: deterministic sampling ~1/64 distinct signatures, up to 5 RPC
requests per minute and 400 RPC attempts per UTC day, with retries included.
No RPC enrichment is required to collect the standard raw program log feed.
To disable enrichment completely, set MI_RPC_PER_MINUTE=0 and
MI_RPC_DAILY_CAP=0. Actual credit cost may differ from local estimates.

Standard logsSubscribe is supported on Free; Helius Parsed Streams,
which deliver predecoded instruction events, are a separate paid feature.

Program IDs from the official Helius catalog:
Pump.fun = 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P
PumpSwap = pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA

Sources:
https://www.helius.dev/pricing
https://www.helius.dev/blog/laserstream-websockets
https://www.helius.dev/parsed-data/pump-fun

## Roadmap and acceptance criteria

MI.1 — This branch: reliable program logs, JSON-RPC sampling, raw journal,
coverage/accounting APIs, read-only visual terminal. No strategies run.

MI.2 — Program-specific token and transaction decoding with verified field
semantics, IDL version receipts, token registry, and decoded quantities with
source evidence. No price or volume estimates from raw logs alone.

MI.3 — Lifecycle and outcome tracking with cohort controls, censored gaps,
historical backfill limits and accurate risk/survival denominators.

MI.4 — Wallet identities, token security and market regime research, based
on verified source observations and uncertainty bounds.

MI.5 — Statistical discovery, out-of-sample strategy validation and realistic
execution assessment. No real orders without explicit future authorization.

MI.1 is ready to run locally after installing the API key, but full
Windows tests and real provider coverage must be confirmed before merging.
