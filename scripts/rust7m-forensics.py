#!/usr/bin/env python3
"""Offline forensic audit of the 7M RPC probe; no additional RPC or quote promotion."""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import struct
import contextlib
spec=importlib.util.spec_from_file_location("probe",Path(__file__).with_name("rust7m-rpc-probe.py"))
p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
a=p.m.a
MAYHEM="MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e"
ROLES={"buy":["global","fee_recipient","mint","bonding_curve","associated_bonding_curve","associated_user","user","system_program","token_program","creator_vault","event_authority","program","global_volume_accumulator","user_volume_accumulator","fee_config","fee_program"],"buy_v2":["global","base_mint","quote_mint","base_token_program","quote_token_program","associated_token_program","fee_recipient","associated_quote_fee_recipient","buyback_fee_recipient","associated_quote_buyback_fee_recipient","bonding_curve","associated_base_bonding_curve","associated_quote_bonding_curve","user","associated_base_user","associated_quote_user","creator_vault","associated_creator_vault","sharing_config","global_volume_accumulator","user_volume_accumulator","associated_user_volume_accumulator","fee_config","fee_program","system_program","event_authority","program"],"sell":["global","fee_recipient","mint","bonding_curve","associated_bonding_curve","associated_user","user","system_program","creator_vault","token_program","event_authority","program","fee_config","fee_program"],"sell_v2":["global","base_mint","quote_mint","base_token_program","quote_token_program","associated_token_program","fee_recipient","associated_quote_fee_recipient","buyback_fee_recipient","associated_quote_buyback_fee_recipient","bonding_curve","associated_base_bonding_curve","associated_quote_bonding_curve","user","associated_base_user","associated_quote_user","creator_vault","associated_creator_vault","sharing_config","user_volume_accumulator","associated_user_volume_accumulator","fee_config","fee_program","system_program","event_authority","program"]}
IDL_BLOB="62c20458667fe0f1e86bebb683ecb39984dd60b0"
TRADE=bytes.fromhex("bddb7fd34ee661ee")
def decode_trade(payload):
    """Independent fixed-prefix reader plus known Borsh tail layouts."""
    if not payload.startswith(TRADE):raise ValueError("wrong discriminator")
    offset=8
    def take(n):
        nonlocal offset
        if n<0 or offset+n>len(payload):raise ValueError("truncated event")
        out=payload[offset:offset+n];offset+=n;return out
    def u():return str(int.from_bytes(take(8),"little"))
    def pk():return p.m.b58(take(32))
    def boolean():
        v=take(1)[0]
        if v>1:raise ValueError("invalid boolean")
        return bool(v)
    def string():
        n=int.from_bytes(take(4),"little")
        if n>256:raise ValueError("string too long")
        return take(n).decode()
    f={"mint":pk(),"sol_amount":u(),"token_amount":u(),"is_buy":boolean(),"user":pk(),
       "timestamp":str(int.from_bytes(take(8),"little",signed=True))}
    for k in ("virtual_sol_reserves","virtual_token_reserves","real_sol_reserves","real_token_reserves"):f[k]=u()
    f["fee_recipient"]=pk();f["fee_basis_points"]=u();f["fee"]=u();f["creator"]=pk()
    f["creator_fee_basis_points"]=u();f["creator_fee"]=u();f["track_volume"]=boolean()
    for k in ("total_unclaimed_tokens","total_claimed_tokens","current_sol_volume"):f[k]=u()
    f["last_update_timestamp"]=str(int.from_bytes(take(8),"little",signed=True))
    f["ix_name"]=string();f["mayhem_mode"]=boolean()
    for k in ("cashback_fee_basis_points","cashback","buyback_fee_basis_points","buyback_fee"):f[k]=u()
    n=int.from_bytes(take(4),"little")
    if n>256:raise ValueError("shareholder count")
    f["shareholders"]=[{"address":pk(),"share_bps":int.from_bytes(take(2),"little")} for _ in range(n)]
    f["quote_mint"]=pk()
    for k in ("quote_amount","virtual_quote_reserves","real_quote_reserves","holder_rewards_bps","holder_rewards"):f[k]=u()
    # The three pinned schemas have 0, 8 or 24 bytes beyond holder_rewards.
    remain=len(payload)-offset
    if remain in (8,24):f["creator_fee_unclaimed"]=u()
    if remain==24:f["quote_transfer_fee"]=u();f["block0_fee"]=u()
    if remain not in (0,8,24):raise ValueError("unknown event tail length "+str(remain))
    return f
