#!/usr/bin/env python3
"""Category 4 accounting evidence package. Archive first; explicit bounded RPC optional.
No mutation, signing, simulation, guessed payload layout, or qualification flag upgrades.
"""
import argparse
import collections
import hashlib
import importlib.util
import json
import subprocess
import time
from pathlib import Path

HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
scope=load("scope","rust7i-payout-scope.py")
r=scope.r;m=r.m;h=r.h
rpc=load("rpc_cache","rust7cd-rpc.py")
AFTER=12173353
THROUGH=12673353
HASH="41a94c819b61ec13c738ed0f2ec10fbf245106f5aae7749e8bdd6c38fe5f9e13"
ARCHIVE="5a93c6ebc183f0ab9e2eef00d392794e44b0620f1deb1af89266d52008e23d18"
PRIOR="083ecae958ff1d88d97af8472feeec5c532153dfc563de5770522a5ecdfe6e79"
MAX_TARGETS=512
FLAGS=("feeScheduleVerified","feeLiabilitiesVerified","spendableQuoteVerified","executionReady","coverageComplete")
def digest(v):return hashlib.sha256(v).hexdigest()
def key(v):return isinstance(v,str) and len(rpc.native.decode(v))==32
def writable_accounts(tx):
    """Require complete jsonParsed key list and native balance-vector agreement.
    Transaction-wide scope, not instruction-level proof or a claim of actual mutation.
    """
    if not isinstance(tx,dict):return None
    msg=tx.get("transaction",{}).get("message",{});meta=tx.get("meta",{})
    keys=msg.get("accountKeys");pre=meta.get("preBalances");post=meta.get("postBalances")
    if not isinstance(keys,list) or not 1<=len(keys)<=256 or not isinstance(pre,list) or not isinstance(post,list) or len(pre)!=len(keys) or len(post)!=len(keys):return None
    if any(type(x)!=int or not 0<=x<2**64 for x in pre+post):return None
    result={};sources=[]
    for i,k in enumerate(keys):
        if not isinstance(k,dict) or not key(k.get("pubkey")) or type(k.get("writable"))!=bool or type(k.get("signer"))!=bool or k["pubkey"] in result:return None
        if not k["writable"] and pre[i]!=post[i]:return None
        result[k["pubkey"]]=k["writable"];sources.append(k.get("source"))
    # For address-table transactions require explicit resolved lookup keys or
    # proof that all declared indices are represented. Legacy parsed keys may omit source.
    lookups=msg.get("addressTableLookups")
    if lookups is not None:
        if not isinstance(lookups,list):return None
        nw=nr=0
        for row in lookups:
            if not isinstance(row,dict) or not key(row.get("accountKey")):return None
            w=row.get("writableIndexes");rr=row.get("readonlyIndexes")
            if not isinstance(w,list) or not isinstance(rr,list) or any(type(i)!=int or not 0<=i<=255 for i in w+rr):return None
            nw+=len(w);nr+=len(rr)
        if any(s not in ("transaction","lookupTable") for s in sources):return None
        if sum(s=="lookupTable" and v for s,v in zip(sources,result.values()))!=nw or sum(s=="lookupTable" and not v for s,v in zip(sources,result.values()))!=nr:return None
    elif any(s=="lookupTable" for s in sources):return None
    return {k for k,v in result.items() if v}
def unknowns(z,schemas):
    out=[]
    report=z["report"];known=report.get("unknown",[])
    for u in known:
        raw=bytes.fromhex(u["payload"]);disc=raw[:8].hex()
        out.append({"receipt":z["receiptId"],"signature":z.get("signature"),"slot":m.slot_number(z.get("slot")),
            "decoder":z["type"],"discriminator":disc,"knownLayout":schemas.get(disc),
            "payloadBytes":len(raw),"payloadSha256":digest(raw),"reason":u["reason"],"payloadHex":u["payload"]})
    return out
