#!/usr/bin/env python3
"""RUST.7CD-R1.3B.1: cached native accounting and routing candidate.
Never substitutes absent token balances with zero without lifecycle evidence.
Not full wallet/WSOL accounting or executable liquidity approval.
"""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import subprocess
import time

HERE=Path(__file__).resolve().parent
PARENT="21aa6d855f02b40f367371cf891d4441906b4c01"
spec=importlib.util.spec_from_file_location("qualified",HERE/"rust7cd-qualified-native.py")
q=importlib.util.module_from_spec(spec);spec.loader.exec_module(q)
r=q.r;h=q.h;n=q.native;rpc=q.rpc
WSOL="So11111111111111111111111111111111111111112"
USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
ZERO=h.d.ZERO
PHASE="RUST.7CD-R1.3B.1"

def operations(seq,account):
    out=[]
    for x in seq:
        ix=x["ix"];p=ix.get("parsed");info=p.get("info",{}) if isinstance(p,dict) else {}
        if account in info.values() or account in (ix.get("accounts") or []):
            out.append({"outer":x["outer"],"inner":x["index"],"height":x["height"],"program":ix.get("programId"),
                        "type":p.get("type") if isinstance(p,dict) else None,"info":info})
    return out

def account_evidence(tx,seq,account,scoped,expected_mint):
    meta=tx["meta"];keys=[k.get("pubkey") if isinstance(k,dict) else k for k in tx["transaction"]["message"]["accountKeys"]]
    if keys.count(account)!=1:return {"status":"ACCOUNT_INDEX_UNVERIFIED","passed":False}
    idx=keys.index(account)
    pre=[v for v in meta.get("preTokenBalances",[]) if v["accountIndex"]==idx]
    post=[v for v in meta.get("postTokenBalances",[]) if v["accountIndex"]==idx]
    ops=operations(seq,account)
    transfer=n.transfers(seq,account)
    init=[x for x in ops if x["program"] in n.TOKEN_PROGRAMS and x["type"] in ("initializeAccount","initializeAccount2","initializeAccount3") and x["info"].get("account")==account]
    close=[x for x in ops if x["program"] in n.TOKEN_PROGRAMS and x["type"]=="closeAccount" and x["info"].get("account")==account]
    sync=[x for x in ops if x["program"] in n.TOKEN_PROGRAMS and x["type"]=="syncNative"]
    mint_evidence={x.get("mint") for x in pre+post}|{x["info"].get("mint") for x in init}
    mint_evidence|={x["info"].get("mint") for x in ops if x["program"] in n.TOKEN_PROGRAMS and x["type"]=="transferChecked" and account in (x["info"].get("source"),x["info"].get("destination"))}
    mint_evidence.discard(None)
    mint_ok=mint_evidence=={expected_mint}
    whole=int(transfer["nominalNetDebitRaw"])
    scoped_debit=int(scoped["nominalNetDebitRaw"])
    pre_lamports=meta["preBalances"][idx];post_lamports=meta["postBalances"][idx]
    # Whole-transaction transfer checks are distinct from individual swap scope.
    # Unknown token instructions touching this account fail closed.
    allowed={"transfer","transferChecked","initializeAccount","initializeAccount2","initializeAccount3","initializeImmutableOwner"}
    token_ops=[x for x in ops if x["program"] in n.TOKEN_PROGRAMS]
    simple=all(x["type"] in allowed for x in token_ops) and all(x["feeEvidence"] is None and x["type"]!="transferCheckedWithFee" for x in transfer["transfers"])
    delta=h.balance_delta(tx,account)
    status="UNRESOLVED"
    if mint_ok and simple and not init and not close and not sync and delta is not None and int(delta["netDebitRaw"])==whole:
        status="STABLE_WHOLE_TRANSACTION_RECONCILED"
    elif mint_ok and simple and expected_mint!=WSOL and not pre and len(post)==1 and len(init)==1 and not close and pre_lamports==0:
        # Require all token transfers after initialization, and exact post balance.
        pos=lambda x:(x["outer"],x["inner"])
        tpos=[pos(x) for x in token_ops if x["type"] in ("transfer","transferChecked")]
        if all(p>pos(init[0]) for p in tpos) and post[0].get("owner")==init[0]["info"].get("owner") and -whole==int(post[0]["uiTokenAmount"]["amount"]):
            status="NEW_NONNATIVE_ACCOUNT_RECONCILED"
    elif mint_ok and expected_mint==WSOL and not pre and not post and init and close and pre_lamports==post_lamports==0:
        status="EPHEMERAL_WSOL_LIFECYCLE_OBSERVED"
    elif mint_ok and expected_mint==WSOL and (init or close or sync):
        status="WSOL_FUNDING_OR_CLOSURE_REQUIRES_LAMPORT_LEDGER"
    return {"status":status,"passed":status in ("STABLE_WHOLE_TRANSACTION_RECONCILED","NEW_NONNATIVE_ACCOUNT_RECONCILED"),
            "mintVerified":mint_ok,"mintEvidence":sorted(mint_evidence),"scopedDebit":scoped_debit,
            "wholeTransferDebit":whole,"outsideScopeTransferDebit":whole-scoped_debit,
            "preTokenBalances":pre,"postTokenBalances":post,"preLamports":pre_lamports,"postLamports":post_lamports,
            "operations":ops,"lamportLifecycleFullyVerified":False if expected_mint==WSOL and (init or close or sync) else None}

