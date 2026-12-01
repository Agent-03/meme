# RUST.7A-C — executable liquidity research foundation

Read-only Rust offline/live snapshot research; no new schema, RPC request, trading or changes to collection. Five-minute window anchored to last canonical trade receive time (marketAgeMs reports age); at most 200k rows, fail closed if exceeded. Exact raw integer reserve/amount fields and u128 intermediates. Latest series observation includes unavailable states instead of substituting old marks. Raw SOL/USDC units never mixed. Four model sizes: 1,10,100,500 bps of effective base reserve. Gross buy ceil(y*b/(x-b)), sell floor(y*b/(x+b)). Reject outputs above real reserves, zero/overflow. These are mathematical conditional scenarios, not transaction-executable quotes. Native fees retained as individual fields, not summed because creator/cashback/buyback/holder allocations may overlap. No fee schedule or transfer extension validation.

Curve: assume reported post-event reserve fields; reconstruct candidate prior state with observed gross amounts, report exact/one raw unit/mismatch/bounds/unavailable over every canonical row. A one-unit difference is a separate outcome, not a validated rounding rule. AMM: use reported pre-event reserve fields with signed virtual_quote_reserves, reject invalid effective amounts. No manufactured post-state; separate canonical vault witness not combined across slots. The newest AMM event is historical pre-state, not live state. Source references verified independently against recorded trade and event, not redecoded raw program bytes. Independent Python Fraction calculations compare all row counts, latest series selection, scenarios, event fee fields and separate vault witnesses. A pass is arithmetic parity, not protocol equivalence; inspect empirical match distributions before any quote promotion.

Official upstream reference: pump-fun/pump-public-docs docs/PUMP_SWAP_README.md blob c2837ee4dd0f8a4839ec41f920369c05d90ca0fc (effective quote reserves); docs/FEE_PROGRAM_README.md blob 20b48370e1cc6ac5bdaead8209e369e9b949b362 (dynamic fee tiers). Existing project pinned decoder schema used.

Run from app directory:
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo build --release --bin meme-liquidity-research
python3 scripts/test-rust7a-audit.py
Use a unique output directory and shell redirection with &&: target/release/meme-liquidity-research /srv/meme-radar/data/rust3 > research.jsonl && python3 scripts/rust7a-audit.py --research research.jsonl --output audit.json.
No collector restart required; stopped collector is allowed. If live, run five-minute performance regression concurrently separately. More work: validate event timing and rounding, native account/fee config/transfer extension support, live executable quotes, position sizing in USD, exit constraints, depletion, migration, cross-market scope, historical and operational acceptance. Do not enable execution.
