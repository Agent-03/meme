# Category 5 — documented protocol participant partition

The operator's 10,000- and 250,000-slot backfills returned the same 208 account transaction records. All three selected accounts began at account creation with a zero balance and a mintTo issuance of 1,000,000,000,000,000 raw units (6 decimals) to the owner BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s. This is Pump's documented Mayhem SOL vault. Pump's official coin creation documentation identifies the SOL vault PDA and Mayhem token vault ownership; the published Mayhem disclaimer describes the one-billion token allocation and non-profit-seeking purpose. The chainstacklabs public CLI identifies the exact vault address. Sources are in the role registry report.

The original activity cohort is unchanged. The Mayhem vault accounted for 566 of 581 original cash-flow candidates and 291 of 294 unknown-basis sales. Preserve all observations and original audit artifacts. Report Mayhem separately and classify other addresses only as unresolved roles. Do not equate other addresses with independent traders. Do not assign zero cost to minted inventory. Mayhem issuance, capital funding, burns and protocol-specific fee treatment need separate economics in Categories 6/7/9.

New command:
```bash
PARENT=/srv/meme-radar/research/category5-alchemy-cohort-20261203-013239
node scripts/category5-alchemy.mjs role-audit "$PARENT" "$PARENT/role-audit-v1.json"
```
This reads and validates existing receipt hashes and parent plan/audit bindings, no RPC. An optional final `non-mayhem` argument to backfill-init selects unresolved sales outside the documented vault; existing backfill plans are unchanged. Use a fresh external evidence root. The resulting target membership is checked again at collect/audit. AWS validation is required; no full wallet inventory, net profit, independent-trader status or Category 5 acceptance is claimed.