def routing(f,v,side,instruction):
    lp,protocol,creator,cashback=v["fees"]
    buyback=h.d.raw(f,"buyback_fee")
    if buyback is None or buyback>protocol:return None
    if f.get("protocol_fee_recipient")==ZERO:
        # Observed development cases: default v2, no cashback.
        if not instruction.endswith("_v2") or cashback!=0:return None
        return v["payment"]-buyback if side=="buy" else v["payment"]+buyback
    if not f.get("protocol_fee_recipient"):return None
    return v["gross"]+lp if side=="buy" else v["gross"]-lp

def direct(w,tx):
    old=h.inspect(w,tx)
    z=old["inspection"]
    if z["status"]!="SCOPED_NATIVE_INSTRUCTION":return {"status":z["status"],"routingExact":False}
    v,math=r.evaluate(w,r.calculate)
    if v is None:return {"status":"MATH_UNAVAILABLE","routingExact":False}
    expected=routing(w["fields"],v,w["side"],z["instruction"])
    observed=int(z["poolQuoteTransfers"]["nominalNetDebitRaw"])*(-1 if w["side"]=="buy" else 1)
    seq=n.flatten(tx);accounts={}
    quote={"SOL":WSOL,"USDC":USDC}.get(w["quoteSymbol"])
    for name in ("userBaseTransfers","userQuoteTransfers","poolBaseTransfers","poolQuoteTransfers"):
        t=z[name];mint=w["mint"] if "Base" in name else quote
        accounts[name]=account_evidence(tx,seq,t["account"],t,mint)
    scoped_checks={k:b for k,b in old["checks"].items() if not k.endswith(":balance") and k not in ("pairedMints","buyPoolRouting","sellPoolDebit")}
    return {"status":"DIRECT_ACCOUNTING_CANDIDATE","scopedChecks":scoped_checks,"scopedPassed":all(scoped_checks.values()) and all(math.values()),
            "routingExpected":expected,"routingObserved":observed,"routingExact":expected==observed and expected is not None,
            "allMintsVerified":all(x["mintVerified"] for x in accounts.values()),"accounts":accounts,
            "fullAccountReconciliation":all(x["passed"] for x in accounts.values()),
            "feeRecipientAttributionVerified":False}