def accounts(tx):
    msg=tx["transaction"]["message"]
    keys=[v if isinstance(v,str) else v["pubkey"] for v in msg["accountKeys"]]
    meta=tx["meta"]
    if len(keys)!=len(meta["preBalances"]) or len(keys)!=len(meta["postBalances"]):raise ValueError("account index mismatch")
    if len(set(keys))!=len(keys):raise ValueError("duplicate account key")
    balances={k:{"lamportDeltaRaw":str(meta["postBalances"][i]-meta["preBalances"][i])} for i,k in enumerate(keys)}
    sides=[]
    for name in ("preTokenBalances","postTokenBalances"):
        records={}
        for v in meta.get(name) or []:
            i=v["accountIndex"]
            if i in records or not 0<=i<len(keys):raise ValueError("token balance index mismatch")
            records[i]=(v["mint"],int(v["uiTokenAmount"]["amount"]))
        sides.append(records)
    pre,post=sides
    for i in pre.keys()|post.keys():
        # Missing token balances are not assumed zero (account creation/closure
        # and historical recording availability are distinct).
        x=pre.get(i);y=post.get(i)
        balances[keys[i]]["tokenBalance"]= {"pre":None if x is None else [x[0],str(x[1])],
            "post":None if y is None else [y[0],str(y[1])],
            "deltaRaw":str(y[1]-x[1]) if x is not None and y is not None and x[0]==y[0] else None}
    return balances
