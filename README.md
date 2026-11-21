# MEME RADAR · Autonomous Token Intelligence v3.3

**Research-only** Solana/Pump.fun token monitoring with three distinct live lists: **Launches**, **Subscriptions**, and **Entries**. No wallet, orders, or execution keys.

## Start or update (Windows PowerShell)

Requires **Node.js 22+**. No npm dependencies.

```powershell
# Existing checkout: stop the previous server with Ctrl+C
cd meme
git pull origin main
notepad .env
npm.cmd test
npm.cmd start
```

Open **http://127.0.0.1:8787/** and hard refresh with **Ctrl+Shift+R**.
For a first-time installation, clone `https://github.com/Agent-03/meme.git`, run `Copy-Item .env.example .env`, set your regenerated PumpDev key in `.env` and start. `npm.cmd run demo` uses **synthetic data**.

## Workspace-first automated terminal

The large landing hero and oversized summary cards have been removed. The dashboard opens on a compact automation status strip, **live data-backed terminal activity log**, and three immediately accessible scrolling token lists. Activity lines are derived from new launch messages, live trade-message counts, confirmed subscriptions and pinned entries; they are **not synthetic signals** in live mode. Token cards are compact and rounded, with FDV, selected rolling buy/sell counts, cumulative buy/sell counts, and current risk labels. Values animate in roughly **105ms**, new rows in 105ms and removed rows in 90ms; reduced-motion settings disable these effects.

Subscriptions and other lanes preserve their DOM rows across refreshes, preventing live updates from constantly interrupting wheel scrolling.

**Entries are durable pinned subscriptions.** A token that qualified once stays in Entries and receives top subscription priority, even if its buying pressure fades or the observed price collapses. Risk statuses change to warnings instead of silently removing it. Click **Dismiss** to remove it and stop its live subscription. Pinned mints are saved to `.data/entries.json` and restored after restarts; if the provider disconnects or subscription slots are exhausted the entry stays visible but cannot claim live coverage.

## List navigation and counters

On wide screens the lists are side by side. **On narrower screens use the visible `01 Launches` / `02 Subscriptions` / `03 Entries` tabs** directly above the lists. `Entries` is shown even if it has no qualified candidates; an empty Entries list does not mean the UI failed to render. Click the Entries tab to see its eligibility explanation. A token only appears as an entry-watch candidate after passing all configured checks. No buy orders are placed.

Each token now shows **TOTAL BUY / SELL**, which accumulates over all trades observed by MEME RADAR while subscribed, and a separate **selected-window BUY / SELL**, which intentionally decays as old messages age out of 1s–5m windows. These are different measurements.

The latest 240 token records and their lifetime counters are saved every 2 seconds to **`.data/observations.json`** and restored after a clean or abrupt restart, subject to the last completed write. `.data/` is gitignored. Total counts are for **observed subscription periods only**: missing transactions before subscription or during disconnects cannot be filled in without a historical trade API. Old pre-update counts are not retroactively available. Demo mode is synthetic and is not persisted.

## How the three lists work

| List | What is included | Automatically updated |
|---|---|---|
| **01 Launches** | Every recently detected token, including queued, subscribed, rejected and expired launches. | On PumpDev `create` events |
| **02 Subscriptions** | Tokens whose trade-stream subscription has been confirmed by PumpDev or whose subscribed trades have actually arrived. Displays `SAMPLING`, `MONITORING`, `ENTRY WATCH`. | Provider `subscribed` acknowledgements, trade messages and subscription rotation |
| **03 Entries** | **Entry-watch candidates only**, **not orders**: observed USD FDV within the selected zone plus sustained SOL buy flow, unique buyers, and fast-window confirmation. | On live trade events; candidates disappear when conditions fail |

Click any token in any list to open the detailed inspector showing its mint, metadata, valuation curve, selected-window trade metrics, developer wallet and direct sales, early buying cohort, independent social references and the **specific subscription decision reason**.

## Adaptive subscription decision engine

