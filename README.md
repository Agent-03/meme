# MEME RADAR 2.0 — MI.2B LIVE TOKEN DISCOVERY (ACTIVE)

Only token cards are shown: compact Pump.fun-style UI, true launch
announcements, source-attributed market caps and buy/sell counts, and
verified source labels. Images are loaded from real Pump metadata or
market-data providers with bounded retries; card nodes never flash.

The free PumpDev launch feed provides more token discovery. Helius RPC
verifies a capped subset. The high-volume Helius program-wide stream
is off by default. The Watch button uses batched market snapshots;
optional real watched-token trade subscriptions require an explicit
setting and have conservative quota protection. No orders or strategies.

Run this branch:

    git fetch origin
    git switch feature/mi2b-token-discovery-and-stable-cards
    git pull --ff-only origin feature/mi2b-token-discovery-and-stable-cards
    notepad .env
    npm.cmd run mi:test
    npm.cmd test
    npm.cmd start

View: http://127.0.0.1:8788/
Audit: npm.cmd run audit:export
Full setup, source caveats, image and optional trade-stream limits:
MI2B-LIVE-TOKEN-DISCOVERY.md

---

# MEME RADAR 2.0 — MI.2 VERIFIED TOKEN INTELLIGENCE (ACTIVE)

**New main screen: decoded token cards ONLY.** Every visible mint must be
identified from a successful targeted Helius RPC transaction. Images, provider
market cap, FDV, liquidity, volume and 5-minute buy/sell counts appear when a
matching DEX Screener token-pair snapshot or safe metadata URI supports them.
Unknown statistics remain blank. Buy/sell numbers are TRANSACTION COUNTS,
not independently verified distinct buyer and seller wallets.

MI.1R also separates program mentions from successful invocations, fixes
Solana v1 RPC, prioritizes creation decoding, shrinks uninteresting log
storage and persists the UTC-day Helius byte/RPC budget over app restarts.
The backend remains read-only; historical strategy engines are not started.

Run the MI.2 branch with your existing local Helius key:

    git fetch origin
    git switch feature/mi2-token-intelligence-cost-repair
    git pull --ff-only origin feature/mi2-token-intelligence-cost-repair
    notepad .env
    npm.cmd run mi:test
    npm.cmd test
    npm.cmd start

Open http://127.0.0.1:8788/
The feed starts empty until genuinely decoded tokens are present.
Run npm.cmd run audit:export to capture raw journals and token snapshots.
Read MI2-VERIFIED-TOKEN-INTELLIGENCE.md for updated .env values, truthful
metrics limitations, budget warnings, provenance and acceptance criteria.

---

# MEME RADAR 2.0 — HELIUS MARKET INTELLIGENCE (NEW DEFAULT)

**MI.1 is the active application in this branch.** It is a clean, local,
read-only Helius Pump.fun + PumpSwap market intelligence collector.

The old research strategies and accounts are archived here as code and
in earlier Git branches, but **npm start never loads or runs them**.

Quick start on Windows:

    cd C:\Users\Nodev\Desktop\social-intelligence-engine\meme
    git fetch origin
    git switch feature/mi1-helius-intelligence-foundation
    git pull --ff-only origin feature/mi1-helius-intelligence-foundation
    notepad .env

Add HELIUS_API_KEY=YOUR_REAL_KEY to your existing local .env (never commit it).

    npm.cmd run mi:test
    npm.cmd test
    npm.cmd start

Open http://127.0.0.1:8788/ for real program logs and data quality.
Run npm.cmd run audit:export for the NEW one-ZIP Helius raw vault exporter.
Do not expect simulated trade prices, entries, signals, wallet profits,
or complete-chain coverage. WebSocket metering is real; the app has per-process
byte caps but cannot see your actual Helius credit balance.

Read MI1-HELIUS-FOUNDATION.md for field provenance, quota controls, acceptance
tests and the MI.2-5 intelligence roadmap.

---

# Archived legacy documentation (not loaded by the MI.1 app)

## R.10A — Execution evidence repair (MODEL_ONLY, never a verified fill)

The November 29 audit found contradictory `quoteContextResolved` semantics between the receive journal and model. R.10A fixes that mismatch and adds a source-only native-SOL PumpSwap corroboration path for **hypothetical reserve scenarios**. Missing flags remain `null`, explicit `false` remains blocked, and any inconsistent canonical pool, mint, quote currency, decimals, amount or reserves still blocks a model. No executable buy/sell route or actual fill is claimed.

Read `EXECUTION-EVIDENCE-R10A.md` for field evidence policy and caveats.

- `GET /api/execution-evidence`: current-process counters, provider-vs-corroborated quote status, all failed independent gates and a bounded recent-receipt trace.
- `GET /api/focus.executionEvidence`: same results shown on the charcoal console's **Execution Evidence** panel.
- `npm.cmd run audit:export`: captures the report and future received journal provenance in the full research ZIP.
- Run `node --test test/quote-context-repair.test.mjs test/execution-evidence.integration.test.mjs`, then `npm.cmd test`; do not promote experiments based on MODEL_ONLY results.

---

## One-ZIP audit export (all retained research evidence)

For a complete review of the **actual retained** Meme Radar dataset, keep the server running locally on port 8788 and run this in a second PowerShell terminal:

```powershell
cd C:\Users\Nodev\Desktop\social-intelligence-engine\meme
npm.cmd run audit:export
```

The exporter creates a timestamped `audit-exports/meme-audit-*.zip` inside the project without changing paper balances, resetting files or placing any orders. `audit-exports/` is excluded from Git.

Inside the ZIP:

- `reports/` — read-only local API JSON and CSV snapshots for the scanner, original paper strategies, sentiment, rug risk, DIP RECLAIM, profitability survival and forward validation, plus the focused dashboard's live subscription and Organic Volume Expansion summary.
- `checkpoints/` — allowlisted retained account, trade, risk, DIP, OVE and observation checkpoints in `.data/`.
- `journals/` — daily NDJSON received-event logs, including observed trade receipts, source gaps, subscription requests/closures and recorded strategy outcomes.
- `manifest.json` — file SHA-256 checksums, missing-file warnings, failed API requests and notes about live non-atomic snapshots.

**Security:** the command never includes `.env` or arbitrary files. Any allowlisted text file containing recognized credential-like field names is skipped and reported. Public wallet addresses, mint IDs and timestamped observations are intentionally retained; inspect the ZIP before sharing. This scanner is best-effort and cannot guarantee that every possible credential format is detected.

**Completeness:** this is all *retained local* evidence, not complete Pump.fun market coverage. The API summaries are bounded, while journal files preserve retained granular events. The export may occur during ongoing writes, so verify the health and journal warnings. If `JOURNAL_DIR` was customized, call `scripts/export-audit.ps1` with `-JournalDirectory` pointing to that folder. The default port can be overridden with `-Port`.

---

# MEME RADAR · Fast Entry / Exit + Automatic Paper Trading

## Focused console — live pipeline + DIP RECLAIM only

This branch intentionally replaces the sprawling main dashboard with a
**focused but fully featured single-purpose research terminal**. Its live feed
is still real, and the V2 visual redesign restores trading-grade readability:

- **Live pipeline:** newest launch tokens, confirmed/requested trade
  subscriptions, and observed DR.4 DIP RECLAIM entry hypotheses.
  Launches/subscriptions update from the same feed, SSE events, and
  bounded subscription scheduler used before.
- Token images from the existing verified-on-screen HTTPS metadata where
  present (otherwise legible monogram avatars), with lazy loading and no-referrer.
  No image URL or missing artwork ever becomes a trade signal.
- Pipeline token search, click-to-inspect with 5-second buy/sell volumes,
  buyer-wallet addresses, 30-second observed FDV change, historical-sample
  mini price charts, and source coverage diagnostics. Entries are *research
  hypotheses*, not buy orders.
- Token-centric cards use stable DOM reuse so price and artwork don't repeatedly
  blink on fast SSE updates. Only newly arriving rows, changing metric numbers,
  and live-feed status receive restrained animations. Reduced-motion supported.
- A monitored-feed-sample 5-second flow strip, research watchlist sparklines,
  model completion progress toward the configured R.9 sampling threshold,
  and readable inspector cards. No invented candles, liquidity, holder counts,
  or executable prices.
- DIP high-cap watchlist; Flow Reclaim, Retest Bounce and Continuation Break
  model comparison; feed/FX/journal health and research CSV exports.
- First Alert, Selective 2.0/2.1, Runner Hold, old strategy tables,
  paper equity charts and oversized dashboard panels are hidden from
  the active interface. Their historical code, accounts, checkpoints,
  test fixtures, and journals are not deleted.

**Default new legacy strategy entries are paused.**
Set `LEGACY_NEW_ENTRIES_ENABLED=1` only if you deliberately want to
resume earlier experimental strategies. Existing legacy positions still
receive their exit observations when possible; the First Alert filter
study can continue existing positions but cannot admit new ones.
DIP RECLAIM research remains on, governed by its existing independent
settings. There are no signed wallet transactions or live orders.

The UI is served at `GET /`, with a compact JSON data surface
`GET /api/focus` and the existing read-only export endpoints.
The previous `public/index.html`, `public/app.js`, and CSS remain
in Git for rollback, but they are no longer loaded by the default page.

```powershell
git switch feature/focused-dip-reclaim-console
npm.cmd test
$env:PORT="8788"
npm.cmd start
# Open http://127.0.0.1:8788/
Invoke-RestMethod http://127.0.0.1:8788/api/focus
```

`npm.cmd test` must pass before merging or relying on results. Demo
data must never be interpreted as actual observed market performance.
No profitability or real execution qualification has been established.

## R.9 — Profitability survival audit (read-only)

**No real-money execution and no profitable trading edge has been proven.**
This release starts a profitability-first research sequence, not another
entry strategy. All existing First Alert / Selective 2.1 / DR.1–DR.8
behavior and saved accounts remain separate and unchanged.

The new `profitability-survival.mjs` audits the complete in-memory,
checkpoint-recovered DR.5 model-only ledger, not the dashboard's truncated
latest-position list. Each of the three models receives:

- Explicit denominator: modeled entries + blocked candidates + pending models.
- Completed modeled net/stress P&L, distinct UTC dates, unresolved and open
  exposure, and modeled fill coverage.
- A **pessimistic write-off scenario**: open/unresolved stakes lose all
  unreturned capital, crediting only *hypothetical* partial exits. This is
  NOT a worst-case real-money guarantee, not realized P&L, and not an
  executable mark-to-market valuation.
- Descriptive UTC-day resampling (minimum 10 days) rather than counting
  correlated intraday positions as independent samples. It still does not
  establish actual strategy profitability.
- Conservative research gates: at least 100 model closes, 20 distinct days,
  >=70% model entry coverage, <=5% unresolved exposure, positive modeled
  stress write-off and positive day-block lower quantile, intact DR.8
  prospective qualification, healthy feed and gap-free journal.
- **Hard fail-closed real execution gate:** zero independently verified
  executable buy+sell quote/fill pairs; no live approval, ever, in R.9.

### New interface and endpoint

Inside the existing DIP RECLAIM panel, the **R.9 SURVIVAL &
PROFITABILITY GATES** section shows what is missing for each model. It
does not present model profits as money earned. Export full read-only
research summaries:

```powershell
npm.cmd test
npm.cmd start
Invoke-RestMethod http://127.0.0.1:8787/api/profitability-survival
Invoke-WebRequest 'http://127.0.0.1:8787/api/profitability-survival?format=csv' -OutFile profitability-survival-r9.csv
```

JSON: `GET /api/profitability-survival`; CSV: `?format=csv`.
The audit is also present as `state.profitabilitySurvival`.
Unknown format returns HTTP 400. Neither endpoint submits an order.

### Next required releases (NOT implemented by R.9)

- **R.10 Complete opportunity census:** a durable, forward-only account
  of eligible and rejected high-cap opportunities, with explicit source
  coverage and unknown outcomes. Prevent survivorship/selection bias.
- **R.11 Quote-verifiable economics:** capture independent, timestamped
  executable buy/sell route quotes across venue and curve migrations,
  including tokens whose quotes fail; never call a quote a filled order.
- **R.12 Probability calibration:** calculate time-ordered +target/-stop
  outcomes with missed/censored cases and regime grouping, on independent
  holdouts, including quote costs and partial exits.
- **R.13 Frozen model selection:** lock the best existing hypothesis,
  measure added value over benchmark entries, forbid retrospective tuning
  on forward windows.
- **R.14 Capital and tail-risk guardrails:** quantify simultaneous token
  exposure, shared-launch correlation, liquidity gaps, sell failures,
  modeled tail loss, and immutable kill switches.
- **R.15 Independent prospective validation:** require evidence that net
  quote-backed expectancy survives unseen regimes and stress scenarios.
- **R.16 Separate security and live order qualification:** independent
  review and opt-in approval only after executable quotes, transaction
  reconciliation and stop controls are validated.

Never use essential living-expense funds as trading research capital.
A red/unknown gate is grounds to collect evidence or stop a hypothesis,
not to scale up its position size.


## CURRENT — DR.5–DR.8 Complete High-Cap Dip Reclaim Shadow Research

This update adds an independent **MODEL_ONLY** research pipeline.
No real transactions, signing, wallets, buy/sell recommendations,
verified fills, or genuine paper execution quotes are created.

### DR.5 — Model-Only Paper Execution & Exit Intelligence

Each DR.4 structural hypothesis has a separate hypothetical $1,000
research ledger and $50 stake. A confirmation is never treated as a fill
on that event. An entry scenario is attempted only on the NEXT
distinct, covered, healthy trade, within 20 seconds and the same
uninterrupted DR.1/DR.3 source segment. The existing execution.mjs
requires same-trade provider-reported canonical pool reserves and
fresh SOL/USD. If the evidence is absent, the entry is BLOCKED rather
than assigned a fabricated price.

Any modeled scenario is explicitly marked MODEL_ONLY; real execution
and sellability remain UNVERIFIED. The paper exit rules are:
- -12% observed FDV stop relative to the entry observation
- +25% FDV first target (hypothetical half-position exit)
- 15% trailing stop after that half exit
- 180-second max hold time, acted on only when later covered trades arrive
- Immediate modeled exit *attempt* after a critical observed rug-risk
  escalation, never a claim that the dangerous token is sellable

Exits must pass a fresh model quote using the SAME canonical pool as
the entry, with the same provider-reported reserve semantics. Missing
evidence never closes a position or creates "profit." Interruption,
restart or source drift makes an open position UNRESOLVED and leaves
its simulated cash stake inaccessible; no synthetic recovery occurs.
Stress scenarios model 50% of reported reserve and an additional
300 bps per side. No capital is shared with the baseline strategies.

To preserve scientific outcome denominators, the full DR.5 paper
ledger is capped. Once full, NEW scenarios are blocked instead of
silently deleting older closed outcomes. The atomic checkpoint is
.data/dip-paper-models.json, separate from all baseline accounts.

### DR.6 — Independent Trading Research Dashboard

The DIP RECLAIM panel now includes:
- Three independently tracked hypothetical accounts with cash,
  blocked, open, completed, and unresolved positions
- Latest model-only positions and exact source closure reasons
- DR.7 complete-entry-plus-exit modeled research comparisons
- DR.8 locked forward validation, sample gate failures and drift
- Read-only JSON/CSV exports, compact dark single-screen layout

There are NO trade-entry buttons or execution permissions.

### DR.7 — Comparative Strategy Research

For each separate entry model, DR.7 reports:
- Complete MODEL_ONLY closed subset count, mean/median modeled P&L,
  stress net, win rate, profit factor and modeled drawdown
