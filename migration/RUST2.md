# RUST.2 — native event decoder

Reference: a2272bb372aaf50b69771b5e3d7a878be4762e8a, mi/native-decoder.mjs and mi/native-schema.mjs. Pinned schema blob 4723dff17679016a6ffb5bf7cded9e56a2aabcb8; schema.json is a direct JSON projection of the four exports (IDL_BLOBS, NATIVE_SCHEMAS, NATIVE_VARIANTS, KNOWN_EVENT_DISCRIMINATORS). No new third-party market feeds.

Implemented: all pinned current and prior Anchor event layouts, exact decimal integer strings, nested field/vector bounds, scoped successful program invocation logs, parsed transaction CPI event extraction, occurrence-based deduplication, known nonmarket versus unknown payloads, opaque eight-byte suffix handling matching the reference, and explicit unknown reasons. Mixed paths do not establish canonical order. Invalid base64 is rejected more strictly than Node's permissive Buffer decoder. Failed or missing transaction status is not admitted. This is not yet a complete transaction balance/accounting decoder; indexed compiled instructions, owner reconciliation, oracle/account decoding and profit are later phases. No ingestion, no DB access, no trades.

## Build
    cargo test --workspace
    cargo clippy --workspace --all-targets -- -D warnings
    cargo build --workspace --release

## Actual local journal audit
Stop any writer before preserving evidence. Select a retained raw NDJSON journal, not derived native-event exports. The Rust CLI reads stdin and writes one JSON object per admitted receipt; stderr has aggregate counters. No production writes. Use a dedicated output directory outside .data.

    find /srv/meme-radar/data/mi1/journal -type f -name '*.ndjson' -printf '%p\n'
    mkdir -p /srv/meme-radar/research
    head -n 10000 /path/to/actual.ndjson | ./target/release/meme-decode > /srv/meme-radar/research/rust2-decoded.ndjson

For compressed journals, use gzip -cd with a bounded sample or full archive. Report counts are receipt-level; repeated signatures across subscriptions and across raw RPC/log records are not unique trades. Regression byte fixtures are protocol tests only; never count them as market research. Real-data comparisons against original decoder (including every field, ordering, rejection and unknown rates) remain required before acceptance; the CLI output is not by itself parity proof. No changes to existing runtime or data.

Next: RUST.3 — parallel deterministic replay and reference comparison.
