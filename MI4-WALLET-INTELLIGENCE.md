# MI.4A–4C — Wallet intelligence foundation

Implemented on the native Meme Radar runtime. Read-only, no orders, no
external wallet analytics, no additional RPC or bandwidth allowance.

## MI.4A — Persistent participant database

Accepted native Pump.fun and canonical PumpSwap trade events are stored in
.data/mi4/wallets.sqlite (MI_WALLET_DB override). Each receipt contains
the original event key, signature, slot, chain/receipt timestamps, coverage
segment, program, pair, mint, participant, direction, exact raw quantities,
quote identity/decimals, causal oracle provenance and available fee fields.
SQLite deduplicates across restarts and atomically updates wallet activity
profiles. Capture segments end on disconnect; unclean restarts do not
invent a prior end time. No historical backfill is claimed. Only trades
accepted by the native market engine are captured; unknown pools, rejected
quotes, gaps, missing events and other venues can limit history.

## MI.4B — Observed accounting

Per wallet, observed FIFO lots are grouped by segment, mint and quote.
Raw quantities are BigInt; USD allocations use integer micros. A sale
without sufficient observed purchases is unmatched, not zero-cost.
A group with ambiguous same-slot ordering is excluded. Missing USD
basis yields no matched gross profit. Fresh marks are permitted only
for the current segment. Fee fields are retained, not presumed to equal
all actual wallet costs. Network fees, transfers, actual balances,
preexisting inventory, forks, all venues and complete lifetime history
are not reconciled. Gross observed results are research estimates,
not verified holdings or net/lifetime realized P&L.

## MI.4C — Participant profiles

Read-only Wallets page at /wallets with recent/volume ordering, search by
address, observed receipt counts, matched gross P&L, gross return, matched
sale win rate, profit factor, unknown cost and ambiguity diagnostics.
Positive/negative observed gross classification requires at least 20
priced matched sales (a descriptive threshold, not statistical
qualification). No successful-trader or copy-trading ranking is claimed.
Profitability after fees and inventory reconciliation, complete history,
independent validation and trader scoring remain follow-on work.

## Local validation

    npm.cmd run mi:wallet:test
    npm.cmd run mi:test
    npm.cmd start

    $s = Invoke-RestMethod http://127.0.0.1:8788/api/mi/status
    $s.walletIntelligence
    $w = Invoke-RestMethod "http://127.0.0.1:8788/api/mi/wallets?limit=10"
    $w.wallets
    if ($w.wallets.Count -gt 0) {
      Invoke-RestMethod ("http://127.0.0.1:8788/api/mi/wallet?address=" + $w.wallets[0].wallet) | ConvertTo-Json -Depth 12
    }

All five new accounting and SQLite tests passed in Node.js 22.16 on
copies of the exact three committed Git blobs. Full repository and live
mainnet validation must be performed separately. No API key or account
history is needed for the unit tests. No old databases are deleted.

## MI.4C-FP — Behavioral fingerprint research

All nine requested features are now calculated from persisted accepted trade
receipts at profile query time. Existing wallet DBs require no reset,
migration or external requests. Feature version: MI4C-FP-1.

- Fixed sizing: exact raw quote amount histogram per quote currency;
  a descriptive fixed-size flag requires >=5 buys and modal share >=80%.
- Frequency: unique signatures within each coverage segment, first-to-last
  positive observed span, median and quartile intervals at chain timestamp
  resolution, same-second counts. Not a wall-clock rate.
- Holding: quantity-weighted acquisition age per matched FIFO disposal,
  separate segment/mint/quote groups. Excludes oversells and ambiguous slots.
- Diversification: observed unique token counts, largest mint activity share,
  trade-count HHI and buy-capital HHI when all buy values are available.
- Entry age: only a native CreateEvent with verified timestamp, slot and
  receipt time known by the trade receipt. Prior history without captured
  launch evidence remains unknown; first-seen is not a launch timestamp.
- Patterns: same-mint/quote/segment directional transitions and three-trade
  motifs; same-slot ambiguous groups excluded.
- Profitability: conditional observed gross P&L and matched sale metrics;
  fee, inventory and transfer reconciliation is still required.
- Capital: observed buy USD, sale proceeds, gross sales/buys, observed
  buy deployment per minute and matched cost basis / observed buy USD.
  Not actual invested capital, recycled funds or account balances.
- Similarity: on-demand comparison to at most 40 most recently active
  eligible wallets, 10–2,000 observations per wallet, at least four
  comparable features. Equal-weight descriptive distances; optional
  dimensions omitted when not supported. Return top 10 with component
  distances, exact modal quote match and shared observed mint counts.
  Not a calibrated probability, full search, ownership, bot or fraud claim.

The Wallets page now exposes these metrics, exact quote display, manual
profile refresh and a bounded Find similar wallets control.
GET /api/mi/wallet?address=... returns behavior.
GET /api/mi/wallet-similar?address=... returns bounded comparisons.

Six new regression tests are provided, including a fixture preserving
quantities and timings of 17 actual exported trades with mint aliases.
Five pure calculation tests passed in an isolated JS runtime; the
SQLite integration test and whole repository must be run in Node.
The live sample had 10 buys of 246913579 raw SOL units, 10 observed
tokens, 43 seconds span, 2 matched holding times (median 20.5 s), and
-6.349854 USD conditional matched gross P&L. Unknown launch age remains
unknown. These observations do not qualify the wallet as an automated
or profitable trader.

    npm.cmd run mi:fingerprint:test
    npm.cmd run mi:wallet:test
    npm.cmd run mi:test
