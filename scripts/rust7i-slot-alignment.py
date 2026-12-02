#!/usr/bin/env python3
"""RUST.7I.1C.3T: account-context and market-slot alignment diagnostics.
No provider-clock, chain-continuity, or spendable-reserve claim.
"""
import argparse
import bisect
import collections
import hashlib
import importlib.util
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("counter",HERE/"rust7i-counter-audit.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
h=m.h
WITNESS="d8031b66a726f0cfe3d99422afac8f5dd4265ab474de8abdbdb846f66b27876c"
REPLAY="4a38071b92e4a5abc5b6c411c05222d759a614aa97ac897eca0064e64e8415eb"
DIAG="198fd90dce812e4a8a2898138311f037414e2f34321a78aa0a897e21249dd224"
ARCHIVE="7210beea4996eadc97aa5fea9aeb997974856a82c6e5f5f58a6e235e3d5708dc"
WINDOW=5000
WIDE=5000
LIMIT=500000

def distribution(values):
    a=sorted(values)
    if not a:return {"count":0}
    return {"count":len(a),"min":a[0],"p05":a[(len(a)-1)*5//100],"median":a[(len(a)-1)//2],
            "p95":a[(len(a)-1)*95//100],"max":a[-1]}

def alignment(slot,slots):
    """Use distinct observed slots, not transaction volume-weighted slots."""
    a=sorted(set(slots))
    if not a:return {"status":"NO_LOCAL_MARKET_REFERENCE","distinctSlots":0}
    median=a[(len(a)-1)//2]
    distance=slot-a[0] if slot<a[0] else slot-a[-1] if slot>a[-1] else 0
    return {"status":"BELOW_LOCAL_BAND" if distance<0 else "ABOVE_LOCAL_BAND" if distance>0 else "WITHIN_LOCAL_BAND",
            "distinctSlots":len(a),"marketMinSlot":a[0],"marketMaxSlot":a[-1],"marketMedianSlot":median,
            "marketBandWidth":a[-1]-a[0],"slotMinusMarketMedian":slot-median,"signedDistanceOutsideBand":distance,
            "outsideBandOver5000":abs(distance)>WIDE}

def local_reference(w,market,times):
    at=w["receivedAtMs"];slot=w["slot"]
    left=bisect.bisect_left(times,at-WINDOW);mid=bisect.bisect_left(times,at);right=bisect.bisect_right(times,at+WINDOW)
    before=market[left:mid];after=market[mid:right]
    def ref(rows):
        z=alignment(slot,[v[1] for v in rows])
        z["eventReceipts"]=len(rows)
        z["minReceiveDeltaMs"]=min((v[0]-at for v in rows),default=None)
        z["maxReceiveDeltaMs"]=max((v[0]-at for v in rows),default=None)
        return z
    return {"before":ref(before),"atOrAfter":ref(after),"combined":ref(market[left:right])}

def band_relation(lo,hi,minslot,maxslot):
    if minslot is None:return "NO_OBSERVED_SLOT_BAND"
    if hi<minslot:return "ENTIRELY_BELOW"
    if lo>maxslot:return "ENTIRELY_ABOVE"
    if lo>=minslot and hi<=maxslot:return "INSIDE_OBSERVED_MIN_MAX"
    if lo<minslot and hi>maxslot:return "EXTENDS_BOTH_DIRECTIONS"
    return "EXTENDS_BELOW" if lo<minslot else "EXTENDS_ABOVE"

def describe_refs(rows):
    counts=collections.Counter();deltas=[];distances=[];widths=[]
    for z in rows:
        v=z["reference"]["combined"];counts[v["status"]]+=1
        if "slotMinusMarketMedian" in v:
            deltas.append(v["slotMinusMarketMedian"]);distances.append(v["signedDistanceOutsideBand"]);widths.append(v["marketBandWidth"])
            counts["outsideBandOver5000"]+=int(v["outsideBandOver5000"])
        before=z["reference"]["before"];after=z["reference"]["atOrAfter"]
        counts["bothTimeSidesAvailable"]+=int(before["distinctSlots"]>0 and after["distinctSlots"]>0)
        # Separate prior-only comparison; after evidence is hindsight.
        counts["priorBelowBandOver5000"]+=int(before.get("signedDistanceOutsideBand",0)<-WIDE)
        counts["priorAboveBandOver5000"]+=int(before.get("signedDistanceOutsideBand",0)>WIDE)
    return {"counts":dict(counts),"slotMinusMedian":distribution(deltas),"signedDistanceOutsideBand":distribution(distances),"marketBandWidth":distribution(widths)}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--witness",type=Path,required=True);p.add_argument("--replay",type=Path,required=True)
    p.add_argument("--diagnostic",type=Path,required=True);p.add_argument("--gap-audit",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    for path,digest in ((a.replay,REPLAY),(a.diagnostic,DIAG)):
        if h.digest(path.read_bytes())!=digest:raise ValueError("wrong frozen artifact "+str(path))
    replay=h.read_json(a.replay);diag=h.read_json(a.diagnostic);audit=h.read_json(a.gap_audit)
    if audit.get("phase")!="RUST.7I.1C.3G" or audit.get("diagnosticSha256")!=DIAG or audit.get("archiveSha256")!=ARCHIVE or audit.get("gapCounts",{}).get("gaps")!=66:raise ValueError("wrong gap audit")
    gaps=[{"pool":f["pool"],**g} for f in diag["failures"] for g in f["localGaps"] if not g["rawReservesExact"]]
    if len(gaps)!=66 or len(replay["intervals"])!=289:raise ValueError("wrong gap or replay population")
    refs={};anchors={};market_receipts={};event_count=0;programs=collections.Counter()
    with h.readonly(a.directory) as db:
        if h.checkpoint(db,m.THROUGH)!=m.HASH:raise ValueError("wrong checkpoint")
        raw,_,_,digest=m.read_witness(a.witness,db)
        if digest!=WITNESS:raise ValueError("wrong witness")
        for z in raw:
            s,status=m.snapshot(z,db)
            if status!="MATCHED":raise ValueError("vault regression")
            refs[s["receipt"]]=s|{"receivedAtMs":z["witness"]["receivedAtMs"]}
        # The market reference is projected observations, not an authoritative bank head.
        for rid,slot,received,program in db.execute("""SELECT receipt_id,slot,received,program FROM event
            WHERE receipt_id>? AND receipt_id<=? AND program IN ('pumpfun','pumpswap') LIMIT ?""",(m.AFTER,m.THROUGH,LIMIT+1)):
            event_count+=1
            if event_count>LIMIT:raise ValueError("projected event row limit")
            programs[program]+=1
            v=(received,slot,rid)
            if rid in market_receipts and market_receipts[rid]!=v:raise ValueError("inconsistent projected receipt identity")
            market_receipts[rid]=v
        if not market_receipts:raise ValueError("no projected market reference")
        # Anchor keys are already frozen by the replay and diagnostic report.
        for g in gaps:
            for k in (g["fromAnchor"],g["toAnchor"]):
                if k in ("ACCOUNT_START","ACCOUNT_END") or k in anchors:continue
                row=db.execute("SELECT receipt_id,slot,received,chain_at,program,name FROM event WHERE key=?",(k,)).fetchone()
                if row is None or row[0]>m.THROUGH:raise ValueError("anchor provenance unavailable")
                anchors[k]=dict(zip(("receipt","slot","receivedAtMs","chainAtMs","program","name"),row))
    market=sorted(market_receipts.values());times=[v[0] for v in market]
    observed_slots=sorted({v[1] for v in market})
    lo,hi=observed_slots[0],observed_slots[-1]
    for w in refs.values():w["reference"]=local_reference(w,market,times)
    cohorts=collections.defaultdict(list);pairs=[];pair_counts=collections.Counter()
    for x in replay["intervals"]:
        p,c=x["previous"],x["current"]
        left=refs[p["receipt"]];right=refs[c["receipt"]]
        for saved,actual in ((p,left),(c,right)):
            if any(actual[k]!=v for k,v in saved.items()):raise ValueError("replay account anchor changed")
        label="EXACT" if x["comparison"]["allEndpointsExact"] else "FAILED"
        sd=right["slot"]-left["slot"];td=right["receivedAtMs"]-left["receivedAtMs"]
        relation=band_relation(left["slot"],right["slot"],lo,hi)
        flags={"wideSlotSpan":sd>WIDE,"outsideArchiveObservedMinMax":relation!="INSIDE_OBSERVED_MIN_MAX",
               "eitherContextOutsideLocalBandOver5000":any(w["reference"]["combined"].get("outsideBandOver5000",False) for w in (left,right)),
               "bothContextLocalReferencesAvailable":all(w["reference"]["combined"]["distinctSlots"]>0 for w in (left,right)),
               "receiveTimeReversed":td<0}
        cohorts[label].append({"slotSpan":sd,"receiveSpanMs":td,**flags})
        pair_counts[label]+=1
        pairs.append({"pool":x["pool"],"classification":label,"previousReceipt":left["receipt"],"currentReceipt":right["receipt"],
                      "slotSpan":sd,"receiveSpanMs":td,"observedBandRelation":relation,**flags})
    gap_rows=[];gap_counts=collections.Counter()
    for f in diag["failures"]:
        for g in f["localGaps"]:
            if g["rawReservesExact"]:continue
            a0=refs[f["previous"]["receipt"]] if g["fromAnchor"]=="ACCOUNT_START" else anchors[g["fromAnchor"]]
            a1=refs[f["current"]["receipt"]] if g["toAnchor"]=="ACCOUNT_END" else anchors[g["toAnchor"]]
            if a0["slot"]!=g["fromSlot"] or a1["slot"]!=g["toSlot"]:raise ValueError("gap anchor slot changed")
            start,end=g["fromSlot"],g["toSlot"]
            relation=band_relation(start,end,lo,hi)
            observed=bisect.bisect_right(observed_slots,end)-bisect.bisect_left(observed_slots,start)
            gap_counts[relation]+=1
            gap_counts["wideSlotSpan"]+=int(end-start>WIDE)
            gap_counts["anchorBeforeArchive"]+=int(min(a0["receipt"],a1["receipt"])<=m.AFTER)
            gap_rows.append({"pool":f["pool"],"fromAnchor":g["fromAnchor"],"toAnchor":g["toAnchor"],
                "fromReceipt":a0["receipt"],"toReceipt":a1["receipt"],"fromSlot":start,"toSlot":end,
                "slotSpan":end-start,"receiveSpanMs":a1["receivedAtMs"]-a0["receivedAtMs"],"observedBandRelation":relation,
                "distinctProjectedMarketSlotsInRange":observed})
    if pair_counts!={"EXACT":224,"FAILED":65}:raise ValueError("wrong replay classification")
    def aggregate(rows):
        return {"intervals":len(rows),"slotSpan":distribution([z["slotSpan"] for z in rows]),
                "receiveSpanMs":distribution([z["receiveSpanMs"] for z in rows]),
                **{k:sum(z[k] for z in rows) for k in ("wideSlotSpan","outsideArchiveObservedMinMax","eitherContextOutsideLocalBandOver5000","bothContextLocalReferencesAvailable","receiveTimeReversed")}}
    result={"phase":"RUST.7I.1C.3T","witnessSha256":digest,"replaySha256":REPLAY,"diagnosticSha256":DIAG,
            "gapAuditSha256":h.digest(a.gap_audit.read_bytes()),"checkpointHash":m.HASH,
            "marketReference":{"eventRows":event_count,"receiptCount":len(market),"programRows":dict(programs),
                "slotDistribution":distribution(observed_slots),"firstReceivedAtMs":times[0],"lastReceivedAtMs":times[-1]},
            "accountContextSlots":distribution([w["slot"] for w in refs.values()]),
            "accountReceiveTimes":distribution([w["receivedAtMs"] for w in refs.values()]),
            "accountAlignment":describe_refs(list(refs.values())),
            "replayCohorts":{k:aggregate(v) for k,v in sorted(cohorts.items())},
            "gapCounts":dict(gap_counts),"gapSlotSpan":distribution([g["slotSpan"] for g in gap_rows]),
            "largestGaps":sorted(gap_rows,key=lambda z:z["slotSpan"],reverse=True)[:8],
            "localReferenceWindowMs":WINDOW,"wideSlotThresholdDiagnostic":WIDE,
            "accountWitnesses":list(refs.values()),"replayPairs":pairs,"gaps":gap_rows,
            "diagnosticCompleted":True,"coverageComplete":False,"feeLiabilitiesVerified":False,"spendableQuoteVerified":False,
            "feeScheduleVerified":False,"executionReady":False,"rpcRequests":0,
            "limitations":["Projected market slots at nearby receive times are a relative alignment reference, not independently verified chain head.",
                "Both-sided local reference includes hindsight; before reference is strictly earlier receive time but is not a causal commitment guarantee.",
                "Observed min/max range and distinct observed slots are not proof of continuous history. Thresholds are diagnostic, not a production freshness gate.",
                "No attribution of which provider or subsystem is stale; no replay exclusion, model repair, or account rejection based on this audit."]}
    a.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(a.output,result)
    print(json.dumps({k:v for k,v in result.items() if k not in ("accountWitnesses","replayPairs","gaps")}|{"report":str(a.output)},indent=2))
if __name__=="__main__":main()
