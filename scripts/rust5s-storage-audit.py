#!/usr/bin/env python3
"""RUST.5S.1: bounded read-only storage and duplication audit, no provider calls."""
import argparse
import collections
import contextlib
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import struct
import time
import zlib

RAW = "meme-rust-v1.sqlite"
TOKEN = "meme-token-v1.sqlite"
RAW_APP = 0x4d525533
TOKEN_APP = 0x4d525535
KNOWN = {
    "program_log", "native_full_transaction", "transaction_detail",
    "wallet_reconciliation_transaction", "native_oracle_account",
    "rust_token_account_recovery", "rust_token_metadata", "rust_token_recovery_error",
    "rust_collection_started", "rust_collection_stopped", "rust_subscription_active",
    "rust_coverage_gap", "rust_unclassified_wire", "rust_rpc_recovery_unavailable",
    "rust_rpc_identity_mismatch", "MALFORMED", "untyped",
}
CHUNK = 64
TRACK_LIMIT = 50000

def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                    ensure_ascii=True, allow_nan=False).encode()).digest()

def size(value):
    if value is None:
        return 0
    if isinstance(value, str):
        return len(value.encode("utf-8"))
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))

def open_readonly(path, expected_app):
    if not path.is_file() or path.is_symlink():
        raise ValueError("missing or unsafe database: " + path.name)
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
    db.execute("PRAGMA query_only=ON")
    if db.execute("PRAGMA application_id").fetchone()[0] != expected_app:
        db.close()
        raise ValueError("foreign database: " + path.name)
    return db

@contextlib.contextmanager
def offline_guard(directory, enabled):
    if not enabled:
        yield
        return
    import fcntl
    lock = directory / "meme-rust-writer.lock"
    if not lock.is_file() or lock.is_symlink():
        raise ValueError("offline full audit requires existing writer lock file; use the actual stopped engine directory")
    with lock.open("rb") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_SH | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise ValueError("engine writer is running; stop it cleanly before --offline-full") from exc
        yield

def footprint(directory):
    result = {}
    for db in (RAW, TOKEN):
        for suffix in ("", "-wal", "-shm", "-journal"):
            path = directory / (db + suffix)
            try:
                stat = path.stat()
                result[path.name] = {"logicalFileBytes": stat.st_size,
                                     "allocatedBytes": stat.st_blocks * 512}
            except FileNotFoundError:
                pass
    return result

def page_info(db, full):
    result = {name: db.execute("PRAGMA " + name).fetchone()[0]
              for name in ("page_count", "page_size", "freelist_count", "user_version", "journal_mode")}
    result["logicalPageBytes"] = result["page_count"] * result["page_size"]
    result["freePageBytes"] = result["freelist_count"] * result["page_size"]
    if full:
        try:
            result["objects"] = [
                {"name": n, "pages": p, "pageBytes": b, "payloadBytes": v, "unusedBytes": u}
                for n, p, b, v, u in db.execute(
                    "SELECT name,count(*),sum(pgsize),sum(payload),sum(unused) FROM dbstat GROUP BY name ORDER BY sum(pgsize) DESC")]
        except sqlite3.OperationalError:
            result["dbstatUnavailable"] = True
    return result

class Tracker:
    """Compare consecutive observed states per identity, bounded working memory."""
    def __init__(self):
        self.last = collections.OrderedDict()
        self.comparisons = 0
        self.unchanged = 0
        self.unchanged_bytes = 0
        self.evictions = 0

    def observe(self, identity, fingerprint, raw_bytes):
        old = self.last.pop(identity, None)
        if old is not None:
            self.comparisons += 1
            if old == fingerprint:
                self.unchanged += 1
                self.unchanged_bytes += raw_bytes
        self.last[identity] = fingerprint
        if len(self.last) > TRACK_LIMIT:
            self.last.popitem(last=False)
            self.evictions += 1

    def report(self):
        return {"comparisons": self.comparisons, "unchanged": self.unchanged,
                "unchangedReceiptBytes": self.unchanged_bytes, "trackerEvictions": self.evictions}

