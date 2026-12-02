#!/usr/bin/env python3
"""C.14 offline LP user lifecycle and general pool-vault identity. Preserve C.13."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import time
import struct
from category4_c13_accounts import token_identity
from category4_c14_lifecycle import lifecycle
HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
e=load("amm","category4-independent-economics-v4.py")
lam=load("lamport","rust7cd-lamport-ledger.py")
q=e.q;h=q.h;s=e.s;l=e.l;m=e.m;r=l.r;native=q.native;n=native.n
def account_ledger(seq,balances,key):
    if balances is None or any(key not in b for b in balances):return {"status":"ENDPOINT_UNAVAILABLE"}
    pre,post=(b[key] for b in balances)
    if pre[:3]!=post[:3] or pre[2] not in n.TOKEN_PROGRAMS:return {"status":"IDENTITY_CHANGED"}
    total=0;ops=[];unsupported=[]
    for x in seq:
        ix=x["ix"]
        if ix.get("programId") not in n.TOKEN_PROGRAMS:continue
        parsed=ix.get("parsed")
        if not isinstance(parsed,dict):
            if key in (ix.get("accounts") or []):unsupported.append("UNPARSED")
            continue
        info=parsed.get("info",{})
        if not isinstance(info,dict):unsupported.append("MALFORMED");continue
        if key not in info.values():continue
        kind=parsed.get("type")
        sign=0
        if kind in ("transfer","transferChecked") and info.get("feeAmount") is None:
            sign=int(info.get("destination")==key)-int(info.get("source")==key)
            if not sign or info.get("mint",pre[0])!=pre[0]:unsupported.append(str(kind));continue
        elif kind in ("mintTo","mintToChecked","burn","burnChecked") and info.get("account")==key and info.get("mint")==pre[0]:
            sign=1 if kind.startswith("mint") else -1
        else:unsupported.append(str(kind));continue
        value=info.get("amount",info.get("tokenAmount",{}).get("amount"))
        if not isinstance(value,str) or not value.isascii() or not value.isdecimal() or len(value)>20 or int(value)>=2**64:
            unsupported.append("INVALID_AMOUNT");continue
        if ix.get("programId")!=pre[2]:unsupported.append("PROGRAM_MISMATCH");continue
        amount=sign*int(value);total+=amount
        ops.append({"type":kind,"delta":amount,"outer":x["outer"],"inner":x["index"]})
    delta=post[3]-pre[3]
    return {"status":"EXACT" if not unsupported and delta==total else "UNRECONCILED","mint":pre[0],"owner":pre[1],"tokenProgram":pre[2],"pre":pre[3],"post":post[3],"observedDelta":delta,"instructionDelta":total,"residual":delta-total,"unsupported":unsupported,"operations":ops}
def load_native(root,report,directory):
    targets={x["signature"]:x for x in report["nativeRecovery"]["settlements"] if any(z.get("event") in native.LP for z in x["settlement"]["events"])}
    found=collections.defaultdict(list);plan=report["plan"]
    with h.readonly(directory) as db:
        if h.checkpoint(db,plan["throughInclusive"])!=plan["checkpointHash"]:raise ValueError("reserve checkpoint changed")
        for batch in sorted((root/"native").glob("batch-*")):
            path=batch/"archive-transactions.jsonl"
            for line in path.open():
                z=json.loads(line)
                if z.get("type")!="TRANSACTION" or z.get("signature") not in targets:continue
                rid=z["receiptId"]
                if not plan["afterExclusive"]<rid<=plan["throughInclusive"] or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("native archive provenance")
                found[z["signature"]].append(z["transaction"])
            for sig,t in targets.items():
                saved=q.ev.rpc.cache_read(batch/"transactions"/(sig+".json"),sig,t["slot"])
                if saved:found[sig].append(saved["transaction"])
    out=[]
    for sig,t in targets.items():
        txs=[tx for tx in found[sig] if q.ev.rpc.identity(tx,sig,t["slot"]) and q.ev.writable_accounts(tx)==set(t["writable"])]
        if not txs or any(tx["transaction"]!=txs[0]["transaction"] or tx["meta"]!=txs[0]["meta"] for tx in txs):
            out.append({"signature":sig,"status":"NATIVE_EVIDENCE_UNAVAILABLE_OR_CONFLICTING"});continue
        tx=txs[0];seq=n.flatten(tx);bal=native.token_balances(tx)
        if seq is None:out.append({"signature":sig,"status":"INSTRUCTIONS_UNAVAILABLE"});continue
        for z in t["settlement"]["events"]:
            if z.get("event") not in native.LP:continue
            acc=z.get("accounts",[])
            if len(acc)!=15:out.append({"signature":sig,"event":z["event"],"status":"ROLE_LAYOUT_UNAVAILABLE"});continue
            matches=[i for i,w in enumerate(seq) if [w["outer"],w["index"]]==z["eventPosition"] and w["payload"]==n.CPI+bytes.fromhex(z["payload"])]
            if len(matches)!=1:raise ValueError("saved LP occurrence not reproduced")
            candidate=native.inspect(seq,matches[0],{},correct_lp_layout=True)
            if candidate.get("accounts")!=acc or candidate.get("fields")!=z["fields"]:raise ValueError("saved LP fields not reproduced")
            accounts={key:account_ledger(seq,bal,key) for key in acc[6:11]}
            role_mints=dict(zip(acc[6:11],(acc[3],acc[4],acc[5],acc[3],acc[4])))
            try:L=lam.ledger(tx)
            except (ValueError,TypeError,KeyError,IndexError,AttributeError):L=None
            for key in acc[6:9]:
                previous=accounts[key]
                if previous["status"]=="EXACT" and previous.get("mint")==role_mints[key] and previous.get("owner")==acc[2]:continue
                accounts[key]=lifecycle(tx,seq,key,role_mints[key],acc[2],L)|{"priorStatus":previous["status"]}
            vaults={}
            for mint_i,vault_i in ((3,9),(4,10)):
                k=acc[vault_i];p=accounts[k];program=p.get("tokenProgram")
                vaults[k]=bool(program in n.TOKEN_PROGRAMS and token_identity(tx,k,acc[mint_i],acc[0],program) and l.ata(acc[0],program,acc[mint_i])==k)
            canonical=m.canonical_pool(acc[3],acc[4])==acc[0]
            # General pools need not have the Pump migration PDA.
            lp_mint_bound=m.pda(m.AMM,b"pool_lp_mint",n.decode(acc[0]))==acc[5]
            fixed=t["settlement"]["archivePayloadMultiplicityExact"] and all(candidate.get(k) is True for k in ("argumentsAndRoleExact","lpInstructionExact","scopedTransfersExact"))
            pool_exact=all(vaults.values()) and lp_mint_bound and fixed and all(accounts[key]["status"]=="EXACT" for key in acc[9:11])
            known=pool_exact and all(v["status"] in ("EXACT","EXACT_LIFECYCLE") for v in accounts.values())
            out.append({"signature":sig,"event":z["event"],"pool":acc[0],"status":"KNOWN_FLOW_EXACT" if known else "UNRESOLVED","canonicalMigrationPool":canonical,"lpMintPdaBound":lp_mint_bound,"poolSideKnownFlowsExact":pool_exact,"nativeVaultIdentity":vaults,"opaqueTail":z.get("opaqueTailHex"),"layoutFullyDecoded":z["layoutFullyDecoded"],"accounts":accounts})
    return out
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--source",type=Path,required=True);p.add_argument("--root",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));args=p.parse_args()
    if args.root.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    rp=args.source/"reserve/report.json"
    report=h.read_json(rp)
    if h.digest(rp.read_bytes())!="8971404b1a6bfd3a77d047d27386372d446cc0c1a109f836662f4fc57d753556":raise ValueError("C13 reserve source mismatch")
    args.root.mkdir(parents=True,exist_ok=False)
    rows=load_native(args.source/"reserve",report,args.directory)
    out={"phase":"RUST.4-FULL-C.14-LP","reserveReportSha256":h.digest(rp.read_bytes()),"lpPoolSideKnownFlowCounts":dict(collections.Counter(x["event"] for x in rows if x.get("poolSideKnownFlowsExact"))),
         "lpKnownFlowCounts":dict(collections.Counter(x["event"] for x in rows if x["status"]=="KNOWN_FLOW_EXACT")),
         "accountStatusCounts":dict(collections.Counter(a["status"] for x in rows for a in x.get("accounts",{}).values())),
         "unresolvedLifecycleReasons":dict(collections.Counter(a.get("reason","unspecified") for x in rows for a in x.get("accounts",{}).values() if a["status"]=="LIFECYCLE_UNRESOLVED")),
         "lpStatusCounts":dict(collections.Counter(x["status"] for x in rows)),"lpRows":rows,"rpcRequests":0,"bothSupportedLpFlows":report["checks"]["bothSupportedLpFlows"],"coverageComplete":False,"executionReady":False,
         "limitations":["Native parent plus vault ATA and LP mint PDA evidence; general pool creator/index state not independently reconstructed.","User lifecycle checks require explicit initialization/creation/closure; WSOL needs exact known lamport ledger and independent rent witness.","Eight-byte suffix semantics and full LP supply/counter qualification remain unresolved. Original reserve gate unchanged."]}
    h.write_json(args.root/"report.json",out)
    print(json.dumps({k:v for k,v in out.items() if k!="lpRows"}|{"report":str(args.root/"report.json")},indent=2))
if __name__=="__main__":main()
