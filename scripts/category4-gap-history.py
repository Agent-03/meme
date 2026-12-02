#!/usr/bin/env python3
"""Category 4 C.1F: bounded native-history investigation of three failed intervals.
Never modify the original reports, projection, or qualification rules.
"""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import urllib.request
import urllib.parse
import urllib.error
import time

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("swap",HERE/"category4-swap-simulation.py")
s=importlib.util.module_from_spec(spec);spec.loader.exec_module(s)
a=s.a;m=s.m;n=s.n;h=a.h
spec=importlib.util.spec_from_file_location("settlement",HERE/"category4-native-settlement.py")
st=importlib.util.module_from_spec(spec);spec.loader.exec_module(st)
ARCHIVE="bc01697e46aa0061a78ed70c25dce90231e6bc0fef0405f06423baa1af6b75e8"
DEV_HASH="5881567eb7ddb3bb41860831fa30fb844b83701e991bf69d366eee708d1e3271"
CHECKPOINT="006b3de71d7e38a1f4931478d714358f21a460adbcc0e5e1175ae8d5611d4741"
PAIRS={(12319906,12347332),(13108923,13142937),(12961320,12980815)}
PAGE_CAP=4
TX_CAP=64
STOP=s.STOP

def pair(x):
    return (x["previous"]["receipt"],x["current"]["receipt"])
def load_cases(args):
    q=h.read_json(args.qualification/"report.json")
    dpath=args.development/"native-replay-corrected-20261202-030158.json"
    if a.digest(dpath.read_bytes())!=DEV_HASH:raise ValueError("development report changed")
    d=h.read_json(dpath)
    if q["phase"]!="RUST.4-FULL-C.1" or q["prospectiveReserveGatePassed"] or q["archiveSha256"]!=ARCHIVE or q["plan"]["checkpointHash"]!=CHECKPOINT or (q["counts"]["eligible:ACTIVE"],q["counts"]["exact:ACTIVE"])!=(101,99):raise ValueError("wrong failed qualification")
    cases=[x|{"source":"DEVELOPMENT","cutoff":12673353} for x in d["intervals"] if not x["exact"]]
    cases += [x|{"source":"PROSPECTIVE","cutoff":13433711} for x in q["intervals"] if not x["exact"]]
    if len(cases)!=3 or {pair(x) for x in cases}!=PAIRS:raise ValueError("wrong failed interval population")
    pools={x["pool"] for x in cases};ids=collections.defaultdict(set);anchors={}
    archive=args.qualification/"holdout.jsonl"
    if a.digest(archive.read_bytes())!=ARCHIVE:raise ValueError("holdout archive changed")
    with h.readonly(args.directory) as db:
        if h.checkpoint(db,13433711)!=CHECKPOINT:raise ValueError("qualification checkpoint changed")
        with archive.open() as f:
            for line in f:
                z=json.loads(line)
                if z["type"]!="POOL_WITNESS":continue
                w=z["witness"]
                if w.get("pool") not in pools:continue
                if h.checkpoint(db,z["receiptId"])!=z["receiptHash"]:raise ValueError("witness provenance")
                if w.get("status")!="PINNED_POOL_COUNTER_CANDIDATE" or w.get("sameRpcResponseContext") is not True:raise ValueError("unqualified witness")
                ids[w["pool"]].add((w["baseVault"],w["quoteVault"],w["mint"],w["quoteMint"]))
                anchors[z["receiptId"]]=w
        for x in cases:
            p,c=x["previous"],x["current"]
            if len(ids[x["pool"]])!=1:raise ValueError("ambiguous vault identity")
            b,v,mint,quote=next(iter(ids[x["pool"]]))
            if any(not a.key(k) for k in (b,v,mint,quote,x["pool"])) or (mint,quote)!=(p["mint"],p["quote"]) or m.canonical_pool(mint,quote)!=x["pool"]:raise ValueError("pool identity mismatch")
            for z in (p,c):
                row=db.execute("SELECT pool,mint,quote,base_raw,quote_raw,slot,received FROM vault_history WHERE receipt_id=?",(z["receipt"],)).fetchone()
                if row!=(z["pool"],z["mint"],z["quote"],str(z["base"]),str(z["rawQuote"]),z["slot"],z["at"]):raise ValueError("original anchor changed")
                if x["source"]=="PROSPECTIVE" and z["receipt"] not in anchors:raise ValueError("original prospective witness missing")
            x["vaults"]={"base":b,"quote":v}
            x["vaultBinding"]="SAME_COHORT_WITNESS" if x["source"]=="PROSPECTIVE" else "LATER_WITNESS_SAME_CANONICAL_POOL"
            rows=[];examined=0
            for k,sg,slot,receipt,name,body in db.execute("SELECT key,signature,slot,receipt_id,name,body FROM event WHERE program='pumpswap' AND slot>=? AND slot<=? ORDER BY slot,receipt_id,ordinal,key LIMIT 50001",(p["slot"],c["slot"])):
                examined+=1
                if examined>50000:raise ValueError("event budget")
                v0=json.loads(body)
                if v0["fields"].get("pool")==x["pool"]:rows.append({"key":k,"signature":sg,"slot":slot,"receipt":receipt,"name":name,"payload":v0.get("payload")})
            x["projectedEvents"]=rows
    return cases

