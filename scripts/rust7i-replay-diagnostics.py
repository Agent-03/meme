#!/usr/bin/env python3
"""RUST.7I.1C.3D: localize failed replay paths and inventory later-arriving evidence.
Diagnostic reanchoring is never counted as a repaired state replay.
"""
import argparse
import bisect
import collections
import importlib.util
import json
from pathlib import Path
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("replay",HERE/"rust7i-counter-replay.py")
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
h=r.h;m=r.m
SCOPE="2067b5ab164e7fe9f91fd2ae6e06c2ccb542fb76b3d66ea754c536b8dc1279b8"
LIMIT=200000

def local_gaps(row):
    """Compare consecutive independent observable anchors, not protocol counter guesses."""
    p=row["previous"];c=row["current"]
    state={k:p[k] for k in ("base","rawQuote","offset","creator")}
    start=p["slot"];source="ACCOUNT_START";out=[]
    for s in row["steps"]:
        if s["kind"]=="SWEEP":
            state["rawQuote"]-=s["amount"];state["offset"]+=s["amount"]
            if s["role"]=="CREATOR" and state["creator"] is not None:state["creator"]-=s["amount"]
            continue
        dp=s["protocolDelta"];dc=s["creatorDelta"];u=s["reportedCreatorCounter"]
        obs={"base":s["preBase"],"rawQuote":s["preRawQuote"],"offset":s["reportedOffset"],
             "creator":None if u is None else u-dc}
        res={k:None if obs[k] is None or state[k] is None else obs[k]-state[k] for k in obs}
        out.append({"fromSlot":start,"toSlot":s["slot"],"fromAnchor":source,"toAnchor":s["key"],"residuals":res,
                    "rawReservesExact":res["base"]==res["rawQuote"]==0,"creatorPhaseAssumedPost":True})
        # Local diagnostic only: reanchor from the trade's observed fields.
        state={"base":obs["base"]+s["baseDelta"],"rawQuote":obs["rawQuote"]+s["quoteDelta"],
               "offset":obs["offset"]-dp-dc,"creator":u}
        start=s["slot"];source=s["key"]
    res={k:None if state[k] is None else c[k]-state[k] for k in state}
    out.append({"fromSlot":start,"toSlot":c["slot"],"fromAnchor":source,"toAnchor":"ACCOUNT_END","residuals":res,
                "rawReservesExact":res["base"]==res["rawQuote"]==0,"creatorPhaseAssumedPost":True})
    return out

def late_base_candidate(rows,gap):
    # Only strict interior slots. Endpoint slots remain ambiguous. Never choose a subset by residual.
    inside=[x for x in rows if gap["fromSlot"]<x["slot"]<gap["toSlot"]]
    boundary=[x for x in rows if x["slot"] in (gap["fromSlot"],gap["toSlot"])]
    base=[x["baseDelta"] for x in inside]
    complete=bool(inside) and not boundary and all(x is not None for x in base)
    total=sum(base) if complete else None
    return {"strictInteriorEvents":inside,"boundaryEvents":boundary,"allInteriorBaseDeltasAvailable":complete,
            "observedBaseDeltaSum":total,"matchesBaseResidual":complete and total==gap["residuals"]["base"],
            "fullStateReconciled":False}

