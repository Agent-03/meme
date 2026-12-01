#!/usr/bin/env python3
"""Independent population, witness, integer bound and scenario audit."""
import argparse
import collections
import contextlib
from fractions import Fraction
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
def load(name):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(name+".py"))
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
m=load("rust7ef-audit");a=m.a
AUTHORITY="BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s"
def verify(db,items,s,report):
    errors=collections.Counter();counts=collections.Counter();sizes=collections.Counter();n=0;cap_n=0
    def check(ok,k):
        if not ok:errors[k]+=1
    check(a.verify(db,items,s)["passed"],"sourceAudit")
    check(report["phase"]=="RUST.7M.5-7" and (report["projectionCursor"],report["checkpointHash"],report["asOfMs"])==(s["projectionCursor"],s["checkpointHash"],s["asOfMs"]) and not any(report[k] for k in ("executionReady","coverageComplete","reserveAdjustmentVerified","feeScheduleVerified")),"scope")
    # Independently build ordered fee witnesses from the entire frozen window.
    history=collections.defaultdict(list);latest={}
    for key,mint,pair,quote,side,receipt,slot,chain,received,wallet,body in db.execute("""SELECT t.key,t.mint,t.pair,t.quote_symbol,t.side,t.receipt_id,t.slot,t.chain_at,t.received,t.wallet,e.body FROM trade t JOIN event e ON e.key=t.key
      WHERE t.price_kind=? AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
      ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 200001""",(a.CURVE,s["asOfMs"]-s["lookbackMs"],s["asOfMs"],s["asOfMs"],s["canonicalRowid"],s["projectionCursor"])):
        f=json.loads(body)["fields"];k=(mint,pair,quote,a.CURVE);latest[k]=(key,f)
        if f.get("mayhem_mode") is not True or not wallet or wallet==AUTHORITY or f.get("user")!=wallet or any(f.get(i)!="0" for i in ("quote_transfer_fee","block0_fee")):continue
        try:rates=[a.raw(f,i) for i in ("fee_basis_points","creator_fee_basis_points")]
        except (KeyError,TypeError,ValueError):continue
        if not 0<sum(rates)<=10000:continue
        history[k,side].append({"eventKey":key,"receiptId":receipt,"slot":slot,"chainAtMs":chain,"receivedAtMs":received,"wallet":wallet,"ratesBps":rates})
    expected={k for k,(key,f) in latest.items() if f.get("mayhem_mode") is not False}
    seen=set()
    for e in report["series"]:
        k=tuple(e["series"])
        if k not in expected or k in seen:
            errors["membership"]+=1;continue
        seen.add(k);v=items[k];key,f=latest[k];status="MODE_UNKNOWN";r=None;bw=sw=None
        check(key==v["eventKey"]==e["eventKey"] and e["receiptId"]==v["receiptId"] and not e["executionReady"] and not e["spendableQuoteVerified"],"witness")
        if f.get("mayhem_mode") is True:
            try:r=tuple(a.raw(f,i) for i in ("virtual_token_reserves","virtual_quote_reserves","real_token_reserves","real_quote_reserves"))
            except (KeyError,TypeError,ValueError):r=None
            if r is None or not r[0] or not r[1]:status="POST_RESERVE_UNAVAILABLE";r=None
            else:
                if k[2] not in m.BUDGETS:status="QUOTE_UNSUPPORTED"
                elif any(f.get(i)!="0" for i in ("quote_transfer_fee","block0_fee")):status="EXTRA_FEE_OR_UNKNOWN"
                else:
                    def prior(side):
                        return next((w for w in reversed(history[k,side]) if w["chainAtMs"]<=v["chainAtMs"] and w["receivedAtMs"]<=v["receivedAtMs"] and w["receiptId"]<=v["receiptId"] and (w["slot"]<v["slot"] or w["eventKey"]==key)),None)
                    bw,sw=prior("buy"),prior("sell")
                    status="CONDITIONAL_USER_MODEL" if bw and sw else "GROSS_CAPACITY_ONLY_MISSING_USER_FEE_WITNESS"
        counts[status]+=1
        check(e["status"]==status and e["buyFeeWitness"]==bw and e["sellFeeWitness"]==sw,"eligibilityAndFeeWitness")
        if r is None:
            check(e["postReserves"] is None and e["grossSaleCapacityBaseRaw"] is None and e["grossSaleCapacityQuoteRaw"] is None,"missingState")
        else:
            cap_n+=1;x,y,rb,rq=r;cap=int(e["grossSaleCapacityBaseRaw"]);bound=min(a.MAX-x,a.MAX-rb)
            q=a.gross(r,cap,"sell")
            check(e["postReserves"]==a.layout(r) and 0<=cap<=bound,"capacityState")
            check((cap==0 and q is None) or (cap>0 and q is not None),"capacityFeasibility")
            check(e["grossSaleCapacityQuoteRaw"]==a.decimal(q),"capacityQuote")
            # Gross quote is monotone. For zero capacity, also check the largest
            # possible input when all outputs round to zero.
            if cap>0 and cap<bound:check(Fraction(y*(cap+1),x+cap+1)>=rq+1,"capacityMaximality")
            elif cap==0:
                # independent exact binary search over upper-bound inequality
                lo=0;hi=bound
                while lo<hi:
                    mid=(lo+hi+1)//2
                    if Fraction(y*mid,x+mid)<rq+1:lo=mid
                    else:hi=mid-1
                check(a.gross(r,lo,"sell") is None,"zeroCapacity")
        if status!="CONDITIONAL_USER_MODEL":
            check(e["scenarios"]==[],"excludedScenarios");continue
        check([int(z["budgetRaw"]) for z in e["scenarios"]]==m.BUDGETS[k[2]],"budgets")
        for z in e["scenarios"]:
            n+=1;b=int(z["baseAmountRaw"]);budget=int(z["budgetRaw"])
            p=m.expected_buy(r,b,bw["ratesBps"]);nxt=m.expected_buy(r,b+1,bw["ratesBps"]);sale=m.expected_sell(r,b,sw["ratesBps"])
            check(0<=b<=min(r[0]-1,r[2]) and (p is not None and p[1]<=budget if b else p is None),"budgetFeasible")
            check(nxt is None or nxt[1]>budget,"budgetMaximality")
            check((z["grossBuyRaw"],z["conditionalBuyCostRaw"])==(tuple(map(str,p)) if p else (None,None)),"buy")
            check((z["sameStateGrossSaleRaw"],z["sameStateNetSaleRaw"])==(tuple(map(str,sale)) if sale else (None,None)),"sell")
            check(z["unusedBudgetRaw"]==str(budget-(p[1] if p else 0)),"unused")
            prefix=k[2]+":"+str(budget)
            sizes[prefix+":TOTAL"]+=1
            sizes[prefix+(":BUY_MODELED" if p else ":BUY_UNAVAILABLE")]+=1
            sizes[prefix+(":SALE_MODELED" if sale else ":SALE_UNAVAILABLE")]+=1
    check(seen==expected and len(seen)==report["seriesCompared"],"membership")
    check(dict(counts)==report["eligibilityCounts"] and dict(sizes)==report["sizeCounts"],"counts")
    return {"phase":"RUST.7M.6-AUDIT","passed":not errors and cap_n>0,"seriesCompared":len(seen),"capacityBoundsCompared":cap_n,"feeAdjustedScenariosCompared":n,"mismatchCounts":dict(errors),"executionReady":False,"coverageComplete":False,
        "limitations":["Independent historical source, eligibility, fee witness and arithmetic checks, not live spendable reserve or protocol quote verification."]}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--research",type=Path,required=True)
    p.add_argument("--sizing",type=Path,required=True);p.add_argument("--holdout",type=Path,required=True);p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    items,s=a.read_report(args.research);report=json.loads(args.sizing.read_text())
    if report["holdoutSummarySha256"]!=hashlib.sha256(args.holdout.read_bytes()).hexdigest():raise ValueError("holdout digest mismatch")
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),));db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON");db.execute("BEGIN");out=verify(db,items,s,report);db.rollback()
    with args.output.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps(out,indent=2));return 0 if out["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
