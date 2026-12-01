#!/usr/bin/env python3
"""RUST.7D.1: fixed-snapshot gross pricing and observed fee reconciliation.
Hypotheses are reported separately, never fitted per trade or promoted to live quotes.
"""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3

spec=importlib.util.spec_from_file_location("reserve_audit",Path(__file__).with_name("rust7a-audit.py"))
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
ZERO="11111111111111111111111111111111"
def raw(f,k):
    try:return a.raw(f,k)
    except (KeyError,ValueError,TypeError):return None
def ceil(n,d):return -(-n//d)
def label(value,target):
    if value is None:return "UNAVAILABLE"
    if value==target:return "EXACT"
    if abs(value-target)==1:return "ONE_RAW_UNIT"
    return "MISMATCH"
def candidates(st,b,q,side):
    if st is None:return {}
    x,y,rb,rq=st
    if not x or not y or not b:return {}
    out={"BASELINE":a.gross(st,b,side)}
    if side=="buy" and b<x and b<=rb:
        out["BUY_FLOOR_PLUS_ONE"]=y*b//(x-b)+1
        # Exact-input consistency is a different target (base), not a
        # corrected prediction of the quote cost. Recorded input is used.
        out["INVERSE_BASE_FROM_OBSERVED_GROSS"]=x*q//(y+q) if y+q else None
        out["INVERSE_BASE_FROM_GROSS_MINUS_ONE"]=x*(q-1)//(y+q-1) if q>0 else None
    return out
def retained_fee(f):
    p=raw(f,"protocol_fee");c=raw(f,"coin_creator_fee");b=raw(f,"buyback_fee")
    if None in (p,c,b) or b>p:return None
    return p-b+c
def fee_observations(f,kind,side,q):
    result={}
    if kind==a.AMM:
        names=("lp_fee","protocol_fee","coin_creator_fee")
        bps=("lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points")
        user=raw(f,"user_quote_amount_in" if side=="buy" else "user_quote_amount_out")
        sign=1 if side=="buy" else -1
        parts=[raw(f,k) for k in names]
        if None not in parts and user is not None:
            total=sum(parts)
            result["USER_QUOTE_VS_GROSS_PLUS_SIGNED_CORE_FEES"]=label(q+sign*total,user)
            lp=raw(f,"quote_amount_in_with_lp_fee" if side=="buy" else "quote_amount_out_without_lp_fee")
            if lp is not None:result["LP_ADJUSTED_QUOTE"]=label(q+sign*parts[0],lp)
        else:result["USER_QUOTE_VS_GROSS_PLUS_SIGNED_CORE_FEES"]="UNAVAILABLE"
    else:
        names=("fee","creator_fee");bps=("fee_basis_points","creator_fee_basis_points")
    for name,rate in zip(names,bps):
        amount=raw(f,name);r=raw(f,rate)
        result[name+":CEIL_GROSS_TIMES_BPS"]=label(None if amount is None or r is None else ceil(q*r,10000),amount)
        result[name+":FLOOR_GROSS_TIMES_BPS"]=label(None if amount is None or r is None else q*r//10000,amount)
    protocol=raw(f,"protocol_fee" if kind==a.AMM else "fee")
    buyback=raw(f,"buyback_fee")
    if protocol is not None and buyback is not None:
        result["BUYBACK_WITHIN_PROTOCOL_FEE"]="WITHIN" if buyback<=protocol else "EXCEEDS"
    return result
def observe(f,kind,side,b,q):
    state=a.state(f,kind,side,b,q)
    st=state[0] if state else None
    group=str(f.get("ix_name") or ("SELL_ZERO_RECIPIENT" if kind==a.AMM and side=="sell" and f.get("protocol_fee_recipient")==ZERO else "UNSPECIFIED"))
    predictions=candidates(st,b,q,side)
    if kind==a.AMM and st:
        x,y,rb,rq=st
        # Compare raw quote hypothesis, NOT an endorsed pricing formula.
        predictions["RAW_VAULT_HYPOTHESIS"]=a.gross((x,rq,rb,rq),b,side)
        if f.get("protocol_fee_recipient")==ZERO:
            retained=retained_fee(f)
            # If the event reports a post-fee offset with pre-trade vaults,
            # adding back the candidate retained fee might align the clocks.
            # This is a hypothesis only, including creator allocation.
            if retained is not None and a.bounded(y+retained):
                predictions["OFFSET_PLUS_RETAINED_FEE_HYPOTHESIS"]=a.gross((x,y+retained,rb,rq),b,side)
    results={name:label(value,b if name.startswith("INVERSE_") else q) for name,value in predictions.items()}
    if not results:results["BASELINE"]="UNAVAILABLE"
    return group,results,fee_observations(f,kind,side,q),predictions
def run(db,s):
    cursor=s["projectionCursor"];rid=s["canonicalRowid"];at=s["asOfMs"]
    if s["phase"]!="RUST.7A-C" or s["rules"]!="INTEGER_GROSS_V1" or s["lookbackMs"]!=300000:
        raise ValueError("unsupported research anchor")
    high=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
    h=db.execute("SELECT sha256 FROM live.location WHERE id=?",(cursor,)).fetchone()
    if h is None:h=db.execute("SELECT sha256 FROM legacy.receipts WHERE id=?",(cursor,)).fetchone()
    if high<cursor or h is None or h[0]!=s["checkpointHash"]:raise ValueError("snapshot hash mismatch")
    if db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]<rid:raise ValueError("snapshot watermark unavailable")
    groups={};baseline=collections.Counter();n=0
    split=at-90000
    for key,receipt,kind,quote,side,b,q,chain,body in db.execute("""SELECT t.key,t.receipt_id,t.price_kind,t.quote_symbol,t.side,t.base_raw,t.quote_raw,t.chain_at,e.body
        FROM trade t JOIN event e ON e.key=t.key WHERE t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
        ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 200001""",(at-300000,at,at,rid,cursor)):
        n+=1
        if n>200000:raise ValueError("row budget")
        f=json.loads(body)["fields"];b=int(b);q=int(q)
        state=a.state(f,kind,side,b,q)
        baseline[kind+":"+(a.model(state[0],b,q,side)["classification"] if state else "RESERVE_EVIDENCE_UNAVAILABLE")]+=1
        instruction,models,fees,pred=observe(f,kind,side,b,q)
        cohort=(kind,quote,side,instruction,"EARLIER" if chain<=split else "LATER")
        if cohort not in groups:groups[cohort]={"rows":0,"models":collections.defaultdict(collections.Counter),"fees":collections.defaultdict(collections.Counter),"examples":[]}
        g=groups[cohort];g["rows"]+=1
        for k,v in models.items():g["models"][k][v]+=1
        for k,v in fees.items():g["fees"][k][v]+=1
        if models["BASELINE"]=="MISMATCH" and len(g["examples"])<3:
            g["examples"].append({"eventKey":key,"receiptId":receipt,"observedBaseRaw":str(b),"observedQuoteRaw":str(q),
                "predictedAmounts":{k:None if v is None else str(v) for k,v in pred.items()},
                "modelResults":models,"feeResults":fees})
    if n!=s["tradeRows"] or dict(baseline)!=s["historicalGrossCounts"]:raise ValueError("baseline cohort does not reproduce original audit")
    return {"phase":"RUST.7D.1","passed":n>0,"projectionCursor":cursor,"asOfMs":at,"tradeRowsCompared":n,
        "historicalGrossCounts":dict(baseline),"splitChainAtMs":split,
        "groups":[dict(zip(("priceKind","quoteSymbol","side","instruction","timeCohort"),k))|v for k,v in sorted(groups.items())],
        "executionReady":False,"feeScheduleVerified":False,"coverageComplete":False,
        "limitations":["Temporal cohorts are diagnostic, not independent forward validation.",
        "Curve prior state is reconstructed using the observed amount, not an independent earlier state.",
        "Inverse base checks use the recorded gross input, not predicted quote cost.",
        "Raw vault can include unswept fees; neither raw balance nor effective reserve establishes spendable liquidity without fee liability and boost evidence.",
        "Fee sums are tested against observed user amount, not a live fee schedule. Buyback, cashback and reward allocations are not added again.",
        "No model is selected or enabled automatically. No network fee, transfer restrictions or transaction execution validated."]}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    _,s=a.read_report(args.research)
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0]!=6:raise ValueError("foreign index")
        db.execute("BEGIN");report=run(db,s);db.rollback()
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(report,f,indent=2,allow_nan=False)
    print(json.dumps(report,indent=2));return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
