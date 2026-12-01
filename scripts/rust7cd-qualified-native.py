#!/usr/bin/env python3
"""RUST.7CD-R1.3B: native direct audit and multi-hop scoped forensics.
Frozen qualified population only. Offline plan; explicit capped RPC recovery.
"""
import argparse
import collections
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import time

HERE=Path(__file__).resolve().parent
PARENT="7218034804913a2a5063f4c6adc95df5655f0f5e"
PHASE="RUST.7CD-R1.3B"
MEMBERSHIP="1f6b1a18951d6d009bdd94a94f0d051f883a2718a58c13c36deb4f4cb603601e"
spec=importlib.util.spec_from_file_location("repair",HERE/"rust7cd-multihop-repair.py")
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
h=r.h;native=h.native;rpc=h.rpc
CAP=36

def freeze():
    p=HERE/"rust7cd-multihop-repair.py"
    if p.read_bytes()!=subprocess.check_output(["git","show",PARENT+":scripts/"+p.name],cwd=HERE.parent):
        raise ValueError("qualified candidate changed")
    return r.freeze()

def plan(args):
    frozen=freeze();v=h.read_json(args.qualified)
    if v.get("phase")!=r.PHASE or v.get("freeze")!=frozen or v.get("developmentPassed") is not True:
        raise ValueError("qualified R1.3R report required")
    fresh=v["freshHoldout"]
    if fresh.get("eventQualificationPassed") is not True or fresh.get("membershipSha256")!=MEMBERSHIP or fresh["counts"]["total"]!=25789:
        raise ValueError("not the qualified fresh population")
    with h.readonly(args.directory) as db:
        first,s1,slot1,p1,u1=r.scan(db,v["original"]["snapshot"])
        second,s2,slot2,p2,u2=r.scan(db,v["failedHoldout"]["snapshot"],first["snapshot"],s1,slot1)
        third,_,_,_,_=r.scan(db,fresh["snapshot"],second["snapshot"],s1|s2,max(slot1,slot2),p1|p2,u1|u2)
    for expected,actual in ((v["original"],first),(v["failedHoldout"],second),(fresh,third)):
        for k in ("membershipSha256","counts","directNativeSample","multiHopCapBindingWitnesses","snapshot"):
            if expected[k]!=actual[k]:raise ValueError("qualified population changed: "+k)
        if not actual["passed"]:raise ValueError("recomputed event regression failed")
    direct=third["directNativeSample"];multi=third["multiHopCapBindingWitnesses"]
    if len(direct)!=24 or len(multi)!=12 or not h.covered(h.coverage(direct)):
        raise ValueError("unexpected qualified sample")
    selected=[{"role":"DIRECT","witness":w} for w in direct]+[{"role":"MULTIHOP","witness":w} for w in multi]
    sigslots={}
    for entry in selected:
        w=entry["witness"]
        if len(native.decode(w["signature"]))!=64 or sigslots.setdefault(w["signature"],w["slot"])!=w["slot"]:
            raise ValueError("invalid signature or slot")
    if len(sigslots)>CAP or len({x["witness"]["eventKey"] for x in selected})!=36:raise ValueError("invalid native selection")
    return {"phase":PHASE,"freeze":frozen,"qualifiedSha256":h.digest(args.qualified.read_bytes()),
            "membershipSha256":MEMBERSHIP,"snapshot":fresh["snapshot"],"selected":selected,
            "uniqueSignatures":len(sigslots),"requestLimit":CAP}

