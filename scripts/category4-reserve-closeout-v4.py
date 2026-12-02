#!/usr/bin/env python3
"""C.9: reuse C.8 native evidence, distinguish intake/projection/latency,
replay known five-field economics and resume only incomplete history.
Diagnostic only. No projection mutation or live trades.
"""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import subprocess
import time
HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
v=load("gap_v3","category4-reserve-gap-v3.py")
o=load("origin","category4-gap-origin.py")
p=load("post","category4-post-repair.py")
g=v.g;a=v.a;h=v.h;r=p.r
SOURCE_SHA="b9ca9c5f21ccccc332fa6b072241e42c2bcebd84f088ac456209c58e667eeb83"
PLAN_SHA="821cf153d2a5e5a372bf6685f43413c4880f366ac50c97ab01af7279ca8267c2"
PAGE_CAP=8
TX_CAP=96

def resume(args,cs,old,history):
    """Verify and continue the stored descending pagination; never replay pages."""
    txs=dict(old["nativeTransactions"]);requests=0;tr=0;stop=None;statuses={}
    addresses={k for x in cs for k in (x["pool"],*x["vaults"].values())}
    if set(history)!=addresses:raise ValueError("history address set changed")
    secret=None
    for address,z in history.items():
        cases=[x for x in cs if address in (x["pool"],*x["vaults"].values())]
        lower=min(x["previous"]["slot"] for x in cases)
        seen=set();last=2**63-1;hits=[]
        for page in z["pages"]:
            if not page or not g.page_valid(page,last,seen):raise ValueError("saved history invalid")
            last=page[-1]["slot"]
            hits.extend(w for w in page if any(x["previous"]["slot"]<=w["slot"]<=x["current"]["slot"] for x in cases))
        if hits!=z["hits"] or (last<lower)!=z["lowerBoundCrossed"]:raise ValueError("saved history bounds")
        if z["lowerBoundCrossed"] or not args.execute:continue
        if not z["pages"]:continue
        before=z["pages"][-1][-1]["signature"]
        if secret is None:secret=a.rpc.rpc.env_key(args.env)
        for _ in range(PAGE_CAP):
            if stop:break
            requests+=1;status,page=g.rpc_history(secret,address,before,requests)
            if status in g.STOP:stop=status
            if status!="SUCCESS":z["status"]=status;break
            if not page:z["status"]="HISTORY_ENDED_BEFORE_BOUND";break
            if not g.page_valid(page,last,seen):z["status"]="INVALID_PAGE_ORDER_OR_IDENTITY";break
            z["pages"].append(page);last=page[-1]["slot"];before=page[-1]["signature"]
            z["hits"].extend(w for w in page if any(x["previous"]["slot"]<=w["slot"]<=x["current"]["slot"] for x in cases))
            z["oldestSlot"]=last
            z["lowerBoundCrossed"]=last<lower
            z["status"]="LOWER_BOUND_CROSSED" if last<lower else "ADDITIONAL_PAGE_LIMIT"
            if last<lower:break
            time.sleep(.15)
    targets={};conflicts=set()
    for z in history.values():
        for w in z["hits"]:
            if w["err"] is not None:continue
            sig,slot=w["signature"],w["slot"]
            if sig in targets and targets[sig]!=slot:conflicts.add(sig)
            targets[sig]=slot
    cache=args.root/"transactions";cache.mkdir()
    extra={sig:slot for sig,slot in targets.items() if sig not in txs and sig not in conflicts}
    archive,archive_rows=v.archive_native(args,extra,args.root) if extra else ({},0)
    for sig,slot in sorted(targets.items(),key=lambda z:(z[1],z[0])):
        if sig in conflicts:txs.pop(sig,None);statuses[sig]="CONFLICT";continue
        if a.rpc.identity(txs.get(sig),sig,slot):statuses[sig]="C8_SAVED";continue
        if sig in archive:txs[sig]=archive[sig];statuses[sig]="ARCHIVE";continue
        if stop or tr>=TX_CAP or not args.execute:statuses[sig]="NOT_ATTEMPTED";continue
        if secret is None:secret=a.rpc.rpc.env_key(args.env)
        tr+=1;status,tx=a.rpc.rpc.fetch(secret,sig,requests+tr);statuses[sig]=status
        if status in g.STOP:stop=status
        if status=="SUCCESS" and a.rpc.identity(tx,sig,slot):
            txs[sig]=tx;a.rpc.cache_write(cache/(sig+".json"),tx,sig,slot)
        elif status=="SUCCESS":statuses[sig]="IDENTITY_UNVERIFIED"
        time.sleep(.15)
    return txs,{"additionalHistoryRequests":requests,"additionalTransactionRequests":tr,"archiveTransactionRows":archive_rows,"rpcStopped":stop,"transactionStatuses":statuses}

