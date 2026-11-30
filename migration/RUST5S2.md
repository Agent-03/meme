# RUST.5S.2 — lossless compressed evidence archive

Implementation only; compile, tests and real receipt parity must pass on Ubuntu. Live writer and existing UI are unchanged. This does not yet reduce live SQLite write amplification. No data deletion, no source mutation, no live cutover.

## Evidence and baseline

RUST.5S.1 bounded audit passed: 10,000 receipts, IDs >1277082 through 1287082; raw bytes 34,989,548; estimated gzip framed bytes 4,115,862 (88.24% raw reduction); 2,078 event rows, no raw hash mismatches. 6,076 failed logs and 1,952 other mentions remain useful historical evidence; archive all categories, not only successful trades. Actual sample includes original receipt bytes, including any redundant nested fields. This phase archives exact original bytes rather than discarding anything.

## Format and protocol

New Rust storage module and binary meme-archive. Zstandard level 3, independent compressed segments. Each uncompressed body starts with an 8-byte body magic, previous source ID (u64 big-endian), previous plaintext SHA256 (32 bytes), record count (u64). Each record is source receipt ID, length, SHA256 and exact raw bytes. File header has magic, uncompressed length, compressed length, plaintext SHA256 and compressed SHA256. All integers big-endian. Max 4096 records, 16 MiB plaintext, 32 MiB compressed; individual raw record max 8 MiB. No JSON normalization, newline delimiters or lossy conversions. Each record hash is checked on export and read.

Immutable manifest.json binds canonical original source path, app ID, first source ID/hash and fixed initial cursor/hash. Segment filenames encode first and last receipt ID with zero padding. A compact index is derived from segment ranges; no redundant event payload database. head.json is the committed watermark: last ID, segment digest, record and segment totals. Source IDs may contain gaps; compare every source row in the covered range, not numeric ID arithmetic. Source read-only plus shared advisory writer lock prevents simultaneous live collection during export and verify-source. Archive exclusive lock prevents concurrent mutation by cooperating processes.

Durable publication:
1. Write unique pending file; fsync.
2. Atomic rename into immutable segment; fsync parent directory.
3. Read back, verify both file hashes, frame hashes, order and exact bytes.
4. Atomically publish and fsync the committed head.
5. Return acknowledged segment count.
If crash before publication, pending files remain ignored (never deleted). If segment published but head not advanced, normal verify refuses the orphan tail; export resume compares against the original SQLite range and decoder rows, then advances head. Missing or corrupt committed segment fails verification. Never automatically truncate, delete or overwrite segments. Head and manifest are local roots of trust, not externally signed backups; independent disaster-recovery copies still required.

Replay uses the current pinned native decoder via Prepared::from_raw. verify-source compares exact raw bytes, source identity, status, report JSON, event count and rejected count, and each actual event row including payload and ordinal. Decoder upgrades can change parity; do not silently reinterpret mismatch. Offline archive is not a replacement for the live database until later phases validate the new storage and projection path.

## Build (while old collector runs if desired)
    cd /srv/meme-radar/app
    git pull --ff-only origin rust/native-intelligence-engine
    cargo test --workspace && cargo clippy --workspace --all-targets -- -D warnings && cargo build --workspace --release

Dependencies: zstd 0.13, flate2 1. Cargo resolves on AWS; no local compile in implementation environment.

## Same real 10,000-receipt sample

Stop the collector cleanly (Ctrl+C in its terminal) before export and source parity. Keep the source directory intact. Use the same archive path and initial cursor for resume. Parent research directory already exists; archive subdirectory must be new or matching archive. Do not write extra files inside archive directory.

    cd /srv/meme-radar/app
    SOURCE=/srv/meme-radar/data/rust3
    ARCHIVE=/srv/meme-radar/research/rust5s2-sample-1277082
    ./target/release/meme-archive export "$SOURCE" "$ARCHIVE" 1277082 10000
    ./target/release/meme-archive verify "$ARCHIVE"
    ./target/release/meme-archive verify-source "$SOURCE" "$ARCHIVE"

Expect newRecords=10000 on first successful export, lastArchivedId=1287082, replay.records=10000, replay.events=2078, all mismatch counters zero, passed=true. These are expectations based on actual 5S.1 sample, not newly verified results. Each export invocation adds up to LIMIT *additional* receipts; rerunning after success extends the archive, not a no-op. If resuming after interruption, compute remaining sample records from committed head or use a new archive to repeat exact benchmark; if orphan tail exists export may adopt records before adding LIMIT further. Do not delete old archive. Export reports Zstd stored bytes and comparable gzip bytes using identical framed bodies at level 3; Zstd encoding timing includes checksums, gzip timing compression only. Not directly equivalent CPU measurement. Stored bytes exclude manifest/head and filesystem overhead. No guaranteed compression ratio.

Optional compact segment index (output outside archive):
    ./target/release/meme-archive index "$ARCHIVE" > /srv/meme-radar/research/rust5s2-sample-index.json

Optional exact record retrieval (binary; no newline added):
    ./target/release/meme-archive get "$ARCHIVE" 1277083 > /srv/meme-radar/research/rust5s2-receipt.bin

Full archive later, separate destination, only after sample acceptance:
    ./target/release/meme-archive export "$SOURCE" /srv/meme-radar/research/rust5s2-full 0 100000
Repeat in bounded chunks against same source/initial cursor. Existing archive revalidated before resume; this is deliberately conservative and may become expensive for large archives. Full offline export is not required now. Source DB remains authoritative. Standalone verify/index/get need only archive lock, not source lock; each scans the chain and verifies head.

After sample export and parity, restart the unchanged live collector:
    mountpoint /srv/meme-radar && RUST_LIVE_ENABLED=1 RUST_HELIUS_MODE=logs RUST_STORAGE_DIR=/srv/meme-radar/data/rust3 ./target/release/meme-engine

## Acceptance before 5S.3

All workspace tests, Clippy and release build pass; real sample export/readback/source and event replay parity pass; compare compression size to 5S.1; verify no committed tail loss or orphan acceptance on standalone verify. Test fixtures cover malformed/binary data, order, hash tampering, missing committed tail, incomplete file, concurrent lock, foreign manifest, source export/resume and exact retrieval. Actual power-loss behavior and full archival throughput require later integration audit. RAM token state and compact canonical DB are not implemented here.