def rpc_history(secret,address,before,index):
    opts={"commitment":"finalized","limit":1000}
    if before is not None:opts["before"]=before
    body=json.dumps({"jsonrpc":"2.0","id":index,"method":"getSignaturesForAddress","params":[address,opts]}).encode()
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args,**kwargs):return None
    req=urllib.request.Request("https://mainnet.helius-rpc.com/?"+urllib.parse.urlencode({"api-key":secret}),data=body,headers={"Content-Type":"application/json"})
    try:
        with urllib.request.build_opener(NoRedirect()).open(req,timeout=25) as f:raw=f.read(4*1024*1024+1)
        if len(raw)>4*1024*1024:return "RESPONSE_TOO_LARGE",None
        v=json.loads(raw)
        if v.get("id")!=index:return "RPC_ID_MISMATCH",None
        if "error" in v:return "RPC_ERROR_"+str(v["error"].get("code")),{"code":v["error"].get("code")}
        return ("SUCCESS",v["result"]) if isinstance(v.get("result"),list) else ("INVALID_RESULT",None)
    except urllib.error.HTTPError as e:return "HTTP_"+str(e.code),None
    except (ValueError,TypeError,OSError):return "TRANSPORT_OR_RESPONSE_ERROR",None

def page_valid(rows,last,seen):
    if len(rows)>1000:return False
    for x in rows:
        if not isinstance(x,dict) or not isinstance(x.get("signature"),str) or len(n.decode(x["signature"]))!=64 or type(x.get("slot"))!=int or x["slot"]<0 or "err" not in x:return False
        if x["slot"]>last or x["signature"] in seen:return False
        last=x["slot"];seen.add(x["signature"])
    return True

def history(args,cases,secret):
    grouped=collections.defaultdict(list)
    for x in cases:
        for address in (x["pool"],*x["vaults"].values()):grouped[address].append(x)
    results={};count=0;stop=None
    for address,windows in grouped.items():
        lo=min(x["previous"]["slot"] for x in windows);pages=[];seen=set();hits=[];before=None;last=2**63-1;complete=False;status="PAGE_LIMIT"
        for page in range(PAGE_CAP):
            if stop:status="RPC_STOPPED";break
            count+=1;status,rows=rpc_history(secret,address,before,count)
            if status in STOP:stop=status
            if status!="SUCCESS":break
            if not page_valid(rows,last,seen):status="INVALID_PAGE_ORDER_OR_IDENTITY";break
            pages.append(rows)
            hits.extend(x for x in rows if any(y["previous"]["slot"]<=x["slot"]<=y["current"]["slot"] for y in windows))
            if not rows or rows[-1]["slot"]<lo:
                # A nonempty newer page must actually cross the lower bound;
                # an empty history alone cannot prove historical coverage.
                complete=bool(rows) and rows[-1]["slot"]<lo
                status="LOWER_BOUND_CROSSED" if complete else "HISTORY_ENDED_BEFORE_BOUND"
                break
            before=rows[-1]["signature"];last=rows[-1]["slot"];status="PAGE_LIMIT"
            time.sleep(.15)
        results[address]={"status":status,"lowerBoundCrossed":complete,"oldestSlot":None if not pages or not pages[-1] else pages[-1][-1]["slot"],"pages":pages,"hits":hits}
    return results,count,stop

