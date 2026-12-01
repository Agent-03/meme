#!/usr/bin/env python3
"""Export immutable R1.3 event inputs and frozen Python expectations for Rust shadow parity."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import os

HERE=Path(__file__).resolve().parent
PARENT="62ed08b34c42c29a45455e5adbf2069ee338853c"
spec=importlib.util.spec_from_file_location("qualified",HERE/"rust7cd-qualified-native.py")
q=importlib.util.module_from_spec(spec);spec.loader.exec_module(q)
r=q.r;h=q.h
COUNTS=(15487,20548,25789)
LABELS=("ORIGINAL","DEVELOPMENT_HOLDOUT","INDEPENDENT_EVENT_HOLDOUT")
MEMBERSHIP=("b5cfcba7f9f9ade16ecc07e0be25240d024d3b1ac7581116d5c856c4dabd6db9",
            "55d35fd91d1a619004113bc5560781603f1428c6a7cffb23a12f8b7a266eadd9",
            "1f6b1a18951d6d009bdd94a94f0d051f883a2718a58c13c36deb4f4cb603601e")
FIELDS=("pool_base_token_reserves","pool_quote_token_reserves","virtual_quote_reserves",
        "lp_fee_basis_points","protocol_fee_basis_points","coin_creator_fee_basis_points","cashback_fee_basis_points","coin_creator","ix_name")
def export_row(w):
    v,checks=r.evaluate(w,r.calculate)
    if v is None or not all(checks.values()):raise ValueError("frozen model regression")
    return {"type":"ROW","eventKey":w["eventKey"],"side":w["side"],"kind":w["kind"],"quoteSymbol":w["quoteSymbol"],
            "baseRaw":w["baseRaw"],"eventQuoteRaw":w["eventQuoteRaw"],"fields":{k:w["fields"].get(k) for k in FIELDS},
            "expected":{"base":str(v["base"]),"gross":str(v["gross"]),"fees":[str(f) for f in v["fees"]],"payment":str(v["payment"])},
            "reserveState":w["reserveState"]}
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--qualified",type=Path,required=True);p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True);args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    source=HERE/"rust7cd-qualified-native.py"
    if source.read_bytes()!=subprocess.check_output(["git","show",PARENT+":scripts/"+source.name],cwd=HERE.parent):raise ValueError("native plan helper changed")
    manifest=q.plan(args);report=h.read_json(args.qualified)
    groups=(report["original"],report["failedHoldout"],report["freshHoldout"])
    args.output.parent.mkdir(parents=True,exist_ok=True)
    temp=args.output.with_name(args.output.name+".tmp")
    digest=hashlib.sha256();all_keys=set();all_sigs=set();prior=None;maxslot=-1
    try:
        with temp.open("x") as out,h.readonly(args.directory) as db:
            def write(v):
                line=h.stable(v)+b"\n";digest.update(line);out.write(line.decode("utf-8"))
            write({"type":"HEADER","schema":"RUST7CD_SHADOW_V1","qualifiedSha256":manifest["qualifiedSha256"],
                   "modelSha256":manifest["freeze"]["modelSha256"],"counts":list(COUNTS),"membershipSha256":list(MEMBERSHIP)})
            for idx,g in enumerate(groups):
                s=g["snapshot"];membership=hashlib.sha256();local_sigs=set();local_maxslot=-1;count=0
                for rid,w in r.rows(db,s):
                    if prior is not None and (w["signature"] in all_sigs or w["slot"]<=maxslot or rid<=prior["canonicalRowid"] or w["receiptId"]<=prior["projectionCursor"]):continue
                    if w["eventKey"] in all_keys:raise ValueError("duplicate event key")
                    all_keys.add(w["eventKey"]);local_sigs.add(w["signature"]);local_maxslot=max(local_maxslot,w["slot"])
                    membership.update(h.stable(w)+b"\n");count+=1
                    write(export_row(w)|{"population":LABELS[idx]})
                if count!=COUNTS[idx] or membership.hexdigest()!=MEMBERSHIP[idx] or g["membershipSha256"]!=MEMBERSHIP[idx]:raise ValueError("population membership mismatch")
                all_sigs.update(local_sigs);maxslot=max(maxslot,local_maxslot);prior=s
            out.write(json.dumps({"type":"END","rows":len(all_keys),"contentSha256":digest.hexdigest()},separators=(",",":"))+"\n")
            out.flush();os.fsync(out.fileno())
        # Do not overwrite an earlier fixture, even if another writer appeared.
        os.link(temp,args.output);temp.unlink()
    except BaseException:
        # Preserve an incomplete export as .tmp for investigation.
        raise
    print(json.dumps({"phase":"RUST.7CD-R1.4S","rows":len(all_keys),"counts":list(COUNTS),"qualifiedSha256":manifest["qualifiedSha256"],
                      "contentSha256":digest.hexdigest(),"output":str(args.output),"rpcRequests":0},indent=2))
if __name__=="__main__":main()
