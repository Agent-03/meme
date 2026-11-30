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

## MI.4C-DISC — automatic wallet research and workspace

The existing SQLite wallet DB receives additive research, watchlist,
reconciliation-job and confirmed-evidence tables. No reset or history
redownload is necessary. The research index updates automatically in
bounded bursts, alternating recent and old records. Up to 50,000 receipts
per wallet are eligible for the full-history research query; larger
histories are explicitly excluded rather than truncated into a ranking.
Research categories show the top 50 indexed results, not all wallets.

- Large purchases: aggregate priced buy events by participant/signature;
  flag the largest observed transaction per wallet at $1,000 gross or more.
  Gross event amount is not actual wallet expenditure.
- Fixed-size discovery: fingerprint modal share >=80% with the same exact
  quote size observed on at least five distinct transaction signatures.
- Rapid activity: >=10 transactions in positive-span segments, >=10 seconds
  of observed span and >=20 transactions per observed minute.
- Research leaderboard: rank by conditional observed matched gross USD P&L
  only when >=30 priced matched sales, >=10 matched mints, >=80% of sell
  events matched and priced, positive earlier/later chronological halves
  with >=15 sales each, and >=10 non-tied new-mint holdout outcomes with
  unadjusted exploratory sign-tail p <=0.05. These are descriptive screens;
  selection bias, multiple comparisons, dependence, fees and complete
  inventory remain unresolved. Not a statistically verified edge.
- Clusters: deterministic greedy complete-link grouping within the 40 most
  recently active indexed eligible fingerprints, at least four shared
  feature dimensions and minimum pairwise similarity 0.85. No ownership or
  coordination inference.
- Watchlist: durable local preferences. Automatically enrich future
  accepted observed receipts, plus up to ten recent receipts on add.
  This is not a dedicated all-venue wallet subscription.
- Reconciliation: large and watched trades queue automatically, and
  already-available full transactions are used directly. Native RPC
  lookups share the configured collector scheduler, with no new spending
  cap or external analytics API. Evidence verifies matching signature,
  slot, transaction success, account keys, native balances, attributed
  token balances and payer fee. Missing account sides require creation/
  closure evidence. Compare expected gross net asset changes with
  confirmed transaction-wide account deltas, not per-swap spend or net
  P&L. SOL comparison includes wrapped SOL and excludes network fee;
  rent, tips, transfers and other instructions may remain.
- UI: compact black/gray desktop workspace, discovery categories,
  persistent watchlist, tabbed inspector, stable keyed participant rows,
  reconciliation requests and evidence display.

Endpoints:
    GET /api/mi/wallet-research
    GET /api/mi/wallet-reconciliation?address=...
    POST /api/mi/wallet-watch  {wallet,watching}
    POST /api/mi/wallet-reconcile  {wallet,signature}

Only local preference/observed-transaction lookup POST routes are added.
No trade routes or execution. Existing Helius configuration is unchanged.

    npm.cmd run mi:discovery:test
    npm.cmd run mi:wallet:test
    npm.cmd run mi:test

Four pure calculation regressions were executed in an isolated JS
runtime; the exact database schema and 25 research prepared statements
were checked in Node 22.16 with a separate SQLite harness, including
deduplication, priority, watchlist, reconciliation records and restart.
Full Node integration and live mainnet acceptance remain separate tests.

## MI.4C-DISC audit hardening (research record version MI4C-DISC-2)

This is a correctness audit of the previous discovery release, not the
planned multithreaded DISC.2 performance milestone.

- Chronological holdout excludes every mint with any observed activity
  before the split slot, not just earlier matched sales.
- Discovery queries, qualification totals and clusters require the current
  algorithm version and receipt count. Stale records are withheld until
  reindexed. scannedWallets counts current-version indexed profiles;
  indexedEver counts existing index rows, including stale ones;
  historyLimitExcluded identifies current exclusions above 50,000 receipts.
- Reconciliation version MI4C-RECON-2 rejects out-of-range raw amounts,
  excludes duplicate token balance accounts, and suppresses exact-match
  claims for incomplete, invalid or truncated receipt evidence.
  Partial transaction evidence remains partial after bounded retries;
  explicit verification can retry it. Late participants can reopen a
  confirmed job. Legacy comparisons are hidden until reverified.
- Watch preference polling no longer overwrites a pending local mutation;
  the UI distinguishes fixed-size discovery across distinct signatures
  from a repeated-event fingerprint and exposes index/queue status details.
- Existing databases and raw observations are preserved; profiles are
  reindexed under the new version without a reset.

