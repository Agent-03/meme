#!/usr/bin/env python3
"""7M.4P: empirical Mayhem argument and CPI witness reconciliation, not executable quotes."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path

spec=importlib.util.spec_from_file_location("forensics",Path(__file__).with_name("rust7m-forensics.py"))
f=importlib.util.module_from_spec(spec);spec.loader.exec_module(f)
a=f.a
SCALE=10**15
CPI=f.p.CPI+bytes.fromhex("31487b2d6e40b085")
def ceil(n,d):return -(-n//d)
def price_interval(x,mark):
    if x<=0 or mark<=0:raise ValueError("invalid price state")
    lo=ceil(mark*x,SCALE);hi=((mark+1)*x-1)//SCALE
    if lo>hi or not a.bounded(lo,hi):raise ValueError("empty price interval")
    return lo,hi
def analyze(t):
    if t["canonicalDifferences"]!={} or t["nativeTradeCandidates"]!=1:raise ValueError("unverified trade event")
    fields=f.decode_trade(bytes.fromhex(t["nativeTradePayloadHex"]))
    if any(fields[k]!=v for k,v in t["nativeFields"].items()):raise ValueError("native trade fields differ")
    if fields["user"]!=f.p.m.AUTHORITY or fields["mayhem_mode"] is not True or any(fields[k]!="0" for k in ("fee","creator_fee","fee_basis_points","creator_fee_basis_points")):raise ValueError("not observed zero-fee authority trade")
    if fields["mint"]!=t["mint"] or fields["is_buy"]!=(t["side"]=="buy") or fields["token_amount"]!=t["baseRaw"] or fields["quote_amount"]!=t["quoteRaw"]:raise ValueError("trade identity differs")
    if t["side"] not in ("buy","sell") or t["quoteSymbol"] not in ("SOL","USDC"):raise ValueError("unsupported series")
    outer=[i for i in t["mayhemInstructions"] if i["inner"] is None]
    inner=[i for i in t["mayhemInstructions"] if i["inner"] is not None and i["dataHex"] and bytes.fromhex(i["dataHex"]).startswith(CPI)]
    if len(outer)!=1 or len(inner)!=1 or inner[0]["outer"]!=outer[0]["outer"]:raise ValueError("ambiguous Mayhem evidence")
    o=bytes.fromhex(outer[0]["dataHex"]);e=bytes.fromhex(inner[0]["dataHex"])
    if len(o)!=28 or len(e)!=311 or o[16:26]!=bytes.fromhex("00000000000000006009"):raise ValueError("unknown empirical layout")
    ix=f.p.IX.get(o[:8].hex())
    if ix not in (("buy","buy_v2") if t["side"]=="buy" else ("sell","sell_v2")):raise ValueError("instruction side mismatch")
    u=lambda i:int.from_bytes(e[i:i+8],"little")
    mark=int.from_bytes(o[8:16],"little");bps=int.from_bytes(o[26:28],"little")
    if not 0<=bps<=10000:raise ValueError("candidate fraction out of bounds")
    b,q=int(t["baseRaw"]),int(t["quoteRaw"])
    X,Y,R,Z=(int(t["post"][k]) for k in ("effectiveBaseRaw","effectiveQuoteRaw","realBaseRaw","realQuoteRaw"))
    if (X,Y,R,Z)!=tuple(int(fields[k]) for k in ("virtual_token_reserves","virtual_quote_reserves","real_token_reserves","real_quote_reserves")):raise ValueError("post state mismatch")
    checks={"eventMint":f.p.m.b58(e[49:81])==t["mint"],"eventAuthority":f.p.m.b58(e[17:49])==fields["user"],
        "eventSide":e[16]==(0 if t["side"]=="buy" else 1),"eventBaseAmount":u(89)==b,
        "eventQuoteAmount":u(215)==q,"eventPostVirtualBase":u(153)==X,"eventPostVirtualQuote":u(247)==Y,
        "eventPostRealBase":u(201)==R,"eventPostRealQuote":u(271)==Z,
        "eventQuoteMint":f.p.m.b58(e[279:311])==fields["quote_mint"],
        "eventFraction":int.from_bytes(e[213:215],"little")==bps}
    if not all(checks.values()):raise ValueError("empirical CPI field mismatch")
    if len(t["pumpTradeCandidates"])!=1:raise ValueError("ambiguous Pump instruction")
    trade=t["pumpTradeCandidates"][0]
    if trade["name"]!=ix or trade["outer"]!=outer[0]["outer"] or int(trade["amountArgumentRaw"])!=b or int(trade["quoteLimitArgumentRaw"])!=q:raise ValueError("Pump trade arguments differ")
    if not all(t["balanceComparisons"].get(k) is True for k in ("curveBaseDeltaMatches","curveQuoteDeltaMatches")):raise ValueError("vault delta not reconciled")
    sign=1 if t["side"]=="buy" else -1
    x=X+sign*b;rb=R+sign*b;rq=Z-sign*q
    if not a.bounded(x,rb,rq):raise ValueError("invalid reconstructed base or real reserves")
    lo,hi=price_interval(x,mark)
    # Gross amount is monotone in virtual quote reserve. Compare interval
    # endpoints; never choose a candidate because it matches observed output.
    low=a.gross((x,lo,rb,rq),b,t["side"]);high=a.gross((x,hi,rb,rq),b,t["side"])
    prior=t["prior"];px=int(prior["effectiveBaseRaw"]);py=int(prior["effectiveQuoteRaw"])
    # Empirical candidate sizing observed in this sample; no assertion
    # about protocol semantics or a future user's quote.
    fraction_quote=rq*(10000-bps)//10000-(1 if sign<0 else 0)
    return {"eventKey":t["eventKey"],"mint":t["mint"],"quoteSymbol":t["quoteSymbol"],"side":t["side"],"cohort":t["cohort"],
        "cpiFieldChecks":checks,"scaledPriceArgumentRaw":str(mark),"fractionArgumentRaw":bps,
        "priorObservedPriceMatches":px>0 and py*SCALE//px==mark,
        "candidatePreBaseRaw":str(x),"candidatePreRealQuoteRaw":str(rq),
        "candidateVirtualQuoteIntervalRaw":[str(lo),str(hi)],"uniqueCandidateVirtualQuote":lo==hi,
        "grossPredictionIntervalRaw":[None if low is None else str(low),None if high is None else str(high)],
        "observedGrossRaw":str(q),"grossExactAcrossInterval":low==high==q,
        "fractionGrossCandidateRaw":str(fraction_quote),"fractionGrossExact":fraction_quote==q,
        "postVirtualQuoteRaw":str(Y),"postRealQuoteRaw":str(Z),
        "additionalVirtualAdjustmentIntervalRaw":[str(Y-hi-sign*q),str(Y-lo-sign*q)],
        "executionReady":False}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--forensics",type=Path,required=True);p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists():p.error("output already exists")
    data=json.loads(args.forensics.read_text())
    if data["phase"]!="RUST.7M.4-FORENSICS" or not data["passed"]:raise ValueError("invalid forensic input")
    rows=data["transactions"]
    if not 1<=len(rows)<=24 or len(rows)!=data["counts"]["transactionsAudited"] or len({r["eventKey"] for r in rows})!=len(rows):raise ValueError("invalid witness population")
    results=[];errors=[]
    for t in rows:
        try:results.append(analyze(t))
        except (ValueError,KeyError,TypeError,IndexError) as e:errors.append({"eventKey":t.get("eventKey"),"error":str(e)})
    counts=collections.Counter()
    for r in results:
        counts["cpiFieldsMatched"]+=1
        for k in ("priorObservedPriceMatches","uniqueCandidateVirtualQuote","grossExactAcrossInterval","fractionGrossExact"):
            counts[k+":"+str(r[k])]+=1
        if r["cohort"]=="PRIOR_PRICE_OR_RESERVE_MISMATCH" and r["grossExactAcrossInterval"]:counts["priorMismatchGrossReconciled"]+=1
    report={"phase":"RUST.7M.4P","passed":not errors and len(results)==len(rows) and all(r["grossExactAcrossInterval"] and r["fractionGrossExact"] for r in results),
        "sourceCursor":data["sourceCursor"],"transactionsCompared":len(rows),"counts":dict(counts),"errors":errors,"results":results,
        "coverageComplete":False,"reserveAdjustmentVerified":False,"executionReady":False,
        "limitations":["Empirical 28-byte outer and 311-byte CPI layouts; not a verified Mayhem IDL.",
            "Price argument scale and fraction formula were identified on this same sample, not independently forward validated.",
            "Historical pre-base and real reserves reconstructed using observed trade amount. No independent pre-account state.",
            "Native event fields and forensic witnesses agree, but virtual adjustment is measured after the trade, not predicted.",
            "No RPC, canonical changes, new quotes or Mayhem sizing promotion."]}
    with args.output.open("x") as out:json.dump(report,out,indent=2)
    print(json.dumps({k:v for k,v in report.items() if k!="results"},indent=2))
    return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
