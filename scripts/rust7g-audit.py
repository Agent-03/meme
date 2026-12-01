#!/usr/bin/env python3
"""RUST.7G independent SQLite / exact integer audit of native observations."""
import argparse
import collections
import contextlib
from fractions import Fraction
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess
import time
import urllib.parse
import urllib.request

spec=importlib.util.spec_from_file_location("production",Path(__file__).with_name("rust7-production-audit.py"))
p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p);a=p.a
WINDOWS=(1000,5000,15000,30000,60000,300000)
AUTHORITY=p.AUTHORITY
def ordered(x,y):
    return x["slot"]<y["slot"] and x["chain"]<=y["chain"] and x["received"]<=y["received"] and x["receipt"]<=y["receipt"]
def timed(x,y):return ordered(x,y) and x["chain"]<y["chain"]
def ratio(x,y):return int(Fraction(x,y))
def slope(a0,a1,ms):return ratio((a1-a0)*1000,ms)
def mark(r,s):
    x=Fraction(s[1],s[0])-Fraction(r[1],r[0])
    return (x>0)-(x<0)
def cap(r):
    x,y,rb,rq=r;lo=0;hi=min(a.MAX-x,a.MAX-rb)
    while lo<hi:
        b=(lo+hi+1)//2
        if Fraction(y*b,x+b)<rq+1:lo=b
        else:hi=b-1
    return (lo,a.gross(r,lo,"sell")) if a.gross(r,lo,"sell") is not None else (0,0)
def sample(t):
    r=t["reserve"];b,q=cap(r) if r else (None,None)
    return {"eventKey":t["key"],"slot":t["slot"],"chainAtMs":t["chain"],"receivedAtMs":t["received"],"receiptId":t["receipt"],
            "reserves":dict(zip(("effectiveBaseRaw","effectiveQuoteRaw","realBaseRaw","quoteBoundRaw"),map(str,r))) if r else None,
            "grossSaleCapacityBaseRaw":a.decimal(b),"grossSaleCapacityQuoteRaw":a.decimal(q)}