- Deterministic bootstrap ranges, maximum-winner dependence,
  exclusion counts and three chronological folds
- Model-to-model episode-matched comparisons, labeled selection-biased

Unresolved, unverified, open or blocked positions are excluded from
profit calculations and shown as exclusions; modeled results are NOT
a validated strategy, verified profits, or an unbiased sample. No
claim of statistical independence or real-market execution.

### DR.8 — Prospective Forward Validation

A registration fingerprint freezes DR.5 paper/exit rules, DR.4
entry-model rules, source rules and validation gates at the moment
DR.8 begins. ONLY subsequent events count. Restarts preserve the
same fingerprint and audit cursor; altered rules or a missing audit
event quarantine the entire cohort. There is NO backfill of past
closed wins into the new validation period.

Per model, gate requirements include:
- At least 50 fully modeled CLOSED positions
- At least 12 distinct UTC entry dates
- At least 70% hypothetical model-entry evidence coverage
- At most 5% of model entries unresolved
- At most 15% drawdown in the hypothetical account
- Positive stress mean, positive lower stress bootstrap bound,
  and positive mean outcomes across all three chronological folds

Until gates pass, the status is COLLECTING_FORWARD_DATA or
NO_PROFITABLE_MODEL_EDGE_ESTABLISHED. Even if they pass, the highest
status is RESEARCH_QUALIFIED_MODEL_ONLY, NEVER LIVE TRADING APPROVED.

On any corrupted or irreconcilable DR.5 checkpoint, DR.8 is
QUARANTINED. Neither evidence gaps nor hypothetical models can
guarantee an actual sell, rug safety, execution costs, or live profits.

### Setup, tests, and exports

After pulling new code:
    npm.cmd test
    npm.cmd start

For the independent status APIs:
    GET /api/dip-paper
    GET /api/dip-paper?format=csv
    GET /api/dip-research-analysis
    GET /api/dip-research-analysis?format=csv
    GET /api/dip-forward-validation
    GET /api/dip-forward-validation?format=csv

PowerShell:
    $p = Invoke-RestMethod http://127.0.0.1:8787/api/dip-paper
    $r = Invoke-RestMethod http://127.0.0.1:8787/api/dip-research-analysis
    $v = Invoke-RestMethod http://127.0.0.1:8787/api/dip-forward-validation
    $p.metrics
    $r.models | Select-Object model,closed,meanNetUsd,meanStressNetUsd
    $v.models.FLOW_RECLAIM.gates

Configuration:
    DIP_PAPER_ENABLED=1
    DIP_PAPER_STARTING_USD=1000
    DIP_PAPER_STAKE_USD=50
    DIP_PAPER_STOP_LOSS_PCT=12
    DIP_PAPER_TARGET_PCT=25
    DIP_PAPER_TRAILING_PCT=15
    DIP_FORWARD_ENABLED=1
    DIP_FORWARD_MIN_CLOSED=50
    DIP_FORWARD_MIN_DAYS=12

These are predefined research assumptions, NOT proven optimized
values. Read-only review is safe; full regression tests must pass
before trusting any numerical research output. Real-money
execution requires a separate security, ownership, quoting,
routing, fill verification and compliance review.

## CURRENT — DR.4 Advanced Entry Confirmation Research

**DR.4 is IMPLEMENTED as an independent read-only confirmation LAB.**
It does NOT create paper entries, real swaps, wallet orders, trading
recommendations, performance results, validated edge claims or
risk approvals. The First Alert and Selective 2.0 / 2.1 account paths
are unchanged.

The three predefined hypothesis cohorts are:

1. FLOW_RECLAIM: a DR.3 confirmed price + buy-flow reclaim is
   first observed. This initial receipt is *NOT* a paper fill.
2. RETEST_BOUNCE: a distinct later covered trade touches within
   a -6%/+3% band around the prior reclaim; further distinct
   buy observations from at least two addresses and at least a
   +1% recovery above the first touched price confirm the observed
   retest. No inferred price path and no same-trade confirmation.
3. CONTINUATION_BREAK: later confirmed covered trades show a price
   at least +5% above the original reclaim but no more than +12%,
   with at least two separately observed buyer-address strings
   following the reclaim. Beyond the chase cap is NOT silently
   regarded as a valid earlier entry.

Research screens: initial observed FDV >= $15K and <= $250K;
DR.3 pullback depth 10-30%; an already observed, causally current
DR.3 reclaim. Structural screens and all risk outcomes are
stored separately, so an apparently attractive structure is
never falsely certified safe.

DR.2 risk as-of each observation is FROZEN: active mint/freeze
or restrictive token controls are recorded as critical flags;
missing ownership data, off-feed creator activity, and absent
actual executable sell routing remain UNKNOWN. No risk state
ever switches entryApproved or executableSellVerified to true.
No retrospective risk upgrade, no historical backfill.

After a new low, collapse, DR.3 episode closure, source
coverage gap, long receive gap, or collector restart, the
models are invalidated, closed or interrupted with a
journaled reason. Observation records do not become fills
or P&L when a later rally occurs. Event counts are NOT win rates.

Files: dip-entry-research.mjs with atomic checkpoint
.data/dip-entry-research.json. Journal receipt events:
dip_entry_research_proposed, dip_entry_model_observed,
dip_entry_retest_touched and dip_entry_group_closed.
Bounded memory/event retention and independent reset safeguards.

New compact DR.4 panel in DIP RECLAIM with per-cohort counts,
rug warnings, active research groups, source timing and CSV export.

Read-only API endpoints:
    GET /api/dip-entry-research
    GET /api/dip-entry-research?mint=<MINT_ADDRESS>
    GET /api/dip-entry-research?format=csv

Configuration (.env):
    DIP_ENTRY_RESEARCH_ENABLED=1
    DIP_ENTRY_RESEARCH_MIN_DEPTH_PCT=10
    DIP_ENTRY_RESEARCH_MAX_DEPTH_PCT=30
    DIP_ENTRY_RESEARCH_WINDOW_MS=90000
    DIP_ENTRY_RESEARCH_BREAKOUT_PCT=5
    DIP_ENTRY_RESEARCH_MAX_CHASE_PCT=12

PowerShell verification:
    npm.cmd test
    npm.cmd start
    $s = Invoke-RestMethod http://127.0.0.1:8787/api/dip-entry-research
    $s.counts
    $s.groups | Select-Object -First 5 mint,status,structuralScreen,riskAtReclaim

Next: DR.5 paper execution and exits, requiring a separate
verification of real route quotes and costs. Until then,
every DR.4 structural model is OBSERVE_ONLY, no orders.

## CURRENT — DR.3 Advanced Pullback Pattern Recognition

**DR.3 is an observational, forward-only research engine.**
It does not make Dip Reclaim paper trades, generate an executable buy
signal, or change First Alert / Selective 2.0 / 2.1 decisions.

The new dip-structure.mjs uses ONLY accepted, confirmed, feed-healthy
DR.1 trade receipts and their observed FDV. It never fills missing
candles, guesses highs/lows between messages, or looks ahead to
subsequent trades when classifying a current state.

Observed stages:
1. OBSERVING: high-cap momentum not yet demonstrated from a real past
   observed low. A token first seen above $15K is NOT automatically an
   impulse and carries no inference about the unseen price path.
2. IMPULSE_OBSERVED: at least 20% rise from an earlier segment low,
   high >= $15K and at least three distinct received trade observations
   over a positive time span.
3. PULLBACK_OBSERVED: >=10% decline from an observed impulse peak.
   Research milestones at 10%, 15%, 20%, and 30% are each journaled
   once per episode; a 29% dip does not count as a 30% dip.
4. STABILIZING_PRICE: >=2% rebound from the latest observed dip low,
   at least three distinct later covered trades and at least 600 ms.
   This is descriptive price action, NOT proof sellers are exhausted.
5. RECLAIM_FLOW_OBSERVED: after previous stabilization, the observed
   rebound reaches >=6% and later covered buy-flow includes at least
   three trades, two distinct buyer-address strings, complete observed
   SOL sizes and at least 1.2x buy/sell volume. This is not a buy
   recommendation, rug clearance or executable fill.
6. COLLAPSE_RISK: decline reaches >=50% from an observed peak. This
   terminates the previous episode instead of presenting a dip entry.
7. INTERRUPTED: loss of source coverage, receive-time gap or collector
   restart. This terminates an unfinished episode without inventing a
   low, high or successful recovery.

These values are *predefined candidate research thresholds*, not
empirically optimized. The Sell-Flow Weakening indicator compares
received sell volume before and after a dip low; reduced observed sell
SOL cannot establish true seller exhaustion because off-feed sales and
unlinked wallets may be missing.

New independent checkpoint: .data/dip-structure.json.
Recorded events: dip_impulse_observed, dip_pullback_observed,
dip_depth_observed, dip_price_stabilization_observed,
dip_reclaim_observed, dip_reclaim_later_invalidated,
dip_collapse_risk_observed, dip_episode_closed and
dip_price_segment_interrupted. Each event freezes the DR.2 risk
status *known when that event was recorded*, if available. Missing
risk data is INCOMPLETE, never safe. No historical backfill.

The Dip Reclaim panel now includes ADVANCED PULLBACK RECOGNITION:
active pattern stages, depth milestone counts, recent events, source
interruption counts, and an export.

Read-only API:
    GET /api/dip-structure
    GET /api/dip-structure?mint=<MINT_ADDRESS>
    GET /api/dip-structure?format=csv

Research configuration in .env:
    DIP_STRUCTURE_ENABLED=1
    DIP_STRUCTURE_MIN_IMPULSE_PCT=20
    DIP_STRUCTURE_STABILIZATION_BOUNCE_PCT=2
    DIP_STRUCTURE_RECLAIM_BOUNCE_PCT=6
    DIP_STRUCTURE_COLLAPSE_PCT=50

PowerShell verification:
    npm.cmd test
    npm.cmd start
    $s = Invoke-RestMethod http://127.0.0.1:8787/api/dip-structure
    $s.counts
    $s.tokens | Select-Object -First 10 mint,stage,lastFdvUsd,activeEpisode

Important: No real Dip Reclaim entry/exits are built in DR.3.
No claimed profitable strategy, verified rug safety or execution.
DR.4 Entry Confirmation Research will compare alternative
after-reclaim entry definitions without changing baseline accounts.

## CURRENT — DR.2 Advanced Rug Risk Intelligence (read-only research)

**DR.2 is implemented independently of First Alert and Selective 2.0 /
2.1. It never approves Dip Reclaim entries.** These checks are
descriptive evidence, not a validated rug-pull probability or proof of
safe trading.

A new Rug Risk Intelligence pane is in the existing Dip Reclaim section.
It shows HIGH_RISK, CAUTION, INCOMPLETE, or NO_CRITICAL_FLAGS_OBSERVED
based on *what was observed*. A no-flags result is NEVER an approval.

New read-only components:
- onchain-risk-provider.mjs: optional, bounded HTTPS Solana JSON-RPC
  getAccountInfo (mint/freeze authority and parsed Token-2022 extensions),
  getTokenSupply, and getTokenLargestAccounts. Unsupported mint parsing,
  missing data, or unavailable RPC are UNKNOWN, not safe.
- rug-risk-intelligence.mjs: examines exact observed launch-creator
  address selling, last-minute covered trades, token authority hazards,
  top token-account concentration and hypothetical $50 sell impact.
  Selling pressure is an observed indicator, not proof of fraud.
- execution.mjs integration: uses provider-reported same-trade canonical
  pool reserves as MODEL_ONLY scenarios. These DO NOT establish a
  permitted sell route or executable swap quote.
- Separate atomic checkpoint: .data/rug-risk-intelligence.json
  and append-only journal receipts of type rug_risk_snapshot.
- Forward observation: no backfill of old token outcomes or guesses
  about events during feed gaps. Restart clears recent trade/pool
  continuity. RPC polling is capped, one in-flight scan at a time,
  with cached receipts and recheck delays.

Important limits:
- getTokenLargestAccounts lists up to 20 TOKEN ACCOUNT addresses, not
  independent beneficial owners. Pool, vault or custody balances are
  not identified/excluded. Related-wallet tracing is NOT present.
- Token-2022 extensions that RPC cannot parse remain UNKNOWN. A
  verified mint has not thereby been verified safe to transfer/sell.
- No authority, holder, liquidity or flow observation can certify safety,
  prevent insider dumps, or guarantee an exit.
- Public HTTPS RPC endpoints may throttle/429. The app retains partial
  evidence instead of inventing a missing source.

To enable real RPC reads, set in your local .env:
    RUG_RISK_ENABLED=1
    RUG_RISK_RPC_URL=https://api.mainnet-beta.solana.com
    RUG_RISK_RPC_MAX_SCANS_PER_HOUR=90
    RUG_RISK_RPC_RECHECK_MS=180000

Without a configured RPC endpoint, creator sell / modeled liquidity
evidence can still accumulate, but mint authorities and holders remain
UNKNOWN. Never send private RPC credentials or .env in support exports.

Read-only API:
    GET /api/rug-risk
    GET /api/rug-risk?mint=<MINT_ADDRESS>
    GET /api/rug-risk?format=csv

Local commands:
    npm.cmd test
    npm.cmd start

PowerShell verification:
    $s = Invoke-RestMethod http://127.0.0.1:8787/api/rug-risk
    $s.counts
    $s.records | Select-Object -First 10 mint,riskStatus,riskFlags,cautions,unknowns

Next planned phase is DR.3 Pullback Pattern Recognition. Beneficial-owner
tracing, verified pool ownership and actual sell-route simulation remain
unresolved prerequisites to considering any real-money deployment.

## CURRENT — DR.1 Advanced Dip Reclaim High-Cap Discovery (research only)

**This phase does NOT implement dip entry/exit signals or rug-risk
clearance.** The new Dip Reclaim panel observes incoming PumpDev token
trades across these FDV bands: **$15K, $30K, $60K, $100K+**.

The DR.1 engine `dip-discovery.mjs` keeps an independent atomic
checkpoint at `.data/dip-discovery.json` and journals causal
`dip_first_above_threshold` and `dip_milestone_crossed` events.

- **A verified crossing needs TWO distinct covered, USD-quote-fresh
  received trades, one below and the next at/above the threshold, inside
  the SAME uninterrupted subscription segment.** A first observed $75K
  price does not prove a 15K, 30K or 60K crossing.
- After provider gaps, disconnects, collector restarts, stale FX or a
  long interval without received trades, segment peaks and lows reset.
  The UI never fabricates a continuous dip across an unknown period.
- Segment peak-to-last drawdown is **descriptive price movement only**;
  it is not an entry recommendation and does not imply safe liquidity.
- DR.1 allocates **at most one optional research subscription** by
  default, within the existing `MAX_TRACKED_TOKENS`. Open/pending
  positions, the fresh-launch reserve and existing pin headroom are
  considered first. If capacity is exhausted, high-cap discovery waits.
- High-cap candidates come from fresh already-covered trades. The
  existing First Alert and Selective 2.0/2.1 signals, paper ledgers,
  exits and account balances are not modified.
- No external holder/authority RPC, liquidity checks, wallet links,
  or risk-scored rug detection has been built yet (DR.2).

Research configuration in your local `.env`:

```ini
DIP_DISCOVERY_ENABLED=1
DIP_DISCOVERY_SLOTS=1
DIP_DISCOVERY_MONITOR_MS=720000
DIP_DISCOVERY_FRESH_MS=90000
```

To avoid ANY additional high-cap subscription competition, set
`DIP_DISCOVERY_SLOTS=0`, leaving passive observation of already
subscribed tokens enabled.

API: `GET /api/dip-discovery`; CSV export:
`GET /api/dip-discovery?format=csv`. The dashboard has a collapsible
**Dip Reclaim 15K–100K+** research panel and navigation shortcut.

