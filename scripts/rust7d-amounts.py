#!/usr/bin/env python3
"""RUST.7D.2: instruction-specific amount semantics, not live quote approval."""
import argparse
import collections
import contextlib
import importlib.util
import json
from pathlib import Path
import sqlite3

spec=importlib.util.spec_from_file_location("d1",Path(__file__).with_name("rust7d-reconcile.py"))
d=importlib.util.module_from_spec(spec);spec.loader.exec_module(d)
a=d.a
def base_from_net(x,y,net):
    if net is None or net<=1 or not x or not y or not a.bounded(x,y,net,y+net-1):return None
    return x*(net-1)//(y+net-1)
def exact_budget(x,y,budget,rates):
    if budget is None or None in rates or sum(rates)>10000:return None
    charged=budget*10000//(10000+sum(rates))
    fees=[d.ceil(charged*r,10000) for r in rates]
    net=budget-sum(fees)
    return charged,fees,net,base_from_net(x,y,net)
def trade_models(f,kind,side,b,q):
    models={};fields={}
    st=a.state(f,kind,side,b,q)
    if st is None:return models,fields
    pre,post,_=st;x,y,rb,rq=pre
    def compare(name,pred,target):
        models[name]=d.label(pred,target)
    if kind==a.AMM:
        rates=[d.raw(f,k) for k in ("lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points")]
        fees=[d.raw(f,k) for k in ("lp_fee","protocol_fee","coin_creator_fee")]
        user=d.raw(f,"user_quote_amount_in" if side=="buy" else "user_quote_amount_out")
        lp=d.raw(f,"quote_amount_in_with_lp_fee" if side=="buy" else "quote_amount_out_without_lp_fee")
        budget=d.raw(f,"max_quote_amount_in")
        fields={"userQuote":user,"lpAdjustedQuote":lp,"maxQuoteArgumentField":budget,"rates":rates,"fees":fees,
                "cashback":d.raw(f,"cashback"),"buyback":d.raw(f,"buyback_fee"),"holderRewards":d.raw(f,"holder_rewards")}
        if side=="buy" and str(f.get("ix_name","")) in ("buy_exact_quote_in","buy_exact_quote_in_v2","multi_hop_swap"):
            for name,amount in (("EVENT_QUOTE",q),("USER_QUOTE",user),("MAX_QUOTE_FIELD",budget)):
                if amount is None:continue
                result=exact_budget(x,y,amount,rates)
                if result:
                    charged,pred_fees,net,pred_base=result
                    compare(name+":BUDGET_TO_BASE",pred_base,b)
                    for i,k in enumerate(("LP","PROTOCOL","CREATOR")):
                        if fees[i] is not None:compare(name+":PREDICTED_"+k+"_FEE",pred_fees[i],fees[i])
                    fields[name+":computedNet"]=net
                if None not in fees:
                    net=amount-sum(fees)
                    compare(name+":OBSERVED_FEES_REMOVED_BASE",base_from_net(x,y,net),b)
                    if a.bounded(net):
                        compare(name+":OBSERVED_FEES_REMOVED_QUOTE_VS_MIN_COST",net,a.gross(pre,b,"buy"))
            # Direct accounting hypotheses. Not fee predictions.
            if None not in fees and user is not None:
                compare("EVENT_QUOTE_IS_USER_PAYMENT",q,user)
                compare("EVENT_QUOTE_PLUS_FEES_IS_USER_PAYMENT",q+sum(fees),user)
                compare("USER_LESS_FEES_VS_MIN_COST",user-sum(fees),a.gross(pre,b,"buy"))
            if lp is not None and fees[0] is not None:
                compare("LP_ADJUSTED_LESS_LP_FEE_TO_BASE",base_from_net(x,y,lp-fees[0]),b)
        else:
            gross=a.gross(pre,b,side)
            if gross is not None and None not in rates and user is not None:
                predicted=[d.ceil(gross*r,10000) for r in rates]
                sign=1 if side=="buy" else -1
                compare("STANDARD_PREDICTED_USER_QUOTE",gross+sign*sum(predicted),user)
                if None not in fees:
                    compare("STANDARD_OBSERVED_CORE_FEES",gross+sign*sum(fees),user)
                    cashback=d.raw(f,"cashback")
                    if cashback is not None:
                        compare("STANDARD_CORE_FEES_LESS_CASHBACK",gross+sign*sum(fees)-cashback,user)
    else:
        # Distinguish mayhem and other reserve interpretations before
        # considering a change to the existing canonical projection.
        ix=f.get("ix_name")
        fields={"mayhemMode":f.get("mayhem_mode"),"protocolFee":d.raw(f,"fee"),"creatorFee":d.raw(f,"creator_fee"),
                "legacySolAmount":d.raw(f,"sol_amount"),"quoteAmount":d.raw(f,"quote_amount"),
                "virtualSolReserves":d.raw(f,"virtual_sol_reserves"),"virtualQuoteReserves":d.raw(f,"virtual_quote_reserves"),
                "realSolReserves":d.raw(f,"real_sol_reserves"),"realQuoteReserves":d.raw(f,"real_quote_reserves")}
        if side=="buy" and ix in ("buy_exact_quote_in","buy_exact_sol_in","buy_exact_quote_in_v2","buy_exact_quote_in_v3","multi_hop_swap"):
            compare("DOCUMENTED_NET_MINUS_ONE_TO_BASE",base_from_net(x,y,q),b)
        else:
            compare("REPORTED_POST_STATE_RECONSTRUCTED_GROSS",a.gross(pre,b,side),q)
            compare("REPORTED_STATE_AS_PRE_HYPOTHESIS",a.gross(post,b,side),q)
        if fields["legacySolAmount"] is not None:
            compare("LEGACY_SOL_AMOUNT_VS_QUOTE",fields["legacySolAmount"],q)
    return models,fields

