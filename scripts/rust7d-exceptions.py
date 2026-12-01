#!/usr/bin/env python3
"""RUST.7D.3: observed predecessor continuity and remaining fee exceptions.
Never equate an observed predecessor to a proven immediately preceding state.
"""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3
spec=importlib.util.spec_from_file_location("amounts",Path(__file__).with_name("rust7d-amounts.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
a=m.a;d=m.d

def candidate_net(budget,rates):
    if budget is None or None in rates or sum(rates)>10000:return None
    initial=budget*10000//(10000+sum(rates))
    fees=[d.ceil(initial*r,10000) for r in rates]
    return min(initial,budget-sum(fees))

def transition(previous,current,b,q,side):
    sign=1 if side=="buy" else -1
    delta=tuple(c-p for p,c in zip(previous,current))
    return {"virtualBaseDeltaRaw":str(delta[0]),"virtualQuoteDeltaRaw":str(delta[1]),
        "realBaseDeltaRaw":str(delta[2]),"realQuoteDeltaRaw":str(delta[3]),
        "virtualBaseMatches":delta[0]==-sign*b,"virtualQuoteMatches":delta[1]==sign*q,
        "realBaseMatches":delta[2]==-sign*b,"realQuoteMatches":delta[3]==sign*q}

def run(db,s):
    at=s["asOfMs"];cursor=s["projectionCursor"];rid=s["canonicalRowid"]
    if s["phase"]!="RUST.7A-C" or s["rules"]!="INTEGER_GROSS_V1" or s["lookbackMs"]!=300000:raise ValueError("unsupported snapshot")
    h=db.execute("SELECT sha256 FROM live.location WHERE id=?",(cursor,)).fetchone()
    if h is None:h=db.execute("SELECT sha256 FROM legacy.receipts WHERE id=?",(cursor,)).fetchone()
    if h is None or h[0]!=s["checkpointHash"] or db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]<cursor:raise ValueError("snapshot hash mismatch")
    if db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]<rid:raise ValueError("snapshot row watermark unavailable")
    counts=collections.Counter();baseline=collections.Counter();cohorts={};exceptions=[];curve_examples=[];previous={};n=0
    for key,mint,pair,receipt,slot,chain,received,kind,quote,side,b,q,body in db.execute("""SELECT t.key,t.mint,t.pair,t.receipt_id,t.slot,t.chain_at,t.received,t.price_kind,t.quote_symbol,t.side,t.base_raw,t.quote_raw,e.body
       FROM trade t JOIN event e ON e.key=t.key WHERE t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
       ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 200001""",(at-300000,at,at,rid,cursor)):
        n+=1
        if n>200000:raise ValueError("row budget")
        f=json.loads(body)["fields"];b=int(b);q=int(q)
        st=a.state(f,kind,side,b,q)
        outcome=a.model(st[0],b,q,side)["classification"] if st else "RESERVE_EVIDENCE_UNAVAILABLE"
        baseline[kind+":"+outcome]+=1
        if not st:continue
        pre,post,_=st;x,y,_,_=pre
        if kind==a.CURVE:
            k=(mint,pair,quote);prior=previous.get(k)
            previous[k]=(slot,chain,received,key,post)
            ix=f.get("ix_name");mode=str(f.get("mayhem_mode"))
            if ix not in ("buy","sell"):continue
            group=(mode,side,str(d.raw(f,"fee_basis_points")),str(d.raw(f,"creator_fee_basis_points")))
            g=cohorts.setdefault(group,collections.Counter())
            g["rows"]+=1;g[outcome]+=1
            g["zeroProtocolFee" if d.raw(f,"fee")==0 else "otherProtocolFee"]+=1
            if not prior or prior[0]>=slot or prior[2]>received:
                g["noStrictEarlierSlotReceiptWitness"]+=1;continue
            ps,pc,pr,pk,pstate=prior
            g["strictEarlierSlotReceiptWitness"]+=1
            delta=transition(pstate,post,b,q,side)
            for field in ("virtualBaseMatches","virtualQuoteMatches","realBaseMatches","realQuoteMatches"):
                g[field]+=int(delta[field])
            pred=a.gross(pstate,b,side)
            g["priorGross:"+d.label(pred,q)]+=1
            if all(delta[k] for k in ("virtualBaseMatches","virtualQuoteMatches","realBaseMatches","realQuoteMatches")):g["allReserveDeltasMatch"]+=1
            if outcome=="GROSS_MISMATCH" and len(curve_examples)<80:
                curve_examples.append({"eventKey":key,"receiptId":receipt,"mint":mint,"quoteSymbol":quote,"side":side,
                    "mode":mode,"priorEventKey":pk,"priorSlot":ps,"slot":slot,"chainGapMs":chain-pc,"receiptGapMs":received-pr,
                    "priorReportedState":a.layout(pstate),"reportedState":a.layout(post),"candidatePre":a.layout(pre),
                    "transition":delta,"observedBaseRaw":str(b),"observedQuoteRaw":str(q),
                    "priorGrossPrediction":None if pred is None else str(pred),
                    "fields":{k:f.get(k) for k in ("fee","fee_basis_points","creator_fee","creator_fee_basis_points","mayhem_mode","user","block0_fee","quote_transfer_fee","cashback","holder_rewards","sol_amount","quote_amount")}})
        elif kind==a.AMM:
            ix=f.get("ix_name")
            if side=="buy" and ix in ("buy_exact_quote_in","buy_exact_quote_in_v2","multi_hop_swap"):
                rates=[d.raw(f,k) for k in ("lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points")]
                orig=m.exact_budget(x,y,q,rates)
                pred=orig[3] if orig else None
                alt=m.base_from_net(x,y,candidate_net(q,rates))
                counts["exactInputOriginal:"+d.label(pred,b)]+=1
                counts["exactInputCappedNet:"+d.label(alt,b)]+=1
                if pred!=b and len(exceptions)<100:
                    exceptions.append({"kind":"EXACT_INPUT","eventKey":key,"receiptId":receipt,"instruction":ix,
                        "quoteSymbol":quote,"observedBaseRaw":str(b),"eventQuoteRaw":str(q),
                        "originalBaseRaw":None if pred is None else str(pred),"cappedBaseRaw":None if alt is None else str(alt),
                        "preState":a.layout(pre),"fields":f})
            else:
                models,_=m.trade_models(f,kind,side,b,q)
                counts["standardPredictedUser:"+models.get("STANDARD_PREDICTED_USER_QUOTE","UNAVAILABLE")]+=1
                counts["standardObservedUser:"+models.get("STANDARD_OBSERVED_CORE_FEES","UNAVAILABLE")]+=1
                counts["standardCashbackAdjusted:"+models.get("STANDARD_CORE_FEES_LESS_CASHBACK","UNAVAILABLE")]+=1
                if models.get("STANDARD_PREDICTED_USER_QUOTE")!="EXACT" and len(exceptions)<100:
                    exceptions.append({"kind":"STANDARD_FEE","eventKey":key,"receiptId":receipt,"side":side,
                        "quoteSymbol":quote,"observedBaseRaw":str(b),"observedQuoteRaw":str(q),
                        "preState":a.layout(pre),"models":models,"fields":f})
    if n!=s["tradeRows"] or dict(baseline)!=s["historicalGrossCounts"]:raise ValueError("original population mismatch")
    return {"phase":"RUST.7D.3","passed":n>0,"tradeRowsCompared":n,"projectionCursor":cursor,"asOfMs":at,
        "historicalGrossCounts":dict(baseline),"ammDiagnostics":dict(counts),
        "curveCohorts":[dict(zip(("mayhemMode","side","protocolFeeBps","creatorFeeBps"),k))|dict(v) for k,v in sorted(cohorts.items())],
        "ammExceptionWitnesses":exceptions,"curveTransitionWitnesses":curve_examples,
        "coverageComplete":False,"executionReady":False,"feeScheduleVerified":False,
        "limitations":["Observed predecessor is strictly earlier in slot and no later in receive time, not proven adjacent; missing transactions and non-trade changes may alter reserves.",
        "Candidate capped net follows documented curve budget correction; AMM application is a separate hypothesis.",
        "Mayhem and fee cohorts are retrospective. No bot wallet attribution, complete liquidity, or on-chain quote equivalence established.",
        "Exception witnesses capped at 100 AMM and 80 curve; counts are uncapped. No per-row model selection."]}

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
    print(json.dumps({k:v for k,v in report.items() if k not in ("ammExceptionWitnesses","curveTransitionWitnesses")},indent=2))
    return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
