# Category 5 — Wallet Intelligence: integrated implementation and acceptance

Scope is the agreed eleven subcategories; no new categories. Category 4's supported evidence passed, strict historical LP state remains open. Current Rust projection and receipt archive stay authoritative, with no legacy DB migration or production schema change. Earlier JS wallet modules (MI4-WALLET-INTELLIGENCE.md) contain tested conditional FIFO, behavioral/frequency/sizing, discovery, address-history ledger, mediated execution proof and prospective cohort logic; the current Rust runtime had canonical trade/event rows and activity statistics but no corresponding wallet projection. This release bridges the Rust source into an isolated research SQLite snapshot and reuses those algorithms rather than duplicating the old runtime. Rust native binary + Node 22 research sidecar; no dependency additions, RPC, keys, orders or trading routes.

| Subcategory | Existing reusable capability | Integrated deliverable | Remaining qualification/data gap |
|---|---|---|---|
| 5.1 discovery | native trade user, legacy wallet store | complete frozen canonical trade membership and wallet index, exact source count/hash | wallets absent from canonical projection, nonmarket actors |
| 5.2 history | legacy address/range/owned-account recovery, native raw receipt archive | full retained canonical rows, bounded native receipt history, explicit missing/conflicting records and continuity accounting | independently complete address/owned-account history, finalized block ordering, historical transfers |
| 5.3 fingerprint | legacy nine-feature accumulator | per-wallet exact modal sizing, motifs, diversification, entry/capital and observed profitability | behavior inference is not intent |
| 5.4 frequency/holding | legacy intervals and FIFO age | transaction-deduplicated observed intervals, raw FIFO age, ambiguous slots refused | capture segment gaps and verified chain ordering |
| 5.5 entry/exit | native CreateEvent and legacy causal entry | launch receipt must precede buy in slot/time/receipt; observed exit outcomes | absent launch, transfer-based exits, causal market context beyond observed |
| 5.6 sizing | native raw amounts and legacy capital | separate SOL/USDC raw flows, exact integer lot basis, sizing/frequency/diversification | portfolio capital or total balances unavailable |
| 5.7 profitability | legacy USD FIFO and isolated SOL native cash ledger | exact raw quote FIFO, fresh last-observed trade-ratio marks, conditional USD estimates, SOL native cash-flow and USDC direct owned-token delta candidates | historical full balances, all fees/tips/transfers, full USDC cash FIFO and independent net P&L not verified |
| 5.8 systematic | fixed-size/frequency descriptive screens | existing thresholds and candidate evidence | automation/strategy identity cannot be inferred solely from patterns |
| 5.9 mediated | legacy DISC4 verifier | native raw role and exact nested SOL Pump.fun verifier; canonical payload link | unsupported routes retained/refused, third-party costs and ownership not proven |
| 5.10 consistency | legacy chronological new-mint gates | same descriptive sample/diversity/chronological/exploratory screens | selection bias, dependence, independent holdout and net profitability |
| 5.11 forward | legacy cohort concept | immutable fixed activity-selected cohort, source checkpoint, repeatable capture/follow/watch, strict future new-mint evaluation | seven-day window completion and independent coverage, continuous production worker not deployed |

## Staged testing and actual acceptance

A/B/C/D are implementation batches, not additional roadmap tasks. First run the legacy and new deterministic regressions, Rust workspace tests/lint/build. Then run one frozen historical snapshot and one subsequent real snapshot with the same baseline cohort. The source is read-only, output is new isolated research directory. A complete projection scan can hold a read snapshot and consume disk/WAL headroom; use explicit max-trades budget (default 10m, max 20m); above limit fail rather than silently truncate. Profiles above 50k trades are explicitly excluded, not ranked. Native scan default last 500k receipts, max 1m; optional --native-through and --native-hash for historical evidence. It is not a full archive scan or external address backfill. Full raw NDJSON and database are hashed and retained. No production data changes. One final read-only comparison checks old trade rows unchanged, both artifact manifests, SQL raw membership/flows, all eleven supported smoke gates and actual future data. It never sets category5Green on the basis of smoke coverage. Need independent raw-ledger, history, fee, routing and forward evidence qualification before promoting full acceptance. Tests in this commit are fixtures, not live/mainnet acceptance. Rust build and Node integration still require AWS execution.