Audit verification: six calculation/evidence regressions passed in an
isolated JS runtime using the committed modules. Ten revised SQL queries
were checked with Node 22.16 SQLite on a minimal isolated schema,
including stale-row and algorithm-version exclusion. Four new tests
were added to the discovery suite (nine total); three DB-backed discovery
tests and the complete integration suite remain to run in the real app.
The last user-provided full regression log predates the two fixture/static
test fixes; it showed 61 of 63 passing. Expected full suite is now 67.
No claim of verified net profitability, full wallet coverage, calibrated
statistical significance or market-wide clustering. The planned indexing
worker upgrade and live data acceptance remain separate work.

## MI.4C-DISC.2 — High-performance wallet research

Production research now runs in a configurable pool of 1–8 Node worker
threads (automatic default up to four). The durable SQLite dirty queue
is populated from historical unindexed/stale profiles and maintained by
an insert trigger. Workers read consistent snapshots and never write
the collector database. The coordinator accepts only results matching
the current receipt count; stale jobs remain queued. Historical and
recent dirty wallets share the scheduler. Failed workers restart.
Existing receipts and watchlists are preserved. Research version
MI4C-DISC-3 intentionally rebuilds the derived index.

Each worker caches up to 256 wallet histories / 100,000 receipts, reading
only appended row IDs on cache hits. The shared fingerprint accumulator
updates quote sizes, mint counts, capital and launch-age observations
incrementally, and invalidates only touched sequence/segment summaries.
Accounting and eligibility are recalculated for changed wallets; this
preserves the conservative FIFO, ambiguous-slot and late-arrival rules.
Evicted histories are rebuilt, not truncated. Exact global quantiles
still require sorting; this is not a fully constant-time algorithm.
The 50,000-receipt per-wallet analysis limit is reported separately.

All current eligible indexed fingerprints (10–2,000 receipts) enter an
approximate population-wide sorted-neighborhood clustering worker.
It compares at most 32 neighboring candidates and limits groups to 32
members, validating every admitted pair at the existing similarity
threshold. It is not exhaustive all-pairs clustering. Snapshots are
persisted, and stale groups are withheld from the first 100 displayed
groups. Manual similarity remains a bounded comparison. Leaderboard and
category counts only use current indexed results.

The first descriptive eligibility checkpoint per wallet is persisted
before prospective follow-up. Subsequent observed mints must have no
earlier observed activity and must satisfy receipt time, slot and chain
time cutoffs. The first priced matched sale on each of up to 20 new
mints forms an exploratory fixed-size follow-up. Missing events, fees,
opening inventory, multiple testing and dependence still prevent
scientific significance or verified net-profit claims.

The progress panel shows current/pending profiles, worker counts and
errors. The research API exposes worker elapsed time, completed per
second, incremental reads, receipts read, stale results, restarts,
category counts, reconciliation evidence counts and a signature-coverage
snapshot. Raw confirmed public transaction evidence is now persisted
when reconciliation succeeds. Old reconciliation records may not have
the original raw transaction in this database. Observed-history coverage
does not imply complete wallet histories or all-venue activity.

### Audit acceptance and export (Windows)

    npm.cmd run mi:performance:test
    npm.cmd run mi:wallet:test
    npm.cmd run mi:test
    npm.cmd start

In a separate PowerShell window while the app runs:

    npm.cmd run mi:wallet:export

The command produces exports/meme-mi4-wallet-audit-<timestamp>.zip.
The archive includes full stored receipts, profiles, segments, current
and stale research, dirty jobs, full cluster snapshot, watchlist,
prospective checkpoints, reconciliation jobs and available raw
transaction evidence. It contains a consistent SQLite read snapshot,
quick_check, receipt/profile count cross-check, live diagnostics sampled
before the database snapshot, Git revision and SHA-256 of preceding
NDJSON lines. No .env or API credentials are included. The archive
contains public wallet addresses and local watchlist preferences.
For exports too large for Windows Compress-Archive, run
node scripts/export-mi4-wallet.mjs to retain the uncompressed NDJSON.

### Verification status

13 pure calculation/evidence regressions passed using exact committed
module logic in an isolated JS runtime. Four new performance tests
include two database/process-backed checks (real worker restart and
export integrity), plus prospective cutoff and incremental parity.
The database/process-backed tests and full Node suite still require
execution. GitHub CI reported failed jobs; log retrieval returned
BlobNotFound and job step summaries were empty, so the cause is not
verified. No measured live speedup or certified profitability is claimed.

## MI.4C-DISC.3 — Historical wallet intelligence and audit repairs

