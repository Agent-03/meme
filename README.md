# MEME RADAR — Solana Quant Research Terminal

An automated, local research dashboard for new Pump.fun tokens and PumpDev WebSocket trade messages. The terminal displays **high-frequency observations**, not live order execution. No wallet, private-key management, or trading transactions.

## What's new in v2

- Black, responsive terminal theme with amethyst / cyan accents, smooth updates and a dedicated asset inspector.
- Select analysis windows: **1s, 3s, 5s, 15s, 30s, 1m, 5m**. Windows aggregate messages actually observed by this app while a mint is subscribed.
- Count buys/sells, unique buyer wallets, estimated transaction rate, **SOL buy/sell volume**, trade-count buy share, net flow, FDV movement, and the age of the last observed trade.
- A 5-minute chart of **observed SOL-denominated fully diluted valuations** when available. It is not continuous tick-by-tick exchange data; gaps occur when not subscribed.
- Market-cap correction: PumpDev's \`marketCapSol\` and \`marketCapQuote\` (for SOL-paired tokens) are **fully diluted valuation in SOL**, not USD. When available, the dashboard converts using a periodically refreshed Coinbase SOL/USD spot quote for **indicative USD FDV**. Quote-unresolved non-SOL tokens show unavailable rather than an invented number.
- Free PumpDev key quota is **50,000 delivered buy/sell trade messages per provider billing cycle**, **not 1,200/day**. Launches are unlimited/free. Local 50k tracker is an **estimate**; PumpDev's account dashboard is authoritative, especially if the key is used elsewhere.
- Automatically rotates a limited number of trade subscriptions based on newest eligible launches. Keeps one WebSocket connection. Metadata and IPFS artwork are fetched without a trading wallet.
- No automated X research collector or trading execution yet. Creator-declared links do not count as verified social evidence.

## Windows installation

Requires Node.js 22+ (no packages to install):

\`\`\`powershell
git clone https://github.com/Agent-03/meme.git
cd meme
Copy-Item .env.example .env
notepad .env
npm.cmd test
npm.cmd start
\`\`\`

Open **http://127.0.0.1:8787/**. Use \`npm.cmd run demo\` instead to view **clearly synthetic** live trade examples.

If you already have the project:

\`\`\`powershell
cd meme
git pull origin main
notepad .env
npm.cmd test
npm.cmd start
\`\`\`

Stop the older server using **Ctrl+C** before starting the new one, and hard-refresh the browser using **Ctrl+Shift+R**.

### .env settings

\`\`\`env
PUMPDEV_API_KEY=YOUR_REGENERATED_RAW_KEY
PORT=8787
PUMPDEV_TRADE_MESSAGE_QUOTA=50000
PUMPDEV_MESSAGE_RESERVE=1000
PUMPDEV_CYCLE_RESET_AT=2026-12-20T23:59:59Z
MAX_TRACKED_TOKENS=8
TRACK_DURATION_SECONDS=300
\`\`\`

**Important upgrade note:** Your previous \`.env\` may contain \`TRACK_DURATION_SECONDS=22\` and \`DAILY_TRADE_MESSAGE_BUDGET=1200\`. Change the former to \`300\`. The old daily setting is **ignored** in v2 and may be removed. The exact 50k renewal timestamp may differ from the end-of-day approximation shown above: check your PumpDev profile to align it. The local reserve leaves an operating buffer and does not change your plan's entitlement.

**Never commit your real API key or paste a WebSocket URL with an embedded key.** A previously exposed key must be regenerated in PumpDev and the replacement placed locally in \`.env\`.

## Important data definitions

| Field | Definition |
| --- | --- |
| FDV (SOL) | PumpDev's SOL-denominated fully diluted market cap when quote context is resolved |
| Est. FDV (USD) | FDV (SOL) × latest usable SOL/USD spot price, **not a provider USD market cap field** |
| Buys / sells | Observed trade messages for the selected rolling time window |
| Buy share | Observed buy messages ÷ all observed buy/sell messages within the window |
| Volume (SOL) | Sum of normalized SOL quote trade amounts for the window |
| Net SOL flow | Observed buy volume − observed sell volume, not a guarantee of net capital inflows |
| Messages/sec | Event message count divided by selected window duration, not guaranteed exchange TPS |
| Distinct buyers | Unique nonempty trader addresses among observed buy messages |
| 5-minute curve | Observed valuation ticks for subscribed tokens; missing periods are not reconstructed |
| Social watch | Only verified, independent social events sent through \`POST /api/evidence\`. Not an automated X stream yet |
| Local quota | Messages seen by this process/file, not live synchronized provider usage |

### Provider limits

PumpDev Free: 25 shared live token/wallet subscriptions, one connection per IP, 50k trade messages per cycle, unlimited launch messages. The dashboard defaults to **8** trade subscriptions to preserve quota. Trade subscriptions automatically expire/rotate as launches age. With high-volume coins the 50k allowance can be consumed quickly. Provider limits and account usage can change; check https://pumpdev.io/data-api and your PumpDev account.

The 5-minute analysis window does not imply a full five minutes of data for every token. If a token was subscribed for only 22 seconds, the longer window shows just those observations. The coverage status indicates when an instrument is not currently subscribed.

## API

- \`GET /\` terminal UI
- \`GET /api/health\` server health
- \`GET /api/state\` latest research state
- \`GET /api/events\` SSE update trigger
- \`POST /api/evidence\` add independently verified social evidence from a properly authorized collector.

The HTTP server listens on \`127.0.0.1\` only. The evidence route is not intended for internet exposure. The terminal is a **market research prototype**, not a professional HFT infrastructure stack: it does not measure transaction inclusion latency, do order-book reconstruction, place trades, or verify profitable execution.
