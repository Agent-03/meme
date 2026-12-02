#!/usr/bin/env python3
"""C.1J: post-repair counter replay and remaining coverage inventory, offline."""
import argparse
import collections
import importlib.util
import json
from pathlib import Path
import subprocess
HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
g=load("gap","category4-gap-history.py")
nr=load("replay","category4-native-replay.py")
r=nr.r;h=g.h;a=g.a
model=load('model_v2','category4-model-v2.py')
GAP_SHA="ec36e165be0ed504644d17f87edeb7f2967271ba0e5b169eeafc83fb04d1a2e3"
QUAL_SHA="5c02b36d00e907bf6c955f5006c30dd7bf75a39fc6652e4239049f66292e772d"
CURSOR=13752867
HASH="624f1c09f58828ca641e2575e03b9712c02ef4dc18dca89b16121f56304e8c07"
REFUSED={12267036,13504616,13648128}
REPAIRED={"d867602c4770d130f3a1a858b83f3c9a6650b51fa53cb53fa9cb85e560658a22",
          "90edb69d194a3cb26e7cd39ae825b6ff215ea324749806011011fd7de4ece93b",
          "dfb9f584e6eb05fe5ab8584ecae6279c4bae667bb6b0d06070a877ca4bc2aa55",
          "672b84319861a01994f3aefe195d1399455d8dd4433afcca686f58be73ea57cf"}

def order(p,c,rows):
    """Use native pre/post token endpoints, never receipt arrival or fee residuals."""
    state=(p["base"],p["rawQuote"]);out=[]
    by=collections.defaultdict(list)
    for x in rows:by[x["slot"]].append(x)
    for slot,items in sorted(by.items()):
        while items:
            match=[x for x in items if tuple(x["pre"])==state]
            if len(match)!=1:return None
            x=match[0];items.remove(x);out.append(x);state=tuple(x["post"])
    return out if state==(c["base"],c["rawQuote"]) else None