The data contract is explicit: observed cap is FDV, not liquid market
depth, and no simulated fill can be treated as executable. A recovering
token can still be a rug pull, coordinated dump, or thin-liquidity trap.

Tests: `npm.cmd test`. Next planned update: **DR.2 On-Chain Rug Risk
Intelligence**, subject to available verified RPC/indexer evidence.



**Research-only** Solana/Pump.fun token monitoring with three distinct live lists: **Launches**, **Subscriptions**, and **Entries**. No wallet, orders, or execution keys.

## CURRENT — Original First Alert restored (pre-Sniper rules)

**New First Alert paper signals once again come from the original focused
Entry Watch**, shared with Selective 2.0 and Selective 2.1. The separate
$4K–$6.9K sniper discovery/signal from PR #23 is retired.

- **Alert band:** controlled by `FOCUS_ENTRY_MIN_USD=6000` and
  `FOCUS_ENTRY_MAX_USD=10000` (estimated FDV). The new paper entry is at
  the **next distinct received trade** within `FIRST_ALERT_ENTRY_TIMEOUT_MS=10000`.
  As in the pre-Sniper baseline, there is **no $6,900 entry-price ceiling**:
  a price jump after the signal may yield a much higher simulated entry.
- **Exits:** the first observed sell or a price strictly below entry
  produces a full-position `EXIT_INTENT`; a **later distinct received
  trade** supplies the proxy exit. The Sniper +8%/6s forced exits do not
  apply to NEW positions.
- **Account protection:** the independent First Alert $1,000 paper
  account retains $50 stake and funding/pool-impact checks. Selective 2.0
  and original restored Selective 2.1 remain unchanged. Account balances
  and trade histories are **not reset**.
- **Historical compatibility:** an already-saved Sniper OPEN position
  keeps its `ruleSnapshot` and exits under its original saved rules.
  Existing historical records and Sniper audit metrics remain available.
  `FIRST_ALERT_SNIPER_*` flags in a stale local `.env` are now **ignored**.
- **Research only:** no wallet, orders, executable fills or guaranteed
  losses/profits; sentiment does not gate strategies.

```ini
FOCUS_MODE=1
FOCUS_ENTRY_MIN_USD=6000
FOCUS_ENTRY_MAX_USD=10000
FIRST_ALERT_PAPER_ENABLED=1
FIRST_ALERT_ENTRY_TIMEOUT_MS=10000
FIRST_ALERT_ACCOUNT_ENABLED=1
FIRST_ALERT_ACCOUNT_STARTING_USD=1000
FIRST_ALERT_ACCOUNT_ENTRY_USD=50
```

After restart, verify:

```powershell
$s=Invoke-RestMethod http://127.0.0.1:8787/api/state
$s.focus.firstAlert | ConvertTo-Json -Depth 5
$s.focus.selectiveV21 | ConvertTo-Json -Depth 5
$s.paperAccountFirstAlert
$s.paperAccountV21
```

Expected: `focus.firstAlert.strategyMode="BASELINE"`,
`focus.firstAlert.sniperEnabled=false`,
`focus.firstAlert.entryTimeoutMs=10000`,
`focus.entryMinUsd=6000`, `focus.entryMaxUsd=10000`,
`focus.selectiveV21.profile="ORIGINAL_2_1_RESTORED"`.
No account/data reset is required.

## CURRENT — First Alert name-bias forward research (paper only)

This independent experiment keeps original First Alert, Selective 2.0,
Selective 2.1, and their historical paper balances completely unchanged.

Four cohorts are compared from newly observed original First Alert signals:

- **Control:** the original First Alert funded $50 paper strategy, unmodified.
- **Name History:** admit only if an earlier original First Alert closed as
  a winner under the same normalized token name.
- **5% Chase Limit:** admit the same signal but cancel the first eligible
  future paper-entry trade when FDV is more than 5% above signal FDV.
- **Combined:** require earlier same-name winner and avoid a creator with
  2+ previously CLOSED losing original trades and zero prior wins; then
  apply the same 5% chase cap. Creator veto is exploratory, not proven.

Each experimental cohort receives its own independent $1,000/$50 virtual
paper account. Decisions save frozen prior name/creator trade counts at the
signal. An original trade closing at or after the signal is excluded.
Closed old trades are NOT imported into this forward-only study on startup.
Evidence therefore needs new original First Alert winners before the
name-based variants can enter; this cold start is intentional.

Original first-sell/below-entry exit-intent and next-observed-trade proxy
fill rules are reused. No new provider subscriptions, wallets or orders
are created. Missing trade coverage can leave the paper exits unresolved.

The dashboard reports paper P&L, counts, win rates, filtered decisions,
missed baseline winners and avoided baseline losers. Paired results compare
only CLOSED positions of the same mint. FDV proxy P&L is NOT verified swap
P&L; realized-only drawdown ignores intratrade risk. Low sample sizes,
repeated-name families and changing market regimes can invalidate a signal.

The experiment checkpoint is separate from all original ledgers:
.data/first-alert-filter-study.json. A corrupted checkpoint pauses the
study instead of resetting or overwriting the evidence.

Settings in .env:
- FIRST_ALERT_STUDY_ENABLED=1
- FIRST_ALERT_STUDY_MAX_CHASE_PCT=0.05
- FIRST_ALERT_STUDY_CREATOR_LOSS_VETO_MIN=2

Read-only API: /api/first-alert-study
CSV: /api/first-alert-study?format=csv (every decision, not just recent rows)
No reset is needed. Leave the original strategy unchanged until sufficient
fresh trades and missed-runner risk support a reliable comparison.

## Phase D + E — Sentiment strategy comparison and forward validation

**Research only; strategy rules remain unchanged.** The existing Phase B
BULLISH / BEARISH / TRANSITION / UNKNOWN classification is now frozen
in every newly recorded focused Entry Watch signal. Each new original
First Alert, Selective 2.0 and Selective 2.1 position saves its own
immutable `sentimentAtSignal` field in its existing paper ledger.
Retired historical positions are **never** relabeled to fit hindsight.

### Phase D: causal strategy cohorts

A classified tag requires Phase B to be eligible, previously observed
(as-of <= signal timestamp), at most 15 seconds old, and from a healthy
trade feed without known incomplete journal/buffer evidence. Anything
else is tagged `UNKNOWN`; UNKNOWN is **not** bearish.

The new **Sentiment × Strategy Research** dashboard section reports
each strategy separately for BULLISH / BEARISH / TRANSITION / UNKNOWN.
It includes signal counts, closed win rates, FDV-proxy P&L, mean
paper return normalized by *each position's stake*, maximum sequential
closed-only drawdown in stake multiples, and 2× observed runner capture.
Runner capture means a covered paper price path was seen to reach 2×
entry FDV **during the open position**, then the paper trade closed
profitably; it does not mean executable liquidity or full profit capture.

- `GET /api/market-sentiment/study`: full read-only by-regime report,
  legacy/invalid tag counts and chronological validation.
- `GET /api/market-sentiment/study?format=csv`: all regime cohort totals.
- `GET /api/market-sentiment/study?format=csv&scope=decisions`:
  every individual tagged strategy position with its frozen signal
  time, Phase B source time, classification, score and paper outcome.
- `GET /api/trades?strategy=firstAlert&format=csv`: original trade
  exports now include the frozen sentiment fields too.

### Phase E: replay and independent forward check

```powershell
npm.cmd run sentiment:replay
npm.cmd run sentiment:replay -- --strict
```

This command reads the local `.data/journal` and three saved paper
ledgers **without altering files** or contacting PumpDev. It validates
journal order, missing/duplicated sequences, tag creation timestamps,
source times, and non-trading flags. The existing 2.5-second live
sentiment timer and its hysteresis are not reconstructed exactly from
the journal, so replay checks **causal correctness**, not identical
live sentiment scores at arbitrary retrospective timestamps.

For new tagged signals, a fixed chronological split compares the first
60% (discovery) to the final 40% (holdout). A holdout is marked only
`DESCRIPTIVE_HOLDOUT_ONLY` when it contains at least 30 closed trades
and at least 10 closes in **two different known regimes**. It is not
a significance test or a profitable-edge certification.

**Limitations:** the feed observes a selectively subscribed subset, not
all Pump.fun activity. Open losses, trade gaps, unrealistic swap
liquidity, paper slippage and market regime changes can invalidate
apparent profits. None of this controls or recommends actual trades.

## Phase B acceptance verification — the original market sentiment roadmap

This follow-up verifies **Phase B = Sentiment Intelligence**, not a
new entry strategy experiment. It is a read-only refinement of
`market-sentiment.mjs` and its synthetic tests; First Alert,
the original Selective 2.1, both $1K paper accounts and the compact
dashboard are deliberately untouched.

**Acceptance criteria and evidence:**

- **Rolling 1m/3m/5m metrics:** compute only from Phase A's covered,
  deduplicated, fresh-SOL/USD trades received at or before the
  evaluation timestamp and after the current process session began.
  Expose buy/sell SOL, number of covered trades, distinct wallets,
  active tokens, net flow and 1m-vs-5m momentum.
- **Score 0–100:** weighted buy pressure, breadth, observed $10K
  crossings, later $20K continuation, within-segment observed
  drawdowns, and acceleration. These are provisional, *not trained*
  financial forecasts. The factors and their weights are exposed.
- **Confidence and regime:** at least ten covered trades across at
  least three tokens, three observed buyers, one SOL of volume,
  recent covered observations, a healthy feed, and complete retained
  journal/buffer evidence. Otherwise the regime is `UNKNOWN`,
  **not BEARISH**. Confirm BULLISH, BEARISH or TRANSITION only
  after three new qualifying observations across a ten-second dwell;
  hysteresis resists threshold flicker.
- **Synthetic validation:** tests explicitly classify sustained
  buy-dominant conditions as BULLISH, sell-and-collapse conditions
  as BEARISH, balanced conditions as TRANSITION, and thin or
  unverified samples as UNKNOWN. Tests also reject future-dated
  $10K/$20K crossing data, unconfirmed transactions, stale quotes,
  and mistaken HIGH confidence when older actively monitored tokens
  have known coverage gaps.
- **Trading isolation:** sentiment `entryGate=false` and
  `controlsTrading=false`; it has no input into sniper or Selective
  2.1 entries, exits or balances. Phase C dashboard remains compact,
  and Phases D (regime-tagged strategy comparison) and E (forward
  replay validation) remain distinct future work.

Provider completeness remains **unverified** even when confidence
is HIGH *within the received sample*. No sentiment score is proof
of an executable, profitable trade.

## Phase B — Research sentiment and compact command-center UI

**Phase B is now a visible, compact monitor above the three main token
columns**, not an oversized standalone landing page. The permanent
asset inspector and both footers **below the three token columns are
removed**; click any token to open its detail in a fixed side drawer,
and close it with Close, Escape, or the backdrop. The saved trade
history remains available inside the compact First Alert, Selective
2.0, and restored Selective 2.1 strategy cards.

Phase B reads only **Phase A's already received, confirmed, deduplicated
trade samples**, not First Alert P&L, 2.1 P&L, strategy entry decisions,
historical future outcomes, or unsampled Pump.fun market data.

- Research sentiment score from 0–100, with observed 3-minute buy SOL
  share (32% weight), breadth of buy-dominated tracked tokens (25%),
  observed price collapse avoidance (17%), $10K crossings (10%),
  distinct later $20K follow-through (8%), and 1m-vs-5m buy
  acceleration (8%). Unavailable factors are not fabricated.
  **These weights and bands are exploratory, not validated predictions.**
- Provisional bands: Bearish ≤35, Transition 36–64, Bullish ≥65.
  Hysteresis resists immediate regime switching at thresholds.
  The engine requires at least 3 new trade observations across
  a ≥10-second dwell period before confirming a new regime.
- **UNKNOWN / collecting data** when the feed is unhealthy,
  covered observations are stale, there are insufficient buyers,
  trades, volume, or tokens, the journal tail is incomplete, or
  buffer truncation undermines the sample. UNKNOWN is **not**
  a bearish trading recommendation. Confidence is LOW / MEDIUM /
  HIGH / INSUFFICIENT with coverage reasons shown.
- The compact dashboard displays the actual score, current confirmed
  regime, confidence, short observed timeline, momentum direction,
  per-window observed buy pressure, factor contributions and a short
  list of reasons if classification is unavailable. It is intentionally
  much smaller than Phase B's original mockup, so the three token
  lanes dominate the screen.
- The research regime resets to UNKNOWN on restart until fresh
  confirmed trade coverage is available. Only historical timeline
  points and last-known regime are restored as *history*.
  New observations do not retroactively reclassify previous entries.
- A new read-only endpoint `GET /api/market-sentiment` and
  `GET /api/state.marketSentiment` expose the same evidence,
  labeled `B_SENTIMENT_RESEARCH` with `entryGate:false` and
  `controlsTrading:false`. Confirmed transitions are journaled.
  A short timeline is persisted at `.data/market-sentiment.json`
  and retains only bounded scored points.
- All sentiment calculations are **research-only**. First Alert,
  Selective 2.0, original restored Selective 2.1, and Runner Hold
  retain their existing rules. First Alert and Selective 2.1 keep
  independent $1,000 virtual funded ledgers and $50 entries. No
  wallet integration, new provider subscriptions, or data reset.

To update: `git pull origin main`, restart using
`npm.cmd start`, and hard refresh the dashboard in your browser
with `Ctrl+Shift+R`. Verify with:

```powershell
$s = Invoke-RestMethod http://127.0.0.1:8787/api/state
$s.marketSentiment | Select-Object phase,regime,score,confidence,direction,entryGate,controlsTrading
Invoke-RestMethod http://127.0.0.1:8787/api/market-sentiment |
 ConvertTo-Json -Depth 8
```

Limitations: This reflects **the limited set of tokens and wallets
actually subscribed to**, not an exhaustive Pump.fun population.
A good score is not a reliably profitable trade or a forecast.
There is no verified real-order execution.

## Phase A — Market Sentiment research data foundation (current)

**Observation collection ONLY.** No sentiment score, bullish/bearish
regime, entry permission, risk multiplier, strategy restriction, or added
PumpDev subscription is activated by this update. The original
**Selective 2.1 direct/pullback** entries and the independent **First Alert
$1,000 / $50** and **Selective 2.1 $1,000 / $50** accounts are unchanged.

Every accepted PumpDev create / *deduplicated* normalized trade adds
receipt-time evidence to an isolated `MarketObservationLedger`:
- Actual launch time and confirmed trade-subscription segments.
- Buy/sell SOL flow, transaction counts, observed buyer diversity,
  and observed FDV from a **fresh** SOL/USD reference. Missing/stale
  exchange-rate or quote information becomes **unknown**, not a
  made-up $10K breakout.
- Price thresholds at $10K and $20K **only when two distinct
  received trades within one uninterrupted confirmed observation
  segment cross from below to above**. A first post-connection trade
  above threshold, or a jump across an unsubscribed period, does not
  count. A $10K→$20K continuation must be observed in the same segment.
- Rolling **1m / 3m / 5m** observed-launch and trade metrics,
  including explicit `knownGapLaunches`, sample truncation, and
  `evidenceStatus`. These are *not* market-wide statistics.
- Causal **1-minute, 3-minute and 5-minute launch-horizon outcome
  checkpoints** after each horizon closes. The underlying per-horizon
  aggregates accept trades only at or **before** that horizon, so a
  pump at 61 seconds cannot improve the stored one-minute outcome.
  Unmonitored launches have `INSUFFICIENT_COVERAGE` rather than
  inferred losing outcomes. Feed completeness cannot be guaranteed
  even with confirmed subscriptions.

