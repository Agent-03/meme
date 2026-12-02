#!/usr/bin/env python3
"""C.8: bounded native history for the nine newly exposed C.7 discrepancies.
Original report remains failed. Archive/cache first, only read-only RPC.
"""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import time
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("gap",HERE/"category4-gap-history.py")
g=importlib.util.module_from_spec(spec);spec.loader.exec_module(g)
a=g.a;h=g.h
AFTER=13754728
THROUGH=14254728
CHECKPOINT="b8de96f12ef3f5d742064dca884b587a952bd8b3a9f62d1f6f2a4712803e5d4d"
ARCHIVE="06a1b90f285c0b07c8533a074d84c8c52e2089da1e6f17b6ae1f3713e63b4f40"
PARENT_SHA="186b89873b497a62ec93843feb2b7efd1681aed66efc63a3b667360ee6e2c414"
TX_CAP=128
def digest(path):
    z=hashlib.sha256()
    with path.open("rb") as f:
        for b in iter(lambda:f.read(1024*1024),b""):z.update(b)
    return z.hexdigest()
def cases(args):
    q=h.read_json(args.source/"report.json");plan=q["plan"]
    if q["phase"]!="RUST.4-FULL-C.7" or q["retrospectiveDiagnostic"] is not True or q["prospectiveReserveGatePassed"] is not False or plan["originalFailedReportSha256"]!=PARENT_SHA:raise ValueError("wrong C.7 diagnostic")
    if (plan["afterExclusive"],plan["throughInclusive"],plan["checkpointHash"],q["archiveSha256"])!=(AFTER,THROUGH,CHECKPOINT,ARCHIVE):raise ValueError("wrong cohort bounds")
    if digest(args.source/"holdout.jsonl")!=ARCHIVE:raise ValueError("cohort archive digest changed")
    rows=[v|{"source":"C.7-RETROSPECTIVE","cutoff":THROUGH} for v in q["intervals"] if not v["exact"]]
    if len(rows)!=9 or sum(bool(v["steps"]) for v in rows)!=7:raise ValueError("expected seven active and two control discrepancies")
    ids=collections.defaultdict(set);anchors={}
    pools={x["pool"] for x in rows}
    with h.readonly(args.directory) as db:
        if h.checkpoint(db,AFTER)!=plan["afterHash"] or h.checkpoint(db,THROUGH)!=CHECKPOINT:raise ValueError("source archive changed")
        with (args.source/"holdout.jsonl").open() as f:
            for line in f:
                z=json.loads(line)
                if z["type"]!="POOL_WITNESS":continue
                w=z["witness"]
                if w.get("pool") not in pools:continue
                if h.checkpoint(db,z["receiptId"])!=z["receiptHash"] or w["status"]!="PINNED_POOL_COUNTER_CANDIDATE" or w["sameRpcResponseContext"] is not True:raise ValueError("witness provenance")
                ids[w["pool"]].add((w["baseVault"],w["quoteVault"],w["mint"],w["quoteMint"]))
                anchors[z["receiptId"]]=w
        for x in rows:
            p,c=x["previous"],x["current"]
            if len(ids[x["pool"]])!=1:raise ValueError("ambiguous vault binding")
            b,v,mint,quote=next(iter(ids[x["pool"]]))
            if (mint,quote)!=(p["mint"],p["quote"]) or g.m.canonical_pool(mint,quote)!=x["pool"]:raise ValueError("pool identity")
            for w in (p,c):
                if w["receipt"] not in anchors or anchors[w["receipt"]]["pool"]!=x["pool"]:raise ValueError("anchor witness missing")
                observed=db.execute("SELECT pool,mint,quote,base_raw,quote_raw,slot,received FROM vault_history WHERE receipt_id=?",(w["receipt"],)).fetchone()
                if observed!=(w["pool"],w["mint"],w["quote"],str(w["base"]),str(w["rawQuote"]),w["slot"],w["at"]):raise ValueError("canonical anchor mismatch")
            x["vaults"]={"base":b,"quote":v};x["vaultBinding"]="SAME_COHORT_WITNESS"
            events=[]
            for i,(key,sig,slot,rid,name,body) in enumerate(db.execute("""SELECT key,signature,slot,receipt_id,name,body FROM event
                WHERE program='pumpswap' AND slot>=? AND slot<=? ORDER BY slot,receipt_id,ordinal,key LIMIT 50001""",(p["slot"],c["slot"]))):
                if i>=50000:raise ValueError("event population bound")
                z=json.loads(body)
                if z["fields"].get("pool")==x["pool"]:
                    events.append({"key":key,"signature":sig,"slot":slot,"receipt":rid,"name":name,"payload":z.get("payload"),"admission":z.get("admission")})
            x["projectedEvents"]=events
    return rows