```sh
node --version
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo build --workspace --release --locked
node --test test/mi4-wallet.test.mjs test/mi4-fingerprint.test.mjs test/mi4-discovery.test.mjs test/mi4-history.test.mjs test/mi-disc4r1.test.mjs test/category5-wallet.test.mjs
BASE="/srv/meme-radar/research/category5-baseline-$(date +%Y%m%d-%H%M%S)"
node scripts/category5-wallet.mjs capture --directory /srv/meme-radar/data/rust3 --root "$BASE"
FOLLOW="/srv/meme-radar/research/category5-follow-$(date +%Y%m%d-%H%M%S)"
node scripts/category5-wallet.mjs capture --directory /srv/meme-radar/data/rust3 --root "$FOLLOW" --baseline "$BASE"
node scripts/category5-wallet.mjs accept --baseline "$BASE" --follow "$FOLLOW" --output "$FOLLOW/acceptance.json"
```

No claims of successful AWS compilation/live testing yet; fix actual failures after reports, not by changing historical qualification. Status: implementation delivered for supported research scope; acceptance pending; all eleven tracked.
Integration review: artifact manifests bind binary and research algorithm hashes across baseline/follow. Cohort selects only profile-budget eligible wallets; malformed native decodes are explicit failures. Research filesystem must have at least 5 GiB free (not a full capacity guarantee); verify actual free disk and collector WAL headroom before full snapshots. Full end-to-end build/real validation is not yet observed. The current implementation is a Rust evidence bridge with a Node research sidecar, not a native Rust wallet projection or automated full-address backfill.

## Streaming v2 — oversized-wallet conservation correction

The streaming capture supersedes the legacy SQLite capture commands above. The first streaming run processed 2,364,405 canonical rows but excluded a 263,502-row wallet under the old 50,000-row cap. The exclusion guaranteed a failed profileRawFlowsExact check; the prior run did not establish the absence of any other mismatch.

V2 retains each canonical wallet intact up to an explicit default 500,000-row budget (hard maximum 1,000,000). It does not chunk FIFO, reset behavior or omit high-activity wallets. Exceeding the budget aborts without a final report. This is a bounded in-memory wallet implementation, not an external-memory or incremental native wallet engine. The research summary no longer spreads all timestamps into a function call. Per-wallet conservation is checked from the actual emitted profile's exact integer flow buckets against source rows; aggregate profile totals must match independently computed Rust totals. The report includes both totals and large-wallet diagnostics. The separate bounded native receipt scope and 50,000-record native wallet guard remain unchanged and explicitly reported.

Use a fresh v2 baseline: v1 artifact/implementation hashes and frozen cohort membership cannot be mixed with v2. Preserve the v1 outputs for provenance. The seven-day clock restarts at the new cohort selection. No changes to source SQLite, ZSTD archives, RPC, or trading. Full independent inventory, fees, transfer, USDC net accounting, and prospective coverage remain unqualified.

```sh
node --check scripts/category5-stream.mjs
node --test test/mi4-wallet.test.mjs test/mi4-fingerprint.test.mjs test/mi4-discovery.test.mjs test/mi4-history.test.mjs test/mi-disc4r1.test.mjs test/category5-wallet.test.mjs
BASE="/srv/meme-radar/research/category5-stream-v2-$(date +%Y%m%d-%H%M%S)"
node --max-old-space-size=4096 scripts/category5-stream.mjs capture --directory /srv/meme-radar/data/rust3 --root "$BASE" --max-trades 20000000 --native-span 500000
```

Check actual memory availability before running. Report must show zero canonical exclusions, exact population/partition and Rust/Node/profile flow reconciliation. New test fixtures are not AWS qualification; category5Green remains false. No new roadmap tasks.