def inspect(tx,w,f):
    if p.inspect(tx,w)["status"]!="SUCCESS":raise ValueError("transaction identity or success mismatch")
    instructions=[];pump_trades=[];events=[];unknown_layouts=[]
    def scan(ix,outer,inner):
        program=ix.get("programId");raw=p.b58decode(ix.get("data"))
        if program==MAYHEM:
            instructions.append({"outer":outer,"inner":inner,"stackHeight":ix.get("stackHeight"),
                "dataHex":None if raw is None else raw.hex(),"accounts":ix.get("accounts"),"parsed":ix.get("parsed")})
        if program!=p.PUMP or raw is None or len(raw)<8:return
        if raw.startswith(p.CPI+TRADE):
            try:events.append((decode_trade(raw[8:]),raw[8:].hex(),outer,inner))
            except (ValueError,UnicodeError) as e:unknown_layouts.append(str(e))
        elif raw[:8].hex() in p.IX:
            name=p.IX[raw[:8].hex()]
            if name in ROLES:
                ac=ix.get("accounts") or []
                if len(ac)<len(ROLES[name]) or len(raw)<24:
                    pump_trades.append({"name":name,"layoutAvailable":False,"outer":outer,"inner":inner});return
                pump_trades.append({"name":name,"layoutAvailable":True,"outer":outer,"inner":inner,"stackHeight":ix.get("stackHeight"),
                    "amountArgumentRaw":str(int.from_bytes(raw[8:16],"little")),
                    "quoteLimitArgumentRaw":str(int.from_bytes(raw[16:24],"little")),
                    "remainingDataHex":raw[24:].hex(),"roles":dict(zip(ROLES[name],ac))})
    for i,ix in enumerate(tx["transaction"]["message"].get("instructions") or []):scan(ix,i,None)
    for g in tx["meta"].get("innerInstructions") or []:
        for i,ix in enumerate(g.get("instructions") or []):scan(ix,g["index"],i)
    candidates=[e for e in events if e[0]["mint"]==w["mint"] and e[0]["user"]==w["user"] and e[0]["is_buy"]==(w["side"]=="buy") and e[0]["token_amount"]==w["baseRaw"]]
    trade_candidates=[t for t in pump_trades if t["layoutAvailable"] and t["roles"].get("mint",t["roles"].get("base_mint"))==w["mint"] and t["roles"].get("user")==w["user"]]
    result={"eventKey":w["eventKey"],"signature":w["signature"],"slot":w["slot"],"mint":w["mint"],"quoteSymbol":w["quoteSymbol"],"side":w["side"],
        "cohort":p.classify(w),"prior":w["prior"],"post":w["post"],"residualRaw":w["residualRaw"],"baseRaw":w["baseRaw"],"quoteRaw":w["quoteRaw"],
        "mayhemInstructions":instructions,"pumpTradeCandidates":trade_candidates,"nativeTradeCandidates":len(candidates),"unknownLayouts":unknown_layouts,
        "transactionFeeRaw":str(tx["meta"]["fee"])}
    if len(candidates)==1:
        decoded,hexdata,outer,inner=candidates[0]
        fields=("mint","user","is_buy","token_amount","sol_amount","quote_amount","quote_mint","virtual_sol_reserves","virtual_token_reserves",
                "real_sol_reserves","real_token_reserves","virtual_quote_reserves","real_quote_reserves","fee","creator_fee","fee_basis_points","creator_fee_basis_points","ix_name","mayhem_mode")
        diff={k:{"native":decoded[k],"canonical":f.get(k)} for k in fields if decoded[k]!=f.get(k)}
        result.update({"nativeTradePayloadHex":hexdata,"nativeEventPosition":[outer,inner],"nativeFields":{k:decoded[k] for k in fields},"canonicalDifferences":diff})
    if len(trade_candidates)==1:
        t=trade_candidates[0];balances=accounts(tx);roles=t["roles"];deltas={}
        for role in ("bonding_curve","associated_bonding_curve","associated_base_bonding_curve","associated_quote_bonding_curve","user","associated_user","associated_base_user","associated_quote_user"):
            if role in roles:deltas[role]={"address":roles[role],**balances.get(roles[role],{})}
        result["accountDeltas"]=deltas
        sign=1 if w["side"]=="buy" else -1
        expected_base=-sign*int(w["baseRaw"]);expected_quote=sign*int(w["quoteRaw"])
        base=deltas.get("associated_bonding_curve",deltas.get("associated_base_bonding_curve",{})).get("tokenBalance",{})
        quote=deltas.get("associated_quote_bonding_curve",{}).get("tokenBalance",{})
        raw=base.get("deltaRaw");qr=deltas.get("bonding_curve",{}).get("lamportDeltaRaw") if w["quoteSymbol"]=="SOL" else quote.get("deltaRaw")
        result["balanceComparisons"]={"curveBaseDeltaMatches":None if raw is None else int(raw)==expected_base,
            "curveQuoteDeltaMatches":None if qr is None else int(qr)==expected_quote,"curveQuoteObservedDeltaRaw":qr}
    return result
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    parser.add_argument("--research",type=Path,required=True);parser.add_argument("--mayhem",type=Path,required=True)
    parser.add_argument("--probe",type=Path,required=True);parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):parser.error("unsafe output")
    items,s=a.read_report(args.research);m=json.loads(args.mayhem.read_text());probe=json.loads((args.probe/"summary.json").read_text())
    if m["phase"]!="RUST.7M.1-2" or not m["passed"] or probe["phase"]!="RUST.7M.4-RPC" or probe["idlBlob"]!=IDL_BLOB or (m["projectionCursor"],m["asOfMs"],m["tradeRowsCompared"])!=(s["projectionCursor"],s["asOfMs"],s["tradeRows"]) or probe["sourceCursor"]!=s["projectionCursor"]:raise ValueError("source anchor mismatch")
    bykey={w["eventKey"]:w for w in m["zeroFeeTransitionWitnesses"]}
    if len(bykey)!=len(m["zeroFeeTransitionWitnesses"]) or not 1<=len(probe["results"])<=24:raise ValueError("source population mismatch")
    rows=[];counts=collections.Counter();discs=collections.Counter()
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON");db.execute("BEGIN")
        if not a.verify(db,items,s)["passed"]:raise ValueError("original reserve source audit failed")
        for i,v in enumerate(probe["results"],1):
            if v.get("inspection",{}).get("status")!="SUCCESS":counts["unavailableProbe"]+=1;continue
            raw=(args.probe/f"transaction-{i:02d}.json").read_bytes()
            if hashlib.sha256(raw).hexdigest()!=v["transactionSha256"]:raise ValueError("transaction digest mismatch")
            w=dict(bykey[v["eventKey"]]);w["signature"]=v["signature"]
            dbrow=db.execute("SELECT e.signature,e.body,t.receipt_id,t.slot,t.wallet,t.mint,t.base_raw,t.quote_raw,t.side,t.quote_symbol FROM trade t JOIN event e ON e.key=t.key WHERE t.key=?",(w["eventKey"],)).fetchone()
            if dbrow is None or (dbrow[0],*dbrow[2:])!=(w["signature"],w["receiptId"],w["slot"],w["user"],w["mint"],w["baseRaw"],w["quoteRaw"],w["side"],w["quoteSymbol"]):raise ValueError("canonical witness mismatch")
            f=json.loads(dbrow[1])["fields"]
            result=inspect(json.loads(raw),w,f);rows.append(result)
            counts["transactionsAudited"]+=1
            if "canonicalDifferences" in result:
                counts["nativeEventCompared"]+=1;counts["canonicalExact" if not result["canonicalDifferences"] else "canonicalMismatch"]+=1
            else:counts["nativeEventUnavailableOrAmbiguous"]+=1
            for name,value in result.get("balanceComparisons",{}).items():
                if name.endswith("Matches"):counts[name+":"+str(value)]+=1
            for ix in result["mayhemInstructions"]:
                if ix["dataHex"] is not None:discs[ix["dataHex"][:16]]+=1
        db.rollback()
    report={"phase":"RUST.7M.4-FORENSICS","passed":bool(rows),"sourceCursor":s["projectionCursor"],"counts":dict(counts),
        "mayhemDiscriminatorCounts":dict(discs),"transactions":rows,"coverageComplete":False,"executionReady":False,"reserveAdjustmentVerified":False,
        "limitations":["Independent byte-level native event comparison uses pinned current and older tail layouts; unknown layouts are retained as unavailable.",
            "Balances are net transaction-wide changes, not individual instruction transfer proofs. SOL curve lamport delta may include other movements.",
            "Mayhem instruction bytes and accounts retained without assigning unverified names or semantics. No RPC or canonical changes."]}
    with args.output.open("x") as f:json.dump(report,f,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in report.items() if k!="transactions"},indent=2))
    return 0 if rows else 1
if __name__=="__main__":raise SystemExit(main())
