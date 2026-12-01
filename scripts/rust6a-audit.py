#!/usr/bin/env python3
"""RUST.6A: independent read-only lifecycle registry acceptance."""
import argparse
import contextlib
import json
from pathlib import Path
import sqlite3
import urllib.request
import time

def checked_path(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("missing or unsafe database: "+path.name)
    return path.resolve().as_uri()+"?mode=ro"

def inventory(db):
    def scalar(sql,params=()):
        return db.execute(sql,params).fetchone()[0]
    cursor,checkpoint_hash=db.execute("SELECT cursor,hash FROM checkpoint WHERE id=1").fetchone()
    base,base_hash,initialized=db.execute("SELECT baseline_cursor,baseline_hash,initialized_at_ms FROM lifecycle_meta WHERE id=1").fetchone()
    legacy_high=scalar("SELECT coalesce(max(id),0) FROM legacy.receipts")
    high=max(legacy_high,scalar("SELECT coalesce(max(id),0) FROM live.location"))
    def hash_at(n):
        if n==0:
            return None
        table="legacy.receipts" if n<=legacy_high else "live.location"
        r=db.execute("SELECT sha256 FROM "+table+" WHERE id=?",(n,)).fetchone()
        return None if r is None else r[0]
    counts={
        "canonicalMintUnion":scalar("SELECT count(*) FROM (SELECT mint FROM token UNION SELECT mint FROM pool)"),
        "registeredTokens":scalar("SELECT count(*) FROM lifecycle_registry"),
        "baselineTokens":scalar("SELECT count(*) FROM lifecycle_registry WHERE registration_kind='BASELINE'"),
        "liveRegisteredTokens":scalar("SELECT count(*) FROM lifecycle_registry WHERE registration_kind='LIVE_EVIDENCE'"),
        "historyRecords":scalar("SELECT count(*) FROM lifecycle_history"),
        "liveHistoryRecords":scalar("SELECT count(*) FROM lifecycle_history WHERE evidence_kind!='BASELINE'"),
        "missingRegistry":scalar("SELECT count(*) FROM (SELECT mint FROM token UNION SELECT mint FROM pool) k WHERE NOT EXISTS(SELECT 1 FROM lifecycle_registry r WHERE r.mint=k.mint)"),
        "extraRegistry":scalar("SELECT count(*) FROM lifecycle_registry r WHERE NOT EXISTS(SELECT 1 FROM token t WHERE t.mint=r.mint) AND NOT EXISTS(SELECT 1 FROM pool p WHERE p.mint=r.mint)"),
        "missingHistory":scalar("SELECT count(*) FROM lifecycle_registry r WHERE NOT EXISTS(SELECT 1 FROM lifecycle_history h WHERE h.mint=r.mint)"),
        "currentFactMismatches":scalar("""SELECT count(*) FROM lifecycle_registry r
            JOIN lifecycle_history h ON h.id=(SELECT id FROM lifecycle_history WHERE mint=r.mint ORDER BY id DESC LIMIT 1)
            LEFT JOIN token t ON t.mint=r.mint
            WHERE h.has_token IS NOT (t.mint IS NOT NULL) OR h.identity_source IS NOT t.identity_source
               OR h.quote_mint IS NOT t.quote OR h.launch_at_ms IS NOT t.launch_at OR h.complete_slot IS NOT t.complete_slot
               OR h.pool_count!=(SELECT count(*) FROM pool p WHERE p.mint=r.mint)
               OR h.first_pool_slot IS NOT (SELECT min(slot) FROM pool p WHERE p.mint=r.mint)"""),
        "registrationMismatches":scalar("""SELECT count(*) FROM lifecycle_registry r
            JOIN lifecycle_history h ON h.id=(SELECT id FROM lifecycle_history WHERE mint=r.mint ORDER BY id LIMIT 1)
            WHERE r.registration_cursor!=h.source_cursor OR r.registered_at_ms!=h.recorded_at_ms
              OR (r.registration_kind='BASELINE')!=(h.evidence_kind='BASELINE')"""),
        "baselineMismatches":scalar("""SELECT count(*) FROM lifecycle_history h JOIN lifecycle_registry r USING(mint)
            WHERE h.evidence_kind='BASELINE' AND (h.source_cursor!=? OR h.recorded_at_ms!=? OR r.registration_kind!='BASELINE'
            OR h.evidence_event_key IS NOT NULL OR h.evidence_received_at_ms IS NOT NULL OR h.evidence_slot IS NOT NULL)""",(base,initialized)),
        "nonmonotonicHistory":scalar("""SELECT count(*) FROM (
            SELECT source_cursor,lag(source_cursor) OVER(PARTITION BY mint ORDER BY id) AS previous FROM lifecycle_history)
            WHERE source_cursor<previous"""),
        "unclassifiedViolations":scalar("SELECT count(*) FROM lifecycle_registry WHERE monitoring_state!='UNCLASSIFIED'"),
        "receiptBoundaryViolations":scalar("SELECT count(*) FROM lifecycle_history WHERE source_cursor>? OR (evidence_kind!='BASELINE' AND source_cursor<=?)",(cursor,base)),
        "missingReceiptReferences":scalar("""SELECT count(*) FROM lifecycle_history h WHERE h.evidence_kind!='BASELINE' AND
            ((h.source_cursor<=? AND NOT EXISTS(SELECT 1 FROM legacy.receipts e WHERE e.id=h.source_cursor))
             OR (h.source_cursor>? AND NOT EXISTS(SELECT 1 FROM live.location e WHERE e.id=h.source_cursor)))""",(legacy_high,legacy_high)),
        "eventEvidenceMismatches":scalar("""SELECT count(*) FROM lifecycle_history h LEFT JOIN event e ON e.key=h.evidence_event_key
            WHERE h.evidence_kind IN ('NATIVE_CREATE_EVENT','NATIVE_COMPLETE_EVENT','NATIVE_MIGRATION_EVENT','CANONICAL_POOL_EVENT')
              AND (e.key IS NULL OR e.receipt_id!=h.source_cursor OR e.received!=h.evidence_received_at_ms OR e.slot!=h.evidence_slot
              OR CASE h.evidence_kind
                 WHEN 'NATIVE_CREATE_EVENT' THEN NOT (e.program='pumpfun' AND e.name='CreateEvent' AND e.state='IDENTITY' AND json_extract(e.body,'$.fields.mint')=h.mint)
                 WHEN 'NATIVE_COMPLETE_EVENT' THEN NOT (e.program='pumpfun' AND e.name='CompleteEvent' AND e.state='LIFECYCLE' AND json_extract(e.body,'$.fields.mint')=h.mint)
                 WHEN 'NATIVE_MIGRATION_EVENT' THEN NOT (e.program='pumpfun' AND e.name='CompletePumpAmmMigrationEvent' AND e.state='LIFECYCLE' AND json_extract(e.body,'$.fields.mint')=h.mint)
                 WHEN 'CANONICAL_POOL_EVENT' THEN NOT (e.program='pumpswap' AND e.name='CreatePoolEvent' AND e.state='POOL' AND json_extract(e.body,'$.fields.base_mint')=h.mint)
                 ELSE 1 END IS NOT 0)"""),
        "missingAcceptedEventHistory":scalar("""SELECT count(*) FROM event e WHERE e.receipt_id>? AND
            ((e.state='IDENTITY' AND e.program='pumpfun' AND e.name='CreateEvent')
             OR (e.state='LIFECYCLE' AND e.program='pumpfun' AND e.name IN ('CompleteEvent','CompletePumpAmmMigrationEvent'))
             OR (e.state='POOL' AND e.program='pumpswap' AND e.name='CreatePoolEvent'))
            AND NOT EXISTS(SELECT 1 FROM lifecycle_history h WHERE h.evidence_event_key=e.key AND h.source_cursor=e.receipt_id)""",(base,)),
        "unknownEvidenceKinds":scalar("""SELECT count(*) FROM lifecycle_history WHERE evidence_kind NOT IN
            ('BASELINE','NATIVE_CREATE_EVENT','NATIVE_COMPLETE_EVENT','NATIVE_MIGRATION_EVENT','CANONICAL_POOL_EVENT','VERIFIED_MINT_ACCOUNT','VERIFIED_POOL_ACCOUNT')
            OR (evidence_kind IN ('VERIFIED_MINT_ACCOUNT','VERIFIED_POOL_ACCOUNT') AND evidence_event_key IS NOT NULL)"""),
        "orphanHistory":scalar("SELECT count(*) FROM lifecycle_history h WHERE NOT EXISTS(SELECT 1 FROM lifecycle_registry r WHERE r.mint=h.mint)"),
    }
    checks={
        "baselineBoundaryValid":0<=base<=cursor<=high and initialized>0,
        "baselineCheckpointHashMatches":hash_at(base)==base_hash and (base==0 or base_hash is not None),
        "currentCheckpointHashMatches":hash_at(cursor)==checkpoint_hash and (cursor==0 or checkpoint_hash is not None),
        "registryComplete":counts["registeredTokens"]==counts["canonicalMintUnion"] and counts["missingRegistry"]==counts["extraRegistry"]==0,
        "registrationCountsReconcile":counts["baselineTokens"]+counts["liveRegisteredTokens"]==counts["registeredTokens"],
        "historyComplete":counts["missingHistory"]==counts["orphanHistory"]==0,
        "factsMatchCanonical":counts["currentFactMismatches"]==0,
        "registrationMatchesHistory":counts["registrationMismatches"]==counts["baselineMismatches"]==0,
        "receiptOrderMonotonic":counts["nonmonotonicHistory"]==0,
        "monitoringStillUnclassified":counts["unclassifiedViolations"]==0,
        "sourceReferencesExist":counts["receiptBoundaryViolations"]==counts["missingReceiptReferences"]==0,
        "acceptedEventEvidenceMatches":counts["eventEvidenceMismatches"]==counts["unknownEvidenceKinds"]==0,
        "allPostBaselineAcceptedEventsRecorded":counts["missingAcceptedEventHistory"]==0,
    }
    kinds=dict(db.execute("SELECT evidence_kind,count(*) FROM lifecycle_history GROUP BY evidence_kind"))
    return {"checks":checks,"counts":counts,"historyByEvidenceKind":kinds,
            "baselineCursor":base,"projectionCursor":cursor,"sourceHighWater":high,
            "baselineInitializedAtMs":initialized,"coverageComplete":False,"executionReady":False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--require-live-evidence",action="store_true")
    a=p.parse_args()
    if a.output.exists():
        p.error("output already exists")
    started=time.monotonic()
    with contextlib.closing(sqlite3.connect(checked_path(a.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS legacy",(checked_path(a.directory/"meme-rust-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS live",(checked_path(a.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON")
        for name,app,version in (("main",0x4d525535,5),("legacy",0x4d525533,1),("live",0x4d524c31,2)):
            if db.execute("PRAGMA "+name+".application_id").fetchone()[0]!=app or db.execute("PRAGMA "+name+".user_version").fetchone()[0] not in ((5,6) if name=="main" else (version,)):
                p.error("foreign or unsupported "+name+" schema")
        db.execute("BEGIN")
        report=inventory(db)
        db.rollback()
    report["phase"]="RUST.6A"
    report["checks"]["liveEvidencePresent"]=not a.require_live_evidence or report["counts"]["liveHistoryRecords"]>0
    try:
        with urllib.request.urlopen("http://127.0.0.1:8788/api/mi/lifecycle/status",timeout=10) as response:
            status=json.load(response)
        report["apiStatus"]=status
        report["checks"]["apiStatusHealthy"]=status["phase"]=="RUST.6A" and status["healthy"] is True and status["baselineCursor"]==report["baselineCursor"] and status["projectionCursor"]>=report["projectionCursor"] and status["registeredTokens"]>=report["counts"]["registeredTokens"] and status["monitoringClassificationEnabled"] is False
    except (OSError,ValueError,KeyError) as exc:
        report["apiError"]=type(exc).__name__
        report["checks"]["apiStatusHealthy"]=False
    report["elapsedSeconds"]=time.monotonic()-started
    report["passed"]=all(report["checks"].values())
    report["limitations"]=["Baseline records reflect the canonical checkpoint at migration, not reconstructed historical transitions.",
        "Account evidence references are checked for receipt existence, not independently re-decoded by this audit.",
        "Confirmed native evidence is not finalized full-chain coverage. No trading or monitoring classification."]
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as out:
        json.dump(report,out,indent=2,allow_nan=False)
    print(json.dumps(report,indent=2,allow_nan=False))
    return 0 if report["passed"] else 1

if __name__=="__main__":
    raise SystemExit(main())