**Durability**: The original append-only journal under
`.data/journal/YYYY-MM-DD.ndjson` remains the raw event source.
A new atomic, bounded `.data/market-observations.json` checkpoint
stores recent token state, 5-minute samples, cursor and counters.
On restart, Phase A alone replays raw launch/trade/coverage **and global
feed-health** events after the checkpoint's journal cursor, avoiding
double-counted replay rows. Continuity is forcibly broken after
restart; no thresholds are inferred across missing history. The
existing strategy, account and entry ledgers are never replayed by
the observation recovery code. Journal-tail ambiguity is flagged
`tailIncomplete` rather than concealed; bounded-memory evictions are
reported, while full raw journal evidence remains on disk.

**Read-only API**:

```powershell
# Compact summary: windows plus coverage and journal integrity
$s = Invoke-RestMethod http://127.0.0.1:8787/api/state
$s.marketObservations

# Summary + 100 recently observed launch outcomes, including
# prices, observed $10K/$20K crossings and 1/3/5m checkpoints
Invoke-RestMethod "http://127.0.0.1:8787/api/market-observations?limit=100" |
  ConvertTo-Json -Depth 20
```

Look for `phase: A_FOUNDATION`, `entryGate: false`,
`scoreEnabled: false`, `regimeEnabled: false`, and
`source: RECEIVED_PUMPDEV_TRADE_SAMPLE` in live mode. In
`--demo`, source is `SYNTHETIC_DEMO`, not real observed trades.

**Limitations**: Provider trade subscriptions are limited, and
coverage gaps, missed launches, token pruning, feed outages and
unverified SOL/USD conversions can bias the sample. This data
is for future **Phase B scoring and calibration**, not a claim
that the entire Pump.fun market is bullish or bearish. There is no
backfill of the previously unmeasured Phase A state from old trades.

## CURRENT: Selective 2.1 original rules restored (before PR #17/#18)

At the user's request, **new Selective 2.1 signals now use the original
pre-continuation / pre-early-scout behavior** from the version deployed
before PR #17. That earlier audit recorded 16 closed 2.1 paper trades
with +$23.79 observed-FDV proxy P&L on the dedicated $1,000 account;
that small historical sample is **not proof of a repeatable edge**.

- **First Alert signals only:** new Selective 2.1 watches start from a
  genuine First Alert signal in the original focused
  `FOCUS_ENTRY_MIN_USD=6000` to `FOCUS_ENTRY_MAX_USD=10000` band.
  Neither $3K-$6K independent early scouts nor $8K-$11K strong
  continuation signals can start new trades. The runtime **forces
  both lanes off**, even when an old local `.env` says `=1`.
- **Original direct setup:** after the alert, observe two different
  qualifying BUY trades separated by at least 350ms, within the
  original 5-second direct window and 12% observed FDV chase ceiling.
  Require fresh confirmed trade coverage, ≥0.75 SOL buying in three
  seconds, ≥0.2 SOL net buying, valid 3s price-history evidence,
  quality score ≥60, and no extreme ≥80% 3-second price spike.
- **Original second-chance recovery:** if direct entry is invalid,
  monitor a genuine 8%-35% observed decline and subsequent 4%-15%
  recovery from the recorded trough, with another pair of qualifying
  future BUY trades, within 25 seconds of the alert. No retroactive
  fill at a better earlier market cap.
- **Same account and exits:** the *existing*, independent Selective
  2.1 $1,000 / $50 funded virtual ledger remains intact. Five-percent
  protective triggers, partial at +20%, trail and max hold are
  unchanged. The trigger does **not** guarantee a fill or cap losses.
- **Historical/in-flight handling:** closed positions and OPEN
  positions retain saved histories and entry/exit snapshots. Any
  unfilled old independent early-scout WATCH/PENDING is cancelled
  without spending cash; a *later, genuine* First Alert can rearm
  its original defensive rules. Unfilled FIRST_ALERT candidates
  from the continuation era have their entry rules explicitly
  restored with a journal event. No reset or fabricated closes.
- The separately funded First Alert $1,000 / $50 account introduced
  in PR #19 is **unchanged**. Original Selective 2.0 and Runner Hold
  comparisons are unchanged.

```ini
FOCUS_MODE=1
FOCUS_ENTRY_MIN_USD=6000
FOCUS_ENTRY_MAX_USD=10000
SELECTIVE_V21_ENABLED=1
SELECTIVE_V21_MIN_BUY_SOL_3S=0.75
SELECTIVE_V21_MIN_QUALITY_SCORE=60
SELECTIVE_V21_DIRECT_WINDOW_MS=5000
SELECTIVE_V21_RECOVERY_WINDOW_MS=25000
SELECTIVE_V21_HARD_STOP_PCT=0.05
SELECTIVE_V21_FIRST_PROFIT_PCT=0.20
SELECTIVE_V21_FIRST_PROFIT_FRACTION=0.50
SELECTIVE_V21_EARLY_ENABLED=0
SELECTIVE_V21_CONTINUATION_ENABLED=0
PAPER_ACCOUNT_STARTING_USD=1000
PAPER_ACCOUNT_ENTRY_USD=50
```

Read the actual effective runtime mode from
`GET /api/state` → `focus.selectiveV21.profile =
"ORIGINAL_2_1_RESTORED"`, `focus.selectiveV21.early.enabled =
false`, and `focus.selectiveV21.continuation.enabled = false`.
Changing only `.env` without restarting does not change an active
engine. Account balances are preserved, not reinitialized.

## CURRENT: Independent First Alert $1,000 / $50 paper account

New First Alert entries allocate **exactly $50** from their own
**$1,000 virtual paper account**. This is **not** the Selective 2.1
account, and does not consume, replenish, or combine 2.1 funds.
First Alert's entry signal, immediate sell / below-entry exit triggers,
and next-distinct-observed-trade *proxy* fills are preserved. New
First Alert entries use the separate account stake, even if a legacy
`FIRST_ALERT_PAPER_STAKE_USD=100` remains in local `.env`.
The original Selective 2.0 has its own $100 comparison stake.

- Every new First Alert position is tagged `FIRST_ALERT_FUNDED_V1` in
  `.data/first-alert-positions.json` and the trade-history export.
  Historical untagged positions remain in history and performance
  comparisons but **do not consume** the new account's $1,000 or
  count toward its performance. Never fund past fills retroactively.
- Account cash is **reconstructed at every step** from the durable
  First Alert ledger, not a volatile in-memory counter. The next
  observed trade after the alert spends exactly $50 only if available
  cash is sufficient. Unfunded signals are CANCELLED with explicit
  `INSUFFICIENT_FIRST_ALERT_ACCOUNT_CASH` instead of creating a
  purchase. **Max 20 simultaneous $50 new entries initially**, with
  more possible only after observed exits credit their simulated proceeds.
- A sell or observed drop below entry is just `EXIT_INTENT`. Cash is
  credited only on a **later distinct received trade**, with modeled
  fixed 100 bps entry slippage, 100 bps exit slippage and 30 bps fees per
  side by default (controlled by shared `PAPER_*` variables). A
  disconnected feed, unobserved trade or manual dismissal can strand
  funds as OPEN or UNRESOLVED; no guaranteed stop fill or profit.
- The existing `execution.mjs` inspects canonical pool reserve
  evidence, calculates **hypothetical constant-product order impact
  and stress** only if that evidence is verified. For **funded** entries
  only, an impact estimate above the configured 10% cap cancels the
  simulated purchase. **Missing canonical reserves are UNVERIFIED**,
  not a claim of zero market impact. These are not actual routed orders
  or confirmed prices. Real costs may be materially worse.
- API `GET /api/state` exposes `paperAccountFirstAlert` and
  `paperAccountV21` **independently**. Each shows available cash,
  exposed $50 cost basis, unresolved cost, realized *FDV-proxy*
  P&L, unverified estimated equity, funded/legacy counts, and
  execution-quality diagnostics. The dashboard places both accounts
  next to each other. CSV includes `funding_mode` and
  `first_alert_account_funded` to avoid mixing cohorts.

Local `.env` after pulling the latest code (do not reset `.data`):

```ini
FOCUS_MODE=1
FOCUS_ENTRY_MIN_USD=6000
FOCUS_ENTRY_MAX_USD=10000
FIRST_ALERT_PAPER_ENABLED=1
FIRST_ALERT_ACCOUNT_ENABLED=1
FIRST_ALERT_ACCOUNT_STARTING_USD=1000
FIRST_ALERT_ACCOUNT_ENTRY_USD=50
FIRST_ALERT_ACCOUNT_MAX_MODELED_IMPACT_PCT=10
SELECTIVE_V21_ENABLED=1
PAPER_ACCOUNT_STARTING_USD=1000
PAPER_ACCOUNT_ENTRY_USD=50
```

**Interpretation:** Both account values are paper accounting exercises, not
USD held in an exchange or wallet. The normalized FDV unit-price proxy is
particularly unreliable on newly created meme tokens, and a real $50
market order might have a different price, large impact, or no executable
route at all. Pool impact models are **separate diagnostics** and cannot
prove that any entry or exit would actually have filled.

## HISTORICAL (INACTIVE): Selective 2.1 early-scout experiment ($3K–$6K FDV)

The following section documents an earlier superseded experiment.
The $3K-$6K scout is now **inactive** for new signals.

The previous $8K–$11K high-valuation STRONG_CONTINUATION entry is **retired
for new positions** in this release, even when a local `.env` still contains
`SELECTIVE_V21_CONTINUATION_ENABLED=1`. Historical positions and any active
positions continue using their saved `ruleSnapshot`, so there are no
invented exits and no account reset. Prior continuation behavior remains
documented below for audit history but is no longer the current strategy.

**Why a new signal is necessary:** First Alert and Selective 2.0 are deliberately
restricted by `FOCUS_ENTRY_MIN_USD=6000` and `FOCUS_ENTRY_MAX_USD=10000`.
Changing only the 2.1 FDV min does *not* allow early entries. 2.1 now
identifies a **separate causal early scout** using PumpDev trade observations
while tokens are actually $3K–$6K; this does NOT pin a First Alert, change
the baseline watch band, or fabricate a historical earlier buy.

An early scout needs:
- Confirmed observed trade coverage within 5 seconds of launch, zero
  known coverage gaps, a healthy feed, valid SOL/USD and no observed
  creator sell. Missing evidence fails closed.
- Within the first 20 seconds: FDV **$3K–$6K**, ≥0.75 SOL 3-second buying,
  ≥+0.35 SOL net buying, ≥3 buy transactions from ≥2 unique observed wallets;
  3-second sellers must be ≤40% of buying, 5-second largest buyer share ≤80%,
  and prior-observed 3-second FDV spike ≤70%.
- Minimum independently recorded quality score 58/100, and no already
  rejected/expired token. The qualifying observation is **WATCHING only**,
  never a paper purchase.
- Entry requires **two separate later qualifying BUY observations**, at
  least 180ms apart, with the last observed entry still between $3K–$6K
  and no more than 45% above the original early scout's FDV.
- The existing **$1,000 virtual account / $50 per accepted entry** remains
  unchanged. Stop triggers, partial exits, fees, and next-distinct-trade
  simulated exit proxies remain unchanged.
- An early candidate that did **not** buy may fall through to the old 2.1
  direct/pullback strategy **only when a real $6K–$10K First Alert is
  subsequently observed**. The transition itself is not a fill.
  Only one trade per token; original First Alert and Selective 2.0 remain
  separate unchanged baselines.

The dashboard labels new early trades `EARLY FLOW CONFIRMATION`; the
trade API, journal, CSV and replay retain signal origin and observed
entry evidence. There is no automatic wallet execution and no guarantee of
theoretical return. Early meme tokens can collapse faster than any stop.

Local `.env` for the new strategy:

```ini
FOCUS_MODE=1
FOCUS_ENTRY_MIN_USD=6000
FOCUS_ENTRY_MAX_USD=10000
SELECTIVE_V21_ENABLED=1
SELECTIVE_V21_EARLY_ENABLED=1
SELECTIVE_V21_EARLY_MIN_FDV_USD=3000
SELECTIVE_V21_EARLY_MAX_FDV_USD=6000
SELECTIVE_V21_EARLY_SIGNAL_WINDOW_MS=20000
SELECTIVE_V21_EARLY_MAX_WAIT_MS=12000
SELECTIVE_V21_EARLY_MIN_BUY_SOL_3S=0.75
SELECTIVE_V21_EARLY_MIN_NET_SOL_3S=0.35
SELECTIVE_V21_EARLY_MIN_BUYS_3S=3
SELECTIVE_V21_EARLY_MIN_BUYERS_3S=2
SELECTIVE_V21_EARLY_MAX_SELL_BUY_RATIO=0.40
SELECTIVE_V21_EARLY_MAX_WALLET_SHARE=0.80
SELECTIVE_V21_EARLY_MAX_SPIKE_PCT_3S=0.70
SELECTIVE_V21_EARLY_MIN_QUALITY=58
SELECTIVE_V21_EARLY_MAX_CHASE_PCT=0.45
SELECTIVE_V21_EARLY_CONFIRM_SPACING_MS=180
SELECTIVE_V21_CONTINUATION_ENABLED=0
PAPER_ACCOUNT_STARTING_USD=1000
PAPER_ACCOUNT_ENTRY_USD=50
```

**Evaluation:** Compare newly observed early entries with the original
6K–10K baselines on the same live sessions. Track entry FDV, skipped
early scouts, max observed FDV after alert, tail losses, realized
paper P&L, actual account cash, and feed-gap uncertainty separately.
Earlier entry may increase risk or lose money; it is not a proven edge.

### Superseded history: $8K–$11K continuation experiment

## Selective 2.1 update — high-volume continuation around $10K FDV

The original **12% chase limit is unchanged** for normal DIRECT_CONFIRMATION
entries. A new, separately gated `STRONG_CONTINUATION` entry mode can
paper-buy a rapidly growing token near $10K FDV, even when it has risen
far beyond the initial alert, *without waiting for a pullback*.

The continuation exception requires **all** of the following from
*received* trade observations (not a retroactive candle or quoted fill):

- An existing valid First Alert signal with confirmed, fresh trade coverage
  and a usable SOL/USD quote, within 25 seconds of that original alert.
- **$8,000–$11,000 observed FDV**, no entry once price exceeds $11,000.
- In the latest 3 seconds, **≥1.50 SOL buy volume**, **≥+0.80 SOL net
  flow**, **≥4 buy transactions**, and **≥3 distinct observed buyer wallets**.
- Observed 3s selling volume ≤35% of buying, largest observed 5s buyer
  wallet share ≤80%, price-history evidence, and adjusted quality ≥65/100.
- **Two distinct eligible BUY observations**, at least 120 ms apart;
  an intervening sell or weakening data resets confirmation.
- A valid $50 allocation from the same dedicated $1,000 Selective 2.1
  virtual account. No additional entry if the mint is already opened.

For this strict continuation lane only, the *quality score* excludes its
automatic large-spike penalty **but does not ignore the spike or relax
the stronger flow gates**. Both raw and adjusted scores are saved.
An observed $10K candidate without full confirmation is a watched or
screened-out candidate, not a simulated purchase. Trades at $12K–$20K
are never backfilled at $10K. All existing exit rules and First Alert/
Selective 2.0 baselines remain unchanged.

The dashboard, read-only `/api/trades?strategy=selectiveV21`, and CSV
now display the entry mode, rule-set version, buy-flow evidence, and
continuation screen reasons. Pending positions created under earlier
snapshots retain their original rules, while new signals use the
continuation snapshot.

Add to your **local `.env`** and restart:

