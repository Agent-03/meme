# Category 5 — account-local conditional inventory replay

The 64-wallet 100-slot qualification returned 1,607 participant records, 742/742 known canonical participant matches, 581 qualified swap candidates and zero legacy matched sales. 887 opening-basis mismatches were recorded (not distinct accounts); the largest wallet had 30/30 first recorded pre-balance accounts nonzero. These are operator-reported pilot results, not proof of complete owned-account history.

This independent replay retains unknown opening quantities ahead of known qualified purchase lots. It consumes unknown first, never emits P&L for mixed/unknown sales, conserves raw token quantities and restricts known-cost trades to exactly one changed owned token account. Unqualified movements reset affected account cost basis; missing/ambiguous evidence clears account state. Legacy strict wallet ledger remains unchanged. This is account-local conditional FIFO, not proof of wallet-wide FIFO, actual net profit, tax basis, or complete ownership. No extra RPC or new database.

```bash
node --test test/category5-account-inventory.test.mjs
node scripts/category5-alchemy.mjs --self-test
RUN=/srv/meme-radar/research/category5-alchemy-cohort-20261203-013239
node scripts/category5-alchemy.mjs audit "$RUN" "$RUN/audit-inventory-v1.json"
```
The audit output is immutable and separate from the original. Compare the old and new accounting on identical page evidence; retain the original qualification artifact. If zero fully matched sales remain, backfill owned token account history to verified openings rather than loosen accounting. Tests and AWS evidence replay must be validated before acceptance.
