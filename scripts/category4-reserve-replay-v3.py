#!/usr/bin/env python3
"""Retrospective C.7 reserve replay against the already-failed C.2 cohort.
No RPC, no new collector, no mutation or qualification promotion.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
from types import SimpleNamespace
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("reserve",HERE/"category4-prospective-v3.py")
v=importlib.util.module_from_spec(spec);spec.loader.exec_module(v)
def sha(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""):h.update(chunk)
    return h.hexdigest()
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source",type=Path,required=True);p.add_argument("--root",type=Path,required=True);p.add_argument("--development",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));args=p.parse_args()
    if args.root.exists() or args.root.resolve().is_relative_to(args.directory.resolve()) or args.root.resolve().is_relative_to(args.source.resolve()):p.error("unsafe output")
    old=v.h.read_json(args.source/"report.json");plan=v.h.read_json(args.source/"plan.json")
    if old["phase"]!="RUST.4-FULL-C.2" or plan["phase"]!="RUST.4-FULL-C.2-PLAN" or old["prospectiveReserveGatePassed"] is not False:raise ValueError("wrong preserved failed cohort")
    if old["plan"]["afterExclusive"]!=plan["afterExclusive"] or old["plan"]["throughInclusive"]!=plan["throughInclusive"] or old["archiveSha256"]!=sha(args.source/"holdout.jsonl"):raise ValueError("source evidence mismatch")
    with v.h.readonly(args.directory) as db:
        if v.h.checkpoint(db,plan["afterExclusive"])!=plan["afterHash"] or v.h.checkpoint(db,plan["throughInclusive"])!=old["plan"]["checkpointHash"]:raise ValueError("source anchor changed")
    args.binary=HERE.parent/"target/release/meme-fee-holdout";args.native_binary=HERE.parent/"target/release/meme-category4-evidence";args.env=HERE.parent/".env";args.execute=False;args.retrospective=True
    args.root.mkdir(parents=True)
    shutil.copy2(args.source/"holdout.jsonl",args.root/"holdout.jsonl")
    for batch in sorted((args.source/"native").glob("batch-*")):
        if not batch.is_dir():continue
        dest=args.root/"native"/batch.name/"transactions";dest.mkdir(parents=True)
        for source in (batch/"transactions").glob("*.json"):
            if source.is_file() and not source.is_symlink():shutil.copy2(source,dest/source.name)
    new=plan|{"phase":"RUST.4-FULL-C.7-PLAN","frozenArtifacts":v.fingerprint(args),"originalFailedReportSha256":sha(args.source/"report.json"),"retrospectiveDiagnostic":True}
    v.h.write_json(args.root/"plan.json",new)
    v.run(args)
    result=v.h.read_json(args.root/"report.json")
    if result["nativeRecovery"]["rpcRequests"]!=0 or result["prospectiveReserveGatePassed"] or not result["retrospectiveDiagnostic"]:raise ValueError("invalid retrospective result")
    return 0
if __name__=="__main__":raise SystemExit(main())