def multi(w,tx):
    z=q.multi_inspect(w,tx)
    if z["status"]!="SCOPED_MULTIHOP_FORENSICS":return {"status":z["status"],"localLegCandidatePassed":False}
    f=w["fields"];v,math=r.evaluate(w,r.calculate);p=z["parent"];acc=p["accounts"]
    data=bytes.fromhex(p["dataHex"]);quote={"SOL":WSOL,"USDC":USDC}.get(w["quoteSymbol"])
    # Candidate layout from two diagnostic examples, tested on all 12;
    # refuse other layouts instead of inferring from matching amounts.
    if v is None or len(acc)<26 or len(data)!=24:return {"status":"LAYOUT_UNAVAILABLE","localLegCandidatePassed":False}
    user,uq,pool,pb,pq,bd,bb=acc[0],acc[1],acc[18],acc[19],acc[20],acc[25],acc[6]
    checks={"math":all(math.values()),"layout":user==f.get("user") and uq==f.get("user_quote_token_account") and pool==f.get("pool") and acc[16]==w["mint"] and acc[17]==quote and len({uq,pb,pq,bd,bb})==5,
            "budgetArgument":int.from_bytes(data[8:16],"little")==v["budget"],
            "observedFeeCohort":f.get("protocol_fee_recipient")==ZERO and v["fees"][0]==v["fees"][2]==v["fees"][3]==0}
    buyback=h.d.raw(f,"buyback_fee")
    def matched(src,dst,auth,mint,amount,before):
        result=[]
        for i in z["scopedInstructions"]:
            pp=i["parsed"] or {};ii=pp.get("info",{})
            if i["programId"] in n.TOKEN_PROGRAMS and pp.get("type")=="transferChecked" and ii.get("source")==src and ii.get("destination")==dst and ii.get("authority")==auth and ii.get("mint")==mint and h.d.raw(ii.get("tokenAmount",{}),"amount")==amount and i["height"]==p["height"]+1 and ((i["innerIndex"]<z["event"]["innerIndex"])==before):
                result.append(i)
        return len(result)==1
    checks["quoteBudgetTransfer"]=matched(uq,pq,user,quote,v["budget"],True)
    checks["buybackTransfer"]=buyback is not None and matched(pq,bb,pool,quote,buyback,True)
    checks["baseLegTransfer"]=matched(pb,bd,pool,w["mint"],v["base"],False)
    seq=n.flatten(tx);link=n.scope(seq,[x for x in seq if x["payload"]==n.CPI+bytes.fromhex(w["nativeEventPayload"])][0]);_,children=link
    btrans=n.transfers(children,pb);qtrans=n.transfers(children,pq)
    expected_quote=v["budget"]-buyback if buyback is not None else None
    checks["poolBaseScoped"]=int(btrans["nominalNetDebitRaw"])==v["base"] and not btrans["unparsedTouchingInstructions"]
    checks["poolQuoteScoped"]=expected_quote is not None and int(qtrans["nominalNetDebitRaw"])==-expected_quote and not qtrans["unparsedTouchingInstructions"]
    ba=account_evidence(tx,seq,pb,btrans,w["mint"]);qa=account_evidence(tx,seq,pq,qtrans,quote)
    checks["poolBalances"]=ba["passed"] and qa["passed"] and ba["outsideScopeTransferDebit"]==qa["outsideScopeTransferDebit"]==0
    return {"status":"MULTIHOP_LOCAL_LEG_CANDIDATE","checks":checks,"localLegCandidatePassed":all(checks.values()),
            "budget":v["budget"],"base":v["base"],"net":v["gross"],"buyback":buyback,
            "poolQuoteRetained":expected_quote,"poolBaseAccount":ba,"poolQuoteAccount":qa,
            "secondArgumentRaw":str(int.from_bytes(data[16:24],"little")),"endToEndRouteVerified":False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--native-dir",type=Path,required=True);p.add_argument("--qualified",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    source=HERE/"rust7cd-qualified-native.py"
    if source.read_bytes()!=subprocess.check_output(["git","show",PARENT+":scripts/"+source.name],cwd=HERE.parent):raise ValueError("native helper changed")
    manifest=q.plan(args)
    if manifest!=h.read_json(args.native_dir/"manifest.json"):raise ValueError("manifest mismatch")
    results=[];counts=collections.Counter();statuses=collections.Counter()
    for entry in manifest["selected"]:
        w=entry["witness"];role=entry["role"]
        cached=rpc.cache_read(args.native_dir/"transactions"/(w["signature"]+".json"),w["signature"],w["slot"])
        if cached is None:raise ValueError("missing cached transaction")
        z=direct(w,cached["transaction"]) if role=="DIRECT" else multi(w,cached["transaction"])
        counts[role+":total"]+=1
        for k in ("scopedPassed","routingExact","allMintsVerified","fullAccountReconciliation","localLegCandidatePassed"):
            if k in z:counts[role+":"+k]+=int(z[k])
        for name,a in z.get("accounts",{}).items():statuses[name+":"+a["status"]]+=1
        results.append({"role":role,"signature":w["signature"],"kind":w["kind"],"result":z})
    result={"phase":PHASE,"membershipSha256":manifest["membershipSha256"],"qualifiedSha256":manifest["qualifiedSha256"],
            "candidateAuditSha256":h.digest(Path(__file__).read_bytes()),"counts":dict(counts),"accountStatuses":dict(statuses),
            "nativeDirectVerified":False,"nativeMultiHopVerified":False,"holdoutVerified":False,"executionReady":False,"coverageComplete":False,"feeScheduleVerified":False,
            "results":results,"limitations":["Routing candidate qualified on development witnesses only; no prospective fee routing guarantee.",
              "Ephemeral WSOL requires independent ordered lamport/rent accounting; missing token balances are not zero.",
              "Multi-hop local leg candidate only; no end-to-end route or final user payment proof. No RPC."]}
    args.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(args.output,result)
    print(json.dumps({k:v for k,v in result.items() if k!="results"}|{"pending":[{"signature":x["signature"],"role":x["role"],"status":x["result"]["status"],
        "routingExpected":x["result"].get("routingExpected"),"routingObserved":x["result"].get("routingObserved"),
        "failedChecks":[k for k,v in x["result"].get("checks",{}).items() if not v]} for x in results if not x["result"].get("routingExact",x["result"].get("localLegCandidatePassed",False))]},indent=2))
    return 0

if __name__=="__main__":raise SystemExit(main())
