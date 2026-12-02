#!/usr/bin/env python3
"""C.1G: distinguish missing intake, truncated logs and projection omissions.
Read-only archive scan, reuse existing native evidence. No RPC or repair writes.
"""
import argparse
import base64
import collections
import importlib.util
import json
from pathlib import Path
import subprocess

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("gap",HERE/"category4-gap-history.py")
g=importlib.util.module_from_spec(spec);spec.loader.exec_module(g)
a=g.a;h=g.h;n=g.n;s=g.s
MISSING={
 "asn5tcsqwMwePP582Ae5Upu2W9iifxEjdjyPTPkJCqjk99zGEmjmfv7iB1APpDhiQF471TA5r3WZZfMy4rckN8v",
 "6FNZBMfZZgWMHGDhvi3xBMQY8rgxc5Eo1FCP2hYPfRd98sSxKwn7Utd2wDPfpdscwTFMR9ad9Z5jCXZDQVR5fwM",
 "32suXoLaGxKyucjQ31ahFGK27coo9wC3e6w9bSx2WWTuSa53Uvrf2RQACTvyTaxKWtLgPiXVSBjPVGopztmNscPz",
 "5hkjZ9KF3uzDrJ6vDEZk7vUTX922iXo2PsKhzVDJ7KqD35RMR7EkRgkBmvso56eQuqrs9ZfZLmKnsRTVVdtL6hjF"}
QUAL_SHA="5c02b36d00e907bf6c955f5006c30dd7bf75a39fc6652e4239049f66292e772d"
WINDOWS={"DEVELOPMENT":(12173353,12673353,a.HASH),
         "PROSPECTIVE":(12933711,13433711,g.CHECKPOINT)}

def logs(raw):
    z=raw.get("rawTransaction",raw)
    return z.get("meta",{}).get("logMessages") if "meta" in z else raw.get("logs")
def log_payload(rows,payload):
    if not isinstance(rows,list):return False
    encoded=base64.b64encode(bytes.fromhex(payload)).decode()
    return any(x=="Program data: "+encoded for x in rows)
def evidence(row,payload):
    raw=row["raw"];r=row.get("currentDecode") or {};ls=logs(raw)
    z=raw.get("rawTransaction")
    cpi=False
    if isinstance(z,dict):
        seq=n.flatten(z)
        cpi=seq is not None and any(x["ix"].get("programId")==s.m.AMM and x["payload"]==n.CPI+bytes.fromhex(payload) for x in seq)
    return {"receipt":row["receiptId"],"kind":row["kind"],"slot":row["slot"],
            "logRetention":raw.get("logRetention"),"observedSuccess":raw.get("observedSuccess"),
            "explicitTruncation":isinstance(ls,list) and any(isinstance(x,str) and "log truncated" in x.lower() for x in ls),
            "logPayloadPresent":log_payload(ls,payload),"cpiPayloadPresent":cpi,
            "storedEventCount":row["storedEventCount"],
            "currentDecoderTargetPresent":any(x["payload"]==payload and x["program"]=="pumpswap" for x in r.get("events",[])),
            "decoderTruncated":r.get("truncated"),"decoderRejected":r.get("rejected"),
            "decoderMixedOrder":r.get("mixedOrderUnverified"),"decoderFailedInvocation":r.get("failedInvocation")}
