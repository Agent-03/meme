# Revised Category 5: trading-relevant wallet intelligence

Goal: characterize meme-token market participants, capital deployment, historical conditional returns, and observable accumulation/distribution in service of later quantitative signal validation. Preserve forensic and finalized acquisition work as independent evidence lanes; no requirement to decode every obscure transaction or prove every wallet profitable. Missing evidence is explicit, not zero or success. No change to frozen forward baseline, prior results, or engine.

## Roadmap (supersedes previous Category 5 acceptance criteria)

5.1 Discovery; 5.2 Historical trading reconstruction; 5.3 Behavioral fingerprints; 5.4 Frequency and holding; 5.5 Entry and exit; 5.6 Sizing — validated within observed scope.
5.7 Profitability and return intelligence — conditional matched raw and native accounting, coverage and concentration, not wallet-wide net profit.
5.8 Capital and influence — observed gross deployment, relative buy sizes, share of observed token buy flow; actual wallet balances and price impact are separate unknowns.
5.9 Role classification — documented vault and observed intermediary exclusions; signed activity and systematic sizing are descriptive, not ownership or proven automation.
5.10 Quality and reliability — fixed transparent eligibility gates; no learned weights, no verified skill.
5.11 Accumulation/distribution — recent exact quote/base flow per address/mint/quote, no cross-currency arithmetic.
5.12 Convergence — distinct candidate addresses with shared transaction participants excluded; coordinated ownership remains unknown.
5.13 Continuous monitoring — immutable timestamped snapshots; prior frozen seven-day observation remains independent; continuous production integration and prospective return tests still pending.

Completion is capability-based: validated conservation, provenance, explicit coverage and unknowns, reproducible features, role exclusions and no lookahead. Strategy predictiveness, execution economics and profit verification are later research gates. New feature thresholds are exploratory defaults, not trading rules. Initial version builds an offline compact index and produces recent checkpoint reports, not an always-on trading engine. A historical profile calculated later cannot be treated as available at an earlier signal timestamp.

Commands:
`node scripts/category5-trading-intelligence.mjs build BASE COMPLETION NEW_INDEX`
`node scripts/category5-trading-intelligence.mjs snapshot DIRECTORY INDEX NEW_REPORT 256`
No additional RPC or database writes. New implementation requires AWS validation.
