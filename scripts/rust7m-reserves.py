#!/usr/bin/env python3
"""RUST.7M.1-2: separate curve transition residuals from signed AMM offsets."""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3

spec=importlib.util.spec_from_file_location("exceptions",Path(__file__).with_name("rust7d-exceptions.py"))
d3=importlib.util.module_from_spec(spec);spec.loader.exec_module(d3)
a=d3.a;d=d3.d

def residual(prior,post,b,q,side):
    sign=1 if side=="buy" else -1
    expected=(-sign*b,sign*q,-sign*b,sign*q)
    return tuple(c-p-e for p,c,e in zip(prior,post,expected))

def classify_adjustment(delta,q,side):
    # Diagnostic fixed candidate rates from the previously observed ordinary
    # curve cohort. They are NOT the fee schedule or an authorized correction.
    if delta==0:return "NO_RESIDUAL"
    sign=1 if side=="buy" else -1
    candidates={
        "PLUS_ONE":1,"MINUS_ONE":-1,
        "SIGNED_GROSS":sign*q,"OPPOSITE_SIGNED_GROSS":-sign*q,
    }
    for name,amount in (("95BPS_CEIL",d.ceil(q*95,10000)),
                        ("30BPS_CEIL",d.ceil(q*30,10000)),
                        ("125BPS_CEIL",d.ceil(q*125,10000)),
                        ("95_AND_30_SEPARATE_CEIL",d.ceil(q*95,10000)+d.ceil(q*30,10000))):
        candidates[name+"_PLUS"]=amount
        candidates[name+"_MINUS"]=-amount
    matched=sorted(k for k,v in candidates.items() if v==delta)
    return matched or ["NO_FIXED_CANDIDATE_MATCH"]

def zero_fee(f):
    return all(d.raw(f,k)==0 for k in ("fee_basis_points","creator_fee_basis_points","fee","creator_fee"))

