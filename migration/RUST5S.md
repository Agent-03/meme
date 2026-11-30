# RUST.5S — storage and memory architecture

## Goal

Prioritize fast-moving token intelligence, preserve original evidence losslessly, and avoid maintaining redundant raw representations in the live SQLite write path. Existing mi/web frontend unchanged. No external market aggregators, no simulated research, no deletion/reset of evidence.

RUST.5P baseline: 852.25 receipts/s; 98.36% full input queue samples; 231.26ms average sync commit; 97.02% disk busy; ~3008 write operations/s; ~39.95 MB/s physical writes. Physical writes are not database growth. IOPS provisioning and write amplification both warrant measurement.

## 5S.1 — baseline audit (accepted for 10,000-receipt bounded sample)

scripts/rust5s-storage-audit.py opens existing DBs read-only with query_only, validates application IDs, records exact file and page sizes, and scans anchored recent receipt IDs in short chunks. Default 10,000 records and 10ms yield; default does not use dbstat or a long read transaction. Sample raw SHA256, declared event counts and individual event row counts. Break down successful, failed, other mentions, account recovery kinds, metadata, oracle, transaction detail and diagnostics. Separately measure raw BLOB, decoded report, event JSON/payload text, and derived text columns. Measure nested wire/log overlap, framed lossless gzip estimate, repeated account/metadata/oracle state candidates and repeated same-program logs. Report contains aggregate counts/bytes, not raw provider content or secrets. Report output is exclusive-create.

    cd /srv/meme-radar/app
    python3 scripts/test-rust5s-storage-audit.py
    python3 scripts/rust5s-storage-audit.py --rows 10000 --output "/srv/meme-radar/research/rust5s-storage-$(date +%Y%m%d-%H%M%S).json"

For an exact full scan and per-object SQLite page accounting (when dbstat is available), stop the Rust engine cleanly first. The script takes a shared advisory lock on the same existing writer lock file; it refuses a running writer. This holds the engine stopped throughout the full audit, potentially a long operation. Prefer the live sample first.

    python3 scripts/rust5s-storage-audit.py --offline-full --pause-ms 0 --output "/srv/meme-radar/research/rust5s-storage-full-$(date +%Y%m%d-%H%M%S).json"

No source schema or runtime change in this phase. No restart needed for bounded audit. A full audit is not necessary to begin design if the bounded evidence is sufficient. Data retention decisions must distinguish exact physical footprint, logical payload sizes, overlapping subsets, and measured disk activity. Repeated observations still carry timing/provenance. Compression estimate isn't a production archive benchmark.

## 5S.2 — compressed evidence archive (accepted for real 10,000-receipt offline sample)

See [RUST5S2.md](RUST5S2.md) for binary format, committed head, source replay parity and offline sample commands. Live storage remains unchanged.

## Remaining phases (not implemented in 5S.2)
- 5S.3: bounded in-memory token state, event-time windows and explicit provisional vs durable watermarks. Rebuild from committed evidence, preserve unresolved state and late-arriving identity recovery.
- 5S.4: compact canonical trade facts, exact integer amounts, source pointers and occurrence dedup. Preserve historical compatibility and no fabricated values.
- 5S.5: lifecycle/dormancy, expiry of hot state only, reactivation, bounded queues; never remove historical losers from research.
- 5S.6: change-based persistence, preserve snapshot provenance and freshness separate from value changes.
- 5S.7: isolated historical research archive/index, independent scans and resource throttling, no live path dependency.
- 5S.8: crash and restart integrity, original-vs-archive parity, gap accounting, sustained live performance audit and controlled cutover.

Acceptance sequence: implement, test protocol fixtures, actual data audit, verify then proceed. Existing UI integration remains RUST.6 after verified storage/memory foundation.
