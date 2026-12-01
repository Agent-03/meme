#!/usr/bin/env python3
"""Independent RUST.7A-C audit of the native reserve research JSONL.
No network, no order execution, no claim of predictive or executable validity.
"""
import argparse
import collections
import contextlib
from fractions import Fraction
import json
import math
from pathlib import Path
import sqlite3

MAX=2**64-1
SIZES=(1,10,100,500)
CURVE="CURVE_RESERVE_MARK"
AMM="AMM_EXECUTION_PRICE"
def bounded(*values):
    return all(isinstance(x,int) and 0<=x<=MAX for x in values)
def raw(f,k):
    v=f[k]
    if not isinstance(v,str):raise ValueError("not exact decimal string")
    n=int(v)
    if not bounded(n):raise ValueError("out of range")
    return n
def gross(state,b,side):
    x,y,rb,rq=state
    if not bounded(x,y,rb,rq,b) or not x or not y or not b:return None
    if side=="buy":
        if b>=x or b>rb:return None
        v=math.ceil(Fraction(y*b,x-b))
        return v if bounded(v,y+v,rq+v) else None
    if side!="sell" or not bounded(x+b,rb+b):return None
    v=math.floor(Fraction(y*b,x+b))
    return v if 0<v<=rq else None
def state(f,kind,side,b,q):
    try:
        if kind==CURVE:
            post=tuple(raw(f,k) for k in ("virtual_token_reserves","virtual_quote_reserves","real_token_reserves","real_quote_reserves"))
            sign=1 if side=="buy" else -1
            x,y,rb,rq=post
            pre=(x+sign*b,y-sign*q,rb+sign*b,rq-sign*q)
            if not bounded(*pre) or not all((x,y,pre[0],pre[1])):return None
            return pre,post,"CURVE_RECONSTRUCTED_PRE_FROM_REPORTED_POST"
        if kind==AMM:
            x=raw(f,"pool_base_token_reserves");rq=raw(f,"pool_quote_token_reserves")
            offset=f["virtual_quote_reserves"]
            if not isinstance(offset,str):return None
            offset=int(offset)
            y=rq+offset
            if not -(2**127)<=offset<2**127 or not bounded(y) or not x or not y:return None
            pre=(x,y,x,rq)
            return pre,pre,"AMM_REPORTED_PRE_EVENT_RESERVES"
    except (KeyError,ValueError,TypeError):return None
    return None
def layout(r):
    return dict(zip(("effectiveBaseRaw","effectiveQuoteRaw","realBaseRaw","realQuoteRaw"),map(str,r)))
def decimal(n):return None if n is None else str(n)
def model(r,b,q,side):
    expected=gross(r,b,side);err=None if expected is None else abs(expected-q)
    label="MODEL_OUTSIDE_RESERVE_BOUNDS" if err is None else "EXACT_GROSS_MATCH" if err==0 else "ONE_RAW_UNIT_DIFFERENCE" if err==1 else "GROSS_MISMATCH"
    return {"predictedQuoteRaw":decimal(expected),"absoluteErrorRaw":decimal(err),"classification":label}
def uri(path):
    if not path.is_file() or path.is_symlink():raise ValueError("missing or unsafe "+str(path))
    return path.resolve().as_uri()+"?mode=ro"
def read_report(path):
    items={};summary=None
    with path.open() as f:
        for line in f:
            if len(line)>262144 or len(items)>200000:raise ValueError("input budget")
            v=json.loads(line)
            if summary is not None:raise ValueError("data after summary")
            if v["type"]=="SUMMARY":summary=v;continue
            if v["type"]!="RESERVE_SERIES":raise ValueError("invalid record")
            k=tuple(v[n] for n in ("mint","pair","quoteSymbol","priceKind"))
            if k in items:raise ValueError("duplicate series")
            items[k]=v
    if summary is None:raise ValueError("missing complete summary")
    return items,summary
