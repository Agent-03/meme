#!/usr/bin/env python3
"""Offline C.11: preserve all original C.10 acceptance results; no RPC."""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("q",HERE/"category4-prospective-v3.py")
q=importlib.util.module_from_spec(spec);spec.loader.exec_module(q)
h=q.h
def digest(path):
    sha=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""):sha.update(chunk)
    return sha.hexdigest()
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source",type=Path,required=True);p.add_argument("--gap-closeout",type=Path,required=True)
    p.add_argument("--root",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));args=p.parse_args()
    if args.root.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    args.root.mkdir(parents=True,exist_ok=False)
    rp=args.source/"reserve/report.json";r=h.read_json(rp);old=h.read_json(args.gap_closeout/"report.json")
    if r["plan"]["checkpointHash"]!="7dce4efcbf48e3814e0e1a82634e5a201be0915b1e566f80d194e08c51fed83c" or digest(args.source/"reserve/holdout.jsonl")!=r["archiveSha256"]:raise ValueError("C10 reserve source mismatch")
    observed=collections.Counter();exact=collections.Counter();rows=[]
    for z in r["nativeRecovery"]["settlements"]:
        st=z["settlement"]
        for e in st["events"]:
            if e.get("event") not in q.native.LP:continue
            name=e["event"];observed[name]+=1
            # Whole-transaction endpoints, scoped instructions, vault identity
            # and exact observed payload multiplicity. Do not infer suffix.
            ok=st.get("status")=="NATIVE_SETTLEMENT_CANDIDATE" and st.get("archivePayloadMultiplicityExact") is True and st.get("tokenEndpointsExact") is True and e.get("status")=="SCOPED_SETTLEMENT_CANDIDATE" and all(e.get(k) is True for k in ("poolVaultAddressBound","argumentsAndRoleExact","scopedTransfersExact","lpInstructionExact"))
            if ok:exact[name]+=1
            rows.append({"signature":z["signature"],"slot":z["slot"],"event":name,"knownEconomicFlowExact":ok,"layoutFullyDecoded":e.get("layoutFullyDecoded"),"opaqueTailHex":e.get("opaqueTailHex"),"fields":e.get("fields"),"tokenEndpoints":st.get("tokenEndpoints")})
    origins=[]
    with h.readonly(args.directory) as db:
        if h.checkpoint(db,r["plan"]["throughInclusive"])!=r["plan"]["checkpointHash"]:raise ValueError("archive checkpoint changed")
        for x in old["origins"]:
            if x["projectionStatus"]!="NOT_IN_PROJECTION":continue
            matches=[]
            for key,rid,state,body in db.execute("SELECT key,receipt_id,state,body FROM event WHERE signature=? AND slot=? AND program='pumpswap'",(x["signature"],x["slot"])):
                b=json.loads(body)
                if hashlib.sha256(bytes.fromhex(b["payload"])).hexdigest()==x["payloadSha256"] and b["fields"].get("pool")==x["pool"]:
                    matches.append({"eventKey":key,"receipt":rid,"state":state})
            key=f'{x["signature"]}:{x["slot"]}'
            pending=db.execute("SELECT attempts,last_reason,next_at FROM recovery WHERE kind='truncated_transaction' AND key=?",(key,)).fetchone()
            resolved=db.execute("SELECT receipt_id FROM truncated_recovery_resolved WHERE signature=? AND slot=?",(x["signature"],x["slot"])).fetchone()
            origins.append({"signature":x["signature"],"pool":x["pool"],"slot":x["slot"],"matches":matches,"pendingRecovery":list(pending) if pending else None,"nativeReceipt":resolved[0] if resolved else None})
        anchor=db.execute("SELECT max(max(chain_at,received)) FROM event WHERE receipt_id IN (10477641,10477910) AND name IN ('CompletePumpAmmMigrationEvent','CreatePoolEvent')").fetchone()[0]
    historical=None
    if anchor:
        output=args.root/"historical-migration.json"
        status=subprocess.run(["python3",str(HERE/"category4-migration-v2.py"),"--directory",str(args.directory),"--as-of-ms",str(anchor+305000),"--tokens","24","--output",str(output)],check=False).returncode
        historical={"anchorMs":anchor+305000,"exitCode":status,"passed":h.read_json(output).get("passed") if output.exists() else False}
    out={"phase":"RUST.4-FULL-C.11-OFFLINE","sourceReserveSha256":digest(rp),"sourceGapSha256":digest(args.gap_closeout/"report.json"),
        "lpObserved":dict(observed),"lpKnownEconomicFlowExact":dict(exact),"bothKnownEconomicFlows":all(exact[n]>0 for n in ("DepositEvent","WithdrawEvent")),
        "bothSupportedLpFlows":r["checks"]["bothSupportedLpFlows"],"lpRows":rows,"historicalRecovery":origins,"historicalMigration":historical,"rpcRequests":0,"coverageComplete":False,"executionReady":False,
        "limitations":["Eight-byte suffix semantics remain unknown; no LP payload admission or reserve gate override.","Historical anchor selected from retained migration receipt timestamps, not from parity results.","Recovered historical events retain their later admission time."]}
    h.write_json(args.root/"report.json",out)
    print(json.dumps({k:v for k,v in out.items() if k!="lpRows"},indent=2))
if __name__=="__main__":main()