def replay(db,cases,gap):
    old={tuple(x["receipts"]):x for x in gap["cases"]};out=[];restored=set()
    for x in cases:
        original=old[g.pair(x)];p,c=x["previous"],x["current"];rows=[];issues=[]
        if not original["nativeInteriorEndpointsExactCandidate"] or original["pool"]!=x["pool"]:raise ValueError("wrong native interval")
        for z in original["nativeTransactions"]:
            sig,slot=z["signature"],z["slot"];tx=gap["nativeTransactions"][sig]
            if not a.rpc.identity(tx,sig,slot):raise ValueError("native transaction identity")
            ep=g.endpoints(tx,x)
            if ep!=z["vaultEndpoints"] or ep is None:raise ValueError("native endpoint reproduction failed")
            events=g.event_rows(tx,x)
            if events is None:raise ValueError("native event scope unavailable")
            if not any(v["delta"] for v in ep.values()) and not events:continue
            if z["boundary"] or len(events)!=1 or any("pre" not in v or "post" not in v for v in ep.values()):
                issues.append({"signature":sig,"reason":"BOUNDARY_OR_UNSUPPORTED_NATIVE_TRANSACTION"});continue
            e=events[0];f=e["fields"];payload=e["payloadHex"];parent=e["nativeParent"]
            matches=db.execute("""SELECT e.key,e.receipt_id,e.body,t.mint,t.pair,t.quote_symbol,t.side,t.base_raw,t.quote_raw,t.price_kind
                FROM event e JOIN trade t ON t.key=e.key WHERE e.signature=? AND e.slot=? AND e.program='pumpswap' AND json_extract(e.body,'$.payload')=?""",(sig,slot,payload)).fetchall()
            if len(matches)!=1:issues.append({"signature":sig,"reason":"CANONICAL_TRADE_MISSING_OR_AMBIGUOUS"});continue
            key,rid,body,*t,kind=matches[0];body=json.loads(body)
            normalized={k:str(f[k]) if ty in ("u64","i64","i128") else f[k] for k,ty in g.s.EVENTS[e["name"]]["fields"]}
            if body["fields"]!=normalized or kind!=r.r.a.AMM or not parent:raise ValueError("projected native event mismatch")
            ph=a.digest(bytes.fromhex(payload))
            if ph in REPAIRED:
                if body.get("admission",{}).get("retrospectiveRepair") is not True:raise ValueError("repair provenance missing")
                restored.add(ph)
            # A SellEvent may lack ix_name; derive only from independently
            # scoped native parent, never from price/counter residuals.
            if f.get("ix_name") not in (None,parent):raise ValueError("parent disagreement")
            model_fields=normalized|{"ix_name":parent}
            original_step=r.trade_step(e["name"],slot,key,model_fields,tuple(t))
            step=model.trade_step(e["name"],slot,key,model_fields,tuple(t),parent)
            pre=[ep[k]["pre"] for k in ("base","quote")]
            post=[ep[k]["post"] for k in ("base","quote")]
            if step is None:issues.append({"signature":sig,"reason":"FROZEN_MODEL_UNSUPPORTED","parent":parent,
                "fields":f,"baseDelta":post[0]-pre[0],"quoteDelta":post[1]-pre[1]})
            elif (step["preBase"],step["preRawQuote"],step["baseDelta"],step["quoteDelta"])!=(pre[0],pre[1],post[0]-pre[0],post[1]-pre[1]):
                issues.append({"signature":sig,"reason":"MODEL_NATIVE_DELTA_MISMATCH","step":step,"pre":pre,"post":post})
            rows.append({"signature":sig,"slot":slot,"pre":pre,"post":post,"step":step,"key":key,
                         "receipt":rid,"parent":parent,"payloadSha256":ph,"originalModelSupported":original_step is not None})
        ordered=order(p,c,rows)
        comp=None;exact=False
        if ordered is not None and not issues:
            steps=[z["step"] for z in ordered]
            if any(s["mint"]!=p["mint"] or s["quoteSymbol"]!=r.QUOTES.get(p["quote"]) or s["creatorIdentity"]!=p["coinCreator"] for s in steps):
                issues.append({"reason":"MODEL_IDENTITY_MISMATCH"})
            else:
                comp=r.comparison(p,c,steps)
                exact=comp["allEndpointsExact"] and comp["allTradePreReservesExact"] and all(o["offsetPreExact"] and o["creatorPostExact"] for o in comp["observations"])
        out.append({"source":x["source"],"pool":x["pool"],"receipts":list(g.pair(x)),"originalResiduals":x["comparison"]["residuals"],
                    "uniqueNativeEndpointOrder":ordered is not None,"orderedTrades":ordered,"issues":issues,"counterComparison":comp,
                    "allFiveFieldsExact":exact})
    if restored!=REPAIRED:raise ValueError("not all original restored payloads verified")
    return out

def pending(db):
    rows=db.execute("""SELECT dependency,count(*),min(slot),max(slot) FROM event
       WHERE state='PENDING' AND json_extract(body,'$.admission.kind')='SCOPED_SUCCESSFUL_TRANSACTION_SWAP_CPI'
       GROUP BY dependency ORDER BY count(*) DESC,dependency""").fetchall()
    counts=collections.Counter();groups=[]
    for dep,count,lo,hi in rows:
        if not isinstance(dep,str) or ":" not in dep:raise ValueError("invalid pending dependency")
        kind,key=dep.split(":",1)
        job=db.execute("SELECT attempts,next_at,last_reason,priority FROM recovery WHERE kind=? AND key=?",(kind,key)).fetchone()
        mapping=db.execute("SELECT mint,quote FROM pool WHERE address=?",(key,)).fetchone() if kind=="pool" else None
        token=db.execute("SELECT curve,quote,supply,mint_supply FROM token WHERE mint=?",(mapping[0] if mapping else key,)).fetchone()
        reason="POOL_MAPPING_MISSING" if kind=="pool" and mapping is None else "TOKEN_IDENTITY_OR_SUPPLY_MISSING" if token is None or not token[0] or not token[1] or (token[2] is None and token[3] is None) else "DEPENDENCY_READY_OR_OTHER"
        counts[reason]+=count
        groups.append({"dependency":dep,"events":count,"slots":[lo,hi],"classification":reason,"recoveryJob":job})
    return {"events":sum(counts.values()),"dependencies":len(groups),"counts":dict(counts),"groups":groups}

