#!/usr/bin/env python3
"""RUST.7C-R1 / 7D-R1: fixed-cohort exact-input and fee reconciliation.
Separate event accounting from executable quotes. No per-row best-model selection.
"""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3
from fractions import Fraction
spec=importlib.util.spec_from_file_location("exceptions",Path(__file__).with_name("rust7d-exceptions.py"))
old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
a=old.a;d=old.d;m=old.m
EXACT=("buy_exact_quote_in","buy_exact_quote_in_v2","multi_hop_swap")
RATES=("lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points")
FEES=("lp_fee","protocol_fee","coin_creator_fee")
def rates(f,exempt=False):
    r=tuple(d.raw(f,k) for k in RATES)
    if None in r or sum(r)>10000:return None
    if exempt:
        creator=f.get("coin_creator")
        if not isinstance(creator,str) or not creator:return None
        if creator==d.ZERO:r=r[:2]+(0,)
    return r
def split(budget,r):
    if budget is None or r is None or not a.bounded(budget) or budget==0:return None
    initial=budget*10000//(10000+sum(r))
    fee=tuple(d.ceil(initial*x,10000) for x in r)
    net=min(initial,budget-sum(fee))
    return (initial,fee,net) if net>0 else None
def base(r,net,minus_one=True):
    if net is None or net<=int(minus_one):return None
    x,y,rb,rq=r;n=net-int(minus_one)
    if not a.bounded(x,y,rb,rq,n,y+n) or not x or not y:return None
    out=x*n//(y+n)
    return out if 0<out<x and out<=rb else None
def pred(f,r,b,q,side):
    rr=rates(f);effective=rates(f,True);out={};diag={}
    if side=="buy" and f.get("ix_name") in EXACT:
        budget_fields={"EVENT":q,"MAX_FIELD":d.raw(f,"max_quote_amount_in"),"USER_FIELD":d.raw(f,"user_quote_amount_in")}
        for label,budget in budget_fields.items():
            for name,rate in (("REPORTED_RATES",rr),("CREATOR_EXEMPT",effective)):
                v=split(budget,rate)
                for minus in (True,False):
                    k=label+":"+name+(":MINUS_ONE" if minus else ":NO_MINUS_ONE")
                    out[k]=base(r,v[2],minus) if v else None
                if v:diag[label+":"+name]={"initial":str(v[0]),"fees":list(map(str,v[1])),"net":str(v[2])}
        fees=tuple(d.raw(f,k) for k in FEES)
        if None not in fees:
            for label,budget in budget_fields.items():
                out[label+":OBSERVED_FEE_REMOVAL"]=base(r,budget-sum(fees)) if budget is not None else None
        # Fee removal is retrospective consistency only, not a predictive model.
        return out,diag
    gross=a.gross(r,b,side)
    sign=1 if side=="buy" else -1
    cb=d.raw(f,"cashback")
    fee_observed=tuple(d.raw(f,k) for k in FEES)
    for name,rate in (("REPORTED_RATES",rr),("CREATOR_EXEMPT",effective)):
        fees=tuple(d.ceil(gross*x,10000) for x in rate) if gross is not None and rate is not None else None
        if fees is not None:
            v=gross+sign*sum(fees)
            out[name+":CORE"]=v
            out[name+":LEGACY_MINUS_CASHBACK"]=v-cb if cb is not None else None
            # Distinct hypotheses: creator fee routed to a separate reward account
            # or omitted from event payment, versus an already included cash debit.
            out[name+":EXCLUDE_CREATOR"]=gross+sign*sum(fees[:2])
            out[name+":EXCLUDE_CASHBACK_FROM_CHARGE"]=v-sign*cb if cb is not None else None
            diag[name]={"gross":str(gross),"fees":list(map(str,fees))}
        else:
            for suffix in ("CORE","LEGACY_MINUS_CASHBACK","EXCLUDE_CREATOR","EXCLUDE_CASHBACK_FROM_CHARGE"):out[name+":"+suffix]=None
    if gross is not None and None not in fee_observed:
        v=gross+sign*sum(fee_observed)
        out["OBSERVED_CORE"]=v
        out["OBSERVED_CORE_EXCLUDE_CASHBACK_CHARGE"]=v-sign*cb if cb is not None else None
        out["OBSERVED_CORE_EXCLUDE_CREATOR"]=gross+sign*sum(fee_observed[:2])
        diag["observedFeeAccounting"]={"gross":str(gross),"fees":list(map(str,fee_observed)),
            "cashbackEntitlementRaw":a.decimal(cb),"buybackAllocationRaw":a.decimal(d.raw(f,"buyback_fee")),
            "holderRewardAllocationRaw":a.decimal(d.raw(f,"holder_rewards")),"creatorFeeUnclaimedRaw":a.decimal(d.raw(f,"creator_fee_unclaimed")),
            "cashbackIsImmediateWalletCreditVerified":False}
    return out,diag