class Category:
    def __init__(self):
        self.n = 0
        self.raw = 0
        self.report = 0
        self.wire = 0
        self.normalized_logs = 0
        self.event_count = 0
        self.gzip_bytes = 0
        self.compressor = zlib.compressobj(level=3, wbits=31)
        self.tracker = Tracker()

    def add(self, row, value):
        rid, sha, _, _, _, raw, report_bytes, count, _ = row
        self.n += 1
        self.raw += len(raw)
        self.report += report_bytes
        self.event_count += count
        self.wire += size(value.get("wire"))
        self.normalized_logs += size(value.get("logs"))
        # Estimate framed lossless archive size, not a proposed production format.
        frame = struct.pack(">QQ", rid, len(raw)) + bytes.fromhex(sha)
        self.gzip_bytes += len(self.compressor.compress(frame))
        self.gzip_bytes += len(self.compressor.compress(raw))

    def finish(self):
        self.gzip_bytes += len(self.compressor.flush())
        return {"receipts": self.n, "rawBytes": self.raw, "decodedReportBytes": self.report,
                "wireStringUtf8Bytes": self.wire, "normalizedLogsJsonUtf8Bytes": self.normalized_logs,
                "declaredEvents": self.event_count, "estimatedFramedGzipBytes": self.gzip_bytes,
                "stateRepeatCandidates": self.tracker.report()}

def classify(kind, value):
    if kind == "program_log":
        if value.get("observedSuccess") is False:
            return "program_log:failed"
        if value.get("observedSuccess") is True and value.get("logRetention") == "FULL":
            return "program_log:successful_invocation"
        return "program_log:other_mention"
    if kind == "rust_token_account_recovery":
        k = value.get("kind")
        return kind + ":" + (k if k in ("mint", "pool", "vaults") else "other")
    return kind if kind in KNOWN else "other"

def state_identity(kind, v):
    # Compare full account value (including lamports/data) but not context slot,
    # receipt time or RPC request ID. Preserve all of those in the archive.
    if kind.startswith("rust_token_account_recovery:"):
        key = v.get("key")
        state = v.get("result")
        if isinstance(key, str) and isinstance(state, dict) and "value" in state:
            return key, [v.get("addresses"), state["value"]]
    if kind == "rust_token_metadata":
        key = v.get("key")
        if isinstance(key, str) and "metadata" in v:
            return key, [v.get("uri"), v["metadata"]]
    if kind == "native_oracle_account":
        p = v.get("validatedPrice")
        if isinstance(p, dict) and p.get("symbol") in ("SOL", "USDC"):
            return p["symbol"], [p.get(k) for k in ("account", "priceRaw", "confidenceRaw", "exponent", "publishedAtMs")]
    return None