def settlements(q,archive):
    by={(x["signature"],x["slot"]):x["settlement"] for x in q["nativeRecovery"]["settlements"]}
    rejects=collections.Counter();samples={};sweeps=collections.Counter()
    for x in by.values():
        for e in x.get("events",[]):
            if e.get("event")!="SweepPoolFeeEvent":continue
            key=(e.get("instruction"),e.get("status"),e.get("poolVaultAddressBound"),x["status"],x.get("archivePayloadMultiplicityExact"))
            sweeps[key]+=1
    with archive.open() as f:
        for line in f:
            z=json.loads(line)
            if z["type"]!="LP_EVENTS":continue
            for u in z["report"].get("unknown",[]):
                raw=bytes.fromhex(u["payload"]);layout=g.st.SCHEMAS.get(raw[:8])
                if layout is None:label="UNKNOWN";tail=None
                else:
                    label=layout[0];size=8+sum({"pubkey":32,"u64":8,"i64":8,"u8":1}[t] for _,t in layout[1]);tail=raw[size:].hex()
                native=by.get((z["signature"],int(z["slot"])),{})
                matches=[e for e in native.get("events",[]) if e["payload"]==u["payload"]]
                k=(label,len(raw),tail,u["reason"],native.get("status","NOT_RECOVERED"),matches[0]["status"] if len(matches)==1 else None)
                rejects[k]+=1
                samples.setdefault(k,{"signature":z["signature"],"receipt":z["receiptId"],"slot":z["slot"],"payloadHex":u["payload"],
                    "nativeMatches":matches})
    return {"lpRejected":[{"event":k[0],"bytes":k[1],"opaqueTailHex":k[2],"reason":k[3],"nativeStatus":k[4],"scopeStatus":k[5],"count":v,"sample":samples[k]} for k,v in rejects.items()],
            "sweepDiagnostics":[{"instruction":k[0],"status":k[1],"vaultBound":k[2],"transactionStatus":k[3],"archiveMultiplicityExact":k[4],"count":v} for k,v in sweeps.items()]}

