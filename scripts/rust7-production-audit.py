#!/usr/bin/env python3
"""Read-only independent live liquidity API snapshot parity."""
import argparse
import collections
import contextlib
from fractions import Fraction
import importlib.util
import json
from pathlib import Path
import sqlite3
import urllib.request
import urllib.parse
spec=importlib.util.spec_from_file_location("audit",Path(__file__).with_name("rust7ef-audit.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);a=m.a
AUTHORITY="BwWK17cbHxwWBKZkUYvzxLcNQ1YVyaFezduWbtm2de6s"
spec=importlib.util.spec_from_file_location("amm_candidate",Path(__file__).with_name("rust7cd-multihop-repair.py"))
amm=importlib.util.module_from_spec(spec);spec.loader.exec_module(amm)
def state(f,kind):
    try:
        if kind==a.CURVE:r=tuple(a.raw(f,k) for k in ("virtual_token_reserves","virtual_quote_reserves","real_token_reserves","real_quote_reserves"))
        elif kind==a.AMM:
            x=a.raw(f,"pool_base_token_reserves");q=a.raw(f,"pool_quote_token_reserves");v=int(f["virtual_quote_reserves"])
            if not -(2**127)<=v<2**127:return None
            r=(x,q+v,x,q)
        else:return None
        return r if a.bounded(*r) and r[0] and r[1] else None
    except (KeyError,ValueError,TypeError):return None
def agent(t):
    f=t["f"]
    return t["kind"]==a.CURVE and t["wallet"]==AUTHORITY and f.get("user")==AUTHORITY and f.get("mayhem_mode") is True and all(f.get(k)=="0" for k in ("fee","creator_fee","fee_basis_points","creator_fee_basis_points"))
def rates(t):
    f=t["f"];kind=t["kind"];wallet=t["wallet"]
    if kind==a.CURVE:
        if wallet==AUTHORITY or not wallet or f.get("user")!=wallet or type(f.get("mayhem_mode")) is not bool or f.get("quote_transfer_fee")!="0" or f.get("block0_fee")!="0":return None
        keys=("fee_basis_points","creator_fee_basis_points")
    elif kind==a.AMM:
        rr=amm.h.model.model_rates(f)
        return list(rr) if rr is not None else None
    else:return None
    try:r=[a.raw(f,k) for k in keys]
    except (KeyError,ValueError,TypeError):return None
    return r if sum(r)<=10000 and (kind!=a.CURVE or sum(r)>0) else None
def amm_observed(rows):
    counts=collections.Counter();totals={s:{"matchedTrades":0,"grossPricingQuoteRaw":0,"scopedPaymentRaw":0,"feeAmountsRaw":[0]*4} for s in ("buy","sell")}
    latest=None
    for t in rows:
        f=t["f"];side=t["side"];ix=f.get("ix_name");buy=side=="buy";st=state(f,a.AMM);rr=rates(t)
        v=None
        if buy and ix not in ("buy","buy_v2","buy_exact_quote_in","buy_exact_quote_in_v2","multi_hop_swap"):status="UNSUPPORTED_INSTRUCTION"
        elif st is None:status="RESERVES_UNAVAILABLE"
        elif rr is None:status="RATES_UNAVAILABLE"
        else:
            v=amm.calculate(f,st,int(t["base"]),int(t["amount"]),side)
            if v is None:status="MODEL_UNAVAILABLE"
            else:
                exact=buy and ix in ("buy_exact_quote_in","buy_exact_quote_in_v2","multi_hop_swap")
                gross=amm.d.raw(f,"user_quote_amount_in") if exact else int(t["amount"])
                pay=v["payment"] if exact else amm.d.raw(f,"user_quote_amount_in" if buy else "user_quote_amount_out")
                fees=amm.h.model.observed_fields(f)
                if gross is None or pay is None or None in fees:status="EVENT_FIELDS_UNAVAILABLE"
                elif v["base"]!=int(t["base"]) or v["gross"]!=gross or v["payment"]!=pay or v["fees"]!=fees:status="EVENT_MISMATCH"
                else:status="EXACT"
        counts[status]+=1
        econ=None
        if status=="EXACT":
            z=totals[side];z["matchedTrades"]+=1;z["grossPricingQuoteRaw"]+=v["gross"];z["scopedPaymentRaw"]+=v["payment"]
            z["feeAmountsRaw"]=[x+y for x,y in zip(z["feeAmountsRaw"],v["fees"])]
            econ={"baseRaw":str(v["base"]),"grossPricingQuoteRaw":str(v["gross"]),"scopedPaymentRaw":str(v["payment"]),"feeAmountsRaw":list(map(str,v["fees"]))}
        latest={"eventKey":t["key"],"status":status,"economics":econ}
    for z in totals.values():
        for k in ("grossPricingQuoteRaw","scopedPaymentRaw"):z[k]=str(z[k])
        z["feeAmountsRaw"]=list(map(str,z["feeAmountsRaw"]))
    return {"model":"RUST7CD_R1_3R_REPORTED_RATE_V1","scope":"HISTORICAL_EVENT_RECONCILIATION_ONLY","feeOrder":["lp","protocol","creator","cashback"],
            "counts":dict(counts),"observedTrades":len(rows),"allObservedEventsReconciled":counts["EXACT"]==len(rows),
            "buys":totals["buy"],"sells":totals["sell"],"latest":latest,"nativeFullTransactionVerified":False,
            "feeRecipientAttributionVerified":False,"feeScheduleVerified":False,"spendableQuoteVerified":False,"executionReady":False}

def verify(db,v,errors):
    def check(ok,k):
        if not ok:errors[k]+=1
    groups=collections.defaultdict(list)
    cols="key,pair,quote,kind,side,wallet,chain,received,slot,receipt,base,amount,body".split(",")
    for r in db.execute("""SELECT t.key,t.pair,t.quote_symbol,t.price_kind,t.side,t.wallet,t.chain_at,t.received,t.slot,t.receipt_id,t.base_raw,t.quote_raw,e.body FROM trade t JOIN event e ON e.key=t.key WHERE t.mint=? AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=? ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 20001""",(v["mint"],v["asOfMs"]-300000,v["asOfMs"],v["asOfMs"],v["canonicalRowid"],v["projectionCursor"])):
        t=dict(zip(cols,r));t["f"]=json.loads(t["body"])["fields"];groups[t["pair"],t["quote"],t["kind"]].append(t)
    check(v["scope"]=="OBSERVED_LIQUIDITY_INTELLIGENCE" and v["windowMs"]==300000 and v["rowsRead"]==sum(map(len,groups.values()))<=20000 and not v["executionReady"] and not v["coverageComplete"],"scope")
    h=db.execute("SELECT sha256 FROM live.location WHERE id=?",(v["projectionCursor"],)).fetchone()
    if h is None:h=db.execute("SELECT sha256 FROM legacy.receipts WHERE id=?",(v["projectionCursor"],)).fetchone()
    check(h is not None and h[0]==v["checkpointHash"],"checkpoint")
    seen=set();n=0;mayhem=0
    for e in v["series"]:
        k=(e["pair"],e["quoteSymbol"],e["priceKind"])
        if k not in groups or k in seen:errors["membership"]+=1;continue
        seen.add(k);rows=groups[k];last=rows[-1];f=last["f"];kind=k[2];r=state(f,kind)
        mayhem+=int(kind==a.CURVE and f.get("mayhem_mode") is True)
        check(e["latestEventKey"]==last["key"] and e["latestReceiptId"]==last["receipt"] and e["observedTrades"]==len(rows) and not e["executionReady"] and not e["spendableQuoteVerified"],"latest")
        check(e["mayhemMode"]==(f.get("mayhem_mode") if kind==a.CURVE and type(f.get("mayhem_mode")) is bool else None),"mode")
        rs=[state(t["f"],kind) for t in rows];bounds=[x[3] for x in rs if x is not None]
        check(e["reserveWitnessesMissing"]==rs.count(None),"missing")
        if bounds:
            check((e["firstQuoteBoundRaw"],e["peakQuoteBoundRaw"],e["minimumQuoteBoundRaw"])==tuple(map(str,(bounds[0],max(bounds),min(bounds)))),"boundHistory")
        if r:
            check(e["reserves"]==dict(zip(("effectiveBaseRaw","effectiveQuoteRaw","realBaseRaw","quoteBoundRaw"),map(str,r))),"reserves")
            x,y,rb,rq=r;lo=0;hi=min(a.MAX-x,a.MAX-rb)
            while lo<hi:
                mid=(lo+hi+1)//2
                if Fraction(y*mid,x+mid)<rq+1:lo=mid
                else:hi=mid-1
            cap=lo if a.gross(r,lo,"sell") is not None else 0
            check(e["grossSaleCapacityBaseRaw"]==str(cap) and e["grossSaleCapacityQuoteRaw"]==a.decimal(a.gross(r,cap,"sell")),"capacity")
            peak=max(bounds)
            check(e["quoteBoundDepletionFromObservedPeakBps"]==((peak-rq)*10000//peak if peak else None),"depletion")
        else:check(e["reserves"] is None and e["grossSaleCapacityBaseRaw"] is None and e["grossSaleCapacityQuoteRaw"] is None,"missingState")
        for label,subset in (("agentFlow",[t for t in rows if agent(t)]),("otherObservedFlow",[t for t in rows if t["wallet"] not in ("",AUTHORITY)]),("unclassifiedFlow",[t for t in rows if t["wallet"] in ("",AUTHORITY) and not agent(t)])):
            expected={}
            for side in ("buy","sell"):
                z=[t for t in subset if t["side"]==side]
                expected[side+"s"]=len(z);expected[side+"QuoteRaw"]=str(sum(int(t["amount"]) for t in z));expected[side+"BaseRaw"]=str(sum(int(t["base"]) for t in z))
            check(e[label]==expected,"flow")
        if kind==a.CURVE:
            comparable=decline=real_decline=follow=0;wallets=set();recent=None
            for i,t in enumerate(rows):
                if agent(t) and t["side"]=="buy":
                    if i>=2 and rs[i-2] and rs[i-1] and rows[i-2]["slot"]<rows[i-1]["slot"]<t["slot"]:
                        comparable+=1;r0,r1=rs[i-2:i]
                        decline+=Fraction(r1[1],r1[0])<Fraction(r0[1],r0[0]);real_decline+=r1[3]<r0[3]
                    recent=t
                elif t["side"]=="buy" and t["wallet"] not in ("",AUTHORITY) and recent and recent["slot"]<t["slot"] and 0<=t["chain"]-recent["chain"]<=30000:
                    follow+=1;wallets.add(t["wallet"])
            b=e["mayhemBooster"]
            check((b["firstObservedTradeIsAgent"],b["agentBuysWithComparablePriorTrend"],b["agentBuysAfterObservedMarkDecline"],b["agentBuysAfterObservedRealQuoteDecline"],b["otherBuysWithin30sAfterAgentBuy"],b["distinctOtherBuyersWithin30sAfterAgentBuy"])==(agent(rows[0]),comparable,decline,real_decline,follow,len(wallets)) and not b["causalityVerified"],"booster")
        else:check(e["mayhemBooster"] is None,"boosterScope")
        check(e.get("ammObservedEconomics")== (amm_observed(rows) if kind==a.AMM else None),"ammObservedEconomics")
        check(e.get("scenarioSemantics")=="STANDARD_BASE_AMOUNT_SAME_STATE_CONDITIONAL_REPORTED_RATES" and e.get("scenarioFeeModel")==("AMM_FOUR_COMPONENT_CREATOR_EXEMPT" if kind==a.AMM else "CURVE_TWO_COMPONENT"),"scenarioSemantics")
        ws=[]
        for side in ("buy","sell"):
            w=next((t for t in reversed(rows) if t["side"]==side and t["received"]<=last["received"] and t["receipt"]<=last["receipt"] and (t["slot"]<last["slot"] or t["key"]==last["key"]) and (kind!=a.CURVE or t["f"].get("mayhem_mode")==f.get("mayhem_mode")) and (kind!=a.AMM or isinstance(f.get("coin_creator"),str) and bool(f["coin_creator"]) and t["f"].get("coin_creator")==f["coin_creator"]) and rates(t) is not None),None)
            rr=rates(w) if w else None;ws.append(rr)
            check(e[side+"FeeWitness"]==({"eventKey":w["key"],"receiptId":w["receipt"],"slot":w["slot"],"ratesBps":rr} if w else None),"fees")
        eligible=r is not None and all(w is not None for w in ws) and k[1] in m.BUDGETS and (kind!=a.CURVE or f.get("quote_transfer_fee")=="0" and f.get("block0_fee")=="0")
        check([int(z["budgetRaw"]) for z in e["scenarios"]]==(m.BUDGETS[k[1]] if eligible else []),"budgets")
        if not eligible:continue
        for z in e["scenarios"]:
            n+=1;b=int(z["baseAmountRaw"]);budget=int(z["budgetRaw"])
            p=m.expected_buy(r,b,ws[0]);nxt=m.expected_buy(r,b+1,ws[0]);sale=m.expected_sell(r,b,ws[1])
            check(0<=b<=min(r[0]-1,r[2]) and (p is not None and p[1]<=budget if b else p is None),"budgetFeasible")
            check(nxt is None or nxt[1]>budget,"maximality")
            check((z["grossBuyRaw"],z["conditionalBuyCostRaw"])==(tuple(map(str,p)) if p else (None,None)),"buy")
            check((z["sameStateGrossSaleRaw"],z["sameStateNetSaleRaw"])==(tuple(map(str,sale)) if sale else (None,None)),"sell")
            check(z["unusedBudgetRaw"]==str(budget-(p[1] if p else 0)),"unused")
    check(seen==set(groups),"membership")
    return len(seen),mayhem,n
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True);p.add_argument("--tokens",type=int,default=12);args=p.parse_args()
    if not 2<=args.tokens<=20 or args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("invalid output or sample")
    errors=collections.Counter();total=mayhem=scenarios=0;observed=[]
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),));db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),));db.execute("PRAGMA query_only=ON")
        # Prefer recent observed agent tokens, then ordinary recent tokens.
        at=db.execute("SELECT coalesce(max(chain_at),0) FROM trade").fetchone()[0]
        agents=[r[0] for r in db.execute("SELECT mint FROM trade WHERE chain_at>? AND wallet=? AND price_kind=? GROUP BY mint ORDER BY max(chain_at) DESC LIMIT ?",(at-120000,AUTHORITY,a.CURVE,args.tokens//2))]
        others=[r[0] for r in db.execute("SELECT mint FROM trade WHERE chain_at>? AND wallet<>? GROUP BY mint ORDER BY max(chain_at) DESC LIMIT ?",(at-120000,AUTHORITY,args.tokens*2))]
        keys=list(dict.fromkeys(agents+others))[:args.tokens]
        for mint in keys:
            try:
                with urllib.request.urlopen("http://127.0.0.1:8788/api/mi/liquidity?"+urllib.parse.urlencode({"mint":mint}),timeout=15) as res:v=json.load(res)
                db.execute("BEGIN")
                try:t,mh,n=verify(db,v,errors)
                finally:db.rollback()
                total+=t;mayhem+=mh;scenarios+=n;observed.append(mint)
            except Exception as e:
                errors["queryOrAuditFailure"]+=1;print(type(e).__name__,str(e)[:200])
    out={"phase":"RUST.7-PRODUCTION-AUDIT","passed":not errors and total>0 and mayhem>0,"tokensRequested":len(keys),"tokensCompared":len(observed),"seriesCompared":total,"mayhemSeriesCompared":mayhem,"scenariosCompared":scenarios,"mismatchCounts":dict(errors),"coverageComplete":False,"executionReady":False,"limitations":["Bounded live snapshot comparison; no independent live fee schedule or executable quote verification.","No observed Mayhem means incomplete acceptance, not a pass."]}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps(out,indent=2));return 0 if out["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