def signatures(rows):
    targets={};unresolved=[]
    for z,reason in rows:
        sig=z.get("signature");slot=m.slot_number(z.get("slot"))
        if len(rpc.native.decode(sig))!=64 or slot is None:
            unresolved.append({"receipt":z["receiptId"],"reason":reason,"status":"IDENTITY_UNAVAILABLE"});continue
        t=targets.setdefault(sig,{"signature":sig,"slots":set(),"reasons":set(),"receipts":set()})
        t["slots"].add(slot);t["reasons"].add(reason);t["receipts"].add(z["receiptId"])
    if len(targets)>MAX_TARGETS:raise ValueError("target count limit")
    out=[]
    for t in targets.values():
        if len(t["slots"])!=1:
            unresolved.append({"signature":t["signature"],"slots":sorted(t["slots"]),"status":"CONFLICTING_SLOTS"});continue
        out.append({"signature":t["signature"],"slot":next(iter(t["slots"])),"reasons":sorted(t["reasons"]),"receipts":sorted(t["receipts"])})
    return sorted(out,key=lambda t:(not any("REJECTED" in x or "AMBIGUOUS" in x for x in t["reasons"]),t["slot"],t["signature"])),unresolved
def read_archive(path,db,plan):
    raw,fee,lp,summary,sha=scope.read_stream(path,db,plan)
    if sha!=ARCHIVE:raise ValueError("wrong archive")
    return raw,fee,lp,summary
def inventory(a):
    prior_bytes=a.prior.read_bytes()
    if digest(prior_bytes)!=PRIOR:raise ValueError("original report mismatch")
    prior=json.loads(prior_bytes);plan=prior["plan"]
    if plan["checkpointHash"]!=HASH or prior["archiveSha256"]!=ARCHIVE or scope.freeze()!=plan["modelSha256"]:raise ValueError("frozen model or source changed")
    with h.readonly(a.directory) as db:
        if h.checkpoint(db,THROUGH)!=HASH:raise ValueError("archive checkpoint mismatch")
        raw,fee,lp,summary=read_archive(a.archive,db,plan)
        anchors={};identities=collections.defaultdict(set)
        for z in raw:
            s,status=m.snapshot(z,db)
            if status!="MATCHED":raise ValueError("pool witness changed")
            w=z["witness"];accounts=(w["pool"],w["baseVault"],w["quoteVault"])
            if len(set(accounts))!=3 or not all(map(key,accounts)):raise ValueError("invalid vault identity")
            anchors[s["receipt"]]=s;identities[s["pool"]].add(accounts)
    if len(anchors)!=3821:raise ValueError("wrong anchor population")
    accepted,bad,_=m.deduplicate(fee)
    rows=[];rejects=[];reject_counts=collections.Counter()
    schemas={}
    for file in ("fee-research-schema.json","lp-research-schema.json"):
        j=json.loads((HERE.parent/"rust/decoder"/file).read_text())
        for name,v in j.get("events",j).items():
            schemas[bytes(v["discriminator"]).hex()]=name
    for z in fee+lp:
        if z["report"]["rejected"]:
            rows.append((z,"REJECTED:"+z["type"]));rejects.extend(unknowns(z,schemas))
            reject_counts[z["type"]]+=z["report"]["rejected"]
        if z["type"]=="LP_EVENTS":rows.append((z,"LP_ACTIVITY"))
        else:
            for e in z["report"]["events"]:
                if e["name"] in ("SweepPoolFeeEvent","ClaimCashbackEvent","CollectCoinCreatorFeeEvent"):rows.append((z,e["name"]))
    for z in bad:rows.append((z,"AMBIGUOUS_FEE_RECEIPT"))
    targets,unresolved=signatures(rows)
    # Prior excluded pairs remain exactly the same population, not a new holdout.
    pairs=[]
    for x in prior["excluded"]:
        if x["reason"]!="UNSUPPORTED_FEE_LP_OR_GLOBAL_ACTIVITY":continue
        p=anchors[x["previousReceipt"]];c=anchors[x["currentReceipt"]]
        if p["pool"]!=c["pool"] or p["pool"]!=x["pool"]:raise ValueError("pair identity mismatch")
        pairs.append((p,c))
    if len(pairs)!=2680:raise ValueError("wrong exclusion population")
    manifest={"phase":"RUST.4-FULL-A","archiveSha256":ARCHIVE,"originalReportSha256":PRIOR,
              "afterExclusive":AFTER,"throughInclusive":THROUGH,"checkpointHash":HASH,"targets":targets,"unresolvedIdentity":unresolved}
    return manifest,anchors,identities,pairs,rejects,dict(reject_counts),accepted