def abs_stats(values):
    v=sorted(abs(x) for x in values)
    if not v:return None
    def quantile(n):return str(v[(len(v)-1)*n//100])
    return {"count":len(v),"minRaw":str(v[0]),"medianRaw":quantile(50),"p95Raw":quantile(95),"maxRaw":str(v[-1]),
            "withinOneRawUnit":sum(x<=1 for x in v)}

def run(db,items,s):
    parity=a.verify(db,items,s)
    if not parity["passed"]:raise ValueError("source snapshot parity failed")
    at=s["asOfMs"];cursor=s["projectionCursor"];rid=s["canonicalRowid"]
    if s["phase"]!="RUST.7A-C" or s["rules"]!="INTEGER_GROSS_V1" or s["lookbackMs"]!=300000:
        raise ValueError("unsupported snapshot")
    counts=collections.Counter();groups={};actors={};previous={};witnesses=[];amm=collections.Counter();n=0
    for key,mint,pair,receipt,slot,chain,received,kind,quote,side,b,q,body in db.execute("""SELECT t.key,t.mint,t.pair,t.receipt_id,t.slot,t.chain_at,t.received,t.price_kind,t.quote_symbol,t.side,t.base_raw,t.quote_raw,e.body
       FROM trade t JOIN event e ON e.key=t.key WHERE t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
       ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 200001""",(at-300000,at,at,rid,cursor)):
        n+=1
        if n>200000:raise ValueError("row budget")
        f=json.loads(body)["fields"];b=int(b);q=int(q);st=a.state(f,kind,side,b,q)
        if kind==a.AMM:
            amm["rows"]+=1
            try:
                raw=d.raw(f,"pool_quote_token_reserves")
                off=int(f["virtual_quote_reserves"])
                if raw is None or not -(2**127)<=off<2**127 or not a.bounded(raw+off):raise ValueError()
                amm["negativeOffset" if off<0 else "positiveOffset" if off>0 else "zeroOffset"]+=1
                amm["effectiveBelowRawVault" if raw+off<raw else "effectiveAboveRawVault" if raw+off>raw else "effectiveEqualsRawVault"]+=1
                amm["canBoost:"+str(f.get("can_boost"))]+=1
                if all(d.raw(f,k)==0 for k in ("protocol_fee","coin_creator_fee")):
                    amm["zeroObservedProtocolAndCreatorFee"]+=1
            except (KeyError,ValueError,TypeError):amm["offsetUnavailable"]+=1
            continue
        if kind!=a.CURVE:continue
        k=(mint,pair,quote);prior=previous.get(k)
        # Invalidate earlier witness on an unreadable observation rather than
        # silently skipping across a known state transition.
        previous[k]=(slot,chain,received,key,receipt,st[1]) if st else None
        if f.get("mayhem_mode") is not True or f.get("ix_name") not in ("buy","sell"):continue
        cohort="ZERO_FEE_FIELDS" if zero_fee(f) else "OTHER_OR_UNKNOWN_FEES"
        counts[cohort]+=1
        group=(quote,side,cohort,"EARLIER" if chain<=at-90000 else "LATER")
        g=groups.setdefault(group,{"counts":collections.Counter(),"residuals":[],"pricingErrors":[],"nonzeroPricingErrors":[]})
        c=g["counts"];c["rows"]+=1
        user=f.get("user")
        if not isinstance(user,str) or not user:user="UNKNOWN"
        actor=actors.setdefault(user,collections.Counter());actor[cohort]+=1
        if not st:
            c["stateUnavailable"]+=1;continue
        pre,post,_=st
        legacy=d.raw(f,"virtual_sol_reserves")
        if quote=="SOL" and legacy is not None:
            c["legacyAndQuoteVirtualEqual" if legacy==post[1] else "legacyAndQuoteVirtualDifferent"]+=1
        if not prior or prior[0]>=slot or prior[2]>received:
            c["earlierWitnessUnavailable"]+=1;continue
        ps,pc,pr,pk,pi,pstate=prior
        c["earlierWitness"]+=1
        r=residual(pstate,post,b,q,side)
        pred=a.gross(pstate,b,side)
        c["priorGross:"+d.label(pred,q)]+=1
        if pred is not None:
            err=pred-q;g["pricingErrors"].append(err)
            if err:g["nonzeroPricingErrors"].append(err)
        # Isolate quote adjustment only when the other three reserve deltas
        # and prior gross price agree. This is a strong witness, not proof
        # that no intervening transactions or state updates occurred.
        coherent=pred==q and r[0]==r[2]==r[3]==0
        c["coherentOtherReserves" if coherent else "otherReserveOrPriceMismatch"]+=1
        if coherent:
            g["residuals"].append(r[1])
            c["virtualQuoteResidualZero" if r[1]==0 else "virtualQuoteResidualPositive" if r[1]>0 else "virtualQuoteResidualNegative"]+=1
            matches=classify_adjustment(r[1],q,side)
            for name in ([matches] if isinstance(matches,str) else matches):c["candidate:"+name]+=1
        # Keep every qualifying zero-fee witness, bounded by input row cap.
        # No inference that observed user is the official protocol agent.
        if cohort=="ZERO_FEE_FIELDS":
            witnesses.append({"mint":mint,"pair":pair,"quoteSymbol":quote,"user":user,"side":side,
                "eventKey":key,"receiptId":receipt,"slot":slot,"priorEventKey":pk,"priorReceiptId":pi,"priorSlot":ps,
                "chainGapMs":chain-pc,"receiveGapMs":received-pr,"baseRaw":str(b),"quoteRaw":str(q),
                "prior":a.layout(pstate),"post":a.layout(post),"residualRaw":[str(v) for v in r],
                "priorGrossRaw":None if pred is None else str(pred),"coherentOtherReserves":coherent,
                "legacyVirtualSolRaw":None if legacy is None else str(legacy),
                "feeFields":{k:f.get(k) for k in ("fee","creator_fee","fee_basis_points","creator_fee_basis_points","block0_fee","quote_transfer_fee","cashback","holder_rewards")}})
    if n!=s["tradeRows"]:raise ValueError("original population mismatch")
    result=[]
    for k,g in sorted(groups.items()):
        result.append(dict(zip(("quoteSymbol","side","feeCohort","timeCohort"),k))|{
            "counts":dict(g["counts"]),"absoluteVirtualQuoteResidual":abs_stats(g["residuals"]),
            "absolutePriorGrossError":abs_stats(g["pricingErrors"]),
            "absoluteNonzeroPriorGrossError":abs_stats(g["nonzeroPricingErrors"])})
    actor_rows=[{"observedUser":user,**dict(c)} for user,c in sorted(actors.items(),key=lambda x:(-x[1]["ZERO_FEE_FIELDS"],x[0]))]
    return {"phase":"RUST.7M.1-2","passed":n>0 and bool(witnesses),"tradeRowsCompared":n,"projectionCursor":cursor,
        "asOfMs":at,"curveCounts":dict(counts),"curveCohorts":result,"ammOffsetDiagnostics":dict(amm),
        "observedUserCount":len(actor_rows),"observedUsersWithZeroFee":sum(c["ZERO_FEE_FIELDS"]>0 for c in actors.values()),
        "observedUsersWithBothFeeCohorts":sum(c["ZERO_FEE_FIELDS"]>0 and c["OTHER_OR_UNKNOWN_FEES"]>0 for c in actors.values()),
        "observedUsers":actor_rows,"zeroFeeTransitionWitnesses":witnesses,
        "coverageComplete":False,"executionReady":False,"agentIdentityVerified":False,"reserveAdjustmentVerified":False,
        "limitations":["Exact-match frequency is not magnitude of pricing error. Raw units are reported separately by quote asset.",
            "An earlier observed event is not proven adjacent; coherence checks do not establish complete on-chain state.",
            "Fixed adjustment candidates are diagnostic only and may overlap. No candidate is selected or applied.",
            "Fee exemption and observed user address are not verified agent identity.",
            "AMM offset diagnostics do not establish fee liabilities, boost amount or spendable vault balances. No curve correction applied to AMM.",
            "Existing sizing eligibility remains unchanged. No collector restart, RPC, or canonical mutation."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--research",type=Path,required=True);p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    items,s=a.read_report(args.research)
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON")
        if db.execute("PRAGMA application_id").fetchone()[0]!=0x4d525535 or db.execute("PRAGMA user_version").fetchone()[0]!=6:raise ValueError("foreign index")
        db.execute("BEGIN");report=run(db,items,s);db.rollback()
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(report,f,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in report.items() if k not in ("observedUsers","zeroFeeTransitionWitnesses")}|{
        "topObservedUsers":report["observedUsers"][:10],"zeroFeeTransitionWitnessCount":len(report["zeroFeeTransitionWitnesses"])},indent=2))
    return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