def endpoints(tx,x):
    ws=a.writable_accounts(tx);bal=st.token_balances(tx)
    if ws is None or bal is None:return None
    out={}
    for label,key in x["vaults"].items():
        mint=x["previous"]["mint" if label=="base" else "quote"]
        # If the account is not writable, native key metadata establishes zero
        # change even if the RPC omitted its token-balance record.
        if key not in ws:
            out[label]={"delta":0,"notWritable":True};continue
        if any(key not in b for b in bal):return None
        p,c=[b[key] for b in bal]
        if p[:3]!=c[:3] or p[0]!=mint or p[1]!=x["pool"] or p[2] not in n.TOKEN_PROGRAMS:return None
        out[label]={"pre":p[3],"post":c[3],"delta":c[3]-p[3]}
    return out

def event_rows(tx,x):
    seq=n.flatten(tx)
    if seq is None:return None
    rows=[]
    for i,ix in enumerate(seq):
        raw=ix["payload"]
        if ix["ix"].get("programId")!=m.AMM or not raw.startswith(n.CPI):continue
        payload=raw[len(n.CPI):];decoded=s.load_event(payload)
        if decoded is None:continue
        name,f,layout=decoded
        if f["pool"]!=x["pool"]:continue
        link=n.scope(seq,ix);parent=link[0] if link else None
        matches=[z for z in x["projectedEvents"] if z["signature"]==tx["transaction"]["signatures"][0] and z["payload"]==payload.hex()]
        rows.append({"name":name,"position":[ix["outer"],ix["index"]],"payloadHex":payload.hex(),"layout":layout,"fields":f,
            "nativeParent":parent["name"] if parent else None,"projectedMatches":matches,
            "projectionStatus":"AT_OR_BEFORE_CUTOFF" if any(z["receipt"]<=x["cutoff"] for z in matches) else "PROJECTED_LATE" if matches else "NOT_IN_PROJECTION"})
    return rows