def capture(a,manifest):
    root=a.output_dir;mp=root/"manifest.json"
    if root.is_symlink() or root.resolve().is_relative_to(a.directory.resolve()):raise ValueError("unsafe output")
    root.mkdir(parents=True,exist_ok=True)
    if mp.exists():
        if mp.is_symlink() or json.loads(mp.read_text())!=manifest:raise ValueError("manifest changed")
    else:
        with mp.open("x") as f:json.dump(manifest,f,indent=2)
    targets={t["signature"]:t for t in manifest["targets"]}
    if not targets:raise ValueError("no transaction targets")
    sigpath=root/"signatures.json";expected=list(targets)
    if sigpath.exists():
        if sigpath.is_symlink() or json.loads(sigpath.read_text())!=expected:raise ValueError("signature manifest changed")
    else:
        with sigpath.open("x") as f:json.dump(expected,f)
    path=root/"archive-transactions.jsonl"
    if not path.exists():
        tmp=root/"archive-transactions.partial"
        with tmp.open("x") as f:subprocess.run([str(a.binary.resolve()),str(a.directory),str(AFTER),str(THROUGH),str(sigpath),HASH],stdout=f,check=True)
        tmp.rename(path)
    if path.is_symlink():raise ValueError("unsafe archive capture")
    found=collections.defaultdict(list);summary=None;seen=set()
    with h.readonly(a.directory) as db,path.open() as f:
        for line in f:
            if len(line)>16*1024*1024 or summary is not None:raise ValueError("capture line limit or trailing rows")
            z=json.loads(line)
            if z["type"]=="SUMMARY":summary=z;continue
            sig=z["signature"];rid=z["receiptId"]
            if z["type"]!="TRANSACTION" or sig not in targets or not AFTER<rid<=THROUGH or rid in seen or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("capture provenance")
            seen.add(rid)
            if rpc.identity(z["transaction"],sig,targets[sig]["slot"]) and m.slot_number(z["slot"])==targets[sig]["slot"]:found[sig].append(z["transaction"])
    if summary is None or summary["checkpointHash"]!=HASH or summary["receiptsScanned"]!=THROUGH-AFTER or summary["signaturesRequested"]!=len(targets) or summary["transactionRows"]!=len(seen):raise ValueError("incomplete capture")
    cache=root/"transactions"
    if cache.is_symlink():raise ValueError("unsafe cache")
    cache.mkdir(exist_ok=True)
    results={};requests=0;stopped=None;secret=None
    for sig,t in targets.items():
        # Require agreement across every usable archived writable-set observation.
        sets=[writable_accounts(tx) for tx in found[sig]]
        usable=[s for s in sets if s is not None]
        if usable and any(s!=usable[0] for s in usable):results[sig]={"status":"CONFLICTING_ARCHIVE_WRITABLE_SETS"};continue
        if usable:
            results[sig]={"status":"ARCHIVE_WRITABLE_SET","writableAccounts":sorted(usable[0])};continue
        p=cache/(sig+".json");v=rpc.cache_read(p,sig,t["slot"])
        status="NOT_ATTEMPTED";tx=None
        if v is not None:tx=v["transaction"];status="CACHED_SUCCESS"
        elif a.execute and not stopped and requests<a.max_requests:
            if secret is None:secret=rpc.rpc.env_key(a.env)
            requests+=1;status,tx=rpc.rpc.fetch(secret,sig,requests)
            if status=="SUCCESS":
                if rpc.identity(tx,sig,t["slot"]):rpc.cache_write(p,tx,sig,t["slot"])
                else:tx=None;status="IDENTITY_OR_SUCCESS_UNVERIFIED"
            if status in ("HTTP_429","HTTP_401","HTTP_403","RPC_ERROR_-32005"):stopped=status
            time.sleep(.25)
        ws=writable_accounts(tx) if tx is not None and rpc.identity(tx,sig,t["slot"]) else None
        results[sig]={"status":status if ws is None else status+":WRITABLE_SET",
                      **({"writableAccounts":sorted(ws)} if ws is not None else {})}
    return results,requests,stopped
