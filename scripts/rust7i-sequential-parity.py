#!/usr/bin/env python3
"""Independent Fraction oracle for the bounded sequential research CLI.
Checks arithmetic, not deployed protocol semantics, using a fixed real account anchor.
"""
import argparse
import collections
import json
import math
import subprocess
from fractions import Fraction
from pathlib import Path

MAX=2**64-1
ASOF=1796174732025
MINT="EMji7tq1468hVcoqUXSuGfMKWN7QQaZ8QhBCeESpump"
POOL="EuALFTvNP3yr8k8rqzvMM8w9S1ZKoh6N4adJiGLo9r67"
HASH="97a891c8ddeb191027e6e281fd878de6e70d759ce95ae7ed851e6ddaf38f3cda"
INITIAL=(37819415175488,448482456494,0,0,17584505288)
FLAGS=("feeScheduleVerified","feeLiabilitiesVerified","spendableQuoteVerified","executionReady","coverageComplete")
ROUTES={"external":"EXTERNAL_FEES","retained-no-buyback":"RETAINED_FEES_NO_BUYBACK_NO_CASHBACK"}

def view(s):
    x,q,p,c,o=s
    return dict(zip(("baseRaw","rawQuote","protocolCounterRaw","creatorCounterRaw","virtualOffsetRaw","effectiveQuoteRaw","adjustedQuoteHypothesisRaw"),
                    map(str,(x,q,p,c,o,q+o,q-p-c))))

def valid(s):
    x,q,p,c,o=s
    return (all(0<=v<=MAX for v in (x,q,p,c)) and x>0 and p+c<=q and
            0<q+o<=MAX and -2**127<=o<2**127)

def oracle(initial,rates,route,ops):
    if not valid(initial) or len(rates)!=4 or any(v<0 for v in rates) or sum(rates)>=10000 or not 1<=len(ops)<=32 or route not in ROUTES or (route!="external" and rates[3]):
        raise ValueError("unsupported oracle input")
    state=initial;rows=[];cash=baseflow=0;reject=None
    for i,op in enumerate(ops):
        kind,b=op.split(":");b=int(b)
        x,q,p,c,o=state;y=q+o
        dq=db=0;detail=None
        if not 0<b<=MAX:reject=i;break
        if kind in ("sweep-protocol","sweep-creator"):
            ns=(x,q-b,p-b if kind=="sweep-protocol" else p,c-b if kind=="sweep-creator" else c,o+b)
            detail={"kind":"SWEEP_PROTOCOL" if kind=="sweep-protocol" else "SWEEP_CREATOR","amountRaw":str(b),"userTradeCashflowRaw":None}
        elif kind in ("buy","sell"):
            buy=kind=="buy"
            if (buy and b>=x) or (not buy and x+b>MAX):reject=i;break
            # Evaluate constant-product curve using exact rationals, not the Rust implementation.
            curve=Fraction(x*y,x-b if buy else x+b)
            gross=math.ceil(curve-y) if buy else math.floor(y-curve)
            fees=[math.ceil(Fraction(gross*rate,10000)) for rate in rates]
            total=sum(fees);payment=gross+total if buy else gross-total
            if not 0<gross<=MAX or not 0<payment<=MAX or total>MAX or (buy and (y+gross>MAX or q+gross>MAX)) or (not buy and gross>q-p-c):
                reject=i;break
            lp,protocol,creator,_=fees
            dp,dc=(0,0) if route=="external" else (protocol,creator)
            # Conservation of user payment: remove external recipients, keep retained counters and LP.
            signed=1 if buy else -1
            vault_delta=signed*gross+lp+dp+dc
            ns=(x-signed*b,q+vault_delta,p+dp,c+dc,o-dp-dc)
            dq=-signed*payment;db=signed*b
            detail={"kind":"BUY" if buy else "SELL","baseRaw":str(b),"grossQuoteRaw":str(gross),
                    "feeAmountsRaw":list(map(str,fees)),"paymentRaw":str(payment),"userTradeCashflowRaw":str(dq),"baseFlowRaw":str(db)}
        else:raise ValueError("unknown operation")
        if not valid(ns):reject=i;break
        rows.append({"index":i,"before":view(state),"operation":detail,"after":view(ns)})
        state=ns;cash+=dq;baseflow+=db
    return {"initial":view(initial),"final":view(state),"steps":rows,"requestedSteps":len(ops),"completedSteps":len(rows),
            "firstRejectedIndex":reject,"status":"COMPLETE_CANDIDATE" if reject is None else "STOPPED_AT_UNSUPPORTED_STEP",
            "cumulativeUserTradeQuoteFlowRaw":str(cash),"cumulativeUserTradeBaseFlowRaw":str(baseflow),
            "effectiveRatesBps":list(rates),"routingHypothesis":ROUTES[route],**dict.fromkeys(FLAGS,False)}