def replay(case,native):
    previous,current=case["previous"],case["current"]
    issues=[];rows=[]
    for z in native["nativeTransactions"]:
        ep=z["vaultEndpoints"];events=z["swapEvents"]
        if ep is None or events is None:issues.append({"signature":z["signature"],"reason":"NATIVE_EVIDENCE_UNAVAILABLE"});continue
        if not events and not any(w["delta"] for w in ep.values()):continue
        if z["boundary"] or len(events)!=1 or any("pre" not in w or "post" not in w for w in ep.values()):
            issues.append({"signature":z["signature"],"reason":"BOUNDARY_OR_MULTI_EVENT_OR_OTHER_ACTIVITY"});continue
        e=events[0];name=e["name"];parent=e["nativeParent"];buy=name=="BuyEvent"
        f={k:str(e["fields"][k]) if ty in ("u64","i64","i128") else e["fields"][k] for k,ty in g.s.EVENTS[name]["fields"]}
        base=f["base_amount_out" if buy else "base_amount_in"];quote=f["quote_amount_in" if buy else "quote_amount_out"]
        if not parent or f.get("ix_name") not in (None,parent):
            issues.append({"signature":z["signature"],"reason":"NATIVE_PARENT_UNVERIFIED"});continue
        t=(previous["mint"],case["pool"],r.QUOTES.get(previous["quote"]),"buy" if buy else "sell",base,quote)
        key=z["signature"]+":"+str(e["position"])
        step=p.model.trade_step(name,z["slot"],key,f,t,parent)
        pre=[ep[k]["pre"] for k in ("base","quote")];post=[ep[k]["post"] for k in ("base","quote")]
        if step is None or (step["preBase"],step["preRawQuote"],step["baseDelta"],step["quoteDelta"])!=(pre[0],pre[1],post[0]-pre[0],post[1]-pre[1]) or step["creatorIdentity"]!=previous["coinCreator"]:
            issues.append({"signature":z["signature"],"reason":"MODEL_OR_IDENTITY_MISMATCH","step":step,"nativePre":pre,"nativePost":post});continue
        rows.append({"signature":z["signature"],"slot":z["slot"],"pre":pre,"post":post,"step":step,"projectionStatus":e["projectionStatus"]})
    ordered=p.order(previous,current,rows)
    comparison=None
    if native["nativeInteriorEndpointsExactCandidate"] and ordered is not None and not issues:
        comparison=r.comparison(previous,current,[x["step"] for x in ordered])
    exact=bool(comparison and comparison["allEndpointsExact"] and comparison["allTradePreReservesExact"] and all(x["offsetPreExact"] and x["creatorPostExact"] for x in comparison["observations"]))
    return {"allFiveFieldsExact":exact,"uniqueNativeEndpointOrder":ordered is not None,"issues":issues,"comparison":comparison,"steps":rows,"canonicalTradeAdmissionVerified":False}

