# Category 5 — bounded pagination continuation and rejection diagnostics

The 1,000-slot non-Mayhem audit (bf3ec0536307986ff4d9c6132192712c428c85665e0fe1795332b3efe978111f) retained 5,018 participant records and 1,678/1,715 canonical participants. Three wallets stopped at eight pages (37 missing canonical participants). 60/63 exhausted provider windows; eight fully matched sales across one unresolved-role wallet, seven unknown sales; 156/1,678 canonical participants qualified isolated swap cash flow. All counts operator-reported, not independent proof of lifetime coverage.

Continue only capped wallets using the existing cursors, immutable continuation approval, prefix journal digest, and unchanged original plan hash. Increase the three page caps to 24; maximum 48 additional attempts (4,800 estimated CU), within original 504-request budget. Existing receipts are not fetched again. Original audit remains immutable. Rejection diagnostics record exact rejected outer instruction program/type and ownership predicates for canonical participants, with bounded witness examples; no new cash-flow admission rules. Full rejection shapes persist to audit; terminal output shows top 12. No verified net profit, no strategy qualification.

```bash
RUN=/srv/meme-radar/research/category5-alchemy-nonmayhem-20261203-021554
node scripts/category5-alchemy.mjs continue-init "$RUN" 24
# Enter API key locally, collect, then audit "$RUN" "$RUN/audit-inventory-v2.json".
```

AWS validation pending. If provider still leaves cursors open, do not assume completion or repeat all 63 wallets.
