#!/usr/bin/env python3
"""Match native adjustment receipts to Mayhem curve witnesses without inventing state."""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import struct
import subprocess
spec=importlib.util.spec_from_file_location("reserve",Path(__file__).with_name("rust7a-audit.py"))
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
AUTHORITY="BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s"
DISC=bytes([117,123,228,182,161,168,220,214])
BLOB="62c20458667fe0f1e86bebb683ecb39984dd60b0"
ALPHABET="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
def b58(b):
    n=int.from_bytes(b,"big");s=""
    while n:n,r=divmod(n,58);s=ALPHABET[r]+s
    return "1"*(len(b)-len(b.lstrip(b"\0")))+s
def payload(e):
    b=bytes.fromhex(e["payloadHex"])
    if len(b)!=96 or b[:8]!=DISC or e["schemaBlob"]!=BLOB:raise ValueError("unsupported payload")
    keys=("oldVirtualBaseRaw","oldVirtualQuoteRaw","newVirtualBaseRaw","newVirtualQuoteRaw","realBaseRaw","realQuoteRaw")
    if e["timestamp"]!=struct.unpack_from("<q",b,8)[0] or e["mint"]!=b58(b[16:48]) or any(e[k]!=str(v) for k,v in zip(keys,struct.unpack_from("<6Q",b,48))):raise ValueError("payload mismatch")
