#!/usr/bin/env python3
"""RUST.7CD-R1.2: fixed four-component fee model; historical regression, no RPC."""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3
spec=importlib.util.spec_from_file_location("repair",Path(__file__).with_name("rust7cd-repair.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
a=m.a;d=m.d
def model_rates(f):
    rates=m.rates(f,True)
    cb=d.raw(f,"cashback_fee_basis_points")
    if rates is None or cb is None or sum(rates)+cb>10000:return None
    return (*rates,cb)
def calculate(f,r,b,q,side):
    rates=model_rates(f)
    if rates is None:return None
    if side=="buy" and f.get("ix_name") in m.EXACT:
        z=m.split(q,rates)
        if z is None:return None
        initial,fees,net=z
        out=m.base(r,net)
        if out is None:return None
        return {"kind":"EXACT_INPUT","base":out,"gross":net,"fees":fees,"payment":net+sum(fees),"budget":q,
                "target":b,"prediction":out}
    gross=a.gross(r,b,side)
    if gross is None:return None
    fees=tuple(d.ceil(gross*rate,10000) for rate in rates)
    pay=gross+(1 if side=="buy" else -1)*sum(fees)
    if not a.bounded(pay):return None
    return {"kind":"STANDARD_PAYMENT","base":b,"gross":gross,"fees":fees,"payment":pay,"budget":None,
        "target":d.raw(f,"user_quote_amount_in" if side=="buy" else "user_quote_amount_out"),"prediction":pay}
def observed_fields(f):
    return tuple(d.raw(f,k) for k in (*m.FEES,"cashback"))
def run(db,items,s):
    if not a.verify(db,items,s)["passed"]:raise ValueError("original reserve parity failed")
    at=s["asOfMs"];cursor=s["projectionCursor"];rid=s["canonicalRowid"]
    counts=collections.Counter();groups=collections.defaultdict(collections.Counter);exceptions=[];n=0
    for key,receipt,side,quote,b,q,body in db.execute("""SELECT t.key,t.receipt_id,t.side,t.quote_symbol,t.base_raw,t.quote_raw,e.body
      FROM trade t JOIN event e ON e.key=t.key WHERE t.price_kind=? AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
      ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 200001""",(a.AMM,at-300000,at,at,rid,cursor)):
        n+=1
        if n>200000:raise ValueError("row budget")
        f=json.loads(body)["fields"];b=int(b);q=int(q);st=a.state(f,a.AMM,side,b,q)
        kind="EXACT_INPUT" if side=="buy" and f.get("ix_name") in m.EXACT else "STANDARD_PAYMENT"
        g=groups[(kind,side,quote,str(f.get("ix_name") or "UNSPECIFIED"),"DEFAULT_CREATOR" if f.get("coin_creator")==d.ZERO else "OTHER_CREATOR")]
        counts[kind+":total"]+=1;g["total"]+=1
        result=calculate(f,st[0],b,q,side) if st else None
        status="UNAVAILABLE" if result is None or result["target"] is None else d.label(result["prediction"],result["target"])
        counts[kind+":"+status]+=1;g[status]+=1
        if result is not None:
            fee_exact=result["fees"]==observed_fields(f)
            counts[kind+":allFourFeesExact"]+=int(fee_exact);g["allFourFeesExact"]+=int(fee_exact)
            if kind=="EXACT_INPUT":
                counts[kind+":eventNetFieldExact"]+=int(result["gross"]==d.raw(f,"user_quote_amount_in"))
            else:counts[kind+":grossExact"]+=int(result["gross"]==q)
        else:fee_exact=False
        if status!="EXACT" or not fee_exact:
            exceptions.append({"eventKey":key,"receiptId":receipt,"kind":kind,"side":side,"quoteSymbol":quote,"status":status,
                "prediction":result,"observedFeeAmounts":observed_fields(f),"fields":f})
    checks={"all15487Rows":n==15487,"all8203ExactInput":counts["EXACT_INPUT:total"]==counts["EXACT_INPUT:EXACT"]==8203,
            "all7284Payments":counts["STANDARD_PAYMENT:total"]==counts["STANDARD_PAYMENT:EXACT"]==7284,
            "allExactInputFees":counts["EXACT_INPUT:allFourFeesExact"]==8203,
            "allStandardFees":counts["STANDARD_PAYMENT:allFourFeesExact"]==7284,
            "allStandardGross":counts["STANDARD_PAYMENT:grossExact"]==7284,
            "allExactInputNetFields":counts["EXACT_INPUT:eventNetFieldExact"]==8203}
    return {"phase":"RUST.7CD-R1.2","historicalRegressionPassed":all(checks.values()),"checks":checks,"counts":dict(counts),
       "projectionCursor":cursor,"canonicalRowid":rid,"checkpointHash":s["checkpointHash"],"asOfMs":at,
       "cohorts":[{"kind":k[0],"side":k[1],"quoteSymbol":k[2],"instruction":k[3],"creator":k[4],**v} for k,v in sorted(groups.items())],
       "exceptions":exceptions,"feeScheduleVerified":False,"executionReady":False,"coverageComplete":False}
def native_check(report,rpc):
    if rpc.get("phase")!="RUST.7CD-R1.1" or rpc.get("sourceCursor")!=report["projectionCursor"]:raise ValueError("RPC snapshot mismatch")
    witnesses=rpc["exceptionWitnesses"];by={v["eventKey"]:v["inspection"] for v in rpc["results"]}
    if len(witnesses)!=39 or len({w["eventKey"] for w in witnesses})!=39:raise ValueError("invalid exception witnesses")
    counts=collections.Counter();failures=[]
    for w in witnesses:
        f=w["rates"]|w["fees"]|w["accountingFields"]|{"coin_creator":d.ZERO if w["coinCreatorIsDefault"] else "NONDEFAULT_CREATOR","ix_name":w["instruction"]}
        b=int(w["baseRaw"]);q=int(w["eventQuoteRaw"]);r=tuple(map(int,w["reserveState"]));z=by[w["eventKey"]]
        v=calculate(f,r,b,q,w["side"])
        kind=w["kind"];counts[kind+":total"]+=1
        # All exception witnesses are direct buys. Require native argument and scoped transfer evidence.
        checks={"scope":z["status"]=="SCOPED_NATIVE_INSTRUCTION" and w["side"]=="buy",
                "math":v is not None and v["prediction"]==int(w["targetRaw"]),
                "fourFees":v is not None and v["fees"]==observed_fields(f),
                "nativeArgument":int(z["arg0Raw"])==(q if kind=="EXACT_INPUT" else b),
                "userBase":int(z["userBaseTransfers"]["nominalNetDebitRaw"])==-b,
                "poolBase":int(z["poolBaseTransfers"]["nominalNetDebitRaw"])==b,
                "walletPayment":v is not None and int(z["userQuoteTransfers"]["nominalNetDebitRaw"])==v["payment"],
                "parsed":all(z[k]["unparsedTouchingInstructions"]==0 for k in ("userQuoteTransfers","userBaseTransfers","poolQuoteTransfers","poolBaseTransfers"))}
        if v is not None:
            pool_credit=v["gross"]+v["fees"][0]
            # Observed default recipient v2 route retains protocol allocation less buyback.
            # This is a retrospective routing check, not a spendable reserve model.
            if w["protocolRecipientIsDefault"]:
                buyback=d.raw(f,"buyback_fee")
                if buyback is not None and buyback<=v["fees"][1]:pool_credit+=v["fees"][1]-buyback
                else:pool_credit=None
            checks["poolQuoteRouting"]=pool_credit is not None and int(z["poolQuoteTransfers"]["nominalNetDebitRaw"])==-pool_credit
        else:checks["poolQuoteRouting"]=False
        for name,ok in checks.items():counts[kind+":"+name]+=int(ok)
        if all(checks.values()):counts[kind+":allChecks"]+=1
        else:failures.append({"eventKey":w["eventKey"],"checks":checks})
    return {"nativeExceptionsPassed":counts["EXACT_INPUT:total"]==counts["EXACT_INPUT:allChecks"]==25 and counts["STANDARD_PAYMENT:total"]==counts["STANDARD_PAYMENT:allChecks"]==14,
      "counts":dict(counts),"failures":failures,"holdoutVerified":False,
      "limitations":["Uploaded RPC inspection report is retrospective evidence, not an independent holdout or raw transaction reinspection.",
        "Pool routing checks use nominal token transfers and do not establish spendable reserves."]}
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--research",type=Path,required=True)
    p.add_argument("--rpc-summary",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    items,s=a.read_report(args.research)
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),));db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN");v=run(db,items,s);db.rollback()
    v["nativeVerification"]=native_check(v,json.loads(args.rpc_summary.read_text()))
    v["passed"]=v["historicalRegressionPassed"] and v["nativeVerification"]["nativeExceptionsPassed"]
    v["limitations"]=["Fixed reported-rate model plus cashback, default-creator exemption and capped net minus one. No per-row fallback or tolerance.",
        "Reported rates are not a verified pre-trade fee schedule; multi-hop event checks do not imply end-to-end payment.",
        "No independent holdout, no live quote approval, no production mutations or RPC."]
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(v,f,indent=2,allow_nan=False)
    print(json.dumps({k:x for k,x in v.items() if k not in ("exceptions","cohorts")}|{"exceptionCount":len(v["exceptions"])},indent=2))
    return 0 if v["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