def raw_audit(db, rows, full, pause):
    high = db.execute("SELECT coalesce(max(id),0) FROM receipts").fetchone()[0]
    low = 0
    if not full and high:
        # Receipts are append-only; choose an exact recent row boundary even with ID gaps.
        edge = db.execute("SELECT id FROM receipts WHERE id<=? ORDER BY id DESC LIMIT 1 OFFSET ?",
                          (high, rows-1)).fetchone()
        low = max(0, edge[0]-1) if edge else 0
    cursor = low
    categories = {}
    event_bytes = collections.Counter()
    repeat = Tracker()
    hash_mismatches = 0
    malformed = 0
    event_counts = collections.Counter()
    start = time.monotonic()
    while cursor < high:
        last = cursor
        # Cursor is closed at each chunk, avoiding a long live WAL reader.
        with contextlib.closing(db.execute(
            "SELECT id,sha256,kind,signature,slot,raw,coalesce(length(CAST(report_json AS BLOB)),0),event_count,decode_status "
            "FROM receipts WHERE id>? AND id<=? ORDER BY id LIMIT ?", (cursor, high, CHUNK))) as cur:
            for row in cur:
                rid, sha, kind, sig, slot, raw, _, _, _ = row
                last = rid
                if hashlib.sha256(raw).hexdigest() != sha:
                    hash_mismatches += 1
                try:
                    value = json.loads(raw)
                    if not isinstance(value, dict):
                        value = {}
                except (ValueError, UnicodeError, RecursionError):
                    value = {}
                    malformed += 1
                name = classify(kind, value)
                cat = categories.setdefault(name, Category()) if name not in categories else categories[name]
                cat.add(row, value)
                identity = state_identity(name, value)
                if identity is not None:
                    key, state = identity
                    cat.tracker.observe(key, digest(state), len(raw))
                if kind == "program_log" and sig and slot:
                    # Same signature/slot/program and same success, error and logs,
                    # ignoring receipt time and WSS subscription ID. Diagnostic
                    # only: distinct observations still have provenance value.
                    repeat.observe((sig, slot, value.get("program") if isinstance(value.get("program"),str) else ""),
                                   digest([value.get("observedSuccess"), value.get("err"), value.get("logs")]),
                                   len(raw))
        if last == cursor:
            break
        for program, count, body, payload, names in db.execute(
            "SELECT program,count(*),coalesce(sum(length(CAST(event_json AS BLOB))),0),"
            "coalesce(sum(length(CAST(payload_hex AS BLOB))),0),"
            "coalesce(sum(length(CAST(name AS BLOB))+length(CAST(schema_blob AS BLOB))+length(CAST(program AS BLOB))),0) "
            "FROM events WHERE receipt_id>? AND receipt_id<=? GROUP BY program", (cursor, last)):
            program = program if program in ("pumpfun", "pumpswap") else "other"
            event_counts[program] += count
            event_bytes["eventJsonBytes"] += body
            event_bytes["payloadHexBytes"] += payload
            event_bytes["programNameSchemaBytes"] += names
        cursor = last
        if pause:
            time.sleep(pause)
    result = {name: cat.finish() for name, cat in categories.items()}
    totals = {k: sum(c[k] for c in result.values()) for k in (
        "receipts", "rawBytes", "decodedReportBytes", "wireStringUtf8Bytes",
        "normalizedLogsJsonUtf8Bytes", "declaredEvents", "estimatedFramedGzipBytes")}
    totals["eventRows"] = sum(event_counts.values())
    totals.update(event_bytes)
    totals["measuredEvidencePayloadBytes"] = (totals["rawBytes"] + totals["decodedReportBytes"]
        + sum(event_bytes.values()))
    totals["gzipReductionVsRawPct"] = (100 * (1 - totals["estimatedFramedGzipBytes"] / totals["rawBytes"])
                                      if totals["rawBytes"] else None)
    return {"scope": "FULL_OFFLINE" if full else "RECENT_BOUNDED_SAMPLE",
            "startExclusiveId": low, "anchoredHighId": high, "lastScannedId": cursor,
            "elapsedSeconds": time.monotonic()-start, "totals": totals,
            "categories": dict(sorted(result.items(),key=lambda kv: -kv[1]["rawBytes"])),
            "eventRowsByProgram": dict(event_counts),
            "sameProgramLogRepeatCandidates": repeat.report(),
            "rawHashMismatches": hash_mismatches, "unparseableRawReceipts": malformed,
            "eventCountMatches": totals["declaredEvents"] == totals["eventRows"],
            "completedAnchoredRange": cursor == high}

# These tables have rowids; use bounded rowid chunks, no full live table sort.
DERIVED = {
    "event": ("state", ("key","signature","program","name","body","state","dependency")),
    "trade": ("side", ("key","mint","pair","side","wallet","base_raw","quote_raw","quote_symbol","price_kind")),
    "token": ("identity_source", ("mint","curve","creator","quote","supply","mint_supply","name","symbol","uri","image","pool","identity_source")),
    "pool": ("'pool'", ("address","mint","quote")),
    "oracle": ("symbol", ("symbol",)),
    "vault_snapshot": ("'vault'", ("pool","base_raw","quote_raw")),
    "recovery": ("kind", ("kind","key","uri","last_reason")),
}
SAFE_GROUPS = {"NEW","PENDING","TRADE","INVALID","IDENTITY","CONFLICT","UNSUPPORTED_QUOTE","POOL","LIFECYCLE","IGNORED",
               "buy","sell","NATIVE_CREATE_EVENT","VERIFIED_ACCOUNT_READ","pool","SOL","USDC","vault","mint","vaults","metadata"}

