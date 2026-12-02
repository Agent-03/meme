#!/usr/bin/env python3
"""Frozen historical recovery plan, bounded disjoint windows, check/apply/resume."""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess

def read(p):return json.loads(p.read_text())
def write(p,z):
    with p.open("x") as f:json.dump(z,f,indent=2);f.write("\n")
def digest(p):
    h=hashlib.sha256()
    with p.open("rb") as f:
        for b in iter(lambda:f.read(1024*1024),b""):h.update(b)
    return h.hexdigest()
def ro(p):return sqlite3.connect(p.resolve().as_uri()+"?mode=ro",uri=True)
def windows(lo,hi):
    return [(x,min(x+500_000,hi)) for x in range(lo,hi,500_000)]
def state(directory):
    with ro(directory/"meme-token-v1.sqlite") as db:
        return db.execute("SELECT cursor,hash FROM checkpoint WHERE id=1").fetchone()
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode",choices=["plan","check","apply"])
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--root",type=Path,required=True)
    p.add_argument("--binary",type=Path,default=Path("target/release/meme-swap-repair-range"))
    p.add_argument("--after",type=int)
    p.add_argument("--through",type=int)
    a=p.parse_args()
    if a.root.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    cursor,checkpoint=state(a.directory)
    if a.mode=="plan":
        if a.root.exists():p.error("new root required")
        with ro(a.directory/"meme-live-locator-v1.sqlite") as db:
            first=db.execute("SELECT min(id) FROM location").fetchone()[0]
            lo=first-1 if a.after is None else a.after
            hi=cursor if a.through is None else a.through
            if not first-1<=lo<hi<=cursor:raise ValueError("invalid live repair bounds")
            ranges=[{"after":x,"through":y,"hash":db.execute("SELECT sha256 FROM location WHERE id=?",(y,)).fetchone()[0]} for x,y in windows(lo,hi)]
        a.root.mkdir(parents=True)
        plan={"phase":"RUST.4-FULL-C.1I-PLAN","projectionCursor":cursor,"projectionHash":checkpoint,
              "binarySha256":digest(a.binary),"afterExclusive":lo,"throughInclusive":hi,"ranges":ranges}
        write(a.root/"plan.json",plan)
        print(json.dumps(plan,indent=2));return
    if a.after is not None or a.through is not None:p.error("use frozen plan")
    plan=read(a.root/"plan.json")
    if plan["phase"]!="RUST.4-FULL-C.1I-PLAN" or digest(a.binary)!=plan["binarySha256"] or (cursor,checkpoint)!=(plan["projectionCursor"],plan["projectionHash"]):raise ValueError("frozen repair plan changed")
    expected=windows(plan["afterExclusive"],plan["throughInclusive"])
    if [(r["after"],r["through"]) for r in plan["ranges"]]!=expected:raise ValueError("invalid range partition")
    if a.mode=="apply" and not (a.root/"check-summary.json").exists():raise ValueError("complete check required before apply")
    counts=collections.Counter();states=collections.Counter();refused=0;total=0
    for r in plan["ranges"]:
        lo,hi,sha=r["after"],r["through"],r["hash"]
        out=a.root/f"{a.mode}-{lo}-{hi}.json"
        if not out.exists():
            temp=out.with_suffix(".partial")
            # A failed command never promotes an incomplete report. Retain
            # failed output and require explicit operator inspection before retry.
            with temp.open("x") as f:
                subprocess.run([str(a.binary.resolve()),str(a.directory),"--"+a.mode,str(lo),str(hi),sha],stdout=f,check=True)
            z=read(temp)
            verify(z,plan,r,a.mode)
            temp.rename(out)
        z=read(out);verify(z,plan,r,a.mode)
        counts.update(z["counts"]);states.update(z["insertedEventStates"]);refused+=len(z["refused"]);total+=z["receiptsScanned"]
        print(json.dumps({"mode":a.mode,"through":hi,"counts":z["counts"],"insertedEventStates":z["insertedEventStates"]}),flush=True)
    result={"phase":"RUST.4-FULL-C.1I-SUMMARY","mode":a.mode,"receiptsScanned":total,
            "ranges":len(expected),"counts":dict(counts),"insertedEventStates":dict(states),"refusedReceiptRows":refused,
            "projectionCursorUnchanged":state(a.directory)==(cursor,checkpoint),"rpcRequests":0,"coverageComplete":False,"executionReady":False,
            "limitations":["Counts are receipt-window occurrences, not distinct global events; rollback checks in separate windows may count overlapping event keys more than once.",
                           "Apply is atomic per window, not across the entire plan. Restart only with the original plan and preserved completed reports.",
                           "If interrupted after DB commit but before report rename, a retry is idempotent but insertion count for that window can be understated.",
                           "Only retained live archive in selected range; not legacy or missing provider receipts; pending and refused events are not canonical trades."]}
    path=a.root/(a.mode+"-summary.json")
    if path.exists():
        if read(path)!=result:raise ValueError("summary changed")
    else:write(path,result)
    print(json.dumps(result,indent=2))
def verify(z,plan,r,mode):
    required={"phase":"RUST.4-FULL-C.1I","committed":mode=="apply","afterExclusive":r["after"],"throughInclusive":r["through"],
              "archiveCheckpointHash":r["hash"],"projectionCursor":plan["projectionCursor"],"projectionCheckpointHash":plan["projectionHash"],
              "receiptsScanned":r["through"]-r["after"],"rpcRequests":0}
    if any(z.get(k)!=v for k,v in required.items()):raise ValueError("window report provenance mismatch")
if __name__=="__main__":main()