def window(rows,at,w):
    z=[t for t in rows if at-w<t["chain"]<=at];rs=[t["reserve"] for t in z];qs=[r[3] for r in rs if r is not None]
    bots=[t for t in z if p.agent(t)]
    other=[t for t in z if t["wallet"] not in ("",AUTHORITY)]
    buys=[t for t in other if t["side"]=="buy"];sells=[t for t in other if t["side"]=="sell"]
    buy=sum(int(t["amount"]) for t in buys);sell=sum(int(t["amount"]) for t in sells)
    changes=None
    if len(z)>1 and rs[0] and rs[-1] and timed(z[0],z[-1]):
        x,y=z[0],z[-1];r,s=rs[0],rs[-1];dt=y["chain"]-x["chain"]
        middle=next((t for t in z if t["chain"]>=x["chain"]+dt//2),None);acc=None
        if middle and middle["reserve"] and timed(x,middle) and timed(middle,y):
            l=slope(r[3],middle["reserve"][3],middle["chain"]-x["chain"])
            h=slope(middle["reserve"][3],s[3],y["chain"]-middle["chain"])
            acc={"middleEventKey":middle["key"],"firstRateRawPerSecond":str(l),"lastRateRawPerSecond":str(h),
                 "accelerationRawPerSecondSquared":str(ratio((h-l)*2000,dt))}
        b0,q0=cap(r);b1,q1=cap(s);probe=max(1,r[0]//10000)
        g0=a.gross(r,probe,"sell");g1=a.gross(s,probe,"sell")
        d=mark(r,s)
        changes={"observedSpanMs":dt,"quoteBoundDeltaRaw":str(s[3]-r[3]),"quoteBoundRateRawPerSecond":str(slope(r[3],s[3],dt)),
                 "acceleration":acc,"effectiveQuoteDeltaRaw":str(s[1]-r[1]),"reserveOffsetDeltaRaw":str((s[1]-s[3])-(r[1]-r[3])),
                 "markDirection":d,"markRisesWhileQuoteBoundFalls":d>0 and s[3]<r[3],
                 "grossCapacityBaseDeltaRaw":str(b1-b0),"grossCapacityQuoteDeltaRaw":str(q1-q0),"fixedBaseProbeRaw":str(probe),
                 "firstProbeGrossQuoteRaw":a.decimal(g0),"lastProbeGrossQuoteRaw":a.decimal(g1),
                 "probeGrossDeltaRaw":str(g1-g0) if g0 is not None and g1 is not None else None}
    return {"windowMs":w,"observations":len(z),"missingReserveObservations":rs.count(None),
            "nonStrictAdjacentPairs":sum(not ordered(x,y) for x,y in zip(z,z[1:])),
            "zeroDurationAdjacentPairs":sum(x["chain"]==y["chain"] for x,y in zip(z,z[1:])),
            "first":sample(z[0]) if z else None,"last":sample(z[-1]) if z else None,
            "lastObservationAgeMs":at-z[-1]["chain"] if z else None,
            "peakQuoteBoundRaw":str(max(qs)) if qs else None,"minimumQuoteBoundRaw":str(min(qs)) if qs else None,
            "changes":changes,"agentBuys":sum(t["side"]=="buy" for t in bots),"agentSells":sum(t["side"]=="sell" for t in bots),
            "unclassifiedTrades":len(z)-len(bots)-len(other),"otherBuys":len(buys),"otherSells":len(sells),
            "distinctOtherBuyerWallets":len({t["wallet"] for t in buys}),"otherBuyQuoteRaw":str(buy),
            "otherSellQuoteRaw":str(sell),"otherNetQuoteRaw":str(buy-sell)}
def endpoint(rows,t,at,h):
    end=t["chain"]+h
    if at<end:return None
    z=next((v for v in reversed(rows) if v["chain"]<=end),None)
    return z if z and z["chain"]>=end-5000 and ordered(t,z) and z["reserve"] else None
def episodes(rows,at,launch):
    out=[];skip_through=-1
    for i,t in enumerate(rows):
        if t["chain"]<=skip_through or t["side"]!="buy" or not p.agent(t):continue
        launched=bool(launch and launch["slot"]<t["slot"] and launch["receivedAtMs"]<=t["received"] and launch["receiptId"]<=t["receipt"] and 0<=t["chain"]-launch["chainAtMs"]<=60000)
        prev=rows[i-1] if i>0 and ordered(rows[i-1],t) and rows[i-1]["reserve"] else None
        older=rows[i-2] if i>1 and prev and ordered(rows[i-2],prev) and rows[i-2]["reserve"] else None
        md=mark(older["reserve"],prev["reserve"])<0 if older else None
        rd=prev["reserve"][3]<older["reserve"][3] if older else None
        if not launched and md is not True and rd is not True:continue
        skip_through=t["chain"]+60000
        following=[v for v in rows[i+1:] if v["chain"]<=skip_through]
        ordered_rows=[v for v in following if ordered(t,v)]
        early=[v for v in ordered_rows if v["chain"]<=t["chain"]+30000]
        late=[v for v in ordered_rows if v["chain"]>t["chain"]+30000]
        def flow(z):
            z=[v for v in z if v["wallet"] not in ("",AUTHORITY)]
            return len({v["wallet"] for v in z if v["side"]=="buy"}),sum(int(v["amount"])*(1 if v["side"]=="buy" else -1) for v in z)
        ewallet,en=flow(early);lwallet,ln=flow(late);la=sum(v["wallet"]==AUTHORITY for v in late)
        ambiguous=len(following)-len(ordered_rows)
        e30=endpoint(rows,t,at,30000);e60=endpoint(rows,t,at,60000)
        outcome="CENSORED_OR_AMBIGUOUS"
        if t["reserve"] and e30 and e60 and ambiguous==0:
            q=t["reserve"][3];q30=e30["reserve"][3];q60=e60["reserve"][3]
            if q30>q and q60>=q30 and ln>0 and lwallet and la==0:outcome="SUSTAINED_OBSERVED_RECOVERY"
            elif q30>q and q60<=q:outcome="TEMPORARY_OBSERVED_RECOVERY"
            elif q60<q:outcome="OBSERVED_DETERIORATION"
            else:outcome="MIXED_OR_INCONCLUSIVE"
        out.append({"anchorEventKey":t["key"],"anchorChainAtMs":t["chain"],"launchAssociated":launched,
                    "priorMarkDecline":md,"priorQuoteBoundDecline":rd,"prior":sample(prev) if prev else None,"anchor":sample(t),
                    "followup30s":sample(e30) if e30 else None,"followup60s":sample(e60) if e60 else None,
                    "otherBuyerWalletsFirst30s":ewallet,"otherBuyerWalletsNext30s":lwallet,"otherNetQuoteFirst30sRaw":str(en),
                    "otherNetQuoteNext30sRaw":str(ln),"authorityTradesNext30s":la,"ambiguousFollowupRows":ambiguous,
                    "outcome":outcome,"causalityVerified":False})
    return out
def launch_witness(db,v):
    z=db.execute("""SELECT DISTINCT e.key,e.receipt_id,e.slot,e.chain_at,e.received FROM lifecycle_history h JOIN event e ON e.key=h.evidence_event_key
      WHERE h.mint=? AND h.evidence_kind='NATIVE_CREATE_EVENT' AND e.program='pumpfun' AND e.name='CreateEvent' AND e.state='IDENTITY'
      AND h.source_cursor<=? AND e.receipt_id<=? AND e.received<=? AND e.chain_at<=?
      ORDER BY e.chain_at,e.slot,e.receipt_id,e.key LIMIT 2""",(v["mint"],v["projectionCursor"],v["projectionCursor"],v["asOfMs"],v["asOfMs"])).fetchall()
    return dict(zip(("eventKey","receiptId","slot","chainAtMs","receivedAtMs"),z[0])) if len(z)==1 else None
def verify(db,v,errors,metrics):
    # Retain and recheck every previous RUST.7 production field.
    t,m,n=p.verify(db,v,errors);metrics["seriesCompared"]+=t;metrics["mayhemSeriesCompared"]+=m;metrics["priorSizingScenariosCompared"]+=n
    groups=collections.defaultdict(list)
    cols="key,pair,quote,kind,side,wallet,chain,received,slot,receipt,base,amount,body".split(",")
    for row in db.execute("""SELECT t.key,t.pair,t.quote_symbol,t.price_kind,t.side,t.wallet,t.chain_at,t.received,t.slot,t.receipt_id,t.base_raw,t.quote_raw,e.body FROM trade t JOIN event e ON e.key=t.key WHERE t.mint=? AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=? ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 20001""",
                          (v["mint"],v["asOfMs"]-300000,v["asOfMs"],v["asOfMs"],v["canonicalRowid"],v["projectionCursor"])):
        z=dict(zip(cols,row));z["f"]=json.loads(z["body"])["fields"];z["reserve"]=p.state(z["f"],z["kind"]);groups[z["pair"],z["quote"],z["kind"]].append(z)
    launch=launch_witness(db,v)
    for e in v["series"]:
        k=(e["pair"],e["quoteSymbol"],e["priceKind"]);rows=groups.get(k)
        if not rows:errors["7gMembership"]+=1;continue
        curve=k[2]==a.CURVE
        metrics["curveSeries" if curve else "ammSeries"]+=1
        if curve and rows[-1]["f"].get("mayhem_mode") is False:metrics["normalCurveSeries"]+=1
        expected=[window(rows,v["asOfMs"],w) for w in WINDOWS]
        ep=episodes(rows,v["asOfMs"],launch) if curve else []
        d=e.get("deterioration")
        if not isinstance(d,dict):errors["missing7g"]+=1;continue
        if any(d.get(key) is not False for key in ("coverageComplete","orderingVerified","causalityVerified","executionReady")) or d.get("rules")!="RUST.7G_OBSERVED_V1" or d.get("episodeHorizonMs")!=60000 or d.get("endpointToleranceMs")!=5000:errors["7gScope"]+=1
        if d.get("launchWitness")!=(launch if curve else None):errors["launchWitness"]+=1
        actual=d.get("windows",[])
        if len(actual)!=len(WINDOWS):errors["windowCount"]+=1
        for i,w in enumerate(expected):
            if i>=len(actual) or w!=actual[i]:errors["window:"+str(w["windowMs"])]+=1
            metrics["windowsCompared"]+=1
            if w["changes"] is not None:
                metrics["comparableWindows"]+=1
                metrics["accelerationWitnesses"]+=int(w["changes"]["acceleration"] is not None)
                metrics["markRealDivergenceWindows"]+=int(w["changes"]["markRisesWhileQuoteBoundFalls"])
                metrics["fixedProbeComparableWindows"]+=int(w["changes"]["probeGrossDeltaRaw"] is not None)
        if d.get("mayhemEpisodes")!=ep:errors["episodeParity"]+=1
        metrics["episodesCompared"]+=len(ep)
        metrics["launchAssociatedEpisodes"]+=sum(z["launchAssociated"] for z in ep)
        for z in ep:metrics["outcome:"+z["outcome"]]+=1
def select(db,at,n):
    # Separate cohorts; no selection by favorable outcome.
    groups=[]
    for predicate in ("t.price_kind='CURVE_RESERVE_MARK' AND t.wallet=?",
                      "t.price_kind='CURVE_RESERVE_MARK' AND json_extract(e.body,'$.fields.mayhem_mode')=0",
                      "t.price_kind='AMM_EXECUTION_PRICE'"):
        args=[at-300000,at,at]
        if "wallet=?" in predicate:args.append(AUTHORITY)
        args.append(n*2)
        groups.append([r[0] for r in db.execute("SELECT t.mint FROM trade t JOIN event e ON e.key=t.key WHERE t.chain_at>? AND t.chain_at<=? AND t.received<=? AND "+predicate+" GROUP BY t.mint ORDER BY max(t.chain_at) DESC,t.mint LIMIT ?",args)])
    keys=[]
    while len(keys)<n and any(groups):
        for g in groups:
            while g and g[0] in keys:g.pop(0)
            if g and len(keys)<n:keys.append(g.pop(0))
    return keys
def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    ap.add_argument("--research",type=Path,help="Offline historical mode using original report observation time; otherwise live API")
    ap.add_argument("--tokens",type=int,default=12);ap.add_argument("--output",type=Path,required=True)
    args=ap.parse_args()
    if not 3<=args.tokens<=24 or args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):ap.error("unsafe output or sample")
    historical=args.research is not None
    errors=collections.Counter();metrics=collections.Counter();responses=[];failure_examples=[]
    started=time.monotonic()
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),));db.execute("PRAGMA query_only=ON")
        if historical:
            _,s=a.read_report(args.research);at=s["asOfMs"]
        else:at=time.time_ns()//1000000
        keys=select(db,at,args.tokens)
        for mint in keys:
            try:
                if historical:
                    exe=Path(__file__).resolve().parent.parent/"target/release/meme-liquidity-history"
                    v=json.loads(subprocess.check_output([str(exe),str(args.directory),str(at),mint],timeout=30))
                else:
                    with urllib.request.urlopen("http://127.0.0.1:8788/api/mi/liquidity?"+urllib.parse.urlencode({"mint":mint}),timeout=15) as res:v=json.load(res)
                if v["mint"]!=mint or v["retrospective"] is not historical or (historical and v["asOfMs"]!=at):errors["snapshotIdentity"]+=1
                db.execute("BEGIN")
                try:verify(db,v,errors,metrics)
                finally:db.rollback()
                responses.append(v)
            except Exception as e:
                errors["queryOrAuditFailure"]+=1
                failure_examples.append({"mint":mint,"error":str(e)[:300]})
    checks={"allRequestedTokensCompared":len(keys)==len(responses)==args.tokens,
            "normalCurveObserved":metrics["normalCurveSeries"]>0,"mayhemObserved":metrics["mayhemSeriesCompared"]>0,
            "ammObserved":metrics["ammSeries"]>0,"comparableWindowsObserved":metrics["comparableWindows"]>0,
            "mayhemEpisodesObserved":metrics["episodesCompared"]>0}
    parity=not errors and bool(responses) and metrics["windowsCompared"]>0
    result={"phase":"RUST.7G-AUDIT","scope":"RETROSPECTIVE_CANONICAL_SNAPSHOT" if historical else "LIVE_CANONICAL_SNAPSHOT",
            "passed":parity and all(checks.values()),"parityPassed":parity,"coverageChecks":checks,
            "tokensRequested":args.tokens,"tokensSelected":len(keys),"tokensCompared":len(responses),
            "metrics":dict(metrics),"mismatchCounts":dict(errors),"failureExamples":failure_examples,
            "elapsedSeconds":time.monotonic()-started,"coverageComplete":False,"executionReady":False,
            "limitations":["Retrospective mode anchors to original observation time but uses current canonical projection; late reconciliation may change membership.",
                "Audit verifies native output against stored observations, not completeness of chain evidence, causal recovery, or executable liquidity.",
                "No mature or launch-linked episode is guaranteed in a bounded sample. Missing coverage is reported, not fabricated."],
            "responses":responses}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as out:json.dump(result,out,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in result.items() if k!="responses"},indent=2))
    return 0 if result["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