def summarize_case(x,hist,txs):
    p,c=x["previous"],x["current"];lo,hi=p["slot"],c["slot"]
    addresses=[x["pool"],*x["vaults"].values()]
    hits={};conflict=False
    for address in addresses:
        for z in hist[address]["hits"]:
            if not lo<=z["slot"]<=hi:continue
            sig=z["signature"];v=(z["slot"],z["err"] is None)
            if sig in hits and hits[sig]!=v:conflict=True
            hits[sig]=v
    rows=[];missing=[];total={"base":0,"quote":0};boundary={"base":0,"quote":0};counts=collections.Counter()
    for sig,(slot,ok) in sorted(hits.items(),key=lambda v:(v[1][0],v[0])):
        if not ok:counts["failedNativeTransactions"]+=1;continue
        native=txs.get(sig)
        if not a.rpc.identity(native,sig,slot):
            missing.append(sig);continue
        ep=endpoints(native,x);ev=event_rows(native,x)
        if ep is None:missing.append(sig)
        else:
            target=boundary if slot in (lo,hi) else total
            for k in target:target[k]+=ep[k]["delta"]
        rows.append({"signature":sig,"slot":slot,"boundary":slot in (lo,hi),"vaultEndpoints":ep,"swapEvents":ev,
                     "nativeFeeLamports":native["meta"].get("fee")})
        for e in ev or []:counts[e["projectionStatus"]]+=1
    expected={"base":c["base"]-p["base"],"quote":c["rawQuote"]-p["rawQuote"]}
    complete=all(hist[z]["lowerBoundCrossed"] for z in addresses) and not conflict and not missing
    residual={k:expected[k]-total[k] for k in total}
    return {"source":x["source"],"pool":x["pool"],"receipts":list(pair(x)),"slots":[lo,hi],"vaultBinding":x["vaultBinding"],"vaults":x["vaults"],
            "historyAddressCoverage":{z:hist[z]["status"] for z in addresses},"providerHistoryBoundsReached":complete,
            "nativeSignaturesInWindow":len(hits),"unavailableSuccessfulSignatures":missing,"identityConflict":conflict,
            "nativeInteriorDelta":total,"nativeBoundaryDeltaNotApplied":boundary,"observedAnchorDelta":expected,
            "nativeInteriorResidual":residual,"nativeInteriorEndpointsExactCandidate":complete and not any(residual.values()) and not any(boundary.values()),
            "eventProjectionCounts":dict(counts),"originalResiduals":x["comparison"]["residuals"],"nativeTransactions":rows,
            "originalQualificationChanged":False,"completeChainCoverageVerified":False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--qualification",type=Path,required=True);p.add_argument("--development",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--output",type=Path,required=True)
    p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true");args=p.parse_args()
    if args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    cases=load_cases(args)
    if not args.execute:
        print(json.dumps({"status":"PLAN_ONLY","cases":[{k:x[k] for k in ("source","pool","vaults","previous","current","projectedEvents")} for x in cases],"maxHistoryRequests":24,"maxTransactionRequests":TX_CAP},indent=2));return 0
    secret=a.rpc.rpc.env_key(args.env);hist,count,stop=history(args,cases,secret);txs={};targets={};conflicts=set()
    for z in hist.values():
        for x in z["hits"]:
            if x["err"] is not None:continue
            sig=x["signature"]
            if sig in targets and targets[sig]!=x["slot"]:conflicts.add(sig)
            targets[sig]=x["slot"]
    statuses={};requests=0;root=args.output.parent
    root.mkdir(parents=True,exist_ok=True)
    cache=root/"gap-native-cache";cache.mkdir(exist_ok=True)
    for sig,slot in sorted(targets.items(),key=lambda x:(x[1],x[0])):
        if sig in conflicts:statuses[sig]="CONFLICTING_SLOT";continue
        cached=None
        for path in (args.qualification/"native"/"transactions"/(sig+".json"),args.development/"transactions"/(sig+".json"),cache/(sig+".json")):
            cached=a.rpc.cache_read(path,sig,slot)
            if cached is not None:break
        if cached is not None:txs[sig]=cached["transaction"];statuses[sig]="CACHE_SUCCESS";continue
        if stop or requests>=TX_CAP:statuses[sig]="NOT_ATTEMPTED";continue
        requests+=1;status,tx=a.rpc.rpc.fetch(secret,sig,count+requests);statuses[sig]=status
        if status in STOP:stop=status
        if status=="SUCCESS" and a.rpc.identity(tx,sig,slot):
            a.rpc.cache_write(cache/(sig+".json"),tx,sig,slot);txs[sig]=tx
        elif status=="SUCCESS":statuses[sig]="IDENTITY_UNVERIFIED"
        time.sleep(.15)
    rows=[summarize_case(x,hist,txs) for x in cases]
    out={"phase":"RUST.4-FULL-C.1F","qualificationReportSha256":a.digest((args.qualification/"report.json").read_bytes()),
         "developmentReportSha256":DEV_HASH,"historyRequests":count,"transactionRequests":requests,"rpcStopped":stop,
         "transactionStatusCounts":dict(collections.Counter(statuses.values())),"transactionStatuses":statuses,
         "history":hist,"nativeTransactions":txs,"cases":rows,**dict.fromkeys(a.FLAGS,False),
         "limitations":["Diagnostic only; original frozen cohort remains failed. Provider address history is not full block coverage.",
                        "Both vaults and pool queried; strict interior only, all boundary deltas reported separately.",
                        "Older development vault binding uses later canonical pool witnesses; not an independent historical vault identity proof.",
                        "Transaction-wide token endpoints, not per-instruction counter or fee verification; same-slot order not inferred. No projection writes or trades."]}
    h.write_json(args.output,out)
    print(json.dumps({k:v for k,v in out.items() if k not in ("history","nativeTransactions","transactionStatuses","cases")}|
        {"cases":[{k:v for k,v in x.items() if k!="nativeTransactions"}|{"nativeTransactions":[{k:v for k,v in z.items() if k!="swapEvents"}|{"swapEvents":[{k:v for k,v in e.items() if k not in ("fields","payloadHex","projectedMatches")} for e in z["swapEvents"]] if z["swapEvents"] is not None else None} for z in x["nativeTransactions"]]} for x in rows],"report":str(args.output)},indent=2))
    return 0
if __name__=="__main__":raise SystemExit(main())