DISC.3A–I implementation is committed, with live acceptance pending.

- Atomic worker index save/dirty removal; startup cleans already-current
  dirty entries. Hot wallets retain monotonic stale snapshots but stale
  records never qualify or enter current rankings. A hot wallet can use
  a smaller batch. Existing wallet receipts and research remain intact.
- Finalized getSignaturesForAddress pages (1,000 entries) persist their
  head/backfill/refresh cursors and original signature metadata atomically.
  The refresh head cannot advance if its prior anchor is missing. Anchor
  gaps, pending/partial/unavailable jobs and retries are explicit.
- Auto-track up to 25 high-activity/volume wallet addresses by default,
  independently of manual watchlist/history selection. MI_HISTORY_AUTO_TARGETS
  configures automatic target count (0–1000). Pausing a target prevents
  further page scheduling and jobs exclusive to that paused target.
- Finalized transaction details are stored separately from live receipts.
  Slot-matched raw reconciliation evidence can be reused when a finalized
  signature page confirms its identity. Historical events do not modify
  live token prices or retroactively become live trade signals.
- Exact BigInt lamport and raw token accounting. Use native decoded event,
  matching participant/token balances, signer, and direct-swap instruction
  evidence. Include wallet and touched owned-token account lamport changes
  so internal rent and wrapped SOL movements are not counted twice.
  Preserve event fee fields and actual network fee, without summing
  possibly overlapping fee fields. Explicit external wallet transfers are
  reported separately; no assumption that they are Jito tips. Strict FIFO
  excludes these; a second conditional cash-flow estimate includes them.
  Failed transaction fees are separately reported. No invented historical USD.
- Account-level continuity and known opening inventory checks prevent
  unmatched sales or unknown earlier basis from becoming zero-cost profit.
  Missing transactions, unclassified disposals and same-slot ambiguity
  break the known FIFO chain. Results are conditional SOL cash-flow P&L
  for evidence-supported swaps, not verified lifetime net profit.
- Separate read-only history analysis worker, durable revision-tagged
  summaries, exact-size/cadence/reentry/holding-time fingerprints.
  History analysis limit is 20,000 address signatures per wallet; larger
  histories are reported as excluded rather than silently truncated.
- A prospective research checkpoint requires positive chronological halves,
  at least 30 matched sales on at least 10 mints, limited unresolved
  disposals, and completed available address-list evidence. Seven-day
  fixed follow-up and first 20 new-mint outcomes; prespecified nominal
  alpha allocation .05/(ordinal*(ordinal+1)). No p-value before deadline
  or while address history evidence is missing. These nominal tests
  do not establish independent observations, full coverage or true net edge.
- Wallets > History tracking / History & Costs shows recovery progress,
  strict and transfer-inclusive P&L, raw fee/discontinuity diagnostics,
  strategy fingerprints and prospective results. Manual history tracking
  is local preference only, no trading.
- Export command remains npm.cmd run mi:wallet:export. ZIP includes the
  NDJSON database snapshot plus a verification JSON report. Replay verifies
  checksum, counts, current gross research records, original receipt keys,
  historical evidence from raw transactions, current history ledgers and
  fingerprints. Stale records are reported, not counted as current.
  The verifier uses a temporary disk-backed SQLite receipt index and
  deletes it on exit. No API keys or environment files exported.

Current scope is **wallet-address history**, not a guarantee of all
owned token-account transfers or all-venue lifetime history. Historical
balances do not prove full inventory. RPC availability, archive retention,
coverage gaps and ambiguous instructions remain explicit blockers.
Existing local RPC settings/defaults are not automatically raised.
The configurable ceiling is now 600 requests/minute and 10,000,000/day;
actual throughput remains serialized and provider-limited. Only use
higher configured settings consistent with the desired provider usage.

Acceptance:
    npm.cmd run mi:history:test
    npm.cmd run mi:performance:test
    npm.cmd run mi:wallet:test
    npm.cmd run mi:test
    npm.cmd start
    npm.cmd run mi:wallet:export

Six new history tests were added. Eight isolated arithmetic/evidence
checks passed with mocked decoded events and exact production reconciliation
and accounting functions. Sixteen transformed JavaScript source files
passed parsing. A real Node 22.16 SQLite isolated harness passed schema,
revision, page checkpoint, anchor, dirty analysis and pause checks.
The complete Node regression suite, actual native decoder fixtures,
history worker, live provider recovery and Windows export wrapper remain
to be executed locally; no full-suite certification is claimed.

## MI.4C-DISC.3R — High-throughput historical recovery