```ini
SELECTIVE_V21_CONTINUATION_ENABLED=1
SELECTIVE_V21_CONTINUATION_MIN_FDV_USD=8000
SELECTIVE_V21_CONTINUATION_MAX_FDV_USD=11000
SELECTIVE_V21_CONTINUATION_WINDOW_MS=25000
SELECTIVE_V21_CONTINUATION_MIN_BUY_SOL_3S=1.50
SELECTIVE_V21_CONTINUATION_MIN_NET_BUY_SOL_3S=0.80
SELECTIVE_V21_CONTINUATION_MIN_BUYS_3S=4
SELECTIVE_V21_CONTINUATION_MIN_BUYERS_3S=3
SELECTIVE_V21_CONTINUATION_MAX_SELL_BUY_RATIO=0.35
SELECTIVE_V21_CONTINUATION_MAX_WALLET_SHARE=0.80
SELECTIVE_V21_CONTINUATION_MIN_QUALITY=65
SELECTIVE_V21_CONTINUATION_CONFIRM_SPACING_MS=120
```

These conservative initial continuation thresholds are research
hypotheses, **not validated profitability or executable liquidity**.
Compare runner-capture %, realized proxy P&L, largest losses, uncertain
coverage, and missed winners on future fresh events.

## Selective First Alert 2.1 — funded paper experiment

The dashboard compares the same new First Alert candidates in three completely
separate ledgers: **Original First Alert**, **Selective First Alert 2.0**
(*unchanged*), and **Selective First Alert 2.1** (*new*). Runner Hold remains
a separate read-only exit comparator. The original and 2.0 logic and historical
results were not altered.

### Dedicated $1,000 paper account — $50 per entry

- `PAPER_ACCOUNT_STARTING_USD=1000` and `PAPER_ACCOUNT_ENTRY_USD=50`.
- The account belongs to 2.1 alone. It starts with **$1,000 virtual cash**,
  deducts exactly **$50** only on an accepted simulated **OPEN**, and refunds
  **only the observed later trade's proxy proceeds** after a recorded exit.
- A paper `EXIT_INTENT` is not a fill or cash refund. Partial exits credit
  only their fraction; `UNRESOLVED` remains reserved, even after restart.
- Every displayed balance and completed P&L is deterministically recomputed
  from the independently persisted `.data/selective-v21-positions.json`.
  No double spend, fabricated fill, or mixing with other strategy accounts.
- With no exits, at most **20 concurrent $50 entries** can be afforded.
  Losses reduce purchasing power; wins can increase it. The virtual account
  is **not a live exchange balance**, and estimated equity is marked unknown
  when unsold positions lack usable prices.

### Causal Selective First Alert 2.1 screening

1. Keep the original FIRST ALERT event unchanged. Score the signal using
   trade-feed completeness, 3s SOL buying and net flow, buy frequency, observed
   wallet breadth/concentration, sell pressure and recent price spikes.
   Score is an **explainable research ranking**, NOT a probability of success.
2. Direct entry needs **two future observed BUY trades**, spaced at least
   **350 ms**, with fresh stream, 3s SOL volume of at least **0.75 SOL**,
   positive net flow and **quality ≥60/100**, below the chase/spike limits,
   within 5s of the original alert. Never trade the alert observation.
3. If the token spikes, sells or exceeds the chase limit, keep it in
   `WATCHING` for up to 25s. A real **8%–35% pullback**, followed by a
   **≥4% observed reclaim**, no more than 15% above the observed trough,
   sustained buy pressure and two future time-separated BUY ticks may
   qualify a **second-chance paper entry**. No simulated trough fill.
4. Independent 2.1 exit experiments: observed 5% FDV loss trigger, sell
   pressure, weak flow, trailing 10% after +15%, 45s max hold; first
   profit objective +20% triggers a **50% partial exit intent**.
   Every exit requires a **new distinct observed trade** for its FDV proxy.
   A 5% stop trigger **does not cap actual or proxy loss**.
5. Every accepted, screened, cancelled, second-chance, partial-exit and
   closed result is available in dedicated ledgers, journal, replay,
   `/api/state`, `/api/trades?strategy=selectiveV21`, CSV, and dashboard.
   Rejected candidates keep subsequent observed peaks only while monitored;
   lack of coverage is **unknown**, not zero runner probability.

### Fixed observability

- Original `.env` focus mode and 2.1 account settings override stale PowerShell
  inherited environment variables when provided locally. A conflict name
  (never a secret value) appears in `/api/state.config.overriddenShellSettings`.
- Market pulse uses ledger `buys+sells` rather than nonexistent
  `totals.count`. The observed $10K crossing requires two sequential
  genuinely observed trade valuations. Any data gap invalidates a claim that
  a whole market cycle was captured.

### Local configuration

```ini
FOCUS_MODE=1
FOCUS_ENTRY_MIN_USD=6000
FOCUS_ENTRY_MAX_USD=10000
FIRST_ALERT_PAPER_ENABLED=1
SELECTIVE_FIRST_ALERT_ENABLED=1
SELECTIVE_V21_ENABLED=1
RUNNER_HOLD_ENABLED=1
PAPER_ACCOUNT_STARTING_USD=1000
PAPER_ACCOUNT_ENTRY_USD=50
```

These experiments are paper only. Keep your API key locally; no wallet or
on-chain transaction route is present. `git pull` does not replace `.env`.
No existing trading data is reset or backfilled by this update.

## Selective First Alert 2.0 — current research release

**Original First Alert is preserved unchanged** as a baseline. A new
paper-only, independent **Selective First Alert** ledger evaluates the same
new Entries alert and saves EVERY candidate, including those it rejects.
The main dashboard displays **First Alert · Runner Hold · Selective First
Alert**, replacing the retired Early Cap Sniper card. Historical Early Cap
records, if any, remain accessible through the read-only API.

### New experiment (NOT a profitable-trading claim)

1. On a NEW First Alert signal, require a fresh confirmed observed trade,
   complete 3-second coverage, **≥0.75 SOL buying in 3 seconds**, and
   positive net buying. Require at least one older FDV observation in the
   preceding 3s to detect vertical spikes, then reject observed gains
   **≥80%** over that window. Wallet concentration is recorded but is NOT
   used as an absolute min-buyer filter.
2. A passing signal stays PENDING for at most **5 seconds**. The **first
   distinct post-signal trade must be a BUY**, with live confirmation,
   continuing observed buying pressure, no ≥80% spike, and FDV no more
   than **12%** above the alert. Otherwise cancel. **No same-tick fills.**
3. On a paper OPEN: an observed loss of 5% from entry is a *stop trigger*;
   any observed sell, a trailing drawdown of 8% after a 12% peak gain,
   poor flow after 8s, or a 45s time limit can also queue an exit.
   **EXIT_INTENT is not a fill.** Only a later distinct observed trade
   supplies an FDV proxy. Fast collapses can lose much more than 5%.
4. Every acceptance, filter failure, cancellation, entry, exit intent, and
   proxy exit goes to a dedicated journal tag and durable
   `.data/selective-first-alert-positions.json`. Replay, API trade
   history/CSV and validation include this strategy. Rejected candidates
   remain queryable; they do not count as bought positions.
5. OPEN/PENDING positions retain subscription priority even during
   reconnects and provider quota/stall protection. Completed Entries retire
   only after **all** recorded strategies for that mint are terminal.
   **Historical trades are never deleted or backfilled.**

This experiment came from a 50-trade historical First Alert analysis.
The thresholds are **in-sample hypotheses**, not optimized or proven
out-of-sample. The market-cycle observation is descriptive, **not** a live
trade authorization or a reason to force a trade.

### Configuration

```ini
FOCUS_MODE=0
EARLY_CAP_ENABLED=0
SELECTIVE_FIRST_ALERT_ENABLED=1
SELECTIVE_FIRST_ALERT_MIN_BUY_SOL_3S=0.75
SELECTIVE_FIRST_ALERT_MAX_SPIKE_PCT_3S=0.80
SELECTIVE_FIRST_ALERT_ENTRY_TIMEOUT_MS=5000
SELECTIVE_FIRST_ALERT_HARD_STOP_PCT=0.05
```

The engine **hard-disables new Early Cap activity** even when an old
local `.env` contains `EARLY_CAP_ENABLED=1`. `FOCUS_MODE=0` preserves
your restored pre-focus $6K+ Entry screening and allows other archived
paper experiments to continue; `FOCUS_MODE=1` disables the original
Primary/Shadow/First Runner experiments and applies `FOCUS_ENTRY_*`
screening ranges to the remaining alert strategies. The dashboard shows
the three First Alert research cards in either mode. Change your local
`.env` separately because a Git pull never overwrites it.

**Data safety:** no wallet code, live orders, actual entry fills, historical
backfill, account reset, or guaranteed maximum loss. FDV P&L is a proxy
with assumed fees/slippage and usually unverified execution evidence.

Run `npm.cmd test`, `npm.cmd run validate` and inspect
`GET /api/state` or `GET /api/trades?strategy=selectiveFirstAlert`.
For one mint use `GET /api/replay?mint=<mint>` and inspect
`selectiveFirstAlertSimulation`.

## Trade-feed watchdog and quota-aware monitoring

A connected PumpDev WebSocket, successful authentication, or subscription
acknowledgment does **not** mean trade events are currently arriving. MEME
RADAR tracks the most recent provider trade, the most recent token launch,
launches since the last trade and the first live trade confirmation.

The `/api/state` and `/api/health` endpoints expose `feed.status`:
`HEALTHY` (actual recent trade received), `STALE` (trade-delivery gap while
new launches continue), `QUOTA_LIMITED` (either an **explicit** provider
quota error or a **locally enforced** estimated limit), `DISCONNECTED`,
`QUIET`, `AWAITING_COVERAGE` and `AWAITING_TRADES`.

`STALE` requires at least one confirmed subscription, a sufficiently old
trade observation (45 seconds by default) AND at least three newly received
launches after the latest trade. This is evidence of a trade stream that may
have stopped, **not proof** that the provider quota was exhausted. A quiet
market with no new launches is not falsely labelled as confirmed quota loss.
The dashboard distinguishes TRANSPORT CONNECTED from TRADE DATA FLOWING and
shows the time of the last received trade.

In `STALE`, the engine stops new watchlist/paper qualification and throttles
discovery to at most one fresh-launch recovery canary every 60 seconds, without
evicting OPEN or PENDING_ENTRY paper positions. The first actual
trade that resumes clears the stall automatically. With an explicit provider
quota message, or with `ENFORCE_LOCAL_QUOTA=1` and the estimated trade-message
allowance exhausted, it pauses new discoveries and protects subscription
coverage for existing OPEN and PENDING_ENTRY primary/First Alert positions.
It cannot guarantee that the provider will send further trades after quota
exhaustion; unfilled exit intents stay pending rather than fabricating a sale.

`ENFORCE_LOCAL_QUOTA=0` remains the default. The local count is an
**estimate only** and is not incorrectly presented as confirmed account
consumption. The quota status is not verified through the provider dashboard.

Configure `TRADE_FEED_STALE_MS=45000`,
`TRADE_FEED_MIN_LAUNCHES=3` and `TRADE_FEED_PROBE_INTERVAL_MS=60000`
if needed. Every status change is journaled as
a `feed_health_transition` for future audit ZIPs. No account reset, real
orders, or historical backfill.

## Archived legacy six-strategy trade-history API (read-only)

The dashboard now shows three focused scrollable trade activity streams
instead of the old tabbed table, but the **read-only six-ledger API** is
retained for audit compatibility. All six persisted position histories
can still be searched by mint and filtered by strategy/status. The
JSON API supports 25/50/100 items per page and CSV exports all matching
positions and observed exit legs without a page limit.

The new JSON API is:

```text
GET /api/trades?strategy=all&status=ALL&page=1&limit=50
GET /api/trades?strategy=earlyCap&status=CLOSED&page=1&limit=100
GET /api/trades?strategy=firstAlert&search=<mint-or-name>&page=1
GET /api/trades?strategy=all&status=ALL&format=csv
```

Use strategy keys `primary`, `shadow`, `firstAlert`, `runnerHold`,
`firstRunner`, and `earlyCap`. The CSV download includes **every
matching paper position without the page limit**, with a separate row for
each entry, observed exit leg, and outstanding exit intent. The local
API does not mutate positions or strategy rules. Search by name/symbol
only works while the corresponding token metadata remains in live memory;
mint search always works for saved positions.

**Scope:** This covers the **current persisted `.data/*-positions.json`
ledgers**. A prior account reset moves earlier data to a ZIP backup and
cannot automatically repopulate the live dashboard. These are distinct
hypothetical strategy outcomes, not a combined balance or verified trade
fills. All prices and P&L remain observed-FDV proxies.

## Archived Early Cap Sniper — retired historical experiment

The original sixth experiment used **$3K–$4K indicative USD FDV**
for a qualified entry signal, a **$8K FDV full-exit trigger**, and a **15%
FDV-loss hard-stop trigger**. It requires a recent buy observation with
confirmed 3s/5s coverage, at least three 3s buys by three observed buyer
addresses, >=0.35 SOL of buys in 3 seconds, >=0.65 SOL in 5 seconds,
>=0.2 SOL net buying in 3 seconds, and no dominant wallet (>80% of recent
buy volume) or active adverse research state. Address count does not
prove independent beneficial ownership; current provider coverage may be
incomplete. These thresholds are experimental, not validated profitable
trading signals.

After a qualified signal, the strategy must wait for a **distinct next
observed trade** within 10 seconds and *still* inside its configured FDV band;
otherwise, it cancels. A later buy or sell may become the paper entry
observation; a sell immediately queues an exit. When a later observation
crosses $8K or the hard-stop threshold, the engine records an EXIT_INTENT.
The **next** distinct observed trade becomes the simulated exit proxy.
Neither the target nor hard stop guarantees a fill price or maximum loss.
Positions have a default two-minute time-based exit trigger if still
unresolved. Optional $6K and $10K *observed* FDV milestones are recorded
as research outcomes, never assumed executable.

This strategy does NOT modify Primary Paper, Momentum Shadow, First Alert,
Runner Hold or First Runner. The independent ledger is
`.data/early-cap-positions.json`, events are `early_cap_trade`, and
replay returns `earlyCapSimulation`. The three active strategies appear in live performance cards; all six
ledgers remain available for historical API audits. A paper position is
never counted as a real order. Entry/exit execution quality uses the existing conservative
reserve-evidence model.

Legacy standalone .env parameters for archived mode (focus mode overrides entry bands):
`EARLY_CAP_ENABLED=1`, `EARLY_CAP_STAKE_USD=100`,
`EARLY_CAP_ENTRY_MIN_USD=3000`, `EARLY_CAP_ENTRY_MAX_USD=4000`,
`EARLY_CAP_TARGET_USD=8000`, `EARLY_CAP_HARD_STOP_PCT=0.15`,
`EARLY_CAP_ENTRY_TIMEOUT_MS=10000` and
`EARLY_CAP_MAX_HOLD_MS=120000`.

Historical data is never deleted or backfilled. A restart cancels an
interrupted pending entry but preserves an OPEN paper position and its
queued exit with an explicit observation coverage gap.

## Update F — strategy dashboard and evidence validation

The top-level **Five-strategy comparison** dashboard aggregates the
independent Primary Paper, Momentum Shadow, First Alert, Runner Hold
and First Runner ledgers without merging their fictional account balances.
It displays open/pending/closed counts, win rate, original FDV-based proxy
realized P&L, model-only execution-coverage numerator/denominator,
median completed hold, and matched CLOSED/CLOSED comparisons.