- **QUEUED**: A new token awaits a sampling slot. Priority favors promising valuation areas, fresh tokens and currently strong subscriptions. Launches far above the configurable early-entry cap are not prioritized for initial subscription.
- **SAMPLING**: Subscription accepted; sample raw buy/sell events over several seconds. Count distinct buyer wallets and **actual SOL trade volume**, not merely transaction count.
- **MONITORING**: Sustained buying activity and enough distinct buyers merit continued attention. Developer selling is a **risk flag, not an automatic disqualification**.
- **ENTRY_WATCH**: Indicative USD fully diluted market valuation (FDV) is **$9,000–$10,000** by default, with at least four buys, three distinct buyers, `0.35 SOL` of buy volume in 15 seconds, buy-share `>= 57%`, positive net SOL volume, and recent five-second buying. If a direct creator sale occurred, subsequent independent observed buyers must absorb enough volume before promotion. This is **not a buy recommendation or order**.
- **REJECTED**: An experimental disqualification rule observes a fall of `>= 40%` from observed peak FDV **along with** at least three recent sells and high selling volume relative to buying. The engine labels this a **suspected rug-like collapse**, not confirmed fraud. Rejected mints are persisted locally in `.data/rejections.json` and won't automatically resubscribe.
- **EXPIRED**: An unproductive sample, stale trading activity, unconfirmed provider subscription, or elapsed monitoring period frees the slot. Expiration is not the same as a confirmed rug.
- If a watched token loses its entry conditions but remains active, it moves back to **MONITORING**.

**Critical limitations:** The engine knows the direct creator address from the launch event and can observe *that wallet's* sells. It does **not yet have on-chain funding-link, transfer-history or holder-balance tracing**. Early buying wallets are an observed cohort, **not proven creator-controlled snipers**; same-slot activity alone is not ownership proof. Supply concentration, rug probability, true executable liquidity/slippage and independent X social discovery remain unverified. No scoring threshold guarantees profits.

## PumpDev and data quality

The engine uses one WebSocket at `wss://pumpdev.io/ws`, `subscribeNewToken`, `subscribeTokenTrade`, matched `unsubscribeTokenTrade` and provider `subscribed` acknowledgements. Unconfirmed requests time out and free their slots. For any missing subscriptions, check plan limits and notices on the dashboard.

Trade windows: **1s / 3s / 5s / 15s / 30s / 1m / 5m**. **These rolling counts reset naturally** and must not be confused with the cumulative TOTAL BUY / SELL fields. The provider only delivers trades while the mint is subscribed. Longer rolling windows can therefore be **partial** or missing early events. Timestamping reflects local receipt, not guaranteed microsecond exchange time.

PumpDev supplies SOL-denominated FDV as `marketCapSol` / `marketCapQuote` for SOL-paired tokens. The USD FDV display multiplies by a periodically refreshed SOL/USD indicative quote. For unresolved quote contexts, the dashboard shows unavailable rather than inventing a USD cap. **FDV is not liquidity and does not establish that a trade could exit at that price.**

Creator social links are **unverified**. Independent social evidence must be supplied separately through `POST /api/evidence`; an X data collector is **not built** yet.

## Configuration

Update your existing `.env`; pulling new `.env.example` does **not** overwrite `.env`.

```env
PUMPDEV_API_KEY=YOUR_REGENERATED_RAW_KEY
MAX_TRACKED_TOKENS=12
TRACK_DURATION_SECONDS=300
ENTRY_WATCH_MIN_USD=9000
ENTRY_WATCH_MAX_USD=10000
MIN_15S_BUY_SOL=0.35
MIN_15S_UNIQUE_BUYERS=3
SUSPECTED_COLLAPSE_DROP=0.4

PUMPDEV_TRADE_MESSAGE_QUOTA=50000
PUMPDEV_MESSAGE_RESERVE=1000
PUMPDEV_CYCLE_RESET_AT=2026-12-20T23:59:59Z
ENFORCE_LOCAL_QUOTA=0
```

The quota counter is informational by default, as requested; your provider's actual quota and plan subscription limits still apply. Adjust `MAX_TRACKED_TOKENS` based on **your actual PumpDev tier** (Free: 25 shared token/wallet subscriptions; paid plans may permit more). If no `.env` setting is supplied, the server defaults to 8 slots; `.env.example` recommends 12. The reset timestamp is a local approximation; check PumpDev's account page for the exact cycle. Never paste or commit your raw key or authenticated WebSocket URL.

Tests: `npm.cmd test`. The current heuristics are experimental; trade-flow scoring, entry eligibility and suspected collapses need **recorded-launch backtests and live paper validation** before any execution system is considered.

## Data/API endpoints

- `GET /` dashboard
- `GET /api/health` stream health
- `GET /api/state` three-list data, decisions and quote data
- `GET /api/events` SSE refresh notifications
- `POST /api/evidence` independent verified social observations from an authorized collector

The HTTP service listens on `127.0.0.1` only. Do not expose it publicly without adding authentication.