def compare(w,e):
    p=w["prior"];post=w["post"];b=int(w["baseRaw"]);q=int(w["quoteRaw"]);s=1 if w["side"]=="buy" else -1
    x,y=int(p["effectiveBaseRaw"]),int(p["effectiveQuoteRaw"])
    old=(int(e["oldVirtualBaseRaw"]),int(e["oldVirtualQuoteRaw"]))
    new=(int(e["newVirtualBaseRaw"]),int(e["newVirtualQuoteRaw"]))
    observed=(int(post["effectiveBaseRaw"]),int(post["effectiveQuoteRaw"]))
    real=(int(e["realBaseRaw"]),int(e["realQuoteRaw"]))
    return {"oldMatchesOrdinaryPost":old==(x-s*b,y+s*q),"newMatchesReportedPost":new==observed,
        "realMatchesReportedPost":real==(int(post["realBaseRaw"]),int(post["realQuoteRaw"])),
        "adjustmentMatchesResidual":(new[0]-old[0],new[1]-old[1])==tuple(map(int,w["residualRaw"][:2]))}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--mayhem",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    items,s=a.read_report(args.research);m=json.loads(args.mayhem.read_text())
    if m["phase"]!="RUST.7M.1-2" or not m["passed"] or (m["projectionCursor"],m["asOfMs"],m["tradeRowsCompared"])!=(s["projectionCursor"],s["asOfMs"],s["tradeRows"]):raise ValueError("snapshot mismatch")
    witnesses=m["zeroFeeTransitionWitnesses"]
    if not witnesses or len(witnesses)>200000 or len({w["eventKey"] for w in witnesses})!=len(witnesses):raise ValueError("invalid transition witness population")
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON");db.execute("BEGIN")
        if not a.verify(db,items,s)["passed"]:raise ValueError("reserve source audit failed")
        signatures={}
        for w in witnesses:
            r=db.execute("SELECT e.signature,t.receipt_id,t.mint,t.slot,t.wallet FROM trade t JOIN event e ON e.key=t.key WHERE t.key=?",(w["eventKey"],)).fetchone()
            if r is None or tuple(r[1:])!=(w["receiptId"],w["mint"],w["slot"],w["user"]):raise ValueError("trade witness mismatch")
            signatures[w["eventKey"]]=r[0]
        after=min(w["receiptId"] for w in witnesses)-1;through=s["projectionCursor"]
        raw=args.output.with_suffix(".jsonl")
        if raw.exists():raise ValueError("raw output exists")
        binary=Path(__file__).resolve().parent.parent/"target/release/meme-mayhem-replay"
        with raw.open("x") as out:subprocess.run([str(binary),str(args.directory),str(after),str(through)],stdout=out,check=True)
        events=collections.defaultdict(dict);sources=collections.defaultdict(list);summary=None;raw_count=0
        with raw.open() as f:
            for line in f:
                v=json.loads(line)
                if summary is not None:raise ValueError("data after summary")
                if v["type"]=="SUMMARY":summary=v;continue
                if v["type"] not in ("MAYHEM_ADJUSTMENT","MAYHEM_SOURCE"):raise ValueError("invalid event")
                h=db.execute("SELECT sha256 FROM live.location WHERE id=?",(v["receiptId"],)).fetchone()
                if h is None or h[0]!=v["receiptHash"] or not after<v["receiptId"]<=through:raise ValueError("receipt locator mismatch")
                if v["type"]=="MAYHEM_SOURCE":
                    sources[(v["signature"],v["slot"])].append(v);continue
                raw_count+=1;payload(v["event"])
                k=(v["signature"],v["event"]["mint"],v["slot"])
                # Duplicate subscription receipts may contain the same event.
                events[k][(v["ordinal"],v["event"]["payloadHex"])]=v
        if summary is None or summary["after"]!=after or summary["through"]!=through or summary["adjustmentEvents"]!=raw_count:raise ValueError("incomplete native replay")
        counts=collections.Counter();details=[];multiplicity=collections.Counter((signatures[w["eventKey"]],w["mint"],w["slot"]) for w in witnesses)
        for w in witnesses:
            counts["witnesses"]+=1
            if w["user"]==AUTHORITY:counts["nativeAuthorityAddressMatches"]+=1
            k=(signatures[w["eventKey"]],w["mint"],w["slot"])
            source=sources.get((k[0],k[2]),[])
            if any(v["sourceKind"]!="program_log" for v in source):counts["withSuccessfulFullTransaction"]+=1
            else:counts["withoutSuccessfulFullTransaction"]+=1
            if any(v["innerInstructionArray"] for v in source):counts["withParsedInnerInstructions"]+=1
            if any(v["adjustmentInstructionMarker"] for v in source):counts["withAdjustmentInstructionMarker"]+=1
            candidates=list(events.get(k,{}).values())
            if not candidates:counts["noAdjustmentEvent"]+=1;continue
            if len(candidates)!=1 or multiplicity[k]!=1:counts["ambiguousAdjustmentAssociation"]+=1;continue
            counts["uniqueSameTransactionMintAdjustment"]+=1
            v=candidates[0];checks=compare(w,v["event"])
            if w["quoteSymbol"]!="SOL":counts["nonSolLayoutSemanticsUnverified"]+=1
            for name,ok in checks.items():counts[name]+=int(ok)
            if all(checks.values()) and w["coherentOtherReserves"] and w["quoteSymbol"]=="SOL":
                counts["allSolTransitionChecksMatch"]+=1
            if len(details)<30 or not all(checks.values()):
                details.append({"tradeKey":w["eventKey"],"tradeReceiptId":w["receiptId"],"adjustmentReceiptId":v["receiptId"],"quoteSymbol":w["quoteSymbol"],"checks":checks,"event":v["event"]})
        db.rollback()
    report={"phase":"RUST.7M.3-4","passed":True,"projectionCursor":s["projectionCursor"],"nativeReplay":summary,"counts":dict(counts),"details":details,
        "coverageComplete":False,"executionReady":False,"reserveAdjustmentVerified":False,
        "limitations":["Pass means replay and receipt/payload checks completed, not that adjustment events were found or all transitions match.",
            "Association uses signature/mint/slot, requires unique candidate; no proof of invocation order relative to the trade.",
            "Pinned event names SOL reserves, so USDC association is diagnostic only. No new canonical pricing or sizing promotion.",
            "Archive full successful scoped logs and parsed transaction CPI only; missing transaction detail, incomplete retention or unparsed instructions can leave events unavailable."]}
    with args.output.open("x") as f:json.dump(report,f,indent=2)
    print(json.dumps({k:v for k,v in report.items() if k!="details"},indent=2))
    return 0
if __name__=="__main__":raise SystemExit(main())
