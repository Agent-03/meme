#!/usr/bin/env python3
"""Independent fraction/inequality checks for conditional size research."""
import argparse
import collections
from fractions import Fraction
import importlib.util
import json
import math
from pathlib import Path
spec=importlib.util.spec_from_file_location("reserve",Path(__file__).with_name("rust7a-audit.py"))
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
BUDGETS={"SOL":[100000000,250000000,500000000,1000000000],"USDC":[10000000,25000000,50000000,100000000]}
def fees(q,r):return sum(math.ceil(Fraction(q*i,10000)) for i in r)
def expected_buy(r,b,rates):
    q=a.gross(r,b,"buy")
    if q is None:return None
    cost=q+fees(q,rates)
    return (q,cost) if a.bounded(cost) else None
def expected_sell(r,b,rates):
    q=a.gross(r,b,"sell")
    if q is None:return None
    net=q-fees(q,rates)
    return (q,net) if net>0 else None
def verify(items,s,report):
    errors=collections.Counter();seen=set();n=0;counts=collections.Counter();sizes=collections.Counter()
    def check(ok,key):
        if not ok:errors[key]+=1
    check(report["phase"]=="RUST.7E-F" and report["projectionCursor"]==s["projectionCursor"] and report["checkpointHash"]==s["checkpointHash"] and report["asOfMs"]==s["asOfMs"],"snapshot")
    check(not any(report[k] for k in ("coverageComplete","executionReady","feeScheduleVerified")),"scope")
    for e in report["series"]:
        k=tuple(e["series"])
        if k not in items or k in seen:
            errors["membership"]+=1;continue
        seen.add(k);v=items[k];kind=v["priceKind"];status=e["status"]
        counts[kind+":"+status]+=1
        check(e["eventKey"]==v["eventKey"] and e["receiptId"]==v["receiptId"] and e["basis"]==v["reserveBasis"] and not e["spendableQuoteVerified"] and not e["executionReady"],"witness")
        if status!="CONDITIONAL_MODEL":
            check(not e["scenarios"] and e["feeRatesBps"] is None,"excluded")
            continue
        r=tuple(int(v["scenarioReserves"][name]) for name in ("effectiveBaseRaw","effectiveQuoteRaw","realBaseRaw","realQuoteRaw"))
        native=v["feeEvidence"]["nativeFields"]
        names=("fee_basis_points","creator_fee_basis_points") if kind==a.CURVE else ("lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points")
        rates=[int(native[k]) for k in names]
        check(e["feeRatesBps"]==rates and sum(rates)<=10000,"rateWitness")
        check([int(z["budgetRaw"]) for z in e["scenarios"]]==BUDGETS[v["quoteSymbol"]],"budgets")
        for z in e["scenarios"]:
            n+=1;b=int(z["baseAmountRaw"]);budget=int(z["budgetRaw"])
            p=expected_buy(r,b,rates);next_p=expected_buy(r,b+1,rates);sale=expected_sell(r,b,rates)
            check(0<=b<=min(r[0]-1,r[2]) and (p is not None and p[1]<=budget if b else p is None),"budgetFeasible")
            check(next_p is None or next_p[1]>budget,"maximality")
            check((z["grossBuyRaw"],z["conditionalBuyCostRaw"])==(tuple(map(str,p)) if p else (None,None)),"buyArithmetic")
            check((z["sameStateGrossSaleRaw"],z["sameStateNetSaleRaw"])==(tuple(map(str,sale)) if sale else (None,None)),"sellArithmetic")
            check(z["unusedBudgetRaw"]==str(budget-(p[1] if p else 0)),"unusedBudget")
            prefix=kind+":"+v["quoteSymbol"]+":"+str(budget)
            sizes[prefix+":TOTAL"]+=1
            sizes[prefix+(":BUY_MODELED" if p else ":BUY_UNAVAILABLE")]+=1
            sizes[prefix+(":SALE_MODELED" if sale else ":SALE_UNAVAILABLE")]+=1
    check(seen==set(items) and len(seen)==report["seriesCompared"],"membership")
    check(dict(counts)==report["eligibilityCounts"] and dict(sizes)==report["sizeCounts"],"counts")
    return {"phase":"RUST.7E-F-AUDIT","passed":not errors and n>0,"seriesCompared":len(seen),"scenariosCompared":n,
        "mismatchCounts":dict(errors),"coverageComplete":False,"executionReady":False,
        "limitations":["Checks source anchors, reported rates and conditional arithmetic/maximality; not independent eligibility classification or deployed protocol execution."]}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--research",type=Path,required=True);p.add_argument("--sizing",type=Path,required=True);p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    items,s=a.read_report(args.research);report=verify(items,s,json.loads(args.sizing.read_text()))
    with args.output.open("x") as f:json.dump(report,f,indent=2)
    print(json.dumps(report,indent=2));return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
