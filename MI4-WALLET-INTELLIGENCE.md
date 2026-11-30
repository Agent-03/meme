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
