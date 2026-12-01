#!/usr/bin/env python3
"""RUST.7E-F: conditional fixed-budget sizing and independent same-state sale benchmark."""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3
spec=importlib.util.spec_from_file_location("reserve",Path(__file__).with_name("rust7a-audit.py"))
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
BUDGETS={"SOL":(100000000,250000000,500000000,1000000000),"USDC":(10000000,25000000,50000000,100000000)}
def ceiling(n,d):return (n+d-1)//d
def fee(q,rates):return sum(ceiling(q*r,10000) for r in rates)
def buy_cost(r,b,rates):
    x,y,rb,rq=r
    if not a.bounded(*r,b) or not x or not y or not b or b>=x or b>rb:return None
    q=ceiling(y*b,x-b)
    cost=q+fee(q,rates)
    if not a.bounded(q,cost,y+q,rq+q):return None
    return q,cost
def max_base(r,budget,rates):
    lo=0;hi=max(0,min(r[0]-1,r[2]))
    while lo<hi:
        mid=(lo+hi+1)//2
        price=buy_cost(r,mid,rates)
        if price is not None and price[1]<=budget:lo=mid
        else:hi=mid-1
    return lo
def sell(r,b,rates):
    x,y,rb,rq=r
    if not b or not x or not y or not a.bounded(x+b,rb+b):return None
    q=y*b//(x+b)
    if not 0<q<=rq:return None
    net=q-fee(q,rates)
    if net<=0:return None
    return q,net
def rate_fields(f,kind):
    names=("fee_basis_points","creator_fee_basis_points") if kind==a.CURVE else ("lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points")
    try:rates=tuple(a.raw(f,k) for k in names)
    except (KeyError,TypeError,ValueError):return None
    return rates if sum(rates)<=10000 else None
def eligibility(v,f):
    if v["reserveBasis"]=="UNAVAILABLE":return "RESERVE_UNAVAILABLE"
    if v["priceKind"]==a.CURVE and f.get("mayhem_mode") is not False:return "MAYHEM_OR_MODE_UNKNOWN"
    if v["quoteSymbol"] not in BUDGETS:return "QUOTE_UNSUPPORTED"
    if rate_fields(f,v["priceKind"]) is None:return "FEE_RATE_UNAVAILABLE"
    # No assumption of zero for missing transfer-fee evidence on curve.
    if v["priceKind"]==a.CURVE:
        for k in ("quote_transfer_fee","block0_fee"):
            if f.get(k)!="0":return "EXTRA_FEE_OR_UNKNOWN"
    return "CONDITIONAL_MODEL"
def scenario(r,budget,rates):
    b=max_base(r,budget,rates)
    p=buy_cost(r,b,rates)
    s=sell(r,b,rates)
    return {"budgetRaw":str(budget),"baseAmountRaw":str(b),
            "grossBuyRaw":str(p[0]) if p else None,"conditionalBuyCostRaw":str(p[1]) if p else None,
            "unusedBudgetRaw":str(budget-(p[1] if p else 0)),
            "sameStateGrossSaleRaw":str(s[0]) if s else None,"sameStateNetSaleRaw":str(s[1]) if s else None}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    items,anchor=a.read_report(args.research)
    rows=[];counts=collections.Counter();sizes=collections.Counter()
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0]!=6:raise ValueError("foreign index")
        db.execute("BEGIN")
        parity=a.verify(db,items,anchor)
        if not parity["passed"]:raise ValueError("reserve source parity failed")
        for k,v in sorted(items.items()):
            f=json.loads(db.execute("SELECT body FROM event WHERE key=? AND receipt_id=?",(v["eventKey"],v["receiptId"])).fetchone()[0])["fields"]
            status=eligibility(v,f);counts[v["priceKind"]+":"+status]+=1
            entry={"series":list(k),"eventKey":v["eventKey"],"receiptId":v["receiptId"],"basis":v["reserveBasis"],
                "status":status,"feeRatesBps":None,"scenarios":[],"spendableQuoteVerified":False,"executionReady":False}
            if status=="CONDITIONAL_MODEL":
                r=tuple(int(v["scenarioReserves"][name]) for name in ("effectiveBaseRaw","effectiveQuoteRaw","realBaseRaw","realQuoteRaw"))
                rates=rate_fields(f,v["priceKind"]);entry["feeRatesBps"]=list(rates)
                for budget in BUDGETS[v["quoteSymbol"]]:
                    z=scenario(r,budget,rates);entry["scenarios"].append(z)
                    prefix=v["priceKind"]+":"+v["quoteSymbol"]+":"+str(budget)
                    sizes[prefix+":TOTAL"]+=1
                    sizes[prefix+(":BUY_MODELED" if z["conditionalBuyCostRaw"] is not None else ":BUY_UNAVAILABLE")]+=1
                    sizes[prefix+(":SALE_MODELED" if z["sameStateNetSaleRaw"] is not None else ":SALE_UNAVAILABLE")]+=1
            rows.append(entry)
        db.rollback()
    report={"phase":"RUST.7E-F","passed":bool(rows),"projectionCursor":anchor["projectionCursor"],"checkpointHash":anchor["checkpointHash"],
        "asOfMs":anchor["asOfMs"],"seriesCompared":len(rows),"eligibilityCounts":dict(counts),"sizeCounts":dict(sizes),"series":rows,
        "executionReady":False,"feeScheduleVerified":False,"coverageComplete":False,
        "limitations":["Fixed native quote budgets are research probes, not recommended sizes. No SOL/USD assumption.",
        "Observed rates are held constant for hypothetical exact-output buys and sells; dynamic tiers, creator exceptions and token transfer restrictions are not verified.",
        "Normal curve reported post-state and AMM historical pre-event state are separate observation bases. Mayhem curve states excluded pending protocol validation.",
        "AMM raw vault reserve is a provisional upper bound, not spendable liquidity; fee liabilities and boost are not resolved.",
        "Sale uses the original state, not a state after the hypothetical buy. Not a round-trip, fill, strategy return or execution guarantee.",
        "No transaction fees, rent, tips, latency or subsequent trades modeled."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as out:json.dump(report,out,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in report.items() if k!="series"},indent=2))
    return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
