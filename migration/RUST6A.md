# RUST.6A — persistent token lifecycle registry

Prerequisites: MEM.7 real archive replay passed (599,797 receipts, zero new-limit capacity losses); MEM.8 initial 300s audit 53/53. Warm expiry and 30-minute sustained gates remain outstanding by user choice. Preserve archive, hot memory, existing UI and canonical trade/recovery scheduling.

## Data contract
Additive canonical SQLite schema v5, applied in a single migration transaction after existing checkpoint verification. No raw evidence rewrite or cursor reset. Baseline registers the union of token rows and verified canonical pool mappings, including pool-only mints and dormant historical mints. Each baseline record is explicitly checkpoint-attributed (cursor/hash/time of initialization), with unknown original evidence receipt/time/slot. It does not reconstruct the historical transition sequence. All monitoring states UNCLASSIFIED, no automatic retirement/priority/trading.

Accepted native CreateEvent, CompleteEvent, CompletePumpAmmMigrationEvent, canonical CreatePoolEvent retain receipt ID, exact event key, received time and observed slot, plus the resulting lifecycle facts. Accepted mint/pool recovery records a fact change only; unchanged refreshes do not write history. Canonical last_seen and metadata read directly; ordinary trades do not add lifecycle history writes. Current protocol state separates known launch, known completion, canonical pool mapping and unknown facts. Completion slot from an account read may be an observation bound rather than an exact completion slot. Pool mapping alone is not proof of migration execution, liquidity or activity. Identity status reflects existing validated projection, not independent full-chain verification. Baseline uses unknown fields rather than invention.

Registry and history update atomically in existing token transaction; checkpoint cannot advance if recording fails. Read-only endpoints are blocking-worker queries on a single SQLite snapshot, bounded keyset pagination. No new RPC or external market provider.
- GET /api/mi/lifecycle/status
- GET /api/mi/lifecycle/registry?limit=20
- GET /api/mi/lifecycle/registry?after=MINT&limit=20
- GET /api/mi/lifecycle/registry?mint=MINT
- GET /api/mi/lifecycle/history?mint=MINT&limit=20
- GET /api/mi/lifecycle/history?mint=MINT&before_id=ID&limit=20
Existing runtime phase/status is preserved for ARCH.8/MEM auditors. RUST.6A is on lifecycle endpoints. Pending audit accepts canonical v4 or v5.

## Validation
Build with current Rust tests, strict Clippy, release and prior Python tests. Stop collector cleanly and ensure consistent backup of canonical DB, archive and sidecars before migration. Do not downgrade to schema-v4 binaries or delete sidecars. Start engine normally. Wait for token-index healthy, inspect lifecycle status/registry, run independent read-only audit after new evidence is admitted. It compares full registry membership and latest facts to canonical SQL, registration/history boundaries, accepted event identity, source receipt existence and checkpoint hashes. Account receipt content is not independently redecoded; this is not a full evidence-chain audit. Repeat --require-mem 300s regression. Do not call RUST.6A accepted until tests and live reports pass.

Run `python3 scripts/test-rust6a-audit.py` in the build gate. The independent audit also checks reverse coverage of accepted post-baseline chain lifecycle events, not just the references on existing history rows. Run `python3 scripts/rust6a-audit.py --require-live-evidence --output /srv/meme-radar/research/rust6a-$(date +%Y%m%d-%H%M%S).json` while the collector is running.
