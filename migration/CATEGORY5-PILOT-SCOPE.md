# Category 5 pilot scope reconciliation

The completed pilot archived 119 of 120 attempted transactions, but the original strict canonical trade gate failed on three receipts. The projection diagnostic found cohort participants in UNSUPPORTED_QUOTE events. Preserve that original report unchanged. This sidecar requires all other original integrity gates and complete counters, verifies frozen cohort hash, bounds canonical event IDs to the original session and cutoff, and rereads only unmatched native receipts by exact receipt ID/hash. Unsupported exclusions require successful original RPC wire, exact signature/slot, program/name/payload and decoded cohort participant, unsupported state and no canonical trade row. Unexplained exclusions fail the new acquisition-scope gate. The original strict gate stays false. No unsupported quote accounting or full-history claim.

```sh
node --check scripts/category5-pilot-scope.mjs
node scripts/category5-pilot-scope.mjs --self-test
RUN=$(ls -dt /srv/meme-radar/research/category5-targeted-run-* | head -1)
REPORT=$(ls -t "$RUN"/report-final-*.json | head -1)
node scripts/category5-pilot-scope.mjs /srv/meme-radar/data/rust3 "$REPORT" "$RUN/scope-$(date +%Y%m%d-%H%M%S).json"
```

Uses existing release audit binary and existing canonical projection read-only. No collector restart, full archive rescan, additional RPC or new DB. State read is current, not an as-of database snapshot. Category 5 full acceptance remains open for inventory, net profit, unsupported assets, coverage and forward evaluation.