def cases():
    b=100000000000
    for route in ROUTES:
        for rates in [(0,0,0,0),(20,93,50,0),(1,1,1,0),(300,100,200,0)]:
            yield route+"-"+str(rates),route,rates,[f"buy:{b}",f"buy:{b}",f"sell:{2*b}"]
        yield route+"-sell-first",route,(20,93,50,0),[f"sell:{b}",f"buy:{b}"]
        yield route+"-reserve-cap",route,(20,93,0,0),[f"buy:{b}",f"sell:{INITIAL[0]*100}",f"sell:{b}"]
        yield route+"-base-bound",route,(0,0,0,0),[f"buy:{INITIAL[0]}"]
        yield route+"-u64-bound",route,(0,0,0,0),[f"sell:{MAX}"]
        yield route+"-dust",route,(20,93,50,0),["buy:1","sell:1"]
        yield route+"-32-steps",route,(20,93,50,0),[f"buy:{b}",f"sell:{b}"]*16
    yield "external-cashback","external",(20,93,50,30),[f"buy:{b}",f"sell:{b}"]
    yield "retained-sweeps","retained-no-buyback",(20,93,50,0),[f"buy:{b}","sweep-protocol:1","sweep-creator:1",f"sell:{b}"]
    yield "invalid-sweep","retained-no-buyback",(20,93,50,0),[f"buy:{b}",f"sweep-creator:{MAX}",f"sell:{b}"]
    yield "original-smoke","external",(20,93,0,0),[f"buy:{b}",f"buy:{b}",f"sell:{2*b}"]

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--binary",type=Path,default=Path("target/release/meme-sequential-research"))
    p.add_argument("--output",type=Path,required=True)
    a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    counts=collections.Counter();results=[]
    for label,route,rates,ops in cases():
        expected=oracle(INITIAL,rates,route,ops)
        cmd=[str(a.binary.resolve()),str(a.directory),str(ASOF),MINT,POOL,route,",".join(map(str,rates)),*ops]
        proc=subprocess.run(cmd,capture_output=True,text=True,timeout=60)
        try:
            doc=json.loads(proc.stdout);w=doc["accountAnchor"];s=doc["scenario"]
            anchor=(doc["phase"]=="RUST.7I.2A" and doc["asOfMs"]==ASOF and w["receiptHash"]==HASH and w["receiptId"]==12175724 and
                    w["slot"]==476382940 and w["pool"]==POOL and w["mint"]==MINT and w["sameRpcResponseContext"] is True and
                    tuple(int(w[k]) for k in ("rawBaseVault","rawQuoteVault","protocolCounterRaw","creatorCounterRaw","virtualQuoteOffsetRaw"))==INITIAL)
            mismatches=[k for k,v in expected.items() if s.get(k)!=v]
            status_ok=(proc.returncode==0)==(expected["firstRejectedIndex"] is None)
            exact=anchor and not mismatches and status_ok and doc["executionReady"] is False
            result={"case":label,"anchorExact":anchor,"exitStatusExact":status_ok,"mismatches":mismatches,"exact":exact,
                    "expected":expected,"actual":s}
        except (ValueError,KeyError,TypeError) as e:
            result={"case":label,"exact":False,"error":str(e),"returncode":proc.returncode,"stderr":proc.stderr[:2000]}
        counts["cases"]+=1;counts["exactCases"]+=int(result["exact"])
        counts["expectedCompletedScenarios"]+=int(expected["firstRejectedIndex"] is None)
        counts["expectedRejectedScenarios"]+=int(expected["firstRejectedIndex"] is not None)
        counts["expectedCompletedSteps"]+=expected["completedSteps"]
        results.append(result)
    out={"phase":"RUST.7I.2B","anchorReceiptHash":HASH,"counts":dict(counts),"arithmeticParityPassed":counts["cases"]==counts["exactCases"],
         "failedCases":[r["case"] for r in results if not r["exact"]],"results":results,**dict.fromkeys(FLAGS,False),
         "limitations":["Same historical anchor and synthetic scenarios; independent arithmetic implementation, not independent chain validation.",
                        "Fee rates and routing are explicit assumptions. No RPC, transaction construction, simulation or execution."]}
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps({k:v for k,v in out.items() if k!="results"}|{"report":str(a.output)},indent=2))
    return 0 if out["arithmeticParityPassed"] else 1
if __name__=="__main__":raise SystemExit(main())
