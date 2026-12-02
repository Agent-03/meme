#!/usr/bin/env python3
"""Inventory omitted observed swap/LP evidence in 66 frozen gaps. No replay repair."""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("audit",HERE/"rust7i-counter-audit.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
h=m.h
REPLAY="4a38071b92e4a5abc5b6c411c05222d759a614aa97ac897eca0064e64e8415eb"

def projection_key(sig,slot,payload,occurrence):
    return hashlib.sha256(f"{sig}:{slot}:pumpswap:{payload}:{occurrence}".encode()).hexdigest()

def amounts(e):
    f=e["fields"];name=e["name"]
    try:
        if name=="DepositEvent":return [m.u64(f["base_amount_in"]),m.u64(f["quote_amount_in"])]
        if name=="WithdrawEvent":return [-m.u64(f["base_amount_out"]),-m.u64(f["quote_amount_out"])]
        if name=="BuyEvent":return [-m.u64(f["base_amount_out"]),None]
        if name=="SellEvent":return [m.u64(f["base_amount_in"]),None]
    except (KeyError,ValueError):pass
    return [None,None]

def classify(z,db):
    if z["source"]!="MARKET":return "RESEARCH_ONLY_EVENT"
    row=db.execute("SELECT receipt_id,state FROM event WHERE key=?",(z["key"],)).fetchone()
    if row is None:return "NOT_PROJECTED"
    return "PROJECTED_AFTER_CUTOFF" if row[0]>m.THROUGH else "PROJECTED_AT_CUTOFF:"+row[1]

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--diagnostic",type=Path,required=True);p.add_argument("--archive",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True);a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    d=h.read_json(a.diagnostic)
    if d.get("phase")!="RUST.7I.1C.3D" or d.get("replaySha256")!=REPLAY or len(d["failures"])!=65:raise ValueError("wrong diagnostic")
    gaps=[{"pool":f["pool"],**g} for f in d["failures"] for g in f["localGaps"] if not g["rawReservesExact"]]
    if len(gaps)!=66:raise ValueError("wrong gap population")
    by_pool=collections.defaultdict(list);counts=collections.Counter();summary=None;digest=hashlib.sha256()
    groups=collections.defaultdict(list);last=m.AFTER;seen=set();event_counts=collections.Counter()
    with h.readonly(a.directory) as db:
        if h.checkpoint(db,m.THROUGH)!=m.HASH:raise ValueError("checkpoint mismatch")
        with a.archive.open("rb") as f:
            for line in f:
                digest.update(line)
                if len(line)>8_000_000 or summary is not None:raise ValueError("invalid stream")
                z=json.loads(line)
                if z["type"]=="SUMMARY":summary=z;continue
                rid=z["receiptId"];source=z["source"]
                if z["type"]!="GAP_EVENTS" or source not in ("MARKET","LP","FEE") or not last<=rid<=m.THROUGH or rid<=m.AFTER or (rid,source) in seen or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("receipt provenance")
                last=rid;seen.add((rid,source))
                sig=z["signature"];slot=m.slot_number(z["slot"])
                if len(h.native.decode(sig))!=64 or slot is None:
                    counts["invalidIdentityRows"]+=1;continue
                quality=not(z["truncated"] or z["mixedOrderUnverified"] or z["failedInvocation"] or z["rejected"])
                for v in z["events"]:
                    e=v["event"];pool=e["fields"]["pool"]
                    if not any(g["pool"]==pool and g["fromSlot"]<=slot<=g["toSlot"] for g in gaps):raise ValueError("out of scope event")
                    if e["program"]!="pumpswap" or type(v["occurrence"])!=int or v["occurrence"]<1:raise ValueError("bad occurrence")
                    event_counts[e["name"]]+=1
                    key=projection_key(sig,slot,e["payload"],v["occurrence"])
                    groups[(source,key)].append({"source":source,"key":key,"receipt":rid,"signature":sig,"slot":slot,"complete":quality,"event":e})
        if summary is None or summary.get("phase")!="RUST.7I.1C.3G" or summary.get("checkpointHash")!=m.HASH or summary.get("afterExclusive")!=m.AFTER or summary.get("throughInclusive")!=m.THROUGH or summary.get("receiptsScanned")!=500000 or summary.get("gapCount")!=66 or summary.get("targetReportRows")!=len(seen):
            raise ValueError("wrong scan summary")
        if not counts["invalidIdentityRows"] and event_counts!=summary["eventOccurrences"]:raise ValueError("event count mismatch")
        for (_,key),rows in groups.items():
            counts["distinctObservedOccurrenceCandidates"]+=1
            z=rows[0].copy();z["receipts"]=[v["receipt"] for v in rows]
            z["completeReceiptWitness"]=any(v["complete"] for v in rows)
            z["consistentPayloadFields"]=all(v["event"]==z["event"] for v in rows)
            z["projectionStatus"]=classify(z,db)
            z["baseDelta"],z["quoteDelta"]=amounts(z["event"])
            counts[z["projectionStatus"]]+=1
            counts["onlyAmbiguousReceiptWitness"]+=int(not z["completeReceiptWitness"])
            by_pool[z["event"]["fields"]["pool"]].append(z)
    gap_counts=collections.Counter();examples=[]
    for g in gaps:
        candidates=[z for z in by_pool[g["pool"]] if g["fromSlot"]<=z["slot"]<=g["toSlot"]]
        interior=[z for z in candidates if g["fromSlot"]<z["slot"]<g["toSlot"]]
        boundary=[z for z in candidates if z not in interior]
        omitted=[z for z in interior if z["source"]=="LP" or z["projectionStatus"] in ("NOT_PROJECTED","PROJECTED_AFTER_CUTOFF")]
        # Only use the whole observed candidate set; never pick events by residual.
        usable=bool(omitted) and all(z["completeReceiptWitness"] and z["consistentPayloadFields"] and z["baseDelta"] is not None for z in omitted)
        total=sum(z["baseDelta"] for z in omitted) if usable else None
        quote=sum(z["quoteDelta"] for z in omitted) if usable and all(z["quoteDelta"] is not None for z in omitted) else None
        result={"gap":g,"interiorEvents":interior,"boundaryEvents":boundary,"omittedInteriorCandidates":len(omitted),
                "observedOmittedBaseSum":total,"observedOmittedQuoteSum":quote,
                "baseResidualMatchesCandidate":total is not None and total==g["residuals"]["base"],
                "bothRawResidualsMatchCandidate":total is not None and quote is not None and total==g["residuals"]["base"] and quote==g["residuals"]["rawQuote"],
                "contiguousExecutionVerified":False}
        gap_counts["gaps"]+=1;gap_counts["withInteriorOmittedEvidence"]+=int(bool(omitted));gap_counts["withBoundaryEvents"]+=int(bool(boundary))
        gap_counts["withInteriorLP"]+=int(any(z["source"]=="LP" for z in interior))
        gap_counts["withInteriorUnprojectedMarket"]+=int(any(z["source"]=="MARKET" for z in omitted))
        gap_counts["baseResidualMatchesCandidate"]+=int(result["baseResidualMatchesCandidate"])
        gap_counts["bothRawResidualsMatchCandidate"]+=int(result["bothRawResidualsMatchCandidate"])
        examples.append(result)
    out={"phase":"RUST.7I.1C.3G","diagnosticSha256":h.digest(a.diagnostic.read_bytes()),"archiveSha256":digest.hexdigest(),
         "archiveSummary":summary,"occurrenceCounts":dict(counts),"gapCounts":dict(gap_counts),"gaps":examples,
         "inventoryCompleted":True,"feeLiabilitiesVerified":False,"spendableQuoteVerified":False,"coverageComplete":False,"executionReady":False,"rpcRequests":0,
         "limitations":["Receipt hashes bind report provenance, not an independent re-decode of derived fields.",
                        "Occurrence grouping is diagnostic, not canonical deduplication across conflicting receipts. Complete report flags do not prove full history.",
                        "Boundary events are not applied. Raw quote deltas for swaps are intentionally unknown here; LP amounts are reported, not verified vault transfers.",
                        "No late evidence or residual is used to repair the original replay. Unretained/compact logs, non-event account activity, and receipts outside scan remain possible."]}
    a.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(a.output,out)
    print(json.dumps({k:v for k,v in out.items() if k not in ("gaps","archiveSummary")}|{"archiveSummary":{k:v for k,v in summary.items() if k!="slotQuality"},"report":str(a.output)},indent=2))
if __name__=="__main__":main()