def classify(rows):
    if not rows:return "NO_SIGNATURE_RECEIPT_IN_FROZEN_SPAN"
    if any(x["currentDecoderTargetPresent"] for x in rows):return "DECODABLE_RECEIPT_PROJECTION_INVESTIGATION"
    if any(x["cpiPayloadPresent"] or x["logPayloadPresent"] for x in rows):return "RAW_PAYLOAD_PRESENT_DECODER_OR_RETENTION_GATE"
    if any(x["explicitTruncation"] or x["decoderTruncated"] or x["logRetention"] not in (None,"FULL") for x in rows):return "TRUNCATED_OR_INCOMPLETE_RECEIPT_NO_TARGET_PAYLOAD"
    return "SIGNATURE_OBSERVED_TARGET_PAYLOAD_ABSENT"
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--development",type=Path,required=True);p.add_argument("--qualification",type=Path,required=True)
    p.add_argument("--gap-report",type=Path,required=True);p.add_argument("--output-dir",type=Path,required=True)
    p.add_argument("--binary",type=Path,default=HERE.parent/"target/release/meme-category4-receipts")
    args=p.parse_args()
    if args.output_dir.exists() or args.output_dir.resolve().is_relative_to(args.directory.resolve()):p.error("new research output directory required")
    if a.digest((args.qualification/"report.json").read_bytes())!=QUAL_SHA:raise ValueError("qualification report changed")
    cases=g.load_cases(args);v=h.read_json(args.gap_report)
    if v["phase"]!="RUST.4-FULL-C.1F" or v["qualificationReportSha256"]!=QUAL_SHA or v["developmentReportSha256"]!=g.DEV_HASH or len(v["cases"])!=3:raise ValueError("wrong gap report")
    by_pair={g.pair(x):x for x in cases};targets=collections.defaultdict(list);seen=set()
    for c in v["cases"]:
        x=by_pair[tuple(c["receipts"])]
        if not c["nativeInteriorEndpointsExactCandidate"] or c["pool"]!=x["pool"] or c["source"]!=x["source"]:raise ValueError("native history not exact")
        for z in c["nativeTransactions"]:
            tx=v["nativeTransactions"][z["signature"]]
            if not a.rpc.identity(tx,z["signature"],z["slot"]):raise ValueError("native transaction identity")
            # Recompute native event membership from stored native transaction.
            # Projection can have later backfills, so use original reported status
            # for cohort label but keep current projection lookup separately.
            fresh=g.event_rows(tx,x)
            if fresh is None:raise ValueError("native scope unavailable")
            for old in z["swapEvents"] or []:
                matches=[e for e in fresh if e["position"]==old["position"] and e["payloadHex"]==old["payloadHex"] and e["nativeParent"]==old["nativeParent"]]
                if len(matches)!=1:raise ValueError("native event changed")
                missing=old["projectionStatus"]=="NOT_IN_PROJECTION"
                if missing:seen.add(z["signature"])
                targets[c["source"]].append({"signature":z["signature"],"slot":z["slot"],"pool":c["pool"],
                     "payload":old["payloadHex"],"nativeParent":old["nativeParent"],"name":old["name"],"originalMissing":missing,
                     "nativeLogsContainPayload":log_payload(logs(tx),old["payloadHex"]),
                     "nativeLogsExplicitTruncation":any(isinstance(l,str) and "log truncated" in l.lower() for l in (logs(tx) or [])),
                     "currentProjectionMatches":matches[0]["projectedMatches"]})
    if seen!=MISSING:raise ValueError("missing population changed")
    args.output_dir.mkdir(parents=True,exist_ok=False);results=[];summaries={}
    for label,rows in targets.items():
        lo,hi,sha=WINDOWS[label];sig=sorted({x["signature"] for x in rows})
        plan=args.output_dir/(label.lower()+"-signatures.json");h.write_json(plan,sig)
        path=args.output_dir/(label.lower()+"-receipts.jsonl")
        with path.open("xb") as f:subprocess.run([str(args.binary.resolve()),str(args.directory),str(lo),str(hi),str(plan),sha],stdout=f,check=True)
        by_sig=collections.defaultdict(list);summary=None;count=0;last=lo
        with h.readonly(args.directory) as db,path.open() as f:
            if h.checkpoint(db,hi)!=sha:raise ValueError("checkpoint mismatch")
            for line in f:
                z=json.loads(line)
                if summary is not None:raise ValueError("trailing archive rows")
                if z["type"]=="SUMMARY":summary=z;continue
                rid=z["receiptId"]
                if z["type"]!="MATCHED_RECEIPT" or not last<rid<=hi or z["signature"] not in sig or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("receipt provenance")
                last=rid;count+=1;by_sig[z["signature"]].append(z)
        if summary is None or any(summary.get(k)!=vv for k,vv in {"afterExclusive":lo,"throughInclusive":hi,"checkpointHash":sha,"receiptsScanned":hi-lo,"signatureCount":len(sig),"matchedReceipts":count}.items()):raise ValueError("incomplete receipt scan")
        summaries[label]=summary|{"sha256":a.digest(path.read_bytes())}
        for row in rows:
            ev=[evidence(z,row["payload"]) for z in by_sig[row["signature"]]]
            results.append({k:v for k,v in row.items() if k!="payload"}|{"source":label,"payloadSha256":a.digest(bytes.fromhex(row["payload"])),"receipts":ev,"classification":classify(ev)})
    out={"phase":"RUST.4-FULL-C.1G","gapReportSha256":a.digest(args.gap_report.read_bytes()),
         "missingNativeEvents":sum(x["originalMissing"] for x in results),"controls":sum(not x["originalMissing"] for x in results),
         "missingClassifications":dict(collections.Counter(x["classification"] for x in results if x["originalMissing"])),
         "scans":summaries,"results":results,"rpcRequests":0,**dict.fromkeys(a.FLAGS,False),
         "limitations":["Signature matches within the two original frozen receipt spans only; no receipt does not establish provider-side fault or absence outside those spans.",
                        "Current decode compared to retained receipt, not a claim that historical projection used identical code.",
                        "Original qualification remains failed; no collector or projection changes."]}
    h.write_json(args.output_dir/"report.json",out)
    print(json.dumps(out|{"report":str(args.output_dir/"report.json")},indent=2))
if __name__=="__main__":main()
