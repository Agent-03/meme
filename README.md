# MEME / Social Radar

Local, **automated research-only** dashboard for Pump.fun token launches, using PumpDev Solana WebSockets.

## Windows setup (Node.js 22+)

```powershell
git clone https://github.com/Agent-03/meme.git
cd meme
Copy-Item .env.example .env
notepad .env
npm.cmd start
```

Open **http://127.0.0.1:8787/**. Set `PUMPDEV_API_KEY` in your local `.env` to enable quota-aware trade sampling. Never commit or paste that secret into GitHub. Without a key, launch detection remains available. Run `npm.cmd run demo` to see synthetic tokens, or `npm.cmd test` to run unit tests. No npm packages need installing.

## Capabilities

- Automatic token detection via `subscribeNewToken`; retry on WebSocket disconnect.
- Rotating per-token trade subscriptions with a local daily message limit, independently of PumpDev's provider-side quota.
- Metadata enrichment from explicitly allowlisted IPFS and Arweave gateways.
- Live responsive dashboard with market activity (recent buys/sells) and social evidence score.
- **Social-score safety:** Creator-declared Twitter/X links are shown as **unverified**. The score remains 0 until independently sourced, verified social events arrive.
- Optional local `POST /api/evidence` for a properly authorized social collector. There is **no automated X data collector yet**, and the app **never buys or sells**.

`GET /api/health`, `GET /api/state`, `GET /api/events` (SSE), `POST /api/evidence`.

Evidence input: `{"mint":"...","event":{"source":"x","id":"post123","url":"https://x.com/a/status/123","observedAt":"2026-11-20T20:00:00Z","verified":true,"independent":true,"engagement":10}}`. Only mark source verified after independent validation and permission to collect.

Research scores are heuristic, not profit predictions. Do not expose this unauthenticated localhost service publicly. The code has not been tested against a live authenticated PumpDev connection yet.
