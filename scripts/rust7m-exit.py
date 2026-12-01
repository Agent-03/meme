#!/usr/bin/env python3
"""7M.5-7 conditional Mayhem reserve and exit capacity research; no orders."""
import argparse
import collections
import contextlib
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
def load(name):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(name+".py"))
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
m=load("rust7ef-sizing");a=m.a
AUTHORITY="BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s"
KEYS=("virtual_token_reserves","virtual_quote_reserves","real_token_reserves","real_quote_reserves")
def fee_rates(f,wallet):
    if f.get("mayhem_mode") is not True or not wallet or wallet==AUTHORITY or f.get("user")!=wallet:return None
    if any(f.get(k)!="0" for k in ("quote_transfer_fee","block0_fee")):return None
    rates=m.rate_fields(f,a.CURVE)
    return rates if rates is not None and sum(rates)>0 else None
def gross_capacity(r):
    x,y,rb,rq=r
    if not x or not y or not rq:return 0
    hi=min(a.MAX-x,a.MAX-rb)
    # floor(y*b/(x+b)) <= rq iff (y-rq-1)*b < (rq+1)*x.
    if y>rq+1:hi=min(hi,((rq+1)*x-1)//(y-rq-1))
    return hi if hi and a.gross(r,hi,"sell") is not None else 0
def witness(db,k,v,s,side):
    mint,pair,quote,kind=k
    for key,receipt,slot,chain,received,wallet,body in db.execute("""SELECT t.key,t.receipt_id,t.slot,t.chain_at,t.received,t.wallet,e.body
      FROM trade t JOIN event e ON e.key=t.key
      WHERE t.mint=? AND t.pair=? AND t.quote_symbol=? AND t.price_kind=? AND t.side=?
      AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.receipt_id<=? AND t.rowid<=?
      AND (t.slot<? OR t.key=?)
      ORDER BY t.chain_at DESC,t.slot DESC,t.receipt_id DESC,t.ordinal DESC,t.key DESC""",
      (mint,pair,quote,kind,side,s["asOfMs"]-s["lookbackMs"],v["chainAtMs"],v["receivedAtMs"],v["receiptId"],s["canonicalRowid"],v["slot"],v["eventKey"])):
        rates=fee_rates(json.loads(body)["fields"],wallet)
        if rates is not None:return {"eventKey":key,"receiptId":receipt,"slot":slot,"chainAtMs":chain,"receivedAtMs":received,"wallet":wallet,"ratesBps":list(rates)}
    return None
def scenario(r,budget,buy_rates,sell_rates):
    b=m.max_base(r,budget,buy_rates);p=m.buy_cost(r,b,buy_rates);q=m.sell(r,b,sell_rates)
    return {"budgetRaw":str(budget),"baseAmountRaw":str(b),
        "grossBuyRaw":str(p[0]) if p else None,"conditionalBuyCostRaw":str(p[1]) if p else None,
        "unusedBudgetRaw":str(budget-(p[1] if p else 0)),
        "sameStateGrossSaleRaw":str(q[0]) if q else None,"sameStateNetSaleRaw":str(q[1]) if q else None}
def validate_holdout(path):
    raw=path.read_bytes();h=json.loads(raw)
    model=hashlib.sha256(Path(__file__).with_name("rust7m-pricing.py").read_bytes()).hexdigest()
    if h["phase"]!="RUST.7M.4V" or not h["passed"] or len(h["checks"])!=5 or not all(h["checks"].values()) or h["modelSha256"]!=model or h["requested"]<12 or h["pricingCounts"]["grossExactAcrossInterval:True"]!=h["requested"] or h["pricingCounts"]["fractionGrossExact:True"]!=h["requested"]:
        raise ValueError("frozen model holdout not accepted")
    # Link to the saved underlying probe and pricing anchors.
    p=json.loads((path.parent/"probe"/"summary.json").read_text())
    q=json.loads((path.parent/"pricing.json").read_text())
    if not q["passed"] or p["selectionMode"]!="HASH_STRATIFIED_HOLDOUT_V1" or q["counts"]!=h["pricingCounts"] or p["sourceCursor"]!=q["sourceCursor"]:raise ValueError("holdout artifact mismatch")
    return hashlib.sha256(raw).hexdigest(),p["sourceCursor"]
def run(db,items,s):
    if not a.verify(db,items,s)["passed"]:raise ValueError("original reserve audit failed")
    rows=[];counts=collections.Counter();sizes=collections.Counter()
    for k,v in sorted(items.items()):
        if k[3]!=a.CURVE:continue
        f=json.loads(db.execute("SELECT body FROM event WHERE key=? AND receipt_id=?",(v["eventKey"],v["receiptId"])).fetchone()[0])["fields"]
        if f.get("mayhem_mode") is False:continue
        e={"series":list(k),"eventKey":v["eventKey"],"receiptId":v["receiptId"],"status":"MODE_UNKNOWN",
            "postReserves":None,"grossSaleCapacityBaseRaw":None,"grossSaleCapacityQuoteRaw":None,"buyFeeWitness":None,"sellFeeWitness":None,
            "scenarios":[],"executionReady":False,"spendableQuoteVerified":False}
        if f.get("mayhem_mode") is True:
            try:r=tuple(a.raw(f,n) for n in KEYS)
            except (KeyError,TypeError,ValueError):r=None
            if r is None or not r[0] or not r[1]:e["status"]="POST_RESERVE_UNAVAILABLE"
            else:
                e["postReserves"]=a.layout(r)
                cap=gross_capacity(r);e["grossSaleCapacityBaseRaw"]=str(cap)
                q=a.gross(r,cap,"sell");e["grossSaleCapacityQuoteRaw"]=None if q is None else str(q)
                if k[2] not in m.BUDGETS:e["status"]="QUOTE_UNSUPPORTED"
                elif any(f.get(n)!="0" for n in ("quote_transfer_fee","block0_fee")):e["status"]="EXTRA_FEE_OR_UNKNOWN"
                else:
                    buy=witness(db,k,v,s,"buy");sell=witness(db,k,v,s,"sell")
                    e["buyFeeWitness"]=buy;e["sellFeeWitness"]=sell
                    if buy is None or sell is None:e["status"]="GROSS_CAPACITY_ONLY_MISSING_USER_FEE_WITNESS"
                    else:
                        e["status"]="CONDITIONAL_USER_MODEL"
                        for budget in m.BUDGETS[k[2]]:
                            z=scenario(r,budget,buy["ratesBps"],sell["ratesBps"]);e["scenarios"].append(z)
                            prefix=k[2]+":"+str(budget)
                            sizes[prefix+":TOTAL"]+=1
                            sizes[prefix+(":BUY_MODELED" if z["conditionalBuyCostRaw"] is not None else ":BUY_UNAVAILABLE")]+=1
                            sizes[prefix+(":SALE_MODELED" if z["sameStateNetSaleRaw"] is not None else ":SALE_UNAVAILABLE")]+=1
        rows.append(e);counts[e["status"]]+=1
    return rows,dict(counts),dict(sizes)
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--holdout",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    digest,cursor=validate_holdout(args.holdout);items,s=a.read_report(args.research)
    if cursor!=s["projectionCursor"]:raise ValueError("holdout snapshot mismatch")
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0]!=6:raise ValueError("foreign index")
        db.execute("BEGIN");rows,counts,sizes=run(db,items,s);db.rollback()
    report={"phase":"RUST.7M.5-7","passed":bool(rows),"projectionCursor":cursor,"checkpointHash":s["checkpointHash"],"asOfMs":s["asOfMs"],
        "holdoutSummarySha256":digest,"seriesCompared":len(rows),"eligibilityCounts":counts,"sizeCounts":sizes,"series":rows,
        "coverageComplete":False,"executionReady":False,"reserveAdjustmentVerified":False,"feeScheduleVerified":False,
        "limitations":["Supplement to original 7E-F research; no production scheduler, UI or trading changes.",
            "Use observed post-trade curve reserves directly, not ordinary reconstructed pre-reserves; virtual resets may occur before the next trade.",
            "Gross sale capacity is an arithmetic bound assuming a fixed reserve state and u64 amounts, not a wallet holding or guaranteed executable exit.",
            "Separate historical non-agent buy and sell fee witnesses from the same series; no reuse of agent zero fees or assumed fee schedule. Missing either leaves gross-only research.",
            "Prior fee witnesses are not proof of current user fee configuration. Token restrictions, fee extensions, latency and transaction costs unverified.",
            "Same-state sale is not sequential round-trip P&L. No new RPC or archive mutations."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as out:json.dump(report,out,indent=2)
    print(json.dumps({k:v for k,v in report.items() if k!="series"},indent=2));return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
