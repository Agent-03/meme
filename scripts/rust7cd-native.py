#!/usr/bin/env python3
"""RUST.7CD-R1 native instruction/transfer witnesses from retained archive only."""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import contextlib
import subprocess
spec=importlib.util.spec_from_file_location("repair",Path(__file__).with_name("rust7cd-repair.py"))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);a=m.a;d=m.d
AMM="pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
TOKEN_PROGRAMS={"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}
CPI=bytes.fromhex("e445a52e51cb9a1d")
ALPHABET="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
NAMES=("buy","buy_v2","buy_exact_quote_in","buy_exact_quote_in_v2","sell","sell_v2","multi_hop_swap")
IX={hashlib.sha256(("global:"+n).encode()).digest()[:8]:n for n in NAMES}
def decode(s):
    if not isinstance(s,str) or len(s)>20000:return b""
    n=0
    try:
        for c in s:n=n*58+ALPHABET.index(c)
    except ValueError:return b""
    return b"\0"*(len(s)-len(s.lstrip("1")))+n.to_bytes((n.bit_length()+7)//8,"big")
def invocation(ix,outer,index,height):
    payload=decode(ix.get("data")) if ix.get("programId")==AMM else b""
    return {"ix":ix,"outer":outer,"index":index,"height":height,"payload":payload,"name":IX.get(payload[:8])}
def flatten(tx):
    top=tx.get("transaction",{}).get("message",{}).get("instructions",[])
    groups=tx.get("meta",{}).get("innerInstructions")
    if not isinstance(top,list) or not isinstance(groups,list):return None
    by={}
    for g in groups:
        if g.get("index") in by:return None
        by[g.get("index")]=g.get("instructions",[])
    out=[]
    for i,ix in enumerate(top):
        out.append(invocation(ix,i,-1,1))
        for j,x in enumerate(by.get(i,[])):
            out.append(invocation(x,i,j,x.get("stackHeight")))
    return out
def scope(seq,event):
    i=seq.index(event);h=event["height"]
    if not isinstance(h,int) or h<2:return None
    # Immediate parent invocation: last instruction at height h-1 in same top-level group,
    # with no intervening exit at a lower stack height. Never infer from nearest AMM alone.
    parent=None
    for j in range(i-1,-1,-1):
        x=seq[j]
        if x["outer"]!=event["outer"] or not isinstance(x["height"],int):return None
        if x["height"]<h:
            if x["height"]!=h-1 or x["ix"].get("programId")!=AMM or x["name"] not in NAMES:return None
            parent=j;break
    if parent is None:return None
    end=parent+1
    while end<len(seq) and seq[end]["outer"]==event["outer"]:
        hh=seq[end]["height"]
        if not isinstance(hh,int):return None
        if hh<=seq[parent]["height"]:break
        end+=1
    if not parent<i<end:return None
    return seq[parent],seq[parent+1:end]
def transfers(rows,account):
    debit=credit=0;records=[];unparsed=0
    for x in rows:
        ix=x["ix"]
        if ix.get("programId") not in TOKEN_PROGRAMS:continue
        p=ix.get("parsed")
        if not isinstance(p,dict):
            if account in (ix.get("accounts") or []):unparsed+=1
            continue
        info=p.get("info",{})
        src=info.get("source");dst=info.get("destination")
        if account not in (src,dst):continue
        if p.get("type") not in ("transfer","transferChecked","transferCheckedWithFee"):
            unparsed+=1;continue
        amount=info.get("amount",info.get("tokenAmount",{}).get("amount"))
        try:n=int(amount)
        except (ValueError,TypeError):unparsed+=1;continue
        if n<0 or not a.bounded(n):unparsed+=1;continue
        if src==account:debit+=n
        if dst==account:credit+=n
        records.append({"source":src,"destination":dst,"amountRaw":str(n),"type":p["type"],
                        "outerIndex":x["outer"],"innerIndex":x["index"],"feeEvidence":info.get("feeAmount")})
    return {"account":account,"debitRaw":str(debit),"creditRaw":str(credit),"nominalNetDebitRaw":str(debit-credit),
            "unparsedTouchingInstructions":unparsed,"transfers":records,"spendableBalanceVerified":False}
def inspect(w,tx):
    if tx.get("slot")!=w["slot"] or tx.get("transaction",{}).get("signatures",[None])[0]!=w["signature"] or tx.get("meta",{}).get("err",1) is not None:
        return {"status":"IDENTITY_OR_SUCCESS_UNVERIFIED"}
    seq=flatten(tx)
    if seq is None:return {"status":"INNER_INSTRUCTIONS_UNAVAILABLE"}
    try:payload=CPI+bytes.fromhex(w["nativeEventPayload"])
    except (TypeError,ValueError):return {"status":"EVENT_PAYLOAD_UNAVAILABLE"}
    events=[x for x in seq if x["payload"]==payload]
    if len(events)!=1:return {"status":"EVENT_OCCURRENCE_UNVERIFIED","matchingCpiCount":len(events)}
    link=scope(seq,events[0])
    if link is None:return {"status":"INVOCATION_SCOPE_UNVERIFIED"}
    parent,rows=link;f=w["fields"];accounts=parent["ix"].get("accounts") or [];data=parent["payload"]
    # First 9 accounts are common to v1/v2 direct swaps. Multi-hop does not use this layout.
    if parent["name"]=="multi_hop_swap" or len(data)<24 or len(accounts)<9 or accounts[0]!=f.get("pool") or accounts[1]!=f.get("user") or accounts[5]!=f.get("user_base_token_account") or accounts[6]!=f.get("user_quote_token_account"):
        return {"status":"DIRECT_SWAP_ARGUMENTS_UNVERIFIED","instruction":parent["name"]}
    args=[int.from_bytes(data[i:i+8],"little") for i in (8,16)]
    q=transfers(rows,accounts[6]);b=transfers(rows,accounts[5]);r=tuple(map(int,w["reserveState"]))
    target=int(w["baseRaw"]);out={"status":"SCOPED_NATIVE_INSTRUCTION","instruction":parent["name"],"outerIndex":parent["outer"],
        "innerIndex":parent["index"],"arg0Raw":str(args[0]),"arg1Raw":str(args[1]),"userQuoteTransfers":q,"userBaseTransfers":b,
        "poolQuoteTransfers":transfers(rows,accounts[8]),"poolBaseTransfers":transfers(rows,accounts[7]),"nativeBudgetModels":{}}
    if parent["name"] in ("buy_exact_quote_in","buy_exact_quote_in_v2"):
        out["nativeBudgetMatchesEventFields"]={k:args[0]==v for k,v in (("quote_amount_in",int(w["eventQuoteRaw"])),("max_quote_amount_in",d.raw(f,"max_quote_amount_in")),("user_quote_amount_in",d.raw(f,"user_quote_amount_in")))}
        for name,rate in (("REPORTED_RATES",m.rates(f)),("CREATOR_EXEMPT",m.rates(f,True))):
            z=m.split(args[0],rate)
            if z is None:continue
            for minus in (True,False):
                p=m.base(r,z[2],minus)
                out["nativeBudgetModels"][name+(":MINUS_ONE" if minus else ":NO_MINUS_ONE")]={"baseRaw":a.decimal(p),"matchesObserved":p==target,
                    "feeMatches":[str(v)==f.get(k) for v,k in zip(z[1],m.FEES)],"netRaw":str(z[2])}
    out["eventPaymentMatchesNominalUserTransfer"]=None
    if q["transfers"] and not q["unparsedTouchingInstructions"]:
        observed=int(q["nominalNetDebitRaw"])*(1 if w["side"]=="buy" else -1)
        reported=d.raw(f,"user_quote_amount_in" if w["side"]=="buy" else "user_quote_amount_out")
        out["eventPaymentMatchesNominalUserTransfer"]=reported==observed
        out["eventPaymentRaw"]=a.decimal(reported);out["nominalUserPaymentRaw"]=str(observed)
        out["paymentCandidateTransferMatches"]={k:v is not None and int(v)==observed for k,v in w["predictions"].items()} if w["kind"]=="STANDARD_PAYMENT" else {}
    return out
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--repair",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output-dir",type=Path,required=True)
    args=p.parse_args()
    if args.output_dir.exists() or args.output_dir.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    v=json.loads(args.repair.read_text())
    if not v["baselineReproduced"] or len(v["exceptions"])!=39:raise ValueError("original cohort not reproduced")
    rows=v["exceptions"]+v["controls"]
    sigs=sorted({w["signature"] for w in rows})
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-live-locator-v1.sqlite"),uri=True)) as db:
        first=db.execute("SELECT min(id) FROM location").fetchone()[0]
    after=max(first-1,min(w["receiptId"] for w in rows)-1)
    through=v["projectionCursor"]
    if through-after>500000 or after>=through:raise ValueError("archive span outside bounded live replay")
    args.output_dir.mkdir(parents=True)
    manifest=args.output_dir/"signatures.json";manifest.write_text(json.dumps(sigs))
    exe=Path(__file__).resolve().parent.parent/"target/release/meme-amm-witness"
    raw=args.output_dir/"transactions.jsonl"
    with raw.open("x") as f:subprocess.run([str(exe),str(args.directory),str(after),str(through),str(manifest)],stdout=f,check=True)
    txs={};summary=None
    with raw.open() as f:
        for line in f:
            z=json.loads(line)
            if z["type"]=="SUMMARY":summary=z
            else:txs[z["signature"]]=z
    if summary is None or summary["receiptsScanned"]!=through-after:raise ValueError("incomplete replay")
    results=[];counts=collections.Counter()
    for w in rows:
        rec=txs.get(w["signature"]);z=inspect(w,rec["transaction"]) if rec else {"status":"FULL_TRANSACTION_NOT_RETAINED"}
        role="CONTROL" if w["baselineStatus"]=="EXACT" else w["kind"]
        counts[role+":"+z["status"]]+=1
        results.append({"eventKey":w["eventKey"],"signature":w["signature"],"role":role,"archiveReceiptId":rec["receiptId"] if rec else None,"inspection":z})
    report={"phase":"RUST.7CD-R1-NATIVE-WITNESSES","archiveReplay":summary,"counts":dict(counts),"results":results,
      "repairVerified":False,"coverageComplete":False,"executionReady":False,
      "limitations":["Exact event CPI payload and parent stack scope required; no guess based on nearest instruction or transaction-wide wallet balances.",
      "Parsed token transfer amounts are nominal instruction amounts, not independently verified spendable balance deltas; transfer fees may differ.",
      "Absent transaction details remain unresolved; no RPC requests made."]}
    (args.output_dir/"summary.json").write_text(json.dumps(report,indent=2))
    print(json.dumps({k:x for k,x in report.items() if k!="results"},indent=2))
if __name__=="__main__":main()
