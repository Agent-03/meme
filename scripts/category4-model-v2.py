"""New scoped retained multi-hop candidate; original frozen model untouched."""
import importlib.util
from pathlib import Path
spec=importlib.util.spec_from_file_location("original",Path(__file__).with_name("rust7i-counter-replay.py"))
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
def trade_step(name,slot,key,fields,t,native_parent=None):
    if native_parent is not None:
        if fields.get("ix_name") not in (None,native_parent):return None
        f=fields|{"ix_name":native_parent}
    else:f=fields
    old=r.trade_step(name,slot,key,f,t)
    if old is not None:return old
    # Public SWEEP_FEES.md: multi-hop swaps retain protocol and creator fees
    # and pay the buyback part immediately. Require independently scoped CPI
    # parent; do not identify a route by fitting a reserve residual.
    if native_parent!="multi_hop_swap" or name not in ("BuyEvent","SellEvent") or t is None:return None
    mint,pair,quote,side,b,q=t
    if side!=("buy" if name=="BuyEvent" else "sell") or pair!=f.get("pool") or f.get("protocol_fee_recipient")!=r.inv.ZERO:return None
    if f.get("protocol_fee_recipient_token_account")!=r.inv.ZERO or any(r.r.d.raw(f,k)!=0 for k in ("cashback","holder_rewards")):return None
    b=r.m.u64(b);q=r.m.u64(q)
    st=r.r.a.state(f,r.r.a.AMM,side,b,q)
    if st is None:return None
    w={"fields":f,"reserveState":list(map(str,st[0])),"baseRaw":str(b),"eventQuoteRaw":str(q),"side":side,
       "kind":"EXACT_INPUT" if side=="buy" else "SELL"}
    v,checks=r.r.evaluate(w,r.r.calculate)
    if not all(checks.values()):return None
    lp,protocol,creator,cashback=v["fees"];bb=r.r.d.raw(f,"buyback_fee")
    if bb is None or not 0<=bb<=protocol or cashback:return None
    x,y,_,rq=st[0]
    return {"kind":"TRADE","slot":slot,"key":key,"mint":mint,"quoteSymbol":quote,"creatorIdentity":f.get("coin_creator"),
        "preBase":x,"preRawQuote":rq,"reportedOffset":y-rq,"reportedCreatorCounter":r.r.d.raw(f,"creator_fee_unclaimed"),
        "baseDelta":-b if side=="buy" else b,"quoteDelta":v["payment"]-bb if side=="buy" else -(v["payment"]+bb),
        "protocolDelta":protocol-bb,"creatorDelta":creator,"side":side,"instruction":native_parent,
        "recipientDefault":True,"boost":f.get("can_boost"),"candidateRoute":"NATIVE_SCOPED_DOCUMENTED_RETAINED_MULTIHOP"}
