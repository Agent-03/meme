# DISC.4R.1 — Local Historical Evidence Reprocessing

Audit baseline (2026-11-30 16:37 UTC): 105,567 retained raw historical transactions, 23,092 current-version evidence rows, 82,475 older evidence rows and 82,475 pending version-3 replay jobs. These are snapshot counts, not guaranteed current workload.

- Retains the MI4C-HISTORY-3 accounting version, raw transaction rows, legacy evidence until successfully replaced, all provider cursors and current queues.
- Performs one new idempotent checkpointed scan of known signature/raw pairs; reuses the existing queue, including recoverable old terminal statuses. The old migration cursor is retained in metadata. Interrupted new scans resume at their last committed rowid.
- Defaults to two read-only workers, up to sixteen jobs per worker per dispatch, with unique in-flight reservations. One owning connection commits results in atomic batches. Batch failures/timeouts leave jobs pending; worker exits restart automatically. Deterministic per-record failures retain the original evidence and are recorded separately.
- Revalidates job identity, raw row stamp and observed receipt keys before publishing. Stale input is retried rather than marked successful. No change to the accounting algorithm, Helius quotas, historical downloads or wallet selection.
- Existing wallet UI/API reports migration queue state, rolling completion throughput, worker activity, timeouts, unresolved jobs and estimated remaining time only after seeding. Queue drained is not evidence of complete blockchain coverage.
- Local replay does not call RPC. Existing live collection and separately scheduled recovery may still use configured RPC. No new trading functionality.

## Local validation

    npm run mi:replay:test
    npm run mi:history:test
    npm test

On Windows use npm.cmd. The fixtures validate implementation behavior, not a simulated trading edge.

With the server stopped, a compact independent read-only coverage report (no raw transactions or wallet addresses):

    npm run mi:replay:audit

For a custom database path: npm run mi:replay:audit -- --db PATH. The report compares retained signature/slot pairs to current evidence and queue outcomes. Missing raw history is reported independently. No full database or wallet profit certification is implied.

Optional settings: MI_HISTORY_REPLAY_WORKERS=2 (1–4), MI_HISTORY_REPLAY_BATCH=16 (1–16), MI_HISTORY_REPLAY_TIMEOUT_MS=30000 (5000–120000). Increase only after measuring CPU, memory and write latency.
