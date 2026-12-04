# Category 5 — integrated wallet runtime

## Deployment

RUST_WALLET_STATE_DIR selects an existing independently parity-validated warm state directory. With the option omitted the engine remains backwards compatible and wallet intelligence is disabled. The engine validates seed ancestry and takes the same Linux flock locks as the manual observer/maintenance wrapper, then starts both Rust blocking workers in-process. The CLI and Node reference remain intact. No new seed, RPC, provider upgrade, canonical schema change or raw-data copy.

The token index publishes monotone canonical trade rowid high-water notifications after successful projection commits and dependency maintenance commits. A coalescing wake signal has bounded constant state: no raw trade copies, no blocking on wallet processing. The wallet reader consumes committed rows by durable cursor, including missed notifications and offline additions. A 250ms timeout remains for rolling expiration and reconciliation, so this is **commit-notified cursor streaming**, not a direct push of raw trades. Primary event wake and timeout counters are exposed.

The rolling state is shared with the read-only API. A view during a commit returns 503 rather than exposing partial state. Wallet and token views are sampled separately; combined views are explicitly non-atomic and never imply trading readiness. Wallet quality is pinned at admission, with stale evidence reported. Receipt/chain-to-admission distributions are included in progress and batch records; transition admission-to-publication remains separate. These are local timestamps, not a proven network latency measurement.

Endpoints (loopback):
- GET /api/mi/wallet-intelligence[?mint=MINT&quote=SOL] : live in-memory rolling view and health, notification counters, high-water and cursor.
- GET /api/mi/wallets?wallet=ADDRESS : persisted quality, revision, stale and dirty status.
- GET /api/mi/market-intelligence?mint=MINT&quote=SOL : canonical token hot view plus wallet rolling view, with separate freshness.
- existing endpoints unchanged except /api/mi/wallets is now implemented.
- execution and application readiness remain disabled.

Shutdown stops collector/index first; then observer drains committed projection for up to 30 seconds; maintenance then settles pending work for up to 30 seconds, checked between operations. An individual DB/repair operation may extend that interval. Remaining backlog is durable and resumes. Worker failures are visible in health and cause nonzero engine exit on shutdown; they do not silently restart or stop collection. No OS systemd auto-install. Normal startup/shutdown needs no manual wallet worker processes.

## Retention

Maintenance automatically archives old immutable batch journal records when active batch count reaches 8192. It writes an immutable hash-named file, syncs file and directories, then atomically inserts its manifest and removes corresponding hot journal rows. A crash before DB commit leaves an identical reusable orphan file. Status independently verifies archived hash and cursor/count continuity. Ledger lots/outcomes, reference artifacts and raw evidence are never pruned. Retains up to 8 GiB archive files (manifest-accounted) and existing warm DB/WAL bounds; capacity exhaustion is explicit. Idle journal cap and long-term archival/off-host policy still require operator management. No automatic data deletion beyond archived batch rows and expired rolling facts. No guarantee of continuous unlimited storage.

## Acceptance

Stop collector and manual wallet workers. Install, build main engine AND CLI, run Rust library and Node regression tests. Use the existing state directory. First boot with live disabled if desired to drain canonical backlog without provider use, verify health and stop. Then live boot and query API during a sustained run; verify notification wakeups, zero/bounded rowid distance, six rolling windows, fresh state, receipt/chain latency, maintenance progress, no resource limit hit. Stop via SIGTERM, restart same configured state with live collection and compare cursor continuity. After final stop use existing CLI status and Node current sample parity. Validate archive migration/rotation and forced crash separately before production. AWS build, runtime integration and storage retention not yet tested. Existing seed gate is preserved.
