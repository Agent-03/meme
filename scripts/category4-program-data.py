#!/usr/bin/env python3
"""Capture deployed ProgramData for original same-slot AMM witnesses.
Preserve raw response; never relax owner/executable/slot checks.
"""
import argparse
import importlib.util
import json
from pathlib import Path
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("amm",HERE/"category4-independent-economics-v2.py")
e=importlib.util.module_from_spec(spec);spec.loader.exec_module(e)
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--final",type=Path,required=True);p.add_argument("--output",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true");p.add_argument("--saved",type=Path);a=p.parse_args()
    if a.saved is not None and a.execute:p.error("choose saved evidence or fresh capture")
    if a.output.exists():p.error("new output required")
    report=e.h.read_json(a.final/"amm/report.json")
    if report["phase"]!="RUST.4-FULL-C.3":raise ValueError("wrong AMM source")
    witnesses=[]
    for x in report["results"]:
        for z in x["cases"]:
            if z["status"]=="MATCHED_SWAP_AND_LAMPORT_LEDGER":
                witnesses.append(z["preSlot"])
    if not witnesses:raise ValueError("no matched native ledger witnesses")
    targets={"amm":"6naEzKeUuFh1Jeeu51NXQgr5qkXgXtc9WKNct4xynVJc","fee":"75Uu23mqWBb8LM8vDppqC1mQAnCcBuLXhVaDezVMQLRw"}
    out={"phase":"RUST.4-FULL-C.7-PROGRAMS","minimumContextSlot":max(witnesses),"earliestMatchedSimulationSlot":min(witnesses),"programs":{},"rpcRequests":0,"executionReady":False,"coverageComplete":False}
    saved=None
    if a.saved is not None:
        saved=e.h.read_json(a.saved)
        if saved["phase"]!="RUST.4-FULL-C.7-PROGRAMS" or saved["minimumContextSlot"]!=max(witnesses) or saved["earliestMatchedSimulationSlot"]!=min(witnesses) or set(saved["programs"])!=set(targets):raise ValueError("saved capture provenance")
        out["sourceCaptureSha256"]=e.a.digest(a.saved.read_bytes())
        out["phase"]="RUST.4-FULL-C.7-PROGRAMS-RECHECK"
    elif not a.execute:print(json.dumps(out,indent=2));return 0
    key=e.a.rpc.rpc.env_key(a.env) if a.execute else None
    for label,address in targets.items():
        if saved is not None:
            original=saved["programs"][label]
            if original["address"]!=address:raise ValueError("saved program address mismatch")
            status,pd=original["rpcStatus"],original["rawResponse"]
        else:
            out["rpcRequests"]+=1
            status,pd=e.rpc(key,"getAccountInfo",[address,{"encoding":"base64","commitment":"confirmed","minContextSlot":max(witnesses)}],out["rpcRequests"])
        row={"address":address,"rpcStatus":status};out["programs"][label]=row
        if saved is None:row["rawResponse"]=pd
        if status=="SUCCESS":
            try:
                row["verification"]=e.program_data(pd,max(witnesses))
                row["deployedNoLaterThanOriginalSimulations"]=row["verification"]["deploymentSlot"]<=min(witnesses)
            except (ValueError,TypeError,KeyError,IndexError) as exc:row["reason"]=str(exc)
        if status in e.s.STOP:break
    out["bothProgramDataVerified"]=len(out["programs"])==2 and all(x.get("deployedNoLaterThanOriginalSimulations") is True for x in out["programs"].values())
    e.h.write_json(a.output,out)
    print(json.dumps(out|{"programs":{k:{j:v for j,v in x.items() if j!="rawResponse"} for k,x in out["programs"].items()}},indent=2))
    return 0 if out["bothProgramDataVerified"] else 1
if __name__=="__main__":raise SystemExit(main())
