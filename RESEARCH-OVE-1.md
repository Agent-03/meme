# OVE.1 — Organic Volume Expansion (experimental)

**Status: research-only, not profitable or approved for trading.** No wallet, orders, real fills, or executable quotes.

## Why this experiment instead of another early-launch sniper?

| Candidate | Available evidence | Decision |
| --- | --- | --- |
| Early-launch raw momentum | High-volume and high-trade-count can be manipulated, with severe rug exposure | Deprioritize |
| Post-graduation continuation | Requires cryptographic/venue-level proof of actual migration and trustworthy sell routing | Defer |
| **Organic volume breakout from a price base** | Existing PumpDev time-stamped trade/FDV and observed-wallet data can test it prospectively | **Add as independent observation research** |
| DIP RECLAIM | Existing pullback/stabilization/reclaim research with reserve-model paper scenarios | Preserve as separate benchmark |

Research context: 2026 work documents significant trading manipulation and fraudulent memecoin failure modes. On-chain token-account concentration is not a proof of distinct beneficial owners, and a price or FDV display is not an executable fill.

- [Meme Coin Factories: Uncovering Large-Scale Manipulations on pump.fun (CCS 2026)](https://www.andrew.cmu.edu/user/nicolasc/publications/ST%2B-CCS26.pdf)
- [Catching the Rug: Early Prediction of Fraudulent Memecoins on Solana via Machine Learning (2026)](https://arxiv.org/abs/2608.20271)

## OVE.1 forward-only frozen starting hypothesis

The default numbers are research parameters, **not calibrated/optimized profitable thresholds**:

1. Distinct covered observations from one uninterrupted subscription segment.
2. An observed prior 35-second base (excluding the current 5 seconds) with **at least six samples**, **at least 12 seconds of duration**, and no more than **12%** high/low dispersion.
3. Observed FDV **$20K–$150K**, breaks at least **2%** above that historical base high, and is not already more than **9%** above the base.
4. Current five seconds include **four or more covered observations**, **three or more observed buyer addresses**, at least **1.2 SOL of fully quantified buys**, and **68% observed buy SOL share**.
5. SOL buy *rate* in the last five seconds at least **2×** the base-window rate. This is observed flow and **may be wash trading**; wallet addresses are not verified independent persons.
6. Independent DR.2 risk assessment must report `NO_CRITICAL_FLAGS_OBSERVED` to record a qualified hypothesis. Any incomplete, caution, or high-risk reading blocks qualification (but remains visible in aggregated veto counts). Neither the status nor this strategy proves sellability.
7. One hypothesis at most every **180 seconds per mint**. No retroactive signals or existing paper account edits.

Signal timestamps, price, order of receipts, risk evidence and frozen rules are persisted in `.data/organic-volume-expansion.json`, with the observation also journaled. When actual further covered trades arrive within a 15-second tolerance around **+30 seconds** and **+90 seconds**, the engine records *observed FDV changes*. It does not credit USD proceeds, assume fills or retroactively infer missing prices. Interruptions, new high-risk evidence, process restarts and absent follow-up are explicitly unresolved.

## Subscription hygiene

New independent `subscription-hygiene.mjs`, enabled on real feeds by default:

- A specific high-risk DR.2 flag → exclude from optional monitoring **for the current process session**. This is a documented safety response to evidence, **not proof of intent to rug pull**.
- Only when the *global* observed trade feed is `HEALTHY`, and after an initial **35-second grace period**, unsubscribe optional monitors with no recent trade for **40 seconds**, fewer than **3 covered trades in the last 30 seconds**, or less than **0.18 SOL observed buys** in those 30 seconds when volume data is complete. An optional five-minute max-monitor period also applies.
- Severe **observed FDV collapses** (at least 70% below an observed same-coverage peak) and a different pattern of **exact observed creator-address sells** (at least 1 SOL across two sells and at least 45% FDV drop) are also excluded from optional streams, provided source observations are recent and the monitored segment has no known coverage gaps. These are behavioral warning patterns, **not proof of an intentional rug**. They use the normal cooldown rather than a permanent scam label.
- Non-risk exclusions receive a **120-second cooldown** and must pass the evidence checks again before being selected. The system continues to subscribe to fresh launches and DR.1 high-cap candidates within existing capacity.
- Incomplete wallet/authority assessment is **UNKNOWN**, not automatically called a rug. Missing SOL trade amounts are not treated as zero; a global feed outage never qualifies as per-token no volume.
- Existing genuinely **OPEN legacy paper positions** are preserved for exit monitoring; an optional research hypothesis interrupted by rotation is marked unresolved, not falsely filled.
- `/api/focus.subscriptionHygiene` distinguishes excluded candidates, unsubscribe *requests*, and provider `unsubscribeTokenTrade` acknowledgments. The UI displays reasons and cooldowns without claiming confirmation where there is none.
- When unsubscribing, existing journal, coverage and gap code remains responsible for marking loss of source coverage. No historical data or account files are deleted.

### Config

```dotenv
SUBSCRIPTION_HYGIENE_ENABLED=1
HYGIENE_INITIAL_GRACE_MS=35000
HYGIENE_ZERO_VOLUME_MS=40000
HYGIENE_LOW_VOLUME_WINDOW_MS=30000
HYGIENE_MIN_WINDOW_TRADES=3
HYGIENE_MIN_BUY_SOL=0.18
HYGIENE_RETRY_COOLDOWN_MS=120000
HYGIENE_MAX_MONITOR_MS=300000
ORGANIC_VOLUME_RESEARCH_ENABLED=1
```

The defaults are active even without these values; don't add duplicate keys to `.env`. The hygiene subsystem is disabled in **synthetic demo** mode so demo activity cannot be presented as real unsubscribe evidence.

## What would be required before promoting OVE to paper quote research?

- Many **prospectively captured** signals across different market regimes and calendar days, with all vetoed candidates, gaps and rejected receipts counted.
- Compare against a time-matched high-cap no-breakout control and against the existing DIP RECLAIM research cohort; prevent data leakage from future observed prices.
- Model real executable **buy and sell route quotes** after fees, slippage, priority tips, pool migrations, failed quotes, and non-sellable outcomes. The current engine intentionally does not assume this data exists.
- Independently validate positive expectancy and manageable drawdown with no parameters tuned to the validation set.
- Until then: **no automated orders and no profitability claim**.

## Verification

```powershell
npm.cmd test
node --test test/subscription-hygiene.test.mjs test/organic-volume-expansion.test.mjs
Invoke-RestMethod http://127.0.0.1:8788/api/focus
```

No external API credentials, raw wallet keys, or personal data should be sent to a debug export.