def group(f,side,quote,chain,at):
    # Sell events have no ix_name. Zero recipient is a witness, not a proven v2 instruction.
    return (side,quote,str(f.get("ix_name") or "UNSPECIFIED"),
        "NO_CREATOR" if f.get("coin_creator")==d.ZERO else "CREATOR_OR_UNKNOWN",
        "ZERO_RECIPIENT" if f.get("protocol_fee_recipient")==d.ZERO else "OTHER_RECIPIENT",
        "CASHBACK_POSITIVE" if (d.raw(f,"cashback") or 0)>0 else "CASHBACK_ZERO_OR_UNKNOWN",
        "HOLDER_REWARD_POSITIVE" if (d.raw(f,"holder_rewards") or 0)>0 else "HOLDER_REWARD_ZERO_OR_UNKNOWN",
        "EARLIER" if chain<=at-90000 else "LATER")
def run(db,items,s):
    if not a.verify(db,items,s)["passed"]:raise ValueError("original reserve snapshot parity failed")
    at=s["asOfMs"];cursor=s["projectionCursor"];rid=s["canonicalRowid"]
    counts=collections.Counter();cohorts={};exceptions=[];controls=[];n=0
    for key,mint,pair,receipt,signature,slot,chain,received,side,quote,b,q,body in db.execute("""SELECT t.key,t.mint,t.pair,t.receipt_id,e.signature,t.slot,t.chain_at,t.received,t.side,t.quote_symbol,t.base_raw,t.quote_raw,e.body
      FROM trade t JOIN event e ON e.key=t.key WHERE t.price_kind=? AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
      ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 200001""",(a.AMM,at-300000,at,at,rid,cursor)):
        n+=1
        if n>200000:raise ValueError("row budget")
        f=json.loads(body)["fields"];b=int(b);q=int(q);st=a.state(f,a.AMM,side,b,q)
        if not st:counts["reserveUnavailable"]+=1;continue
        r=st[0];is_exact=side=="buy" and f.get("ix_name") in EXACT
        kind="EXACT_INPUT" if is_exact else "STANDARD_PAYMENT"
        if is_exact:
            baseline=m.base_from_net(r[0],r[1],old.candidate_net(q,rates(f) or (None,None,None)))
            target=b
        else:
            target=d.raw(f,"user_quote_amount_in" if side=="buy" else "user_quote_amount_out")
            models,_=m.trade_models(f,a.AMM,side,b,q)
            baseline_status=models.get("STANDARD_CORE_FEES_LESS_CASHBACK","UNAVAILABLE")
            baseline=None
        status=d.label(baseline,target) if is_exact else baseline_status
        counts[kind+":baseline:"+status]+=1
        predictions,detail=pred(f,r,b,q,side)
        g=group(f,side,quote,chain,at);c=cohorts.setdefault((kind,*g),{"rows":0,"baseline":collections.Counter(),"candidates":collections.defaultdict(collections.Counter)})
        c["rows"]+=1;c["baseline"][status]+=1
        for k,p in predictions.items():
            result=d.label(p,target) if target is not None else "UNAVAILABLE"
            counts[kind+":"+k+":"+result]+=1;c["candidates"][k][result]+=1
            if status=="EXACT" and result!="EXACT":counts[kind+":"+k+":baselineExactRegression"]+=1
            if status!="EXACT" and result=="EXACT":counts[kind+":"+k+":exceptionExplained"]+=1
        if status!="EXACT" or len(controls)<12 and status=="EXACT" and all(w["cohort"]!=list(g) for w in controls):
            v={"kind":kind,"eventKey":key,"mint":mint,"pair":pair,"receiptId":receipt,"signature":signature,"slot":slot,"chainAtMs":chain,
               "receivedAtMs":received,"side":side,"quoteSymbol":quote,"baseRaw":str(b),"eventQuoteRaw":str(q),"targetRaw":a.decimal(target),
               "baselineStatus":status,"cohort":list(g),"reserveState":list(map(str,r)),"fields":f,"nativeEventPayload":json.loads(body).get("payload"),
               "predictions":{k:a.decimal(p) for k,p in predictions.items()},
               "signedResiduals":{k:str(p-target) if p is not None and target is not None else None for k,p in predictions.items()},"feeDetails":detail}
            if status!="EXACT":exceptions.append(v)
            else:controls.append(v)
    expected={"EXACT_INPUT":(8203,8178),"STANDARD_PAYMENT":(7284,7270)}
    checks={}
    for k,(total,exact) in expected.items():
        checks[k+":baselineReproduced"]=sum(v for name,v in counts.items() if name.startswith(k+":baseline:"))==total and counts[k+":baseline:EXACT"]==exact
    checks["all39Witnesses"]=len(exceptions)==39
    # Explicit fixed rule hypotheses; event-field models cannot be promoted based on these results.
    summaries={}
    for kind in expected:
        names=sorted({k[len(kind)+1:].rsplit(":",1)[0] for k in counts if k.startswith(kind+":") and not k.startswith(kind+":baseline:")})
        summaries[kind]=[{"candidate":k,**{metric:counts[kind+":"+k+":"+metric] for metric in ("EXACT","ONE_RAW_UNIT","MISMATCH","UNAVAILABLE","baselineExactRegression","exceptionExplained")}} for k in names]
    return {"phase":"RUST.7C-R1/7D-R1","baselineReproduced":all(checks.values()),"checks":checks,"ammRowsCompared":n,
      "projectionCursor":cursor,"canonicalRowid":rid,"checkpointHash":s["checkpointHash"],"asOfMs":at,
      "baselineCounts":{k:v for k,v in counts.items() if ":baseline:" in k},"candidateResults":summaries,
      "exceptionCount":len(exceptions),"exceptions":exceptions,"controls":controls,
      "cohorts":[{"kind":k[0],"cohort":list(k[1:]),**v} for k,v in sorted(cohorts.items())],
      "repairVerified":False,"feeScheduleVerified":False,"executionReady":False,"coverageComplete":False,
      "limitations":["All candidates applied across entire instruction cohort. No per-row selection, no tolerance-based exactness.",
      "Event budget/payment fields are hypotheses until native instruction arguments and transfers verify their semantics.",
      "Creator exemption is a candidate rule based on SDK behavior; reward allocations are not proof of immediate wallet credit.",
      "Multi-hop legs are not end-to-end payments. Original snapshot is development evidence, not holdout. No RPC or database writes."]}
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--research",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    items,s=a.read_report(args.research)
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),));db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),));db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN");v=run(db,items,s);db.rollback()
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(v,f,indent=2,allow_nan=False)
    print(json.dumps({k:x for k,x in v.items() if k not in ("exceptions","controls","cohorts")},indent=2))
    return 0 if v["baselineReproduced"] else 1
if __name__=="__main__":raise SystemExit(main())
