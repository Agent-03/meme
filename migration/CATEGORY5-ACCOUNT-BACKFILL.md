# Category 5 — targeted token-account cost-basis backfill

Parent: category5-alchemy-cohort-20261203-013239. Operator replay of 498ce45: 6/6 tests; 64 wallets, 287 qualified purchases, 294 unknown sales, 0 fully matched sales. Parent raw receipts and original audit remain immutable.

Select up to three accounts by unresolved sale count, not apparent profitability. Extend 10,000 slots earlier and include the parent window for overlap checks. Max 40 pages per account, 120 requests (12,000 estimated CU). Query finalized full parsed token-account address history through existing bounded Alchemy journal. Validate raw parent page hashes, target witness, parent audit hash, pagination, exact overlapping transaction identity; account ownership and cash flow derived using actual wallet owner. No P&L on missing/conflicting overlap, incomplete pagination or derivation errors. Prior unknown-basis sales must be matched by signature and slot, not by aggregate. Successful target account touches with absent owner/mint balance proof clear basis. Legacy strict ledger and collector unchanged.

```bash
PARENT=/srv/meme-radar/research/category5-alchemy-cohort-20261203-013239
BACKFILL=/srv/meme-radar/research/category5-alchemy-backfill-$(date +%Y%m%d-%H%M%S)
node scripts/category5-alchemy.mjs --self-test
node scripts/category5-alchemy.mjs backfill-init "$PARENT" "$BACKFILL" 3 10000 40
# Prompt for local API key; never commit it.
read -rsp 'Alchemy API key: ' ALCHEMY_API_KEY; echo
export ALCHEMY_API_KEY
node scripts/category5-alchemy.mjs collect "$BACKFILL"
unset ALCHEMY_API_KEY
node scripts/category5-alchemy.mjs backfill-audit "$BACKFILL" "$BACKFILL/backfill-audit.json"
```

Account-local conditional P&L only, never lifetime net profit. If no earlier acquisition is found, expand deliberately; do not relax evidence requirements. AWS self-test and live provider token-account history validation pending.