def run(db,s):
    cursor=s["projectionCursor"];rid=s["canonicalRowid"];at=s["asOfMs"]
    if s["phase"]!="RUST.7A-C" or s["rules"]!="INTEGER_GROSS_V1" or s["lookbackMs"]!=300000:raise ValueError("unsupported snapshot")
    h=db.execute("SELECT sha256 FROM live.location WHERE id=?",(cursor,)).fetchone()
    if h is None:h=db.execute("SELECT sha256 FROM legacy.receipts WHERE id=?",(cursor,)).fetchone()
    if h is None or h[0]!=s["checkpointHash"] or db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]<cursor:raise ValueError("snapshot hash mismatch")
    if db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]<rid:raise ValueError("snapshot row watermark unavailable")
    groups={};baseline=collections.Counter();n=0
    for key,receipt,kind,quote,side,b,q,chain,body in db.execute("""SELECT t.key,t.receipt_id,t.price_kind,t.quote_symbol,t.side,t.base_raw,t.quote_raw,t.chain_at,e.body
       FROM trade t JOIN event e ON e.key=t.key WHERE t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
       ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 200001""",(at-300000,at,at,rid,cursor)):
        n+=1
        if n>200000:raise ValueError("row budget")
        f=json.loads(body)["fields"];b=int(b);q=int(q)
        st=a.state(f,kind,side,b,q)
        outcome=a.model(st[0],b,q,side)["classification"] if st else "RESERVE_EVIDENCE_UNAVAILABLE"
        baseline[kind+":"+outcome]+=1
        ix=f.get("ix_name") or ("ZERO_RECIPIENT_SELL" if f.get("protocol_fee_recipient")==d.ZERO else "UNSPECIFIED")
        mode=str(f.get("mayhem_mode")) if kind==a.CURVE else "NOT_APPLICABLE"
        k=(kind,quote,side,ix,mode,"EARLIER" if chain<=at-90000 else "LATER")
        g=groups.setdefault(k,{"rows":0,"baseline":collections.Counter(),"models":collections.defaultdict(collections.Counter),"examples":[]})
        g["rows"]+=1;g["baseline"][outcome]+=1
        models,fields=trade_models(f,kind,side,b,q)
        for name,result in models.items():g["models"][name][result]+=1
        if outcome=="GROSS_MISMATCH" and len(g["examples"])<2:
            g["examples"].append({"eventKey":key,"receiptId":receipt,"baseRaw":str(b),"quoteRaw":str(q),
                "reserveFields":None if st is None else a.layout(st[0]),"nativeFields":fields,"results":models})
    if n!=s["tradeRows"] or dict(baseline)!=s["historicalGrossCounts"]:raise ValueError("original population mismatch")
    return {"phase":"RUST.7D.2","passed":n>0,"tradeRowsCompared":n,"projectionCursor":cursor,"asOfMs":at,
        "historicalGrossCounts":dict(baseline),"groups":[dict(zip(("priceKind","quoteSymbol","side","instruction","mayhemMode","timeCohort"),k))|g for k,g in sorted(groups.items())],
        "executionReady":False,"feeScheduleVerified":False,"coverageComplete":False,
        "limitations":["Candidate input fields are compared separately; no per-row model selection or promotion.",
        "Observed fee rates are not independently recovered pre-trade fee configuration.",
        "Curve prior reconstruction uses observed trade amounts; not independent account-state proof.",
        "Multi-hop legs are not end-to-end wallet payments. Raw vault balance is not verified spendable liquidity.",
        "Historical sample only; no transaction simulation, no live trades, no new RPC calls."]}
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
    # Print concise aggregated cohorts; retain individual witnesses in file.
    totals={}
    for g in report["groups"]:
        k=(g["priceKind"],g["side"],g["instruction"],g["mayhemMode"])
        v=totals.setdefault(k,{"rows":0,"baseline":collections.Counter(),"models":collections.defaultdict(collections.Counter)})
        v["rows"]+=g["rows"];v["baseline"].update(g["baseline"])
        for name,c in g["models"].items():v["models"][name].update(c)
    print(json.dumps({k:v for k,v in report.items() if k!="groups"}|{"cohorts":[dict(zip(("priceKind","side","instruction","mayhemMode"),k))|v for k,v in sorted(totals.items())]},indent=2))
    return 0 if report["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
