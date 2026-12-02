#!/usr/bin/env python3
"""RUST.7I.1C.3: fixed candidate counter/offset replay over observed intervals.
Development diagnostic, not complete transaction replay or spendable liquidity.
"""
import argparse
import bisect
import collections
import importlib.util
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
scope=load("scope","rust7i-sweep-scope.py")
m=scope.m;h=m.h
inv=load("inventory","rust7i-liability-inventory.py")
r=inv.r
COUNTER_SHA="e921d5652d90134d0947af265bb8b1b3e2c12aa678238faa5f66e1464b58b8f9"
RAW_SHA="606b004bfef3d68c6be9056f86bd9f7775d35301d36684533cdc4ae49bcc43c5"
ROWID=1481543
ROLES={0:"PROTOCOL",1:"CREATOR"}
QUOTES={"So11111111111111111111111111111111111111112":"SOL","EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v":"USDC"}
STATE=("base","rawQuote","protocol","creator","offset")
MAX=2**64-1

def trade_step(name,slot,key,f,t):
    if name not in ("BuyEvent","SellEvent") or t is None:return None
    mint,pair,quote,side,b,q=t
    if side!=("buy" if name=="BuyEvent" else "sell") or pair!=f.get("pool") or f.get("ix_name") not in ("buy","buy_v2","buy_exact_quote_in","buy_exact_quote_in_v2","multi_hop_swap","sell","sell_v2"):return None
    b=m.u64(b);q=m.u64(q)
    st=r.a.state(f,r.a.AMM,side,b,q)
    if st is None:return None
    w={"fields":f,"reserveState":list(map(str,st[0])),"baseRaw":str(b),"eventQuoteRaw":str(q),"side":side,
       "kind":"EXACT_INPUT" if side=="buy" and f.get("ix_name") in r.h.model.m.EXACT else "STANDARD_BUY" if side=="buy" else "SELL"}
    v,checks=r.evaluate(w,r.calculate)
    if not all(checks.values()):return None
    c=inv.retained_candidate(w,v)
    if c is None:return None
    x,y,_,rq=st[0]
    return {"kind":"TRADE","slot":slot,"key":key,"mint":mint,"quoteSymbol":quote,"creatorIdentity":f.get("coin_creator"),
            "preBase":x,"preRawQuote":rq,"reportedOffset":y-rq,"reportedCreatorCounter":r.d.raw(f,"creator_fee_unclaimed"),
            "baseDelta":-b if side=="buy" else b,"quoteDelta":c["vaultDelta"],
            "protocolDelta":c["protocolRetained"],"creatorDelta":c["creatorRetained"],
            "side":side,"instruction":f.get("ix_name"),"recipientDefault":f.get("protocol_fee_recipient")==inv.ZERO,
            "boost":f.get("can_boost")}

def apply(p,steps):
    """Fixed hypothesis: offset change = negative net fee-counter change."""
    state={k:p[k] for k in STATE};observations=[];invalid=None
    for s in steps:
        before=state.copy()
        if s["kind"]=="TRADE":
            dp,dc=s["protocolDelta"],s["creatorDelta"]
            db,dq=s["baseDelta"],s["quoteDelta"]
            u=s["reportedCreatorCounter"]
            o={"key":s["key"],"preBaseExact":before["base"]==s["preBase"],"preRawQuoteExact":before["rawQuote"]==s["preRawQuote"],
               "offsetPreExact":before["offset"]==s["reportedOffset"],"offsetPostExact":before["offset"]-dp-dc==s["reportedOffset"],
               "creatorPreExact":u is not None and u==before["creator"],"creatorPostExact":u is not None and u==before["creator"]+dc,
               "creatorPhaseDiscriminates":u is not None and dc!=0,"offsetPhaseDiscriminates":dp+dc!=0,
               "recipientDefault":s["recipientDefault"],"instruction":s["instruction"]}
            observations.append(o)
        else:
            amount=s["amount"];dp=-amount if s["role"]=="PROTOCOL" else 0;dc=-amount if s["role"]=="CREATOR" else 0
            db=0;dq=-amount
        state["base"]+=db;state["rawQuote"]+=dq;state["protocol"]+=dp;state["creator"]+=dc;state["offset"]-=dp+dc
        if (any(not 0<=state[k]<=MAX for k in STATE[:-1]) or state["protocol"]+state["creator"]>state["rawQuote"] or
            not -(2**127)<=state["offset"]<2**127 or not 0<=state["rawQuote"]+state["offset"]<=MAX):
            invalid=s["key"];break
    return state,observations,invalid