def origins(args,targets):
    if not targets:return []
    sigs=sorted({x["signature"] for x in targets})
    if len(sigs)>32:raise ValueError("receipt target limit")
    sp=args.root/"origin-signatures.json";h.write_json(sp,sigs)
    path=args.root/"origin-receipts.jsonl"
    with path.open("xb") as f:
        subprocess.run([str(args.receipt_binary.resolve()),str(args.directory),str(v.AFTER),str(v.THROUGH),str(sp),v.CHECKPOINT],stdout=f,check=True)
    rows=collections.defaultdict(list);summary=None;last=v.AFTER
    with h.readonly(args.directory) as db,path.open() as f:
        for line in f:
            z=json.loads(line)
            if summary is not None:raise ValueError("trailing scan output")
            if z["type"]=="SUMMARY":summary=z;continue
            rid=z["receiptId"]
            if z["type"]!="MATCHED_RECEIPT" or not last<rid<=v.THROUGH or z["signature"] not in sigs or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("receipt provenance")
            last=rid;rows[z["signature"]].append(z)
        if summary is None or any(summary.get(k)!=val for k,val in {"afterExclusive":v.AFTER,"throughInclusive":v.THROUGH,"checkpointHash":v.CHECKPOINT,"receiptsScanned":v.THROUGH-v.AFTER,"signatureCount":len(sigs),"matchedReceipts":sum(map(len,rows.values()))}.items()):raise ValueError("incomplete receipt scan")
        out=[]
        for x in targets:
            ev=[o.evidence(z,x["payloadHex"]) for z in rows[x["signature"]]]
            matches=db.execute("""SELECT key,receipt_id,state FROM event WHERE signature=? AND slot=? AND program='pumpswap' AND json_extract(body,'$.payload')=? ORDER BY receipt_id,key""",(x["signature"],x["slot"],x["payloadHex"])).fetchall()
            out.append({k:val for k,val in x.items() if k!="payloadHex"}|{"payloadSha256":a.digest(bytes.fromhex(x["payloadHex"])),"classification":o.classify(ev),"receipts":ev,"currentProjectionMatches":matches})
    return out

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source",type=Path,required=True,help="C.7 reserve replay root")
    ap.add_argument("--gap",type=Path,required=True,help="C.8 gap root")
    ap.add_argument("--root",type=Path,required=True)
    ap.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    ap.add_argument("--env",type=Path,default=Path(".env"))
    ap.add_argument("--binary",type=Path,default=HERE.parent/"target/release/meme-category4-evidence")
    ap.add_argument("--receipt-binary",type=Path,default=HERE.parent/"target/release/meme-category4-receipts")
    ap.add_argument("--execute",action="store_true",help="resume incomplete address history only")
    args=ap.parse_args()
    if args.root.exists() or any(args.root.resolve().is_relative_to(x.resolve()) for x in (args.directory,args.source,args.gap)):ap.error("new safe output root")
    if v.digest(args.source/"report.json")!=SOURCE_SHA or v.digest(args.gap/"plan.json")!=PLAN_SHA:raise ValueError("source evidence changed")
    old=h.read_json(args.gap/"report.json")
    if old["phase"]!="RUST.4-FULL-C.8" or old["sourceReportSha256"]!=SOURCE_SHA or old["planSha256"]!=PLAN_SHA or old["nativeRawReserveExactIntervals"]!=7:raise ValueError("wrong C.8 result")
    cs=v.cases(args);history=h.read_json(args.gap/"history.json")
    args.root.mkdir(parents=True)
    txs,stats=resume(args,cs,old,history)
    h.write_json(args.root/"history.json",history)
    results=[];targets=[]
    for x in cs:
        z=g.summarize_case(x,history,txs)
        z["fiveFieldReplay"]=replay(x,z)
        z["previous"]=x["previous"];z["current"]=x["current"]
        for w in z["nativeTransactions"]:
            for e in w["swapEvents"] or []:
                if e["projectionStatus"]!="AT_OR_BEFORE_CUTOFF":
                    targets.append({"signature":w["signature"],"slot":w["slot"],"pool":x["pool"],"payloadHex":e["payloadHex"],"nativeParent":e["nativeParent"],"projectionStatus":e["projectionStatus"]})
        results.append(z)
    # A newly found event can appear in several intervals; retain pool/payload
    # distinctions, deduplicate only identical target identity.
    targets=list({(x["signature"],x["slot"],x["pool"],x["payloadHex"]):x for x in targets}.values())
    origin=origins(args,targets)
    out={"phase":"RUST.4-FULL-C.9","sourceReportSha256":SOURCE_SHA,"gapReportSha256":v.digest(args.gap/"report.json"),
         **stats,"nativeRawReserveExactIntervals":sum(z["nativeInteriorEndpointsExactCandidate"] for z in results),
         "nativeFiveFieldExactIntervals":sum(z["fiveFieldReplay"]["allFiveFieldsExact"] for z in results),
         "origins":origin,"cases":results,"nativeTransactions":txs,"prospectiveReserveGatePassed":False,**dict.fromkeys(a.FLAGS,False),
         "limitations":["Diagnostic native replay does not admit missing trades to canonical projection. A late receipt is not point-in-time knowledge.",
                        "Conflicting confirmed snapshot/finalized transaction evidence remains unresolved; no assumed fork or stale RPC cause.",
                        "Address pagination continues saved pages, not full chain proof. Exact source counter replay is not independent qualification."]}
    h.write_json(args.root/"report.json",out)
    print(json.dumps({k:w for k,w in out.items() if k not in ("nativeTransactions","cases","transactionStatuses")}|
        {"cases":[{"pool":z["pool"],"receipts":z["receipts"],"historyAddressCoverage":z["historyAddressCoverage"],"nativeInteriorResidual":z["nativeInteriorResidual"],
                   "nativeBoundaryDeltaNotApplied":z["nativeBoundaryDeltaNotApplied"],"rawExact":z["nativeInteriorEndpointsExactCandidate"],
                   "fiveFieldExact":z["fiveFieldReplay"]["allFiveFieldsExact"],"counterComparison":z["fiveFieldReplay"]["comparison"],"issues":z["fiveFieldReplay"]["issues"]} for z in results],"report":str(args.root/"report.json")},indent=2))
    return 0
if __name__=="__main__":raise SystemExit(main())