The prior live snapshot contained 81,410 listed address signatures,
232 raw transactions and 81,117 pending jobs. This release preserves
existing data and addresses the signature/detail imbalance.

- Concurrent recovery: up to eight HTTP requests in flight by default,
  independently of the live RPC mutex. Native history uses the same
  configured logical-request pacing and persistent daily ledger. A JSON-RPC
  batch consumes one logical allowance per member, not one per HTTP call.
  Validate response IDs, reject duplicates, and back off on rate limits.
  Unsupported batch requests fall back to single requests.
- Primary recovery: Helius native getTransactionsForAddress, finalized,
  jsonParsed, full transactions, all statuses, tokenAccounts=balanceChanged.
  Default 100 transactions per page. Persist fixed slot ranges, cursor,
  raw transaction, range receipt and canonical position in one transaction.
  Do not advance a cursor on malformed or overlapping data. First recover
  the observed interval; then extend earlier and newer ranges independently.
  If full pages are unavailable, fall back to standard Solana RPC.
  Helius plan capability and credits are not verified by the local budget.
- Focus wallet: BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s
  is the default focus when already observed/tracked; priority 1000 and
  existing queued jobs are promoted. Paused targets remain paused.
  Other targets can run concurrently. A configurable backlog threshold
  (default 5000 pending/inflight distinct jobs) pauses signature-only
  discovery, not full-transaction pages or recovery of existing jobs.
- Canonical order: use finalized full-page transactionIndex, or finalized
  getBlock transactionDetails=signatures for ambiguous slots. Store
  provenance and enforce one signature per slot/index. Unknown or
  conflicting order remains ambiguous. Recovery retains raw source proof.
- Owned accounts: indexed balance-changing token-account history where
  available; standard fallback uses finalized current-owner snapshots
  (both token programs), observed historical token account ownership,
  and durable account signature pages. Candidate signatures enter the
  wallet ledger only after raw transaction metadata proves participation
  or ownership at that transaction. Current ownership is not historical
  proof; old closed/undiscovered accounts can remain missing.
- Streaming accounting: no 20,000-address-signature history cutoff.
  SQLite ordered iterators and slot groups avoid materializing every raw
  transaction at once. FIFO lots, matched outcomes, and exact quantile
  samples still scale with actual trade activity. Gross live research's
  separate 50,000-receipt limit is unchanged. History analysis is a worker;
  recovery is asynchronous HTTP with synchronous atomic SQLite writes.
- Costs: exact native and touched owned-account balance deltas, canonical
  FIFO, raw network fees, event fee fields, explicit external transfers,
  unresolved inventory, and a sensitivity result subtracting all observed
  failed fees from matched cash-flow P&L. Do not sum overlapping event
  fee fields or label unrelated transfers as tips. Strict and inclusive
  results remain conditional, not lifetime net profit. No historical
  USD price is fabricated.
- Dashboard: focus wallet shortcut, current-version evidence progress,
  pending count, actual session-average transactions/sec, HTTP requests
  in flight, full/batch/single fallback, canonical ordering and ownership
  metrics. Old profiles/evidence are versioned; stale validation is withheld.
- Export: existing npm.cmd run mi:wallet:export includes sanitized RPC
  counters and effective limits, canonical block/full-page proof, ranges,
  ownership evidence and history snapshots. Disk-backed verifier reproduces
  current gross profiles, raw historical derivations, canonical positions,
  range counts, ownership candidate checks and current historical ledgers.
  Empty evidence or unmatched samples are explicitly not historical
  acceptance. ZIP creation uses streaming .NET ZipArchive; original files
  survive compression failure. Windows large-archive behavior needs local
  acceptance testing.

Optional .env settings (existing RPC settings are preserved):
    MI_HISTORY_FOCUS_WALLET=BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s
    MI_HISTORY_CONCURRENCY=8
    MI_HISTORY_BATCH_SIZE=10
    MI_HISTORY_PAGE_SIZE=100
    MI_HISTORY_BACKLOG_LIMIT=5000
    MI_HISTORY_FULL_PAGES=1

The full-history provider filter cannot cover token-account metadata
before slot 111491819; fallback is limited to discovered/current accounts.
Range completion is provider-reported enumeration, not proof of all
lifetime inventory. Qualification remains prospective and exploratory.
No order execution or copy-trading functionality was added.

Acceptance:
    npm.cmd run mi:recovery:test
    npm.cmd run mi:wallet:test
    npm.cmd run mi:test
    npm.cmd start
    npm.cmd run mi:wallet:export

