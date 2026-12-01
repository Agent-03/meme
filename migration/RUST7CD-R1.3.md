# RUST.7CD-R1.3 — chronological independent AMM holdout
R1.2 AWS output: 15,487/15,487 exact historical rows, all four fees, 39/39 recovered native exceptions, zero exceptions; source cursor 9927757. The new script leaves all R1.2 model dependencies and Rust runtime unchanged. It verifies their bytes against commit 709c000 before use. No new model fitting.

## A — offline plan
Use the accepted R1.2 full report (not console output) and original RUST.7A-C JSONL. The later five-minute window is frozen at current canonical receive watermark, cursor, hash and rowid, with strict chain/slot/receipt/rowid disjointness and exclusion of every original AMM signature. All selected event rows are checked with the unchanged model, including the four individual fee amounts and gross/net. Minimum 1,000 rows and 30 per exact-input buy, standard buy and sell; any mismatch/unavailable fails. Cohorts explicitly report both assets, creator statuses and cashback coverage. Missing strata are not passes. Deterministically select up to 24 distinct direct-swap signatures by type and cohort, without looking at model residuals, prefer distinct mints. Multi-hop remains event-only. Full manifest and exceptions preserved outside the DB.

Run:
    python3 scripts/test-rust7cd-holdout.py
    python3 scripts/rust7cd-holdout.py --research ORIGINAL/research.jsonl --regression ACCEPTED_FINAL.json --output-dir NEW_DIRECTORY

No RPC, restart, or writes to DB. Return console output and population.json if failures. Population acceptance is not full holdout acceptance.

## B — native audit (only after A)
Repeat the same arguments and output directory with --native. Revalidates frozen population and manifest. Attempts bounded retained archive recovery if compiled meme-amm-witness is available and scan <=500k receipts. With explicit --native --execute, recover remaining signatures using existing Helius helper, hard cap 24 total attempted signatures per manifest, no automatic retries, successful cache verified. Do not use --execute until sample reviewed. Rate/auth errors stop new requests; unresolved attempts stay unresolved. No new provider.
Exact native CPI and direct instruction scope, input arguments and minimum/maximum bounds, user/pool base, user payment, nominal transfers and independent pre/post token-account balances. Transfer-fee and account lifecycle cases remain unavailable/fail closed. Buy routing compares the fixed LP and documented default-recipient v2 allocation; sell pool debit must cover user payment and match actual balance delta, but full sell fee allocation is not claimed. All 24 native samples must pass, at least 2 per trade kind; missing coverage leaves holdoutVerified false. An event-level match does not verify a spendable reserve, dynamic fee schedule, multi-hop end-to-end payment, or execution readiness. No production integration until separate review. Tests are fixtures only; actual AWS results required.