The server supplies the read-only `strategyLab` object in `GET /api/state`.
The calculation uses the **complete persisted in-memory strategy ledgers**,
not just the newest 160 tokens shown in the scrolling dashboard. It also
calculates per-strategy average winning and losing trade, chronological
**closed-exit-only** drawdown, legacy/unverified execution counts,
tiny-reference exit observations, and modeled/stress *subsets*. Neither
modeled-only P&L nor closed-trade drawdown is a verified or complete
account-level result: open positions, missed trades, and intratrade risk
are excluded. A missing modeled exit is never replaced with a profitable
FDV proxy.

Matched comparisons for Momentum Shadow vs Primary and Runner Hold vs
First Alert require **identical token, entry FDV and observed entry
sequence** and that **both positions are CLOSED**. First Runner vs First
Alert matches CLOSED tokens with explicitly *different* entry timestamps
to test the entry-timing hypothesis; it is not a same-execution
comparison. Historic strategies introduced later are not backfilled.

Every token's `/api/replay?mint=...` now includes
`strategyValidation`, a read-only, journal-derived causal check of
strategy entry and exit ordering. It distinguishes `VIOLATION`,
`INCOMPLETE` (missing legacy sequence or uncertain coverage), and
`NO_OBSERVED_VIOLATION`—none of these labels proves executable liquidity
or complete provider history.

Run **read-only full local evidence validation** whenever you collect a
new journal export:

```powershell
npm.cmd test
npm.cmd run validate
# Optional: inspect a copied or archived data directory without changes
npm.cmd run validate -- --dir "C:\\path\\to\\meme-audit-data"
```

The validation command inspects all five current ledger files and streams
the append-only journal without editing or resetting either. It reports
per-strategy population/coverage, missing ledgers, recorded journal
events and causal violations. Exit status 1 means an observed violation
or failed journal read requires review; missing/legacy evidence returns
`INCOMPLETE` instead of inventing a clean audit. Its replay checks
apply only to **recorded** trade events and do not prove fills, token
sellability, full-chain history or statistical performance.

No strategy thresholds, stakes, entry or exit behaviors, existing
positions, wallet paths or trading data were changed by Update F.

## Update E — subscription fairness and journal health

The subscription planner now distinguishes mandatory coverage from soft
long-term Entries pins. Every Primary, Momentum Shadow, First Alert,
Runner Hold and First Runner position that is OPEN or awaiting a new entry
trade is prioritized ahead of discoveries. Open and pending positions do not
silently give up coverage to an aged watchlist pin. When critical demand
exceeds the configured slot count, `capacity.protectedWaiting` and
`capacity.warning` identify the uncovered conflict—no false promise that
all stops or entries can be monitored.

Of the slots remaining after mandatory coverage, up to
`DISCOVERY_SLOT_RESERVE` are assigned to the freshest launches and initial
samples. Dormant optional Entries pins older than 120 seconds lose scheduling
priority, but are **not** deleted, dismissed, or assigned a simulated sale.
This helps keep discovery alive with the original 12-slot / 3-reserve defaults.
If mandatory demand fills all 12 slots, discovery really is blocked and the
UI reports that condition.

Paper-entry diagnostics now write individual `paper_entry_diagnostic`
events on material changes to eligibility, route, or failure-reason signature
only—not every five seconds for an unchanged token. A compact
`paper_diagnostic_summary` captures the counts of evaluations, suppressed
duplicates, and significant changes every 60 seconds by default. Live
`paperDiagnostic` snapshots are still updated each assessment. The new
`PAPER_DIAGNOSTIC_SUMMARY_MS` optional setting adjusts the reporting
interval; historic journal files are never rewritten or deleted.

Journal health now exposes separate `healthy` (no known errors/gaps),
`fullyFlushed` (no queued/inflight observations and healthy), and
`hasKnownGaps` (one or more dropped events). Existing `complete` remains
as a backwards-compatible health alias and **does not mean disk buffers have
been flushed**. The dashboard indicates buffered events separately.
Neither a successfully flushed write nor an intact journal guarantees
durability against physical power failure.

Update E changes monitoring and reporting only. Strategy entries, exit
thresholds, stake, independent ledgers, and replay sequence semantics remain
unchanged. No real orders, account resets, or old-file compression occur.

## Update D — first confirmed POTENTIAL_RUNNER entry experiment

The fifth strategy **First Runner Signal** is a new paper-only, independently
persisted counterfactual in `first-runner.mjs`. Its qualifying signal is the
first **confirmed** `POTENTIAL_RUNNER` state transition from the existing
research intelligence engine, not a new Entries/watchlist alert and not
an unconfirmed candidate. The engine's 400 ms runner transition dwell,
buying-flow, wallet-breadth and observed FDV checks are unchanged.

The confirmed transition records a `PENDING_ENTRY` research attempt at
the latest observation sequence. **Only a later distinct received trade**
can supply the simulated entry proxy. A signal does not create a same-tick buy;
if no later trade arrives within ten seconds, the attempt cancels. A trade
stream outage or restart never retroactively purchases the token. Historic
runner states from before installation are **never backfilled**.

To isolate whether signal timing helps, First Runner uses the same next-sell
or below-entry exit rules, quote freshness, fees and slippage as First Alert.
Unlike Runner Hold, it intentionally does not add a new holding algorithm.
Results are kept separately in `.data/first-runner-positions.json` with
`first_runner_trade` journal entries and `firstRunnerSimulation` replay.
The dashboard has a fifth strategy card and a matched-token comparison to
First Alert, with unverified execution-model warnings from Update A.

Pending and OPEN First Runner attempts have protected subscription priority
independent of the Entries watchlist. Existing OPEN positions and pending
exit intents persist over restarts with observation-gap flags; pending entries
cancel on restart. The new strategy never changes Primary, Shadow,
First Alert or Runner Hold thresholds/ledgers. No real order routing, historical
P&L recalculation or reset is involved.

Optional settings: `FIRST_RUNNER_ENABLED=1`,
`FIRST_RUNNER_STAKE_USD=100`,
`FIRST_RUNNER_ENTRY_TIMEOUT_MS=10000`. Include
`first-runner-positions.json` in your next trading-audit ZIP.

## Update C — independent Runner Hold experiment

Runner Hold is a fourth paper-only strategy that **copies the exact new First
Alert OPEN observation, stake, units, entry FDV, and entry execution-quality
evidence**. It neither buys at the alert signal nor creates a second simulated
order. Historical First Alert entries are not backfilled; only new events
after deploying this update start Runner Hold.

First Alert is left unchanged as the first-sell baseline. Runner Hold
ignores a microscopic sell by itself, but creates an immediate exit **intent**
on a 12% FDV loss from entry, a 15% drawdown after a 20% peak gain, a
single observed sell of at least 0.4 SOL, or sufficiently dominant three-second
sell flow (>=0.8 SOL sold at >=1.5x buys). After 45 seconds, a weak
price/flow condition can close; an absolute 90-second limit always queues exit
on the next new observation. Hard protection is never delayed by a mandatory
hold time. In all cases a later distinct observed trade is needed to assign
a **proxy exit**; no missing-data price, market fill, or actual wallet order
is invented. If coverage is interrupted, a pending exit stays unresolved
until further observations; trigger-to-fill gaps are flagged.

The strategy lives in `runner-hold.mjs` and saves to independent
`.data/runner-hold-positions.json`. It emits `runner_hold_trade`
journal events, has a dedicated /api/state `runnerHold` aggregate and token
`runnerHold` section, a fourth dashboard strategy card and a
`runnerHoldSimulation` replay result. The dashboard reports matched-pair
P&L delta only for CLOSED trades with the exact same First Alert entry.
Every entry and exit uses the shared Update A execution-quality model:
FDV proxy gains are **not** claimed as executable profits.

Default parameters can be changed with `RUNNER_HOLD_*` variables in
`.env.example`; historical positions retain their original rule snapshot.
No trading-data reset is required. When exporting audits, include
`runner-hold-positions.json` alongside the other three ledgers.

## Update B — durable paper position state and safe monitoring

All three simulators (Primary Paper, Momentum Shadow, First Alert) now use a
shared, deterministic lifecycle model. A manual Entries dismissal changes
OPEN positions to **UNRESOLVED (UNSOLD)** and cancels PENDING_ENTRY positions,
without inventing an observed exit, changing recorded proxy P&L, or erasing
pending exit intents. Existing CLOSED/CANCELLED records are never reopened.
The token and all independently stored ledgers are reconciled **before**
subscription removal. Every actual dismissal transition is journaled with
the strategy-specific event type.

On restart, pending entry confirmations are cancelled (no retroactive
purchase), but OPEN positions—including an interrupted queued sell—retain
their original stake, entry, exit intent, and recorded observations. The
engine restores any missing open token from whichever strategy ledger has it,
even when the observations snapshot or Entries watchlist file is absent.
Trade sequence floors are computed across **all three** strategies, including
previous exits and queued exit trigger sequences, so a repeated old sequence
cannot be treated as a new fill. Dismissed positions are never implicitly
re-pinned or re-subscribed.

The dashboard/API now report per-strategy `monitoring.status`:
`OBSERVING` means the token has a confirmed subscription and the feed
has recently delivered trade messages; it **does not guarantee** a healthy,
complete market history or that a stop can be executed.
`INTERRUPTED` means there is no reliable live observation. A dismissed
OPEN position is `ENDED_UNRESOLVED`, never silently marked sold.

Provider disconnects, subscription rotation, and server restarts are stored
as coverage interruptions for active positions. If a pending sell trigger
survives an observation gap, any **later** proxy exit is marked
`coverageGapAfterTrigger=true`; it is not presented as a contiguous
trade-to-trade observation or a guaranteed fill. No phantom ticks, sales,
wallet actions, balance resets, or historical reconstruction are performed.

## Update A — execution realism (paper-only, additive)

**The legacy FDV-ratio P&L is preserved unchanged** as `realizedProxyPnlUsd`,
including historical results already in `.data/*-positions.json`. All three
current paper strategies now share `execution.mjs`, an **additive**,
independently recorded execution-quality assessment.

Each new simulated OPEN and EXIT carries raw same-observation evidence:
reference-trade SOL amount and side, quote context, canonical-pool status and
provider-reported reserves when present. A microscopic sell transaction is
**not** treated as liquidity for an entire $100 hypothetical sell. Observations
below 1% of the approximate order notional are flagged
`TINY_REFERENCE_TRADE`, and those below 10% are flagged
`SMALL_REFERENCE_TRADE`. These flags are warnings, not guarantees that an
order would fail.

A trade is `UNVERIFIED` by default. A separate hypothetical
`MODEL_ONLY` scenario can be computed **only** when the same observed trade
confirms a SOL quote, a resolved canonical pool, a canonical pool identifier
and positive provider-reported *both-side pool reserves in UI units*.
Bonding-curve fields, observed trading volume, FDV, pool guesses and
historically absent observations are **never** substituted for liquidity.
The model uses the SOL-side reserve, pool quote currency, a simplified
constant-product price-impact formula, and configured fee/slippage assumptions
to estimate entry sizing and each partial or full exit. It does **not**
verify the actual route, token decimals, reserves at our hypothetical order
time, executable amount, transaction landing, transfer restrictions, spread,
or whether the provider's snapshot reflects pre- versus post-trade reserves.

For comparison, the stress model assumes **half the provider-reported reserve**
and **300 additional basis points of adverse costs per side**. Both model
numbers are scenarios, not actual proceeds. If an entry, **any partial exit**,
or any necessary observation lacks sufficient evidence, the full
execution-adjusted trade P&L remains **null / UNVERIFIED**. Never substitute
zero, the original FDV proxy, or a confidently reported dollar profit.
Historical entries with no captured execution audit are
`LEGACY_UNASSESSED`, with **no fabricated backfill**.

The per-token dashboard now explicitly labels FDV profits as `PROXY`, adds
`EXECUTION UNVERIFIED` and tiny-reference-trade warnings, and displays
optional `POOL MODEL (NOT VERIFIED)` and stress results. Aggregate strategy
status reports how many closed trades are modelable, and `/api/replay`
returns the contemporaneously recorded model evidence when available.
Model-only subset P&L is NOT the total strategy return.

No live orders or wallet paths were added. Entry qualification, profit targets,
first-sell exits, stops, position timing and subscription policy are unchanged.
New evidence affects **reporting only**, not decision making or exit fills.
This version is suitable for evaluating execution *uncertainty*, not for
asserting realistic profits or a verified fill.

## First Alert baseline mechanics — current for new trades, preserved in older history

MEME RADAR now compares **three strategies side by side on each token**:

- **Primary paper:** current volume-confirmed entries and risk / profit exits.
- **Momentum shadow:** copies each primary paper entry and experiments with early momentum failure.
- **Original First Alert (restored for new trades):** started from the first newly generated pinned Entries signal and simulated a buy at the next trade without a paper-entry FDV ceiling. **The later $6,900 Sniper cap has been retired for new First Alert trades.**

After a First Alert paper entry, **any observed SELL trade of any size** or an observed **FDV strictly below that strategy's entry FDV** queues a full exit. The **next confirmed observed trade** after the trigger supplies the simulated fill with the same fee/slippage assumptions as primary paper. A separately received trade may share a wall-clock millisecond with the trigger, but not the same observation sequence.

A trigger is NOT guaranteed to find a subsequent fill; a missing trade stream or severe price gap can cause an open unresolved exit or a much worse simulated result. Neither a triggered exit nor displayed FDV is a verified executable quote. No on-chain orders, real wallet transactions, re-entries, or delayed simulated retroactive fills occur.

Records are saved independently to `.data/first-alert-positions.json` and `first_alert_trade` journal events. The token inspector shows all three paper strategy positions, results and exit timing side by side. Aggregate First Alert P&L includes tokens with **no primary paper trade**; the separate paired comparison only includes tokens where both First Alert and primary paper completed, and entries may still differ. Historical alerts from before this update are NOT backfilled. These records must be included in future audit ZIPs.

New config: `FIRST_ALERT_PAPER_ENABLED`, `FIRST_ALERT_PAPER_STAKE_USD`, `FIRST_ALERT_ENTRY_TIMEOUT_MS`. Preserve existing trading files; no reset is needed.

## Reliability + early-fade SHADOW experiment

The main paper engine is unchanged. The new parallel shadow engine starts ONLY when
a newly opened paper position is observed. It copies the same entry, observed
market stream, fees, slippage, targets, hard stop and next-trade fills, but can
propose an early FAST_VOLUME momentum-failure exit after TWO time-separated,
verified weak-buying samples. The shadow has no real orders and cannot buy/re-enter.

The UI now shows **SHADOW PAIRED**, paired P&L difference, per-token shadow
status, original entry-flow evidence and each exit decision-to-fill gap.
Only pairs where both strategies have CLOSED appear in paired comparisons;
incomplete/unobserved outcomes are excluded. This is a research comparison,
not proof of an improved strategy.

Windows journal lock errors (`EBUSY`, etc.) are retried with bounded
backoff. The journal reports recovered transient failures separately from
unrecovered errors and data gaps; an uncertain partially completed append may
contain duplicates, removed by replay's `runId:seq` deduplication.
On clean shutdown an unflushed journal now raises an error instead of silently
returning success.

Legacy paper position fields are conservatively initialized in memory at startup
without changing historic P&L, fills or recorded peaks. The dashboard explicitly
labels legacy post-exit tracking **PARTIAL**, since missing historical lows
and subscription gaps cannot be reconstructed.

New local records: `.data/shadow-positions.json`. Existing data remains
in place. Do not clear your account to use this update.

## Start or update (Windows PowerShell)

Requires **Node.js 22+**. No npm dependencies.

```powershell
# Existing checkout: stop the previous server with Ctrl+C
cd meme
git pull origin main
notepad .env
npm.cmd test
npm.cmd start
```