def event_base(name,f):
    try:
        if name=="BuyEvent":return -m.u64(f["base_amount_out"])
        if name=="SellEvent":return m.u64(f["base_amount_in"])
    except (KeyError,ValueError):pass
    return None

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--replay",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    prior=h.read_json(a.replay)
    if (prior.get("phase")!="RUST.7I.1C.3" or prior.get("witnessSha256")!=r.scope.SOURCE or prior.get("scopeSha256")!=SCOPE
        or prior.get("hypothesis")!="FIXED_PRIOR_RETENTION_AND_NEGATIVE_NET_COUNTER_CHANGE_OFFSET"
        or prior.get("inventoryCompleted") is not True):raise ValueError("wrong replay report")
    intervals=prior["intervals"];keys=set();failures=[];counts=collections.Counter();phase=collections.Counter()
    for row in intervals:
        p,c=row["previous"],row["current"]
        k=(row["pool"],p["receipt"],c["receipt"])
        if k in keys or p["pool"]!=c["pool"] or p["pool"]!=row["pool"]:raise ValueError("interval identity")
        keys.add(k)
        v=r.comparison(p,c,row["steps"])
        if v!=row["comparison"]:raise ValueError("replay result changed")
        counts["replayedIntervals"]+=1
        counts["exactIntervals"]+=int(v["allEndpointsExact"])
        counts["replayedTradeSteps"]+=sum(s["kind"]=="TRADE" for s in row["steps"])
        counts["replayedSweepSteps"]+=sum(s["kind"]=="SWEEP" for s in row["steps"])
        gaps=local_gaps(row)
        for g in gaps:
            res=g["residuals"]
            if g["rawReservesExact"]:
                for field in ("offset","creator"):
                    if res[field] is not None:
                        phase[field+"ComparableWithExactLocalRawReserves"]+=1
                        phase[field+"ExactWithExactLocalRawReserves"]+=int(res[field]==0)
        if v["allEndpointsExact"]:continue
        counts["failedIntervals"]+=1
        counts["failedWithBaseResidual"]+=int(v["residuals"]["base"]!=0)
        counts["failedWithQuoteResidual"]+=int(v["residuals"]["rawQuote"]!=0)
        bad=[g for g in gaps if not g["rawReservesExact"]]
        if not bad:counts["noLocalRawReserveDivergence"]+=1
        else:
            first=bad[0];label="FIRST_TRADE_OR_ENDPOINT" if first["fromAnchor"]=="ACCOUNT_START" else "FINAL_ENDPOINT" if first["toAnchor"]=="ACCOUNT_END" else "BETWEEN_TRADES"
            counts["firstDivergence:"+label]+=1
        counts["localRawReserveDivergences"]+=len(bad)
        failures.append({"pool":row["pool"],"previous":p,"current":c,"cohort":row["cohort"],"originalResiduals":v["residuals"],
                         "localGaps":gaps,"firstRawDivergence":bad[0] if bad else None})
    if (counts["replayedIntervals"],counts["exactIntervals"],counts["failedIntervals"],counts["replayedTradeSteps"],counts["replayedSweepSteps"])!=(289,224,65,631,9):
        raise ValueError("unexpected replay population")
    with h.readonly(a.directory) as db:
        if h.checkpoint(db,m.THROUGH)!=m.HASH:raise ValueError("source checkpoint changed")
        current=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
        through=min(current,m.THROUGH+500000)
        if through<m.THROUGH:raise ValueError("projection behind source")
        upper_hash=h.checkpoint(db,through)
        lo=min(x["previous"]["slot"] for x in failures);hi=max(x["current"]["slot"] for x in failures)
        wanted={x["pool"] for x in failures};later=collections.defaultdict(list);seen=0
        # Compare immutable receipt cutoff, not wall-clock arrival assumptions.
        for name,slot,k,receipt,body in db.execute("""SELECT name,slot,key,receipt_id,body FROM event
             WHERE program='pumpswap' AND receipt_id>? AND receipt_id<=? AND slot>=? AND slot<=?
             ORDER BY receipt_id,ordinal,key LIMIT ?""",(m.THROUGH,through,lo,hi,LIMIT+1)):
            seen+=1
            if seen>LIMIT:raise ValueError("late event inventory limit")
            f=json.loads(body)["fields"];pool=f.get("pool")
            if pool in wanted:
                later[pool].append({"name":name,"slot":slot,"key":k,"receipt":receipt,"baseDelta":event_base(name,f)})
        counts["laterProjectedRowsInSlotSpan"]=seen
        counts["laterProjectedRowsForFailedPools"]=sum(map(len,later.values()))
        for x in failures:
            any_late=False;any_match=False
            for g in x["localGaps"]:
                if g["rawReservesExact"]:continue
                z=late_base_candidate(later[x["pool"]],g)
                g["laterEvidence"]=z
                any_late|=bool(z["strictInteriorEvents"] or z["boundaryEvents"])
                any_match|=bool(z["matchesBaseResidual"])
                counts["localGapWithLaterInteriorEvidence"]+=int(bool(z["strictInteriorEvents"]))
                counts["localGapWithLaterBoundaryEvidence"]+=int(bool(z["boundaryEvents"]))
                counts["localGapWithExactLaterBaseSum"]+=int(z["matchesBaseResidual"])
            counts["failedIntervalsWithLaterEvidence"]+=int(any_late)
            counts["failedIntervalsWithExactLaterBaseSum"]+=int(any_match)
    result={"phase":"RUST.7I.1C.3D","replaySha256":h.digest(a.replay.read_bytes()),"scopeSha256":SCOPE,
            "lateEvidenceBounds":{"afterExclusive":m.THROUGH,"throughInclusive":through,"checkpointHash":upper_hash},
            "counts":dict(counts),"localPhaseDiagnostics":dict(phase),"failures":failures,
            "diagnosticCompleted":True,"feeLiabilitiesVerified":False,"spendableQuoteVerified":False,"coverageComplete":False,
            "executionReady":False,"feeScheduleVerified":False,"rpcRequests":0,
            "limitations":["Local diagnostic reanchoring at observed trade reserves is not replay repair or proof of contiguous execution.",
                           "Later projected receipts are retrospective evidence, not available at the original checkpoint.",
                           "Exact later base sum is not proof of quote/counter reconciliation or complete activity; no residual-fitted subset selection.",
                           "Fee events absent from market projection, truncated logs, noncanonical activity and unretained transactions remain possible gaps.",
                           "Source replay re-evaluated from report; not a fresh archive scan or independent qualification."]}
    a.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(a.output,result)
    print(json.dumps({k:v for k,v in result.items() if k!="failures"}|{"report":str(a.output)},indent=2))
if __name__=="__main__":main()