def derived_audit(db, rows, full, pause):
    results = {}
    for table, (group, cols) in DERIVED.items():
        available = {r[1] for r in db.execute("PRAGMA table_info(" + table + ")")}
        if not available:
            results[table] = {"missing": True}
            continue
        cols = [c for c in cols if c in available]
        high = db.execute("SELECT coalesce(max(rowid),0) FROM " + table).fetchone()[0]
        low = 0
        if not full and high:
            edge = db.execute("SELECT rowid FROM " + table + " WHERE rowid<=? ORDER BY rowid DESC LIMIT 1 OFFSET ?",
                              (high,rows-1)).fetchone()
            low = max(0,edge[0]-1) if edge else 0
        cursor = low
        counts = collections.Counter()
        text_bytes = collections.Counter()
        grouped_bytes = collections.Counter()
        expr = ",".join("coalesce(length(CAST(" + c + " AS BLOB)),0)" for c in cols)
        while cursor < high:
            last = cursor
            with contextlib.closing(db.execute("SELECT rowid,"+group+","+expr+" FROM "+table+
                                               " WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT ?",
                                               (cursor,high,CHUNK))) as cur:
                for rid, label, *lengths in cur:
                    last = rid
                    label = label if label in SAFE_GROUPS else "other_or_unknown"
                    counts[label] += 1
                    grouped_bytes[label] += sum(lengths)
                    for c,n in zip(cols,lengths):
                        text_bytes[c] += n
            if cursor == last:
                break
            cursor = last
            if pause:
                time.sleep(pause)
        results[table] = {"rows":sum(counts.values()),"selectedTextBytes":sum(text_bytes.values()),
                          "bytesByColumn":dict(text_bytes),"rowsByGroup":dict(counts),
                          "selectedTextBytesByGroup":dict(grouped_bytes),"anchoredHighRowid":high}
    return results

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=Path("/srv/meme-radar/data/rust3"))
    parser.add_argument("--rows", type=int, default=10000, help="maximum recent rows per table")
    parser.add_argument("--pause-ms", type=int, default=10, help="yield between read chunks")
    parser.add_argument("--offline-full", action="store_true", help="all rows and dbstat; refuses running writer")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not 1 <= args.rows <= 100000 or not 0 <= args.pause_ms <= 1000:
        parser.error("rows must be 1..100000 and pause-ms 0..1000")
    directory = args.directory.resolve()
    # No report overwriting; reserve output only after data validation.
    if args.output.exists():
        parser.error("output already exists")
    pause = args.pause_ms / 1000
    started = time.monotonic()
    with offline_guard(directory, args.offline_full):
        before = footprint(directory)
        with contextlib.closing(open_readonly(directory/RAW,RAW_APP)) as raw, \
             contextlib.closing(open_readonly(directory/TOKEN,TOKEN_APP)) as token:
            pages = {RAW:page_info(raw,args.offline_full),TOKEN:page_info(token,args.offline_full)}
            evidence = raw_audit(raw,args.rows,args.offline_full,pause)
            derived = derived_audit(token,args.rows,args.offline_full,pause)
        after = footprint(directory)
    report = {"phase":"RUST.5S.1","scope":evidence["scope"],
              "elapsedSeconds":time.monotonic()-started,"sampleRowsRequested":args.rows,
              "filesBefore":before,"filesAfter":after,"pageAccounting":pages,
              "evidence":evidence,"derived":derived,
              "integrityPassed":evidence["rawHashMismatches"]==0 and evidence["eventCountMatches"] and evidence["completedAnchoredRange"],
              "limitations":[
                  "Live results are independently anchored bounded samples, not a global consistent database snapshot.",
                  "Logical payload bytes exclude SQLite record overhead, indexes, numeric fields and repeated page writes.",
                  "Wire/log lengths overlap rawBytes and are not additive; serialized logs are a compact JSON estimate.",
                  "Gzip estimate compresses framed raw receipts per category, not the actual future archive; no evidence is removed.",
                  "Repeated states and same-program log candidates are not proof that observations are disposable.",
                  "Bounded comparison caches can miss repeats after eviction. Full mode reports dbstat when SQLite supports it.",
                  "File sizes are not physical write throughput. Compare to RUST.5P host profiling separately."
              ]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as out:
        json.dump(report,out,indent=2,allow_nan=False)
    summary = {k:v for k,v in report.items() if k not in ("derived","pageAccounting","filesAfter","limitations")}
    summary["derived"] = {k:{"rows":v.get("rows"),"selectedTextBytes":v.get("selectedTextBytes")} for k,v in derived.items()}
    print(json.dumps(summary,indent=2,allow_nan=False))
    return 0 if report["integrityPassed"] else 1

if __name__ == "__main__":
    raise SystemExit(main())