Open **http://127.0.0.1:8787/** and hard refresh with **Ctrl+Shift+R**.
For a first-time installation, clone `https://github.com/Agent-03/meme.git`, run `Copy-Item .env.example .env`, set your regenerated PumpDev key in `.env` and start. `npm.cmd run demo` uses **synthetic data**.

## Reliability update — audit fixes and $10K overshoots

The paper simulation now retains **every meaningful state transition**, even when the newest trade emits no paper journal action. This prevents lost 3-second confirmation samples, missed favorable price movement, forgotten "advanced" status, and incorrect trailing/break-even stops. The live server keeps the latest state in memory and persists it on a short coalesced timer; actual OPEN, CANCEL and EXIT actions are saved immediately. Each simulated fill must use the **FDV reported by the same incoming trade** and a fresh SOL/USD price; an older cached FDV cannot be used as the next trade's price.

Market-feed integrity: the bounded event deduplicator uses signature **plus** mint, side, wallet, amounts, observed market cap and optional event indexes, where supplied. A signature by itself cannot identify every distinct event within a transaction; records without a stable identity are not guessed/deduplicated. Provider message quota counters still count retransmissions. Replay and rolling SOL windows no longer treat a missing sell amount as **zero selling**. Mixed missing SOL volumes mark the corresponding side **unknown**, so neither standard nor fast paper entries qualify from incomplete 3-second or 5-second evidence. The API exposes \`tradeQuality.duplicatesSkipped\`.

Both STANDARD and FAST_VOLUME paper entries now require a new **buy** event. An old buy spike followed by a sale cannot count as a confirmed new paper purchase. When the collector restarts, an incomplete PENDING_ENTRY is **canceled** rather than falsely resumed after a gap. The recent-token snapshot retains all active paper positions; if an OPEN paper ledger record outlives its snapshot, the server restores a watchlist item and waits for confirmed live coverage, never filling a stop during an unobserved gap. The replay preserves both the **first** and **latest** no-trade diagnostics.

**Important: $10K is a first take-profit, not a ban on trading above $10K for an already-open position.** If a paper entry opened near $6.5K and the next observed FDV is $10.8K, the simulator takes its 70% first-profit portion at the **$10.8K observed FDV**; the other 30% stays open toward $15K or an earlier protective exit. If the next observed valuation jumps directly above $15K, the simulator closes the entire remaining position at that observation. These FDV-ratio exits are **not** executable fills. If the candidate reaches **above the configured $8.5K paper entry maximum *before any paper entry exists***, that candidate is canceled/skipped rather than chased. It remains a research/watchlist token if promoted; a separate breakout-entry model would be needed to initiate simulated trades above that range.

Security: manually submitted social links remain **unverified research notes** even when a request claims \`verified:true\`; they do not influence independently verified social scores without server-side verification.

Test coverage now includes mocked live PumpDev WebSocket messages through the actual HTTP server, duplicate-trade retransmission, paper-ledger persistence across non-event ticks, drawdowns and stops, invalid price/volume inputs, target overshoot, and a **Windows CI test using a disposable fake project** to validate the backup-first paper-data reset. Existing historical paper returns aren't retroactively recomputed; a fresh evaluation should use new recorded data and account for observed coverage gaps, liquidity, and execution uncertainty.

## Experimental fast-volume paper candidates + watchlist no-trade audit

The original three-second **STANDARD** paper-entry confirmation remains available and unchanged for ordinary launches. A separate, experimental **FAST_VOLUME** lane now checks the uncommon high-volume launches that can move from $6K to $10K FDV in roughly a second. This is a paper-only hypothesis, not a validated profitable strategy.

A FAST_VOLUME candidate must be in the existing paper-entry FDV band (default **$6K–$8.5K**), less than 25 seconds from local launch observation, have a confirmed fresh stream and SOL/USD quote, and satisfy **all** of the following: at least **3 SOL bought in the last 5 seconds**, five-second buying **at least 1.5× selling**, at least **2 distinct buying wallet addresses** in the last 3 and 5 seconds, at least 3 actual buy transactions in 5 seconds, **0.6 SOL bought in 3 seconds**, positive 3-second net buying, no wallet taking more than 85% of measured five-second buy SOL, less than 10% drawdown from the observed FDV peak, and no confirmed weakening/exit-risk state. These are observed wallet addresses and transaction data, not verified independent owners, proven low-bundle risk, or executable token quotes.

The signal does **not** buy immediately. It opens a **PENDING_ENTRY** and needs at least **two separately observed eligible BUY ticks**, separated by at least 180ms, with **at least 650ms** elapsed from the signal, before simulating an entry **on the subsequent observed qualifying buy trade**. A sell transaction cannot advance confidence. Any failed check resets the consecutive qualification count. If FDV runs past $8.5K first, the paper entry cancels instead of chasing. The standard lane still needs about three seconds, three buyer wallets and the previously configured adjacent-window flow. The two lanes share the same $10K/$15K paper take-profits, fees/slippage assumptions, protective exit logic, and permanent Entry watchlist rules.

**No Entry trade diagnostics:** Watchlist promotion remains independent of a paper buy. If a token is pinned with no paper position, the inspector now shows **NO PAPER TRADE**, both lane-specific failed checks, recent observed SOL volumes, wallet participation and when the checks were last made. Named checks are journaled as \`paper_entry_diagnostic\` records (changes and periodic snapshots only). \`npm.cmd run replay -- YOUR_TOKEN_MINT\` now includes \`noPaperEntryAudit\` with the last recorded failed checks plus observed FDV high/low **after** the Entry alert, and whether observed prices crossed $10K or $15K. These are **not hypothetical fills or guaranteed profits**: the stream may have incomplete coverage, no verified pool liquidity, high slippage or severe drawdowns.

The default FAST_VOLUME values can be changed in \`.env\`:

~~~env
PAPER_FAST_VOLUME_ENABLED=1
PAPER_FAST_CONFIRM_MS=650
PAPER_FAST_MIN_BUY_SOL_5S=3.0
PAPER_FAST_BUY_SELL_RATIO=1.50
PAPER_FAST_MAX_WALLET_SHARE=0.85
~~~

To disable experimental fast-volume paper entries and keep the original conservative route, set \`PAPER_FAST_VOLUME_ENABLED=0\`. The new faster route needs independent historical forward testing; do not assume one historical missed runner justifies reducing risk checks.

## Clean slate: reset the complete LOCAL paper account and trading history

After stopping the live server with **Ctrl+C**, run these commands in the project folder on Windows PowerShell:

~~~powershell
git pull origin main
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\reset-trading-data.ps1 -ConfirmReset
npm.cmd start
~~~

The reset script verifies MEME RADAR is stopped on the configured port, **backs up** the entire \`.data\` directory into a timestamped \`backups/meme-trading-backup-*.zip\`, then clears paper positions, Entries, dismissed Entries, rejected tokens, observation snapshots, replay files and the local journal under \`.data\`. It recreates a fresh \`.data\` directory. The backup is **outside** \`.data\` and \`backups/\` is Git-ignored. Source code, \`.env\`, API credentials, Git history and external audit exports remain untouched.

The local \`.data/usage.json\` provider-message usage estimate is **preserved by default** because deleting it cannot reset PumpDev's actual usage or paid subscription allowance. There is an opt-in \`-ResetLocalUsageEstimate\` switch, but it is not recommended for normal paper-trading resets. If \`JOURNAL_DIR\` uses a custom path outside \`.data/journal\`, the script refuses to run rather than silently leave part of the trading history uncleared.

The reset is destructive after a successful backup. It cannot affect remote wallets or on-chain transactions because this app never submits transactions.

## Automatic zero-execution paper trading — fast launch strategy

The scanner can now **automatically simulate an entry on the first qualified early-volume signal**. It never interacts with a wallet, signs a blockchain transaction, or sends a buy/sell order. A launch event alone never opens a position: the engine requires a confirmed, current trade subscription; a fresh SOL/USD quote; a valid estimated FDV in the configured entry range; 3-second buying SOL volume of at least 0.6 SOL; at least three distinct buying wallets; positive net SOL buying; at least 1 SOL purchased in the last five seconds; and no excessive single-wallet buy concentration. These are unvalidated paper-research heuristics, not proof that buyers are independent or that a token is safe.

**To avoid look-ahead bias, the detecting transaction does not fill the paper trade.** The scanner first writes \`SIGNAL / PENDING_ENTRY\`, then checks the *next separately observed trade*. It waits at least **three seconds** after the signal, requires **at least two separate eligible trade observations** and buying across adjacent three-second windows (including at least 0.15 SOL in the earlier window), then uses the next qualifying observed trade as the paper-entry proxy. The signal expires after **nine seconds** or cancels earlier if the FDV races beyond the configured $6K–$8.5K entry band. No trade is opened simply because a timer expired. Each mint receives at most one paper-entry attempt unless a future feature explicitly enables a retry.

The default trade is a **$100 simulated stake** (not real dollars invested):

- At **$10K FDV**, the paper model takes 70% of the original position off.
- At **$15K FDV**, it closes the remaining 30%, if not already exited.
- If observed FDV **returns to entry after moving at least 1% in favor**, it exits any remainder at the *next observed value*. If it falls more than 0.5% below entry without first rising, it triggers the protective exit at the next observed value instead.
- **EXIT_WARNING** only closes a paper position when corroborated by actual adverse five-second SOL flow or a meaningful fall from the position's observed peak. After the first take-profit, a short **VOLUME DOWN** badge alone will not close the remainder; a meaningful pullback plus weakening demand or a 12% observed trailing drop is required. At 60 seconds, a *soft* time review exits only with adverse flow or drawdown. An absolute 180-second limit can close at the next fresh observed trade. The original return-to-entry stop and $10K/$15K targets remain.
- If the stream disconnects or stops reporting trades, **no theoretical stop-loss or profit fill is invented**. A pending order can cancel, while an open paper position remains unpriced until the next trade. Dismissing a token with an open paper position marks it **UNRESOLVED**, not a profitable exit.

On a first **OPEN**, the qualifying token automatically joins **Entries**, stays pinned even after the paper trade closes, and is only removed on manual dismissal. Open paper positions get subscription priority over inactive pins; if provider capacity still prevents monitoring, the API displays an explicit **unmonitored open-paper** warning.

The simulator uses the **ratio of observed estimated FDVs** to calculate a *proxy* paper P&L with assumed 1% adverse slippage and 0.3% fees per side. That is **not a modeled real fill**, because no token-level depth, spread, pool state, token quantity or price-impact validation is available. The displayed proxy profit/loss is **not realized or executable profit**, even when labeled CLOSED. This is particularly important for thinly traded or bundled Pump.fun launches.

Each paper close now records its exact exit reason and observed exit FDV; the card also shows the latest observed FDV separately so an exit can be audited if the token keeps moving. Paper actions are journaled as \`paper_trade\` events, and \`npm.cmd run replay -- YOUR_TOKEN_MINT\` includes a \`paperSimulation\` section listing the original signal, next observed entry, take-profit portions, return-to-entry stop, estimated fees/slippage and net proxy P&L. The durable local ledger \`.data/paper-positions.json\` preserves all attempts and closed results across restarts. The terminal shows paper open/closed counts and proxy totals, plus each token's complete paper state and alert history.

Optional \`.env\` settings (defaults shown):

~~~env
PAPER_TRADING_ENABLED=1
PAPER_STAKE_USD=100
PAPER_ENTRY_MIN_USD=6000
PAPER_ENTRY_MAX_USD=8500
PAPER_FIRST_TARGET_USD=10000
PAPER_FINAL_TARGET_USD=15000
PAPER_FIRST_TAKE_FRACTION=0.70
PAPER_ENTRY_SLIPPAGE_BPS=100
PAPER_EXIT_SLIPPAGE_BPS=100
PAPER_FEE_BPS=30
PAPER_MAX_HOLD_MS=60000
PAPER_CONFIRM_MS=3000
PAPER_ENTRY_TIMEOUT_MS=9000
PAPER_MIN_PREVIOUS_3S_BUY_SOL=0.15
PAPER_ABSOLUTE_MAX_HOLD_MS=180000
PAPER_POST_TP_TRAIL_PCT=0.12
MAX_OPEN_PAPER_POSITIONS=20
~~~

Changing a default on \`.env.example\` does not modify an existing local \`.env\`. Previously opened paper positions retain their original rule snapshot and do not silently change target thresholds after a restart. No real-trading execution is implemented or authorized in this project.

## Update C — fast continuous-volume Entry and Exit Intelligence

**Built for short-lived Pump.fun moves, not traditional slow trends.** This layer evaluates every received trade (and once per second between trades). It does **not** send buy or sell orders. It reports watch conditions based on the recorded feed, which can lag, drop messages or lack executable liquidity.

### Signal states

| State | Meaning | Response |
|---|---|---|
| **POTENTIAL_RUNNER** | Fast 3-second SOL buying with at least three buying addresses, positive observed net SOL, acceptable single-wallet concentration and supporting recent volume | Early research alert before full Entry qualification; not pinned automatically until a setup qualifies |
| **ENTRY_OPPORTUNITY** | Pinned, currently qualified setup, recently observed live trades and FDV in the fast entry-watch area | Research setup only — no orders |
| **EXIT_ZONE_WATCH** | Original pinned Entry valuation was below $10K; observed FDV reaches/exceeds $10K after a meaningful increase | Review the $10K–$11K area. If FDV jumps over $11K, state notes the band was skipped; no guaranteed execution |
| **MOMENTUM_WEAKENING** | 3-second buy SOL volume falls sharply relative to prior 3-second buying, or repeated sales dominate the recent flow | Caution; absence of fresh buys is only interpreted if trades are being received |
| **EXIT_WARNING** | Severe 5-second selling volume with multiple sells, or observed drawdown plus heavy 15-second selling | Strong risk alert; does **not** place a sell transaction |
| **DATA_GAP / DATA_STALE** | No confirmed subscription or no trade received recently | Cannot conclude buyers are leaving or sellers dominate; signal quality is unavailable |
| **PINNED_MONITORING** | Previous Entry remains pinned but is not an active entry/exit setup | Continue monitoring until manual dismissal |

The pipeline still uses **Early Accumulation / Momentum Breakout / Sell Absorption** for Entry eligibility. The early-accumulation default begins at **$6K indicative USD FDV**. For your fast trade research, **$6K–$10K** is the active *entry-watch* range and **$10K–$11K** is the *exit-zone watch* range. Those are tunable assumptions, not proven profit thresholds. An Entry qualified above the fast zone can remain pinned and receive risk alerts without being described as a fresh buy opportunity. Distinct wallet addresses are not proof of independent ownership.

**Continuous volume:** Current and previous 3-second windows are compared, with an exception for the very first ~3.5 seconds, when a previous window cannot yet exist. A new runner requires at least 3 buys by 3 distinct wallets, >=0.6 SOL bought in the current 3 seconds, >=1.0 SOL in the last 5 seconds, positive 3-second net SOL flow, and a valid recent stream/FDV. Volume fading means current 3-second buy volume <=42% of the prior 3-second buying amount, subject to a minimum prior volume, reduced current buy count, and recent real trades. To reduce rapid label flicker, nonurgent changes require ~400ms persistence; recovery from exit warnings requires ~1.8 seconds. Severe risk and target-zone alerts update immediately when observed.

Every state change goes to the permanent Update B event journal as a versioned \`research_signal\`, including evidence (observed buys, sells, FDV, wallet participation and coverage status). \`npm.cmd run replay -- YOUR_TOKEN_MINT\` now contains a \`signalHistory\` timeline, first Runner/Exit-zone timestamps, and a runner-to-Entry interval if both are present. The compact terminal lists show **RUNNER, ENTRY WATCH, VOLUME DOWN, EXIT ZONE, EXIT RISK** badges and the selected token's 3-second live/previous flow. The top strip highlights real signal transitions; it doesn't invent momentum events.

### Optional local configuration

Edit your **existing** \`.env\` (pulling \`.env.example\` does not update it). If it contains \`EARLY_ENTRY_MIN_USD=6500\`, change that line to \`6000\` to use the full new early range:

~~~env
EARLY_ENTRY_MIN_USD=6000
FAST_ENTRY_MIN_USD=6000
FAST_ENTRY_MAX_USD=10000
EXIT_ZONE_MIN_USD=10000
EXIT_ZONE_MAX_USD=11000
RUNNER_MIN_3S_BUY_SOL=0.60
VOLUME_FADE_RATIO=0.42
~~~

For a token moving between $6K and $11K FDV, the return on actual trade execution depends on price impact, supply concentration, liquidity, fees, and the entry/exit transaction outcome. **FDV percentage moves must never be reported as realizable trading returns.** These rules are experimental. Replay historical launch samples and measure false positives, alert delay, coverage gaps, and exit feasibility before placing real trades. This update **does not** yet include confirmed Jito bundles, owner-linked sniper wallets, or automated social collection.

## Update B — permanent observed-event recording and deterministic replay

An **append-only event journal** records launches and trades actually received by the local MEME RADAR collector, including transaction signatures, trader wallets, buy/sell SOL amounts, token quantities, SOL-denominated FDV and the contemporaneous SOL/USD spot quote. The journal stores a *local receipt timestamp*, optional on-chain slot and transaction ordering **only when supplied**, and the provider/source context. PumpDev's standard trade example does not guarantee slots: missing values stay null instead of being fabricated.

The recorder also saves metadata updates, subscription requests/confirmations, timeouts, coverage interruptions, selection-stage changes, first Entry signals and dismissals. Every newly promoted Entry records its original setup type, estimated FDV, time, buyer breadth and SOL buy pressure. Later **1-, 5-, and 10-minute outcome checkpoints** record whether a fresh price observation exists. A missing checkpoint price is not filled from an old valuation.

### Durable local storage

Daily JSON-lines files live at \`.data/journal/YYYY-MM-DD.ndjson\`. Each record contains a format version, process run ID and unique sequence number. Data is appended, **not overwritten**, and regularly flushed (default ~125ms). Ctrl+C and SIGTERM await the last flush. A hard power failure or forced process kill can still lose the most recent buffered events. Replay deduplicates partially retried records. Recording errors, disk backpressure and dropped observations are exposed in \`GET /api/health\`, \`GET /api/state\`, and the red **REC DEGRADED** UI warning.

The files are **not automatically deleted** and can grow with trading volume: monitor available disk space, back them up, and secure access to your computer. The \`.data/\` folder is ignored by Git. API credentials and authenticated WebSocket envelopes are **not recorded**.

**Recording starts when you install Update B; old observations are not recreated.**

### Replay an observed token

Windows PowerShell inside the \`meme\` project folder:

~~~powershell
npm.cmd run replay -- YOUR_TOKEN_MINT
npm.cmd run replay -- YOUR_TOKEN_MINT --out .data/replays/token.json
~~~

Or select a token in the inspector and click **REPLAY OBSERVED HISTORY** to view \`GET /api/replay?mint=<SOLANA_MINT>\` in the browser.

Replays are rebuilt from the append-only journal, not the rolling five-minute memory buffer. They include the original launch and first Entry alert, distinct wallet activity, transaction signatures, per-side SOL volumes, optional slots/indexes, observed **5-second FDV OHLCV bars**, subscription coverage gaps and observed subsequent valuation extremes. Outcomes are separated into **1-minute, 5-minute and 10-minute** windows, with explicit statuses \`WINDOW_NOT_ELAPSED\`, \`NO_OBSERVED_VALUATION\` or \`OBSERVED_PARTIAL\`.

**Data-quality limitations:** A reconstructed candle or high is *only what this process observed while subscribed*. It is not a complete on-chain price series, a guaranteed market high, or an executable profit calculation. A prompt stream confirmation can still miss launch-slot sniper buys. Slippage, fee estimates, wallet funding links and historical transaction backfill remain future work.

### Configuration

~~~env
JOURNAL_DIR=.data/journal
JOURNAL_FLUSH_MS=125
JOURNAL_RECORD_DEMO=0
~~~

Live mode journals by default without extra settings. Demo mode normally does not persist synthetic trades. For a controlled synthetic replay test, enable \`JOURNAL_RECORD_DEMO=1\` and use a **separate JOURNAL_DIR** to keep fake observations out of real research history.

The test suite (\`npm.cmd test\`) includes journal persistence, replay validation and a demo-server-to-disk integration test.

## Update A — diversified entry screening and protected discovery

MEME RADAR no longer requires a coin to print exactly **$9K–$10K** while every five-second signal aligns. That remains the **preferred** valuation area, not an absolute filter. The decision engine now recognizes three experimental **research candidate** setups:

| Setup | How it qualifies | Default valuation |
|---|---|---|
| **EARLY_ACCUMULATION** | Multiple distinct buying wallets, positive SOL flow and a recent buy | $6.5K–$10K indicative USD FDV |
| **MOMENTUM_BREAKOUT** | Same trade-flow checks, plus observed valuation growth of at least 8% from a previously observed FDV at/below $10K within the first 60 seconds | Above $10K up to $25K USD FDV |
| **SELL_ABSORPTION** | Direct creator sale followed by multiple buyers and an observed valuation recovery of at least 3% since the sale | $6.5K–$18K indicative USD FDV |

Each setup requires positive economic buy pressure (by observed SOL, not only trade count), multiple distinct buying wallets, and at least one recent buy. Wallet independence/beneficial ownership cannot be inferred merely from different addresses. A direct developer sale is risk context, not an automatic rejection. A severe sell-driven observed collapse still disqualifies a **new** token, while a **previously pinned Entry** stays pinned and shows a risk warning.

Original setup, signal time, estimated USD FDV and qualifying 15-second trade-flow metrics are saved to `.data/entries.json` and separately in the rolling token snapshot. Older pinned entries will not have a historical first signal retroactively invented.

### Coverage-aware subscription scheduling

The server protects up to `DISCOVERY_SLOT_RESERVE=3` of the `MAX_TRACKED_TOKENS` slots when fresh eligible launches are awaiting their initial trade sample. If there are no fresh candidates, pinned Entries can use the unused capacity. When there are more pinned Entries than slots, **not all can remain continuously streamed**; the API and terminal explicitly show pinned entries waiting for capacity. Dismissing old Entries or upgrading the provider's subscription allowance is necessary for uninterrupted monitoring of every pin. For one configured slot, pins retain that slot; a fresh launch cannot be sampled simultaneously.

Subscriptions that are requested but not acknowledged within 10 seconds are counted as unconfirmed; pinned tokens retry with bounded backoff. The terminal shows explicit **REQUESTED / CONFIRMED / LATE / GAP / RETRY / NO SLOT** statuses. The first-confirmation delay is measured from receipt of the launch event, **not authoritative Solana block time**. A prompt subscription does not guarantee every launch-slot sniper buy was seen. This update does **not** backfill missed transactions; historical backfill and wallet tracing belong to later updates.

Configure in your `.env` (existing settings aren't overwritten by git pull):

```env
MAX_TRACKED_TOKENS=12
DISCOVERY_SLOT_RESERVE=3
ENTRY_WATCH_MIN_USD=9000
ENTRY_WATCH_MAX_USD=10000
EARLY_ENTRY_MIN_USD=6500
BREAKOUT_MAX_USD=25000
ABSORPTION_MAX_USD=18000
```

These thresholds are **unvalidated research heuristics**; they are not an automated trading strategy or a guarantee of finding all runners. Trading feasibility, bundle/insider ownership, slippage and execution remain unverified. No wallet or order execution exists in this project.

## Workspace-first automated terminal

The large landing hero and oversized summary cards have been removed. The dashboard opens on a compact automation status strip, **live data-backed terminal activity log**, and three immediately accessible scrolling token lists. Activity lines are derived from new launch messages, live trade-message counts, confirmed subscriptions and pinned entries; they are **not synthetic signals** in live mode. Token cards are compact and rounded, with FDV, selected rolling buy/sell counts, cumulative buy/sell counts, and current risk labels. Values animate in roughly **105ms**, new rows in 105ms and removed rows in 90ms; reduced-motion settings disable these effects.

Subscriptions and other lanes preserve their DOM rows across refreshes, preventing live updates from constantly interrupting wheel scrolling.

**Entries are durable pinned subscriptions.** A token that qualified once stays in Entries and receives top subscription priority, even if its buying pressure fades or the observed price collapses. Risk statuses change to warnings instead of silently removing it. Click **Dismiss** to remove it and stop its live subscription. Pinned mints are saved to `.data/entries.json` and restored after restarts; if the provider disconnects or subscription slots are exhausted the entry stays visible but cannot claim live coverage.

## List navigation and counters

On wide screens the lists are side by side. **On narrower screens use the visible `01 Launches` / `02 Subscriptions` / `03 Entries` tabs** directly above the lists. `Entries` is shown even if it has no qualified candidates; an empty Entries list does not mean the UI failed to render. Click the Entries tab to see its eligibility explanation. A token appears in Entries when one of the configured setup types qualifies; it remains pinned until dismissal. No buy orders are placed.

Each token now shows **TOTAL BUY / SELL**, which accumulates over all trades observed by MEME RADAR while subscribed, and a separate **selected-window BUY / SELL**, which intentionally decays as old messages age out of 1s–5m windows. These are different measurements.

The latest 240 token records and their lifetime counters are saved every 2 seconds to **`.data/observations.json`** and restored after a clean or abrupt restart, subject to the last completed write. `.data/` is gitignored. Total counts are for **observed subscription periods only**: missing transactions before subscription or during disconnects cannot be filled in without a historical trade API. Old pre-update counts are not retroactively available. Demo mode is synthetic and is not persisted.

## How the three lists work

| List | What is included | Automatically updated |
|---|---|---|
| **01 Launches** | Every recently detected token, including queued, subscribed, rejected and expired launches. | On PumpDev `create` events |
| **02 Subscriptions** | Tokens whose trade-stream subscription has been confirmed by PumpDev or whose subscribed trades have actually arrived. Displays `SAMPLING`, `MONITORING`, `ENTRY WATCH`. | Provider `subscribed` acknowledgements, trade messages and subscription rotation |
| **03 Entries** | Pinned research candidates from any of the three setup types; shows original signal and current risk separately, **not orders**. | Persists until you explicitly dismiss a token; coverage may pause when slots are full |

Click any token in any list to open the detailed inspector showing its mint, metadata, valuation curve, selected-window trade metrics, developer wallet and direct sales, early buying cohort, independent social references and the **specific subscription decision reason**.

## Adaptive subscription decision engine

- **QUEUED**: A new token awaits a sampling slot. Priority favors promising valuation areas, fresh tokens and currently strong subscriptions. Launches far above the configurable early-entry cap are not prioritized for initial subscription.
- **SAMPLING**: Subscription accepted; sample raw buy/sell events over several seconds. Count distinct buyer wallets and **actual SOL trade volume**, not merely transaction count.
- **MONITORING**: Sustained buying activity and enough distinct buyers merit continued attention. Developer selling is a **risk flag, not an automatic disqualification**.
- **ENTRY_WATCH**: Any of the three configurable setups qualifies with multiple distinct buyers, 0.35 SOL of observed 15-second buying volume, positive net trade flow and a fresh five-second buy. A developer sale is assessed for subsequent buying response; it does not automatically reject the token. **No trade order is placed**.
- **REJECTED**: An experimental disqualification rule observes a fall of `>= 40%` from observed peak FDV **along with** at least three recent sells and high selling volume relative to buying. The engine labels this a **suspected rug-like collapse**, not confirmed fraud. Rejected mints are persisted locally in `.data/rejections.json` and won't automatically resubscribe.
- **EXPIRED**: An unproductive sample, stale trading activity, unconfirmed provider subscription, or elapsed monitoring period frees the slot. Expiration is not the same as a confirmed rug.
- If a watched token loses its entry conditions but remains active, it moves back to **MONITORING**.

**Critical limitations:** The engine knows the direct creator address from the launch event and can observe *that wallet's* sells. It does **not yet have on-chain funding-link, transfer-history or holder-balance tracing**. Early buying wallets are an observed cohort, **not proven creator-controlled snipers**; same-slot activity alone is not ownership proof. Supply concentration, rug probability, true executable liquidity/slippage and independent X social discovery remain unverified. No scoring threshold guarantees profits.

## PumpDev and data quality

The engine uses one WebSocket at `wss://pumpdev.io/ws`, `subscribeNewToken`, `subscribeTokenTrade`, matched `unsubscribeTokenTrade` and provider `subscribed` acknowledgements. Unconfirmed requests time out and free their slots. For any missing subscriptions, check plan limits and notices on the dashboard.