def multi_inspect(w,tx):
    if not rpc.identity(tx,w["signature"],w["slot"]):return {"status":"IDENTITY_UNVERIFIED","scopeVerified":False}
    seq=native.flatten(tx)
    if seq is None:return {"status":"INNER_INSTRUCTIONS_UNAVAILABLE","scopeVerified":False}
    payload=native.CPI+bytes.fromhex(w["nativeEventPayload"])
    events=[x for x in seq if x["payload"]==payload]
    if len(events)!=1:return {"status":"EVENT_OCCURRENCE_UNVERIFIED","scopeVerified":False,"matchingEvents":len(events)}
    link=native.scope(seq,events[0])
    if link is None:return {"status":"INVOCATION_SCOPE_UNVERIFIED","scopeVerified":False}
    parent,children=link
    if parent["name"]!="multi_hop_swap":return {"status":"PARENT_INSTRUCTION_MISMATCH","scopeVerified":False,"parent":parent["name"]}
    accounts=parent["ix"].get("accounts") or []
    f=w["fields"];v,checks=r.evaluate(w,r.calculate)
    # Do not use direct-swap positional accounts for multi-hop. Collect all
    # scoped token transfers and native pre/post balances, without attribution.
    scoped=[]
    for x in children:
        ix=x["ix"]
        scoped.append({"outerIndex":x["outer"],"innerIndex":x["index"],"height":x["height"],"programId":ix.get("programId"),
                       "accounts":ix.get("accounts"),"parsed":ix.get("parsed"),"data":ix.get("data")})
    addresses=set(accounts)
    for x in scoped:
        info=(x["parsed"] or {}).get("info",{}) if isinstance(x["parsed"],dict) else {}
        for k in ("source","destination","account","mint"):
            if isinstance(info.get(k),str):addresses.add(info[k])
        addresses.update(x["accounts"] or [])
    balances={account:h.balance_delta(tx,account) for account in sorted(addresses)}
    return {"status":"SCOPED_MULTIHOP_FORENSICS","scopeVerified":True,"candidateMath":checks,"prediction":v,
            "parent":{"outerIndex":parent["outer"],"innerIndex":parent["index"],"height":parent["height"],
                      "instruction":parent["name"],"dataHex":parent["payload"].hex(),"accounts":accounts},
            "event":{"outerIndex":events[0]["outer"],"innerIndex":events[0]["index"],"height":events[0]["height"]},
            "eventPoolPresent":f.get("pool") in accounts,"eventQuoteAccountPresent":f.get("user_quote_token_account") in accounts,
            "scopedInstructions":scoped,"tokenBalanceDeltas":balances,
            "nativeMultiHopVerified":False,"passed":False,
            "limitation":"Exact CPI scope verified only; native multi-hop argument layout, individual leg and transfer attribution not yet qualified."}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--qualified",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output-dir",type=Path,required=True)
    p.add_argument("--env",type=Path,default=Path(".env"))
    p.add_argument("--execute",action="store_true",help="explicitly recover missing raw transactions")
    args=p.parse_args()
    if args.output_dir.is_symlink() or args.output_dir.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    manifest=plan(args);args.output_dir.mkdir(parents=True,exist_ok=True)
    with (args.output_dir/"audit.lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        mp=args.output_dir/"manifest.json"
        if mp.exists():
            if h.read_json(mp)!=manifest:raise ValueError("manifest changed")
        else:h.write_json(mp,manifest)
        selected=manifest["selected"];unique={x["witness"]["signature"]:x["witness"] for x in selected}
        retained,archive_status=h.archive_capture(args,list(unique.values()),manifest["snapshot"])
        cache=args.output_dir/"transactions"
        if cache.is_symlink():raise ValueError("unsafe cache")
        cache.mkdir(exist_ok=True)
        ledger=args.output_dir/"rpc-attempts.jsonl";attempted=set()
        if ledger.exists():
            if ledger.is_symlink():raise ValueError("unsafe ledger")
            with ledger.open() as f:
                for line in f:
                    row=json.loads(line);sig=row["signature"]
                    if sig not in unique or sig in attempted or row["slot"]!=unique[sig]["slot"]:raise ValueError("invalid attempt ledger")
                    attempted.add(sig)
        captured={};sources={};statuses={};requests=0;stopped=None;key=None
        for sig,w in unique.items():
            tx=retained.get(sig);source="ARCHIVE" if tx is not None else None
            path=cache/(sig+".json");status="NOT_ATTEMPTED"
            if tx is None:
                cached=rpc.cache_read(path,sig,w["slot"])
                if cached:tx=cached["transaction"];source="RPC_CACHE"
            if tx is None and args.execute and sig not in attempted and not stopped and len(attempted)<CAP:
                if key is None:key=rpc.rpc.env_key(args.env)
                with ledger.open("a") as f:
                    f.write(json.dumps({"signature":sig,"slot":w["slot"]})+"\n");f.flush();os.fsync(f.fileno())
                attempted.add(sig);requests+=1
                status,tx=rpc.rpc.fetch(key,sig,requests)
                if status=="SUCCESS" and rpc.identity(tx,sig,w["slot"]):
                    rpc.cache_write(path,tx,sig,w["slot"]);source="RPC"
                else:
                    if status=="SUCCESS":status="IDENTITY_OR_SUCCESS_UNVERIFIED"
                    tx=None
                if status in ("HTTP_429","HTTP_401","HTTP_403","RPC_ERROR_-32005"):stopped=status
                time.sleep(.25)
            if tx is not None:captured[sig]=tx;sources[sig]=source;status="AVAILABLE"
            elif status=="NOT_ATTEMPTED" and sig in attempted:status="PREVIOUS_ATTEMPT_UNRESOLVED"
            statuses[sig]=status
        results=[];counts=collections.Counter()
        for x in selected:
            role=x["role"];w=x["witness"];sig=w["signature"];tx=captured.get(sig)
            if tx is None:z={"passed":False,"status":statuses[sig]}
            else:
                try:z=h.inspect(w,tx) if role=="DIRECT" else multi_inspect(w,tx)
                except (ValueError,KeyError,TypeError,IndexError) as e:
                    z={"passed":False,"status":"UNAVAILABLE_NATIVE_EVIDENCE","errorType":type(e).__name__}
            counts[role+":total"]+=1;counts[role+":available"]+=int(tx is not None)
            counts[role+":passed"]+=int(z.get("passed") is True)
            if role=="MULTIHOP":counts["MULTIHOP:scopeVerified"]+=int(z.get("scopeVerified") is True)
            results.append({"role":role,"kind":w["kind"],"eventKey":w["eventKey"],"signature":sig,"source":sources.get(sig),"result":z})
        if freeze()!=manifest["freeze"]:raise ValueError("model changed during run")
        result={"phase":PHASE,"qualifiedSha256":manifest["qualifiedSha256"],"membershipSha256":MEMBERSHIP,
                "snapshot":manifest["snapshot"],"counts":dict(counts),"uniqueSignatures":len(unique),
                "archiveStatus":archive_status,"archiveRecovered":len(retained),"transactionsAvailable":len(captured),
                "requestsAttemptedThisRun":requests,"requestsAttemptedTotal":len(attempted),"requestLimit":CAP,"stoppedReason":stopped,
                "nativeDirectVerified":counts["DIRECT:passed"]==24,"nativeMultiHopScopeVerified":counts["MULTIHOP:scopeVerified"]==12,
                "nativeMultiHopVerified":False,"holdoutVerified":False,"feeScheduleVerified":False,"executionReady":False,
                "coverageComplete":False,"results":results}
        output=args.output_dir/("native-"+str(time.time_ns())+".json");h.write_json(output,result)
        brief=[{"role":x["role"],"kind":x["kind"],"signature":x["signature"],"status":x["result"].get("status",x["result"].get("inspection",{}).get("status")),
                "failedChecks":[k for k,v in x["result"].get("checks",{}).items() if not v]} for x in results if not x["result"].get("passed")]
        print(json.dumps({k:v for k,v in result.items() if k!="results"}|{"report":str(output),"pendingOrFailed":brief},indent=2))
        # This phase is evidence capture, not complete multi-hop native qualification.
        return 0 if not args.execute or len(captured)==len(unique) else 1

if __name__=="__main__":raise SystemExit(main())