def compare_scope(pairs,identities,targets,results):
    counts=collections.Counter();details=[]
    # All target transaction types, including unrecognized payloads, are retained.
    # Disjoint means only these identified target transactions cannot write the
    # particular pool/vault accounts. It is not a replay eligibility pass.
    for p,c in pairs:
        local=[t for t in targets if p["slot"]<=t["slot"]<=c["slot"]]
        ident=identities[p["pool"]]
        touched=[];unresolved=[]
        for t in local:
            sig=t["signature"];ws=results.get(sig,{}).get("writableAccounts")
            if ws is None or len(ident)!=1:unresolved.append(sig)
            elif set(ws)&set(next(iter(ident))):touched.append(sig)
        status="NO_TARGET_TRANSACTION_IN_INTERVAL" if not local else "POTENTIAL_POOL_WRITE" if touched else "UNRESOLVED_SCOPE" if unresolved else "TARGET_WRITABLE_SETS_DISJOINT"
        counts[status]+=1
        details.append({"pool":p["pool"],"previousReceipt":p["receipt"],"currentReceipt":c["receipt"],"status":status,
                        "targetTransactions":len(local),"potentialPoolWrites":touched,"unresolved":unresolved})
    return dict(counts),details
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--archive",type=Path,required=True);p.add_argument("--prior",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output-dir",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"))
    p.add_argument("--binary",type=Path,default=HERE.parent/"target/release/meme-category4-evidence")
    p.add_argument("--execute",action="store_true");p.add_argument("--max-requests",type=int,default=64)
    a=p.parse_args()
    if not 1<=a.max_requests<=128:p.error("request cap 1..128")
    manifest,anchors,identities,pairs,rejects,reject_counts,accepted=inventory(a)
    results,requests,stopped=capture(a,manifest)
    counts,details=compare_scope(pairs,identities,manifest["targets"],results)
    cohorts=collections.Counter((z["decoder"],z["knownLayout"] or "UNKNOWN",z["payloadBytes"],z["reason"]) for z in rejects)
    out={"phase":"RUST.4-FULL-A","manifestSha256":digest(h.stable(manifest)),
         "anchorCount":len(anchors),"poolCount":len(identities),"rejectedPayloadCounts":reject_counts,
         "rejectedPayloadCohorts":[{"decoder":k[0],"layout":k[1],"bytes":k[2],"reason":k[3],"count":v} for k,v in sorted(cohorts.items())],
         "targetSignatures":len(manifest["targets"]),"unresolvedIdentityCount":len(manifest["unresolvedIdentity"]),
         "nativeScopeCounts":dict(collections.Counter(v["status"] for v in results.values())),
         "resolvedWritableSets":sum("writableAccounts" in v for v in results.values()),"scopeDiagnostics":counts,
         "acceptedFeeOccurrences":len(accepted),"rpcRequests":requests,"rpcStopped":stopped,
         "mode":"BOUNDED_RPC_RECOVERY" if a.execute else "OFFLINE_ARCHIVE_ONLY",
         "payloads":rejects,"nativeScope":results,"intervals":details,**dict.fromkeys(FLAGS,False),
         "limitations":["Retrospective scope diagnostic; original holdout remains inconclusive. No intervals are promoted to verified replay.",
                        "Complete parsed writable sets constrain account modifications by identified transactions only; not proof of global configuration, all transactions or deployed semantics.",
                        "Rejected payloads are inventoried without interpreting any unverified layout. Missing/conflicting identities remain unresolved."]}
    path=a.output_dir/("report-"+str(time.time_ns())+".json")
    with path.open("x") as f:json.dump(out,f,indent=2)
    print(json.dumps({k:v for k,v in out.items() if k not in ("payloads","nativeScope","intervals")}|{"report":str(path)},indent=2))
if __name__=="__main__":main()