Trade windows: **1s / 3s / 5s / 15s / 30s / 1m / 5m**. **These rolling counts reset naturally** and must not be confused with the cumulative TOTAL BUY / SELL fields. The provider only delivers trades while the mint is subscribed. Longer rolling windows can therefore be **partial** or missing early events. Timestamping reflects local receipt, not guaranteed microsecond exchange time.

PumpDev supplies SOL-denominated FDV as `marketCapSol` / `marketCapQuote` for SOL-paired tokens. The USD FDV display multiplies by a periodically refreshed SOL/USD indicative quote. For unresolved quote contexts, the dashboard shows unavailable rather than inventing a USD cap. **FDV is not liquidity and does not establish that a trade could exit at that price.**

Creator social links are **unverified**. Independent social evidence must be supplied separately through `POST /api/evidence`; an X data collector is **not built** yet.

## Configuration

Update your existing `.env`; pulling new `.env.example` does **not** overwrite `.env`.

```env
PUMPDEV_API_KEY=YOUR_REGENERATED_RAW_KEY
MAX_TRACKED_TOKENS=12
TRACK_DURATION_SECONDS=300
ENTRY_WATCH_MIN_USD=9000
ENTRY_WATCH_MAX_USD=10000
MIN_15S_BUY_SOL=0.35
MIN_15S_UNIQUE_BUYERS=3
SUSPECTED_COLLAPSE_DROP=0.4

PUMPDEV_TRADE_MESSAGE_QUOTA=50000
PUMPDEV_MESSAGE_RESERVE=1000
PUMPDEV_CYCLE_RESET_AT=2026-12-20T23:59:59Z
ENFORCE_LOCAL_QUOTA=0
```

The quota counter is informational by default, as requested; your provider's actual quota and plan subscription limits still apply. Adjust `MAX_TRACKED_TOKENS` based on **your actual PumpDev tier** (Free: 25 shared token/wallet subscriptions; paid plans may permit more). If no `.env` setting is supplied, the server defaults to 8 slots; `.env.example` recommends 12. The reset timestamp is a local approximation; check PumpDev's account page for the exact cycle. Never paste or commit your raw key or authenticated WebSocket URL.

Tests: `npm.cmd test`. The current heuristics are experimental; trade-flow scoring, entry eligibility and suspected collapses need **recorded-launch backtests and live paper validation** before any execution system is considered.

## Data/API endpoints

- `GET /` dashboard
- `GET /api/health` stream health
- `GET /api/state` three-list data, decisions and quote data
- `GET /api/events` SSE refresh notifications
- `POST /api/evidence` independent verified social observations from an authorized collector

The HTTP service listens on `127.0.0.1` only. Do not expose it publicly without adding authentication.
