# Category 5 — independent Alchemy address history

Alchemy Free documents 30M CU/month and 300 CU/s, with getTransactionsForAddress at 100 CU/request and up to 100 full transactions/page. Endpoint: https://www.alchemy.com/docs/chains/solana/solana-api-endpoints/get-transactions-for-address . Historical account state is paid and not assumed here. API entitlement/response shape must be validated against operator key.

Use separate credentials, Solana Mainnet. Helius live collection stays unchanged. No new SQLite database, no duplicate canonical raw export, no concurrent writes to the live archive. Independent finalized address history is retained in immutable gzip RPC page receipts, SHA-256 checked against pre-request journal and plan; overlapping addresses can physically duplicate page content but logical transaction identities are deduplicated in reporting. The original cohort and baseline are verified and unchanged. No automatic retry; every attempted call consumes one durable local budget ticket before HTTP. Restarting collect on same run resumes remaining pagination/attempt budget. If stopped abruptly and a lock remains, verify the original process is gone before removing only that lock directory. A crash after request reservation counts as a spent attempt; no claim of exact provider billing. Keep free plan, check account dashboard. Requests are sequential, at least one second apart after successful page processing.

Initial probe chooses first four frozen activity wallets, last 10,000 slots ending at baseline cutoff, two pages each, max eight calls/800 estimated CU. Include failed transactions and off-venue address history, no success-only filter. Larger bounded runs require explicit new root and limits; not automatic. No claim of complete token-account-only history or independently verified ownership.

```bash
cd /srv/meme-radar/app
node --check scripts/category5-alchemy.mjs
node scripts/category5-alchemy.mjs --self-test
BASE=/srv/meme-radar/research/category5-stream-v2-20261202-215225
RUN=/srv/meme-radar/research/category5-alchemy-$(date +%Y%m%d-%H%M%S)
node scripts/category5-alchemy.mjs init /srv/meme-radar/data/rust3 "$BASE" "$RUN" 4 2 8 10000
# Set ALCHEMY_API_KEY only on the AWS host, do not put it in Git or paste into chat.
read -rsp 'Alchemy API key: ' ALCHEMY_API_KEY; echo
export ALCHEMY_API_KEY
node scripts/category5-alchemy.mjs collect "$RUN"
unset ALCHEMY_API_KEY
node scripts/category5-alchemy.mjs audit "$RUN" "$RUN/audit.json"
```

Audit is zero RPC; compares finalized page rows to original baseline-bounded canonical events, tracks missing canonical participants and adds missing transaction barriers to the existing conditional SOL FIFO. Full terminal pagination and zero conflicts/errors are explicit checks; full category green remains false until independent coverage, inventory, profitability and forward acceptance are established. A full page without next token remains ambiguous. AWS live validation and actual provider schema/billing pending.