def archive_native(args,targets,root):
    """Read all matching retained transaction receipts for the frozen range."""
    if not targets:return {},0
    if len(targets)>512:return {},0 # explicit extractor bound, remaining requests still bounded
    sigpath=root/"signatures.json";h.write_json(sigpath,sorted(targets))
    path=root/"archive-transactions.jsonl"
    with path.open("xb") as f:
        subprocess.run([str(args.binary.resolve()),str(args.directory),str(AFTER),str(THROUGH),str(sigpath),CHECKPOINT],stdout=f,check=True)
    rows=collections.defaultdict(list);summary=None;seen=set()
    with h.readonly(args.directory) as db,path.open() as f:
        for line in f:
            z=json.loads(line)
            if summary is not None:raise ValueError("trailing archive capture rows")
            if z["type"]=="SUMMARY":summary=z;continue
            sig=z["signature"];rid=z["receiptId"]
            if z["type"]!="TRANSACTION" or sig not in targets or not AFTER<rid<=THROUGH or rid in seen or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("archive capture provenance")
            seen.add(rid)
            if a.rpc.identity(z["transaction"],sig,targets[sig]) and a.writable_accounts(z["transaction"]) is not None:
                rows[sig].append(z["transaction"])
    if summary is None or summary["checkpointHash"]!=CHECKPOINT or summary["receiptsScanned"]!=THROUGH-AFTER or summary["signaturesRequested"]!=len(targets) or summary["transactionRows"]!=len(seen):raise ValueError("incomplete archive scan")
    # Multiple usable native observations must agree in economically material
    # content. Do not select whichever one yields a desired residual.
    good={}
    for sig,txs in rows.items():
        ref=txs[0]
        if all(tx["transaction"]==ref["transaction"] and tx["meta"]==ref["meta"] for tx in txs):good[sig]=ref
    return good,len(seen)
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source",type=Path,required=True);p.add_argument("--root",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--env",type=Path,default=Path(".env"))
    p.add_argument("--binary",type=Path,default=HERE.parent/"target/release/meme-category4-evidence");p.add_argument("--execute",action="store_true")
    args=p.parse_args()
    if args.root.exists() or args.root.resolve().is_relative_to(args.directory.resolve()) or args.root.resolve().is_relative_to(args.source.resolve()):p.error("new safe output directory required")
    cs=cases(args)
    plan={"phase":"RUST.4-FULL-C.8-PLAN","sourceReportSha256":digest(args.source/"report.json"),"maxHistoryRequests":len({k for x in cs for k in (x["pool"],*x["vaults"].values())})*g.PAGE_CAP,"maxTransactionRequests":TX_CAP,
        "cases":[{"pool":x["pool"],"receipts":list(g.pair(x)),"slots":[x["previous"]["slot"],x["current"]["slot"]],"vaults":x["vaults"],"activity":"ACTIVE" if x["steps"] else "CONTROL","residuals":x["comparison"]["residuals"],"steps":x["steps"]} for x in cs]}
    args.root.mkdir(parents=True);h.write_json(args.root/"plan.json",plan)
    if not args.execute:print(json.dumps(plan,indent=2));return 0
    secret=a.rpc.rpc.env_key(args.env)
    history,count,stop=g.history(args,cs,secret);h.write_json(args.root/"history.json",history)
    targets={};conflicts=set()
    for z in history.values():
        for row in z["hits"]:
            if row["err"] is not None:continue
            sig,slot=row["signature"],row["slot"]
            if sig in targets and targets[sig]!=slot:conflicts.add(sig)
            targets[sig]=slot
    txs={};status={};requests=0
    archives,archive_rows=archive_native(args,targets,args.root)
    caches=sorted((args.source/"native").glob("batch-*/transactions"))
    # Reuse successful evidence already captured during C.2/C.7.
    cache=args.root/"transactions";cache.mkdir()
    for sig,slot in sorted(targets.items(),key=lambda item:(item[1],item[0])):
        if sig in conflicts:status[sig]="CONFLICTING_SLOT";continue
        if sig in archives:
            txs[sig]=archives[sig];status[sig]="ARCHIVE_SUCCESS";continue
        found=None
        for path in caches:
            found=a.rpc.cache_read(path/(sig+".json"),sig,slot)
            if found is not None:break
        if found is not None:txs[sig]=found["transaction"];status[sig]="CACHE_SUCCESS";continue
        if stop or requests>=TX_CAP:status[sig]="NOT_ATTEMPTED";continue
        requests+=1;state,tx=a.rpc.rpc.fetch(secret,sig,count+requests);status[sig]=state
        if state in g.STOP:stop=state
        if state=="SUCCESS" and a.rpc.identity(tx,sig,slot):
            a.rpc.cache_write(cache/(sig+".json"),tx,sig,slot);txs[sig]=tx
        elif state=="SUCCESS":status[sig]="IDENTITY_UNVERIFIED"
        time.sleep(.15)
    rows=[g.summarize_case(x,history,txs) for x in cs]
    for x,row in zip(cs,rows):
        row["activity"]="ACTIVE" if x["steps"] else "CONTROL"
        row["originalComparison"]=x["comparison"]
        row["projectedEvents"]=x["projectedEvents"]
        row["replaySteps"]=x["steps"]
    out={"phase":"RUST.4-FULL-C.8","planSha256":digest(args.root/"plan.json"),"sourceReportSha256":plan["sourceReportSha256"],
        "historyRequests":count,"transactionRequests":requests,"archiveTransactionRows":archive_rows,"rpcStopped":stop,
        "transactionStatusCounts":dict(collections.Counter(status.values())),"transactionStatuses":status,"nativeTransactions":txs,"cases":rows,
        "nativeRawReserveExactIntervals":sum(row["nativeInteriorEndpointsExactCandidate"] for row in rows),
        "originalQualificationChanged":False,"prospectiveReserveGatePassed":False,**dict.fromkeys(a.FLAGS,False),
        "limitations":["Nine discrepancies fixed from previously observed cohort. Raw endpoint reconciliation is not counter conservation.",
        "All boundary-slot deltas separately recorded; missing provider history remains unresolved, no assumed zero.",
        "Complete address history is not full block coverage. No projection repairs or live trades."]}
    h.write_json(args.root/"report.json",out)
    print(json.dumps({k:v for k,v in out.items() if k not in ("nativeTransactions","transactionStatuses","cases")}|
        {"cases":[{k:v for k,v in x.items() if k not in ("originalComparison","projectedEvents","replaySteps","nativeTransactions")}|
         {"nativeTransactions":[{k:v for k,v in z.items() if k!="swapEvents"}|{"swapEvents":[{k:v for k,v in e.items() if k not in ("fields","payloadHex","projectedMatches")} for e in z["swapEvents"]] if z["swapEvents"] is not None else None} for z in x["nativeTransactions"]]} for x in rows],
         "report":str(args.root/"report.json")},indent=2))
    return 0
if __name__=="__main__":raise SystemExit(main())