def refused(args,rows,plan):
    output=[]
    for window in plan["ranges"]:
        lo,hi,sha=window["after"],window["through"],window["hash"]
        selected=[z for z in rows if lo<z["receiptId"]<=hi]
        if not selected:continue
        if hi-lo!=500_000:raise ValueError("extractor requires fixed 500k windows")
        sigs=sorted({z["signature"] for z in selected})
        sp=args.root/f"refused-{lo}-signatures.json";h.write_json(sp,sigs)
        path=args.root/f"refused-{lo}-receipts.jsonl"
        with path.open("xb") as f:
            subprocess.run([str(args.binary.resolve()),str(args.directory),str(lo),str(hi),str(sp),sha],stdout=f,check=True)
        summary=None;found=set()
        with h.readonly(args.directory) as db,path.open() as f:
            for line in f:
                z=json.loads(line)
                if summary is not None:raise ValueError("trailing extractor rows")
                if z["type"]=="SUMMARY":summary=z;continue
                rid=z["receiptId"]
                old=next((v for v in selected if v["receiptId"]==rid),None)
                if old is None:continue
                if rid in found or z["receiptHash"]!=old["receiptHash"] or h.checkpoint(db,rid)!=z["receiptHash"] or z["signature"]!=old["signature"]:raise ValueError("refused receipt provenance")
                found.add(rid);report=z["currentDecode"]
                if report["rejected"]!=old["rejected"]:raise ValueError("decoder rejection changed")
                output.append({"receipt":rid,"signature":z["signature"],"rejected":report["rejected"],"unknown":report["unknown"],
                    "decodedSwapCount":old["decodedSwapCount"]})
        if found!={z["receiptId"] for z in selected} or summary is None or summary["checkpointHash"]!=sha or summary["receiptsScanned"]!=hi-lo:raise ValueError("incomplete refused scan")
    return output

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"));p.add_argument("--development",type=Path,required=True)
    p.add_argument("--qualification",type=Path,required=True);p.add_argument("--backfill",type=Path,required=True)
    p.add_argument("--root",type=Path,required=True);p.add_argument("--binary",type=Path,default=HERE.parent/"target/release/meme-category4-receipts")
    args=p.parse_args()
    if args.root.exists() or args.root.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    qp=args.qualification/"report.json";gp=args.qualification/"gap-history-20261202-041426.json"
    if a.digest(qp.read_bytes())!=QUAL_SHA or a.digest(gp.read_bytes())!=GAP_SHA:raise ValueError("frozen source changed")
    q=h.read_json(qp);gap=h.read_json(gp);plan=h.read_json(args.backfill/"plan.json")
    summary=h.read_json(args.backfill/"apply-summary.json")
    if summary["mode"]!="apply" or summary["counts"]["insertedEvents"]!=1635 or summary["insertedEventStates"]!={"PENDING":405,"TRADE":642,"UNSUPPORTED_QUOTE":588} or not summary["projectionCursorUnchanged"]:raise ValueError("wrong repair report")
    refused_rows=[]
    for w in plan["ranges"]:
        z=h.read_json(args.backfill/f'apply-{w["after"]}-{w["through"]}.json')
        if not z["committed"] or z["archiveCheckpointHash"]!=w["hash"]:raise ValueError("repair window provenance")
        refused_rows.extend(z["refused"])
    if len(refused_rows)!=3 or {z["receiptId"] for z in refused_rows}!=REFUSED:raise ValueError("wrong refusal population")
    cases=g.load_cases(args)
    with h.readonly(args.directory) as db:
        if db.execute("SELECT cursor,hash FROM checkpoint WHERE id=1").fetchone()!=(CURSOR,HASH):raise ValueError("expected stopped projection checkpoint")
        replay_rows=replay(db,cases,gap)
        pending_rows=pending(db)
    scope=settlements(q,args.qualification/"holdout.jsonl")
    args.root.mkdir(parents=True,exist_ok=False)
    refused_report=refused(args,refused_rows,plan)
    out={"phase":"RUST.4-FULL-C.1J","originalQualificationReportSha256":QUAL_SHA,"nativeGapReportSha256":GAP_SHA,
         "replay":replay_rows,"fiveFieldExactIntervals":sum(x["allFiveFieldsExact"] for x in replay_rows),
         "pending":pending_rows,"refused":refused_report,**scope,"rpcRequests":0,**dict.fromkeys(a.FLAGS,False),
         "limitations":["Retrospective native endpoint ordering, not original causal knowledge or chain-wide ordering proof.",
                        "Original frozen model preserved; new native-scoped documented retained multi-hop candidate is separately labeled and compared to native endpoints; unsupported routes remain unresolved.",
                        "Opaque LP tails and sweep scopes are diagnostic, never admitted by this report. No projection writes, RPC, or qualification promotion."]}
    h.write_json(args.root/"report.json",out)
    print(json.dumps(out|{"pending":{k:v for k,v in pending_rows.items() if k!="groups"},"report":str(args.root/"report.json")},indent=2))
if __name__=="__main__":main()