def comparison(p,c,steps):
    state,obs,invalid=apply(p,steps)
    res={k:c[k]-state[k] for k in STATE}
    return {"predicted":state,"residuals":res,"invalidStep":invalid,"allEndpointsExact":invalid is None and not any(res.values()),
            "adjustedQuoteExact":invalid is None and res["rawQuote"]-res["protocol"]-res["creator"]==0,
            "effectiveQuoteExact":invalid is None and res["rawQuote"]+res["offset"]==0,
            "allTradePreReservesExact":invalid is None and all(o["preBaseExact"] and o["preRawQuoteExact"] for o in obs),
            "observations":obs,"contiguousExecutionVerified":False}

def key(e):return (e["signature"],e["slot"],e["ordinal"],e["payload"])
def frozen_roles(report,events):
    if (report.get("phase")!="RUST.7I.1C.2" or report.get("witnessSha256")!=scope.SOURCE or report.get("rawSha256")!=RAW_SHA or
        report.get("counterSha256")!=COUNTER_SHA or report.get("sweepOccurrences")!=1640):raise ValueError("wrong attribution report")
    expected={key(e):e for e in events if e["name"]=="SweepPoolFeeEvent"}
    roles={}
    for row in report["results"]:
        e=row["event"];k=key(e)
        if k in roles or expected.get(k)!=e or row["role"]!=ROLES.get(e["fields"]["bucket"]) or row["status"] not in ("LOG_ATTRIBUTED","CPI_ATTRIBUTED"):
            raise ValueError("sweep attribution changed")
        roles[k]=row["role"]
    if len(roles)!=1640 or roles.keys()!=expected.keys() or collections.Counter(roles.values())!={"PROTOCOL":1094,"CREATOR":546}:raise ValueError("wrong sweep membership")
    return roles

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--witness",type=Path,required=True);p.add_argument("--scope",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    report=h.read_json(a.scope)
    pools=collections.defaultdict(list);market=collections.defaultdict(list);fees=collections.defaultdict(list);blocked_pools=collections.defaultdict(list)
    counts=collections.Counter();cohorts=collections.defaultdict(collections.Counter);phase=collections.Counter();details=[]
    with h.readonly(a.directory) as db:
        raw,receipts,_,digest=m.read_witness(a.witness,db)
        if digest!=scope.SOURCE:raise ValueError("wrong frozen witness")
        events,blocked,_=m.deduplicate(receipts);roles=frozen_roles(report,events)
        for z in raw:
            s,status=m.snapshot(z,db)
            if status!="MATCHED":raise ValueError("vault regression")
            pools[s["pool"]].append(s)
        lo=min(s["slot"] for ss in pools.values() for s in ss);hi=max(s["slot"] for ss in pools.values() for s in ss)
        n=0
        query="""SELECT e.name,e.slot,e.key,e.body,t.mint,t.pair,t.quote_symbol,t.side,t.base_raw,t.quote_raw,t.rowid,t.receipt_id,t.price_kind
                 FROM event e LEFT JOIN trade t ON t.key=e.key WHERE e.program='pumpswap' AND e.slot>=? AND e.slot<=? AND e.receipt_id<=?
                 ORDER BY e.slot,e.receipt_id,e.ordinal,e.key LIMIT ?"""
        for name,slot,k,body,mint,pair,quote,side,b,q,rid,receipt,kind in db.execute(query,(lo,hi,m.THROUGH,m.LIMIT+1)):
            n+=1
            if n>m.LIMIT:raise ValueError("market inventory limit")
            f=json.loads(body)["fields"];pool=f.get("pool")
            if not isinstance(pool,str) or pool not in pools:continue
            t=(mint,pair,quote,side,b,q) if rid is not None and rid<=ROWID and receipt<=m.THROUGH and kind==r.a.AMM else None
            market[pool].append((slot,k,trade_step(name,slot,k,f,t)))
        counts["marketRows"]=n
        for e in events:
            f=e["fields"];pool=f.get("pool")
            if pool not in pools:continue
            s=None
            if e["name"]=="SweepPoolFeeEvent":
                s={"kind":"SWEEP","slot":e["slot"],"key":e["signature"]+":"+str(e["ordinal"]),
                   "mint":f["base_mint"],"quoteMint":f["quote_mint"],"role":roles[key(e)],"amount":m.u64(f["amount"])}
            fees[pool].append((e["slot"],e["signature"],s))
        for z in blocked:
            for e in z["report"]["events"]:
                pool=e["fields"].get("pool")
                if pool in pools:blocked_pools[pool].append(z["slot"])
    for pool,ss in pools.items():
        ss.sort(key=lambda s:s["receipt"])
        rows=sorted(market[pool]+fees[pool],key=lambda x:x[:2]);slots=[v[0] for v in rows]
        for p,c in zip(ss,ss[1:]):
            counts["neighborPairs"]+=1
            if p["slot"]>=c["slot"] or any(p[k]!=c[k] for k in ("mint","quote","coinCreator")):
                counts["orderOrIdentityUnavailable"]+=1;continue
            counts["strictSlotPairs"]+=1
            z=rows[bisect.bisect_left(slots,p["slot"]):bisect.bisect_right(slots,c["slot"])]
            if any(s is None or p["slot"]<=s<=c["slot"] for s in blocked_pools[pool]):
                counts["ambiguousFeeReceipt"]+=1;continue
            if any(slot in (p["slot"],c["slot"]) for slot,_,_ in z):
                counts["boundarySlotActivity"]+=1;continue
            if any(s is None for _,_,s in z):
                counts["unsupportedObservedActivity"]+=1;continue
            if len({slot for slot,_,_ in z})!=len(z):
                counts["sameSlotOrderUnverified"]+=1;continue
            steps=[s for _,_,s in z]
            if any(s["mint"]!=p["mint"] or (s["kind"]=="TRADE" and (s["quoteSymbol"]!=QUOTES.get(p["quote"]) or s["creatorIdentity"]!=p["coinCreator"])) or
                   (s["kind"]=="SWEEP" and s["quoteMint"]!=p["quote"]) for s in steps):
                counts["activityIdentityMismatch"]+=1;continue
            label="MIXED" if any(s["kind"]=="TRADE" for s in steps) and any(s["kind"]=="SWEEP" for s in steps) else "TRADE_ONLY" if any(s["kind"]=="TRADE" for s in steps) else "SWEEP_ONLY" if steps else "NO_OBSERVED_ACTIVITY"
            v=comparison(p,c,steps);g=cohorts[(QUOTES.get(p["quote"],"OTHER"),label)]
            for k in (counts,g):
                k["candidateIntervals"]+=1;k["tradeSteps"]+=sum(s["kind"]=="TRADE" for s in steps);k["sweepSteps"]+=sum(s["kind"]=="SWEEP" for s in steps)
                k["invalidCandidatePath"]+=int(v["invalidStep"] is not None)
                for check in ("allEndpointsExact","adjustedQuoteExact","effectiveQuoteExact","allTradePreReservesExact"):k[check]+=int(v[check])
                k["endpointsAndTradePreReservesExact"]+=int(v["allEndpointsExact"] and v["allTradePreReservesExact"])
                for field,res in v["residuals"].items():k[field+"EndpointExact"]+=int(v["invalidStep"] is None and res==0)
            # Phase metrics separated on discriminating events where the replay's raw pre-state matches.
            for o in v["observations"]:
                if not o["preBaseExact"] or not o["preRawQuoteExact"]:continue
                for label2 in ("creator","offset"):
                    if o[label2+"PhaseDiscriminates"]:
                        phase[label2+"Discriminating"]+=1
                        phase[label2+"PreExact"]+=int(o[label2+"PreExact"])
                        phase[label2+"PostExact"]+=int(o[label2+"PostExact"])
            details.append({"pool":pool,"cohort":label,"previous":p,"current":c,"steps":steps,"comparison":v})
    out={"phase":"RUST.7I.1C.3","witnessSha256":digest,"scopeSha256":h.digest(a.scope.read_bytes()),
         "hypothesis":"FIXED_PRIOR_RETENTION_AND_NEGATIVE_NET_COUNTER_CHANGE_OFFSET",
         "counts":dict(counts),"cohorts":[{"quote":k[0],"activity":k[1],**v} for k,v in sorted(cohorts.items())],
         "eventCounterPhaseDiagnostic":dict(phase),"intervals":details,
         "inventoryCompleted":True,"feeLiabilitiesVerified":False,"spendableQuoteVerified":False,"bucketRoleVerified":False,
         "feeScheduleVerified":False,"coverageComplete":False,"executionReady":False,"rpcRequests":0,
         "limitations":["Fixed RUST.7I.1A retention candidate may be incomplete; no fitting or reset to observed residuals.",
                        "Observed intervals exclude boundary slots, multiple same-slot events, unsupported projected activity and known ambiguous fee receipts; missing activity can remain.",
                        "Trade phase metrics are diagnostic and conditional on matching replayed raw pre-reserves; no independent holdout or deployed-code proof.",
                        "No-activity intervals are controls, not positive evidence of settlement conservation. Boost and noncanonical/unsupported trade intervals remain outside candidate replay."]}
    a.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(a.output,out)
    print(json.dumps({k:v for k,v in out.items() if k!="intervals"}|{"report":str(a.output)},indent=2))
if __name__=="__main__":main()