def verify(db,items,s):
    errors=collections.Counter();examples=[];latest={};hist=collections.Counter();n=0
    quotes=collections.Counter();vaults=0;unavailable=0
    def check(ok,key,detail=None):
        if not ok:
            errors[key]+=1
            if len(examples)<20:examples.append({"kind":key,"detail":detail})
    at=s["asOfMs"];cursor=s["projectionCursor"];rid=s["canonicalRowid"]
    high=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
    h=db.execute("SELECT sha256 FROM live.location WHERE id=?",(cursor,)).fetchone()
    if h is None:h=db.execute("SELECT sha256 FROM legacy.receipts WHERE id=?",(cursor,)).fetchone()
    check(high>=cursor and h is not None and h[0]==s["checkpointHash"],"checkpoint")
    check(db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]>=rid,"rowid")
    check(s["phase"]=="RUST.7A-C" and s["rules"]=="INTEGER_GROSS_V1" and s["lookbackMs"]==300000 and s["scope"]=="HISTORICAL_RESERVE_RESEARCH_ONLY" and not any(s[k] for k in ("coverageComplete","executionReady","feeScheduleVerified")),"scope")
    check(s["marketAgeMs"]==s["wallClockMs"]-at>=0,"clock")
    for r in db.execute("""SELECT t.key,t.mint,t.pair,t.quote_symbol,t.price_kind,t.side,t.base_raw,t.quote_raw,t.chain_at,t.received,t.slot,t.receipt_id,t.ordinal,e.body
        FROM trade t JOIN event e ON e.key=t.key WHERE t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
        ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 200001""",(at-300000,at,at,rid,cursor)):
        n+=1
        if n>200000:raise ValueError("row budget")
        key,mint,pair,quote,kind,side,b,q,chain,received,slot,receipt,ordinal,body=r
        f=json.loads(body)["fields"];b=int(b);q=int(q)
        st=state(f,kind,side,b,q)
        m=model(st[0],b,q,side) if st else None
        hist[kind+":"+(m["classification"] if m else "RESERVE_EVIDENCE_UNAVAILABLE")]+=1
        latest[mint,pair,quote,kind]=(r,st,m)
    check(n==s["tradeRows"] and dict(hist)==s["historicalGrossCounts"],"historicalModelCounts")
    check(set(latest)==set(items),"seriesMembership")
    for k,(r,st,m) in latest.items():
        if k not in items:continue
        v=items[k];key,mint,pair,quote,kind,side,b,q,chain,received,slot,receipt,ordinal,body=r;f=json.loads(body)["fields"]
        check((v["eventKey"],v["side"],v["observedBaseRaw"],v["observedQuoteRaw"],v["chainAtMs"],v["receivedAtMs"],v["slot"],v["receiptId"],v["ordinal"])==(key,side,b,q,chain,received,slot,receipt,ordinal) and not v["executionReady"],"latestWitness",key)
        fee=v["feeEvidence"]
        expected_fields=("fee_basis_points","fee","creator_fee_basis_points","creator_fee","cashback_fee_basis_points","cashback","buyback_fee_basis_points","buyback_fee","holder_rewards_bps","holder_rewards","creator_fee_unclaimed","quote_transfer_fee","block0_fee") if kind==CURVE else ("lp_fee_basis_points","lp_fee","protocol_fee_basis_points","protocol_fee","coin_creator_fee_basis_points","coin_creator_fee","cashback_fee_basis_points","cashback","buyback_fee_basis_points","buyback_fee","holder_rewards_bps","holder_rewards","creator_fee_unclaimed")
        user=f.get("user_quote_amount_in" if side=="buy" else "user_quote_amount_out") if kind==AMM else None
        check(fee["nativeFields"]=={name:f.get(name) for name in expected_fields} and fee["observedUserQuoteRaw"]==user and not fee["feeScheduleVerified"] and not fee["allInCostVerified"],"feeWitness",key)
        if kind==AMM:
            a=db.execute("""SELECT receipt_id,slot,received,base_raw,quote_raw FROM vault_history WHERE pool=? AND received<=? AND receipt_id<=? ORDER BY received DESC,slot DESC,receipt_id DESC LIMIT 1""",(pair,at,cursor)).fetchone()
            expected=dict(zip(("receiptId","slot","receivedAtMs","baseRaw","quoteRaw"),a)) if a else None
            check(v["separateVaultWitness"]==expected,"vaultWitness",key);vaults+=bool(a)
        if st is None:
            unavailable+=1
            check(v["reserveBasis"]=="UNAVAILABLE" and v["scenarios"]==[] and "scenarioReserves" not in v,"unavailableState",key)
            continue
        pre,post,basis=st
        check(v["reserveBasis"]==basis and v["preTradeReserves"]==layout(pre) and v["scenarioReserves"]==layout(post) and v["historicalGrossModel"]==m,"reserveModel",key)
        check([z["baseReserveBps"] for z in v["scenarios"]]==list(SIZES),"scenarioSizes",key)
        for z in v["scenarios"]:
            b=post[0]*z["baseReserveBps"]//10000
            buy=gross(post,b,"buy");sell=gross(post,b,"sell")
            check(z["baseAmountRaw"]==str(b) and z["grossBuyQuoteRaw"]==decimal(buy) and z["grossSellQuoteRaw"]==decimal(sell),"grossQuote",key)
            for side,value in (("buy",buy),("sell",sell)):
                quotes[kind+":"+side+(":UNAVAILABLE" if value is None else ":MODELED")]+=1
                impact=None if value is None else float((Fraction(value*post[0],b*post[1])-1)*(10000 if side=="buy" else -10000))
                actual=z[side+"ImpactBps"]
                check(actual is None if impact is None else actual is not None and math.isclose(actual,impact,rel_tol=1e-9,abs_tol=1e-7),"priceImpact",key)
    return {"phase":"RUST.7A-C-AUDIT","passed":not errors and n>0 and bool(items),"tradeRowsCompared":n,
        "seriesCompared":len(latest),"unavailableReserveSeries":unavailable,"separateVaultWitnesses":vaults,
        "grossScenarioCounts":dict(quotes),"historicalGrossCounts":dict(hist),
        "mismatchCounts":dict(errors),"examples":examples,"coverageComplete":False,"executionReady":False,
        "limitations":["Independent arithmetic parity is not on-chain quote parity. Historical gross mismatches remain visible.",
            "Reported event timing is a candidate interpretation; AMM scenario uses pre-event state, not latest executable liquidity.",
            "No live fee schedule, transfer restrictions, transaction costs, state freshness or ordering guarantees."]}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--output",type=Path,required=True);a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    items,s=read_report(a.research)
    with contextlib.closing(sqlite3.connect(uri(a.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(uri(a.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(uri(a.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0]!=6:raise ValueError("foreign index")
        db.execute("BEGIN");report=verify(db,items,s);db.rollback()
    a.output.parent.mkdir(parents=True,exist_ok=True)
    with a.output.open("x") as out:json.dump(report,out,indent=2,allow_nan=False)
    print(json.dumps(report,indent=2));return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
