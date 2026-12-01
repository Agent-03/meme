#!/usr/bin/env python3
"""RUST.7H-R: inventory canonical migration evidence and reconcile raw archive replay."""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess
import time

spec=importlib.util.spec_from_file_location("h",Path(__file__).with_name("rust7h-audit.py"))
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h);a=h.a
NAMES=("CompleteEvent","CompletePumpAmmMigrationEvent","CreatePoolEvent")
def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    ap.add_argument("--research",type=Path,required=True)
    ap.add_argument("--receipts",type=int,default=200000)
    ap.add_argument("--output-dir",type=Path,required=True)
    args=ap.parse_args()
    if not 1<=args.receipts<=500000 or args.output_dir.exists() or args.output_dir.resolve().is_relative_to(args.directory.resolve()):ap.error("invalid budget/output")
    args.output_dir.mkdir(parents=True)
    started=time.monotonic();at=a.read_report(args.research)[1]["asOfMs"]
    inventory=[];examples=[];counts=collections.Counter();links=collections.defaultdict(set)
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("PRAGMA query_only=ON");db.execute("BEGIN")
        cursor,checkpoint=db.execute("SELECT cursor,hash FROM checkpoint WHERE id=1").fetchone()
        baseline=db.execute("SELECT baseline_cursor,initialized_at_ms FROM lifecycle_meta WHERE id=1").fetchone()
        # Inventory accepted and rejected event rows across the whole projection,
        # not just lifecycle-linked rows in the previous hour.
        sql="""SELECT e.key,e.name,e.state,e.signature,e.slot,e.receipt_id,e.chain_at,e.received,e.body,
               EXISTS(SELECT 1 FROM lifecycle_history h WHERE h.evidence_event_key=e.key)
               FROM event e WHERE e.name IN ('CompleteEvent','CompletePumpAmmMigrationEvent','CreatePoolEvent') AND e.receipt_id<=?"""
        for key,name,state,sig,slot,receipt,chain,received,body,linked in db.execute(sql,(cursor,)):
            f=json.loads(body)["fields"];mint=f.get("base_mint") if name=="CreatePoolEvent" else f.get("mint")
            valid=False
            if mint:
                try:valid=h.valid({"kind":h.KINDS[NAMES.index(name)],"fields":f},mint)
                except (ValueError,KeyError,TypeError):pass
            counts[(name,state,"linked" if linked else "unlinked","validIdentity" if valid else "invalidIdentity")]+=1
            if valid and state==("POOL" if name=="CreatePoolEvent" else "LIFECYCLE"):
                links[(sig,slot,mint)].add(name)
                if len(inventory)<10000:inventory.append({"eventKey":key,"name":name,"state":state,"signature":sig,"slot":slot,"receiptId":receipt,
                    "chainAtMs":chain,"receivedAtMs":received,"mint":mint,"lifecycleLinked":bool(linked),"beforeRegistryBaseline":receipt<=baseline[0]})
            bucket=(name,state,bool(linked),valid)
            if sum(x["bucket"]==list(bucket) for x in examples)<3:
                examples.append({"bucket":list(bucket),"eventKey":key,"signature":sig,"slot":slot,"receiptId":receipt,"chainAtMs":chain,
                   "receivedAtMs":received,"fields":f,"payload":json.loads(body).get("payload")})
        # Separate historical eligibility from later captured records.
        historical=[v for v in inventory if v["chainAtMs"]<=at and v["receivedAtMs"]<=at]
        exact_pairs=[{"signature":sig,"slot":slot,"mint":mint} for (sig,slot,mint),names in links.items() if {NAMES[1],NAMES[2]}<=names]
        db.rollback()
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-live-locator-v1.sqlite"),uri=True,timeout=5)) as live:
        # The source range must not cross the legacy boundary. The known
        # historical research snapshot is not assumed to be the current head.
        first=live.execute("SELECT min(id) FROM location").fetchone()[0]
    if first is None:raise ValueError("no live archive receipts")
    after=max(first-1,cursor-args.receipts)
    if after>=cursor:raise ValueError("no live archive span at projection checkpoint")
    exe=Path(__file__).resolve().parent.parent/"target/release/meme-migration-replay"
    replay=args.output_dir/"replay.jsonl"
    with replay.open("x") as f:
        proc=subprocess.run([str(exe),str(args.directory),str(after),str(cursor)],stdout=f,check=False)
    summary=None;witnesses=[]
    with replay.open() as f:
        for line in f:
            row=json.loads(line)
            if row["type"]=="SUMMARY":summary=row
            elif len(witnesses)<256:witnesses.append(row)
    comparison=collections.Counter();comp_examples=[]
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("PRAGMA query_only=ON")
        for w in witnesses:
            for e in w["decoded"]:
                rows=db.execute("SELECT name,state,key FROM event WHERE signature=? AND slot=? AND name=? AND json_extract(body,'$.payload')=? AND receipt_id<=?",
                   (w["signature"],int(w["slot"]),e["name"],e["payload"],cursor)).fetchall() if w["signature"] and w["slot"] is not None else []
                comparison[e["name"]+(":projected" if rows else ":notProjected")]+=1
                if len(comp_examples)<32:comp_examples.append({"receiptId":w["receiptId"],"name":e["name"],"projectedRows":rows,"decoderFlags":w["decoderFlags"]})
    counts_out=[{"name":k[0],"state":k[1],"link":k[2],"identity":k[3],"count":n} for k,n in sorted(counts.items())]
    linked_pairs=[p for p in exact_pairs if all(any(v["signature"]==p["signature"] and v["slot"]==p["slot"] and v["mint"]==p["mint"] and v["name"]==name and v["lifecycleLinked"] for v in inventory) for name in NAMES[1:])]
    report={"phase":"RUST.7H-R-SOURCE-DIAGNOSTIC","diagnosticCompleted":proc.returncode==0 and summary is not None and summary["receiptsScanned"]==cursor-after,
       "projectionCursor":cursor,"checkpointHash":checkpoint,"registryBaselineCursor":baseline[0],"originalHistoricalAsOfMs":at,
       "canonicalEventInventory":counts_out,"validAcceptedEventsRetainedInReport":len(inventory),
       "validAcceptedHistoricalEventsRetainedInReport":len(historical),"sameTransactionNativePairs":len(exact_pairs),
       "sameTransactionPairsLinkedInLifecycleWithinRetainedInventory":len(linked_pairs),
       "replaySummary":summary,"replayExitCode":proc.returncode,"replayExampleProjectionComparison":dict(comparison),
       "elapsedSeconds":time.monotonic()-started,"coverageComplete":False,"executionReady":False,
       "limitations":["This is source diagnosis, not migration acceptance. Inventory enumerates current canonical events; retrospective membership may differ.",
       "Replay scans a bounded recent archive range, not every historical receipt; examples are capped and not population counts.",
       "Native log instruction markers are not proof of migration or decoder failure. No RPC or canonical mutation."]}
    (args.output_dir/"inventory.json").write_text(json.dumps({"events":inventory,"sameTransactionPairs":exact_pairs,"examples":examples,"replayProjectionExamples":comp_examples},indent=2))
    (args.output_dir/"summary.json").write_text(json.dumps(report,indent=2))
    print(json.dumps(report,indent=2));return 0 if report["diagnosticCompleted"] else 1
if __name__=="__main__":raise SystemExit(main())