Eight new history regression tests bring the history suite to 14 tests.
Sixteen targeted checks passed in an isolated JS runtime (production
math and HTTP response handling, with decoded events/HTTP mocked;
one check verifies DOM IDs). A separate actual Node 22.16 SQLite smoke
harness passed focus priority, range exclusion, durable job claims,
atomic rollback/commit, revisions, canonical uniqueness, ownership
candidate isolation and quick_check using the committed schema/query
forms. The entire private repository could not be cloned into this
execution environment (GitHub DNS unavailable); PR CI on an intermediate
commit reported failure and log retrieval returned BlobNotFound.
Full real decoder/database/worker and nonempty export integration tests,
Windows ZIP wrapper, and live throughput/coverage still require local
acceptance. No claim of measured speedup or scientific trading edge.

## DISC.3R-P — parallel adaptive downloader

Preserve the original parent range and receipts, partition unfinished focus
OBSERVED/RECENT ranges into up to eight independent slot ranges, and fetch the
boundary slot again. The effective coverage view and audit validate the split.
Historical HTTP can overlap the live RPC mutex while sharing global pacing and
persistent allowance. Adaptive page sizes start at the configured value and
increase toward 1000 after successful fast full pages; transport failures
reduce size and concurrency. Start at four lanes (or lower configured ceiling),
ramp on success, retain full-page support on transient errors. Read response
bodies with a 64 MiB bound; report sanitized transport reasons and separate
network, parse and ingestion timings. Rolling download rates can include
repeated boundary receipts; current evidence counts remain unique.

Optional settings:
    MI_HISTORY_CONCURRENCY=8
    MI_HISTORY_FOCUS_PARTITIONS=8
    MI_HISTORY_PAGE_SIZE=100
    MI_HISTORY_MAX_PAGE_SIZE=1000
    MI_HISTORY_ADAPTIVE=1

Four new regression tests (18 history tests total); the nonempty export
regression now exercises a split parent. 17 isolated checks passed using
committed production JS and mock HTTP; nine modified sources passed transformed
parsing. Full Node/SQLite integration and live provider performance remain
unverified. Preserve the existing database; no reset or increased RPC budget
required. No changes to wallet qualification or strategy trading logic.


## DISC.4 — Program-mediated participant intelligence

History evidence version MI4C-HISTORY-3; fingerprint version 3. Existing
direct-swap restrictions remain. The first supported mediated pattern is a
single native-SOL Pump.fun trade nested under an outer executor, with complete
scoped logs, one exact CPI event, a matching owned token transfer, stable
token-account lamports and an exact native account cash change. Unsupported
routing, token account lifecycle changes, wrapped quote, arbitrary sibling
instructions, mismatched cash and incomplete evidence are withheld. A
program, asset account and signer/fee payer are distinct observed roles,
not a proven ownership cluster. No trading is enabled.

Qualified mediated swaps enter the same conservative canonical FIFO ledger.
The observed third-party network fee is not assigned to the asset account;
matched purchase/sale fee sensitivity is reported separately (pro-rata buy
fee allocation across partial sales). This is neither complete entity-level
cost attribution nor verified net profit. The forward-cohort version changes
and mediated cohorts are withheld pending economic cost attribution.

Migration is transactional, durable, priority-ordered and local-only. It
seeds tasks for existing matching-slot raw records with missing/currently
outdated evidence; each 500 ms server maintenance cycle processes up to 50
records, yielding after a 25 ms soft processing budget. Raw data, canonical
order, cursor and range proofs stay intact. Current evidence counts may fall
immediately after version migration and recover as local tasks finish.
The verifier replays evidence, mediated ledger fields, fingerprint and
migration proofs. DISC4 acceptance is separate from general replay status.

Archive screen (prior user-supplied 2026-11-30T05-16-45-630Z export):
6,998 focus-account raw transactions inspected with an independent Python
structural/native-balance check; 3,304 buy and 3,319 sell transactions match
the targeted pattern (6,623 total). This is not an exact production decoder
replay or a realized P&L estimate. Four new regression tests (22 history
tests total), including a restart/migration/export integration fixture.
Four fixture tests executed using committed JS schema/decoder/accounting in
an isolated Buffer-compatible harness; direct regression and nested positive
and negative cases passed. Migration SQL independently exercised on Node
22.16 SQLite: idempotence, priority, slot exclusion, rollback, commit and
raw retention passed. Full Node regression and live archive replay require
local verification. No reset or new environment variables necessary.

Next acceptance: local migration pending zero; inspect qualified/rejected
counts, matched sales, fee sensitivity, stale analysis and archive verification.
Do not promote a participant or strategy on this evidence alone.
