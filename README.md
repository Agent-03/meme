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

## Images, metadata and API key

Token launches include a public `uri` pointing at metadata JSON. This dashboard now fetches supported HTTPS/IPFS/Arweave gateway metadata and shows token images, descriptions, creator-supplied X/Telegram/website links, and metadata load status. A creator-supplied social URL is **not** independent evidence of a real social signal.

**No key is needed to load token metadata or see new launches.** A PumpDev key only enables the higher authenticated trade-stream allowance. Never commit `.env` or paste an authenticated WebSocket URL into chat, tickets or logs. If a key was exposed, regenerate it in PumpDev and replace it locally.

Use `PUMPDEV_API_KEY=YOUR_NEW_RAW_KEY` in `.env` (not the complete `wss://...` URL). The server authenticates using a WebSocket `auth` message rather than embedding the key in a URL.

Metadata hosts are intentionally allowlisted to avoid unsafe server-side requests. A token with a missing, unsupported, malformed or unreachable metadata URI will display a visible status and error instead of a misleading blank image. Not all tokens provide valid images.

### Update a local checkout (Windows)

```powershell
# In the existing meme folder
git pull origin main
npm.cmd test
npm.cmd start
```

Stop the old server first with Ctrl+C before restarting. Open http://127.0.0.1:8787/ and select a *new* launch. For tokens launched before restarting, the in-memory feed may need a new launch to appear with enriched metadata.

## Dashboard UI / image fix (November 20, 2026)

The dashboard now serves **separate** \`/app.css\` and \`/app.js\` files instead of inline scripts. This fixes the broken token-table layout and prevents leftover code from rendering at the bottom of the page.

Token metadata is fetched automatically from the launch's public metadata URI, with retries on IPFS gateways and a read-only fallback to Pump.fun's \`coins-v2/{mint}\` endpoint. Images are shown in the live list and detail panel, including IPFS URLs with no file extension. If the browser cannot fetch an image, it retries alternative IPFS gateways and then shows a letter placeholder.

To update on Windows:

\`\`\`powershell
# Stop the running server with Ctrl+C, then in your meme folder:
git pull origin main
npm.cmd test
npm.cmd start
\`\`\`

Open http://127.0.0.1:8787/ and hard-refresh with Ctrl+Shift+R. If you cannot use git, re-download the repository ZIP via GitHub **Code → Download ZIP**, extract it, copy only your local non-committed \`.env\` into the extracted folder, and start it there.

The metadata status badge differentiates queued/loading/loaded/partial/failed/unsupported responses. Images can still fail if all gateways are unavailable or if a launch's metadata is missing. No social verification is inferred from creator-supplied links.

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
