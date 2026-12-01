#!/usr/bin/env python3
"""RUST.7CD-R1.1: recover only frozen missing AMM transaction witnesses.
Existing Helius getTransaction; no writes to source or canonical index.
"""
import argparse
import collections
import contextlib
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import time

def load(name,file):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file))
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
    return mod
native=load("native","rust7cd-native.py")
rpc=load("rpc","rust7m-rpc-probe.py")
a=native.a;d=native.d;m=native.m

def verify_manifest(db,v):
    if v.get("phase")!="RUST.7C-R1/7D-R1" or v.get("baselineReproduced") is not True:
        raise ValueError("repair baseline not reproduced")
    if v.get("ammRowsCompared")!=15487 or len(v.get("exceptions",[]))!=39 or len(v.get("controls",[]))>12:
        raise ValueError("unexpected frozen population")
    roles=collections.Counter(w["kind"] for w in v["exceptions"])
    if roles!={"EXACT_INPUT":25,"STANDARD_PAYMENT":14}:raise ValueError("unexpected exception split")
    cursor=v["projectionCursor"];rid=v["canonicalRowid"];at=v["asOfMs"]
    if db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]<cursor:
        raise ValueError("projection checkpoint unavailable")
    h=db.execute("SELECT sha256 FROM live.location WHERE id=?",(cursor,)).fetchone()
    if h is None:h=db.execute("SELECT sha256 FROM legacy.receipts WHERE id=?",(cursor,)).fetchone()
    if h is None or h[0]!=v["checkpointHash"]:raise ValueError("checkpoint mismatch")
    seen=set();sigslots={}
    for w in v["exceptions"]+v["controls"]:
        key=w["eventKey"]
        if key in seen:raise ValueError("duplicate event witness")
        seen.add(key)
        row=db.execute("""SELECT e.signature,t.slot,t.receipt_id,t.mint,t.pair,t.quote_symbol,t.side,t.base_raw,t.quote_raw,t.chain_at,t.received,t.rowid,t.price_kind,e.body
          FROM trade t JOIN event e ON t.key=e.key WHERE t.key=?""",(key,)).fetchone()
        if row is None or tuple(row[:11])!=tuple(w[k] for k in ("signature","slot","receiptId","mint","pair","quoteSymbol","side","baseRaw","eventQuoteRaw","chainAtMs","receivedAtMs")):
            raise ValueError("canonical witness mismatch")
        if row[11]>rid or row[2]>cursor or not at-300000<row[9]<=at or row[10]>at or row[12]!=a.AMM:
            raise ValueError("witness outside frozen cohort")
        e=json.loads(row[13])
        if e["fields"]!=w["fields"] or e["payload"]!=w["nativeEventPayload"]:raise ValueError("event body mismatch")
        st=a.state(e["fields"],a.AMM,w["side"],int(w["baseRaw"]),int(w["eventQuoteRaw"]))
        if st is None or list(map(str,st[0]))!=w["reserveState"]:raise ValueError("reserve witness mismatch")
        if len(native.decode(w["signature"]))!=64:raise ValueError("invalid signature")
        if sigslots.setdefault(w["signature"],w["slot"])!=w["slot"]:raise ValueError("conflicting signature slots")
    return sigslots

def identity(tx,sig,slot):
    if not isinstance(tx,dict) or tx.get("slot")!=slot:return False
    sigs=tx.get("transaction",{}).get("signatures")
    meta=tx.get("meta")
    return isinstance(sigs,list) and bool(sigs) and sigs[0]==sig and isinstance(meta,dict) and "err" in meta and meta["err"] is None

def cache_read(path,sig,slot):
    if not path.exists():return None
    if path.is_symlink() or not path.is_file() or path.stat().st_size>16*1024*1024:raise ValueError("unsafe cached transaction")
    v=json.loads(path.read_text())
    tx=v["transaction"];raw=json.dumps(tx,sort_keys=True,separators=(",",":")).encode()
    if v["signature"]!=sig or v["slot"]!=slot or v["transactionSha256"]!=hashlib.sha256(raw).hexdigest() or not identity(tx,sig,slot):
        raise ValueError("cached transaction integrity mismatch")
    return v

def cache_write(path,tx,sig,slot):
    raw=json.dumps(tx,sort_keys=True,separators=(",",":")).encode()
    v={"signature":sig,"slot":slot,"receivedAtMs":time.time_ns()//1000000,
       "source":"HELIUS_GET_TRANSACTION_CONFIRMED","transactionSha256":hashlib.sha256(raw).hexdigest(),"transaction":tx}
    tmp=path.with_suffix(".tmp")
    with tmp.open("x") as f:
        json.dump(v,f,separators=(",",":"));f.flush();os.fsync(f.fileno())
    os.replace(tmp,path)
    return v

def detail(w,z):
    f=w["fields"];rates={k:f.get(k) for k in m.RATES};fees={k:f.get(k) for k in m.FEES}
    return {"eventKey":w["eventKey"],"signature":w["signature"],"slot":w["slot"],"kind":w["kind"],"side":w["side"],
        "instruction":f.get("ix_name"),"quoteSymbol":w["quoteSymbol"],"mint":w["mint"],"reserveState":w["reserveState"],
        "baseRaw":w["baseRaw"],"eventQuoteRaw":w["eventQuoteRaw"],"targetRaw":w["targetRaw"],
        "rates":rates,"fees":fees,"coinCreatorIsDefault":f.get("coin_creator")==d.ZERO,
        "protocolRecipientIsDefault":f.get("protocol_fee_recipient")==d.ZERO,
        "accountingFields":{k:f.get(k) for k in ("max_quote_amount_in","user_quote_amount_in","user_quote_amount_out","quote_amount_in_with_lp_fee","quote_amount_out_without_lp_fee","cashback_fee_basis_points","cashback","buyback_fee","holder_rewards","creator_fee_unclaimed","virtual_quote_reserves","can_boost")},
        "bestCandidateResidualRaw":w["signedResiduals"].get("EVENT:CREATOR_EXEMPT:MINUS_ONE" if w["kind"]=="EXACT_INPUT" else "CREATOR_EXEMPT:LEGACY_MINUS_CASHBACK"),
        "inspectionStatus":z["status"],"nativeInstruction":z.get("instruction"),"arg0Raw":z.get("arg0Raw"),"arg1Raw":z.get("arg1Raw"),
        "nativeBudgetMatchesEventFields":z.get("nativeBudgetMatchesEventFields"),"nativeBudgetModels":z.get("nativeBudgetModels"),
        "nominalUserPaymentRaw":z.get("nominalUserPaymentRaw"),"eventPaymentMatchesNominalUserTransfer":z.get("eventPaymentMatchesNominalUserTransfer"),
        "paymentCandidateTransferMatches":z.get("paymentCandidateTransferMatches")}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--repair",type=Path,required=True);p.add_argument("--native",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output-dir",type=Path,required=True);p.add_argument("--env",type=Path,default=Path(".env"))
    p.add_argument("--max-requests",type=int,default=51);p.add_argument("--execute",action="store_true")
    args=p.parse_args()
    if not 1<=args.max_requests<=51:p.error("request cap 1-51")
    if args.output_dir.resolve().is_relative_to(args.directory.resolve()) or args.output_dir.is_symlink():p.error("unsafe output")
    data=args.repair.read_bytes();v=json.loads(data);prior=json.loads((args.native/"summary.json").read_text())
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON");db.execute("BEGIN");sigslots=verify_manifest(db,v);db.rollback()
    rows=v["exceptions"]+v["controls"]
    if prior.get("phase")!="RUST.7CD-R1-NATIVE-WITNESSES" or {(r["eventKey"],r["signature"]) for r in prior["results"]}!={(w["eventKey"],w["signature"]) for w in rows}:
        raise ValueError("native report does not match frozen manifest")
    retained={}
    for line in (args.native/"transactions.jsonl").open():
        r=json.loads(line)
        if r["type"]=="TRANSACTION" and r["signature"] in sigslots and identity(r["transaction"],r["signature"],sigslots[r["signature"]]):
            retained[r["signature"]]=r["transaction"]
    # Exceptions first, then controls. Unique signatures only, original manifest order.
    order=list(dict.fromkeys(w["signature"] for w in rows))
    missing=[s for s in order if s not in retained]
    manifest={"phase":"RUST.7CD-R1.1","repairSha256":hashlib.sha256(data).hexdigest(),"sourceCursor":v["projectionCursor"],
        "signatures":[{"signature":s,"slot":sigslots[s]} for s in order]}
    if not args.execute:
        print(json.dumps({"phase":manifest["phase"],"mode":"PLAN_ONLY","uniqueSignatures":len(order),"archiveRetained":len(retained),
            "missing":len(missing),"maximumRequestsThisRun":min(len(missing),args.max_requests)},indent=2));return 0
    args.output_dir.mkdir(parents=True,exist_ok=True)
    mp=args.output_dir/"manifest.json"
    if mp.exists():
        if mp.is_symlink() or json.loads(mp.read_text())!=manifest:raise ValueError("resume manifest mismatch")
    else:
        with mp.open("x") as f:json.dump(manifest,f,indent=2)
    cache=args.output_dir/"transactions"
    if cache.is_symlink():raise ValueError("unsafe cache")
    cache.mkdir(exist_ok=True)
    captured={};statuses={};sources={};attempts=0;stopped=None;key=None
    for s in order:
        if s in retained:
            captured[s]=retained[s];statuses[s]="ARCHIVE_RETAINED";sources[s]="ARCHIVE";continue
        path=cache/(s+".json")
        cached=cache_read(path,s,sigslots[s])
        if cached:
            captured[s]=cached["transaction"];statuses[s]="CACHED_SUCCESS";sources[s]="RPC_CACHE";continue
        if stopped or attempts>=args.max_requests:
            statuses[s]="NOT_ATTEMPTED";continue
        if key is None:key=rpc.env_key(args.env)
        attempts+=1
        status,tx=rpc.fetch(key,s,attempts)
        if status=="SUCCESS":
            if identity(tx,s,sigslots[s]):
                cached=cache_write(path,tx,s,sigslots[s])
                captured[s]=tx;sources[s]="RPC_RECOVERED"
            else:status="IDENTITY_OR_SUCCESS_UNVERIFIED"
        statuses[s]=status
        # No retry within run; stop further requests on credential/rate errors.
        if status in ("HTTP_429","HTTP_401","HTTP_403","RPC_ERROR_-32005"):stopped=status
        time.sleep(0.25)
    results=[];counts=collections.Counter();models=collections.Counter();compact=[]
    for w in rows:
        s=w["signature"];tx=captured.get(s)
        z=native.inspect(w,tx) if tx is not None else {"status":statuses[s]}
        role="CONTROL" if w["baselineStatus"]=="EXACT" else w["kind"]
        counts[role+":"+z["status"]]+=1
        for name,r in z.get("nativeBudgetModels",{}).items():
            models[role+":"+name+(":EXACT" if r["matchesObserved"] else ":MISMATCH")]+=1
        for name,ok in z.get("paymentCandidateTransferMatches",{}).items():
            models[role+":TRANSFER:"+name+(":EXACT" if ok else ":MISMATCH")]+=1
        results.append({"eventKey":w["eventKey"],"signature":s,"role":role,"fetchStatus":statuses[s],"source":sources.get(s),"inspection":z})
        if role!="CONTROL":compact.append(detail(w,z))
    report={"phase":manifest["phase"],"sourceCursor":v["projectionCursor"],"uniqueSignatures":len(order),
        "requestsAttemptedThisRun":attempts,"requestLimit":args.max_requests,"stoppedReason":stopped,"transactionsAvailable":len(captured),
        "fetchCounts":dict(collections.Counter(statuses.values())),"inspectionCounts":dict(counts),"modelCounts":dict(models),
        "exceptionWitnesses":compact,"results":results,"allTransactionsAvailable":len(captured)==len(order),
        "repairVerified":False,"feeScheduleVerified":False,"coverageComplete":False,"executionReady":False,
        "limitations":["Confirmed RPC transaction details, fetched after original snapshot; retrospective forensic evidence only.",
          "Successful responses are cached for resume; absent/error results remain unresolved. No retries within run or fallback provider.",
          "Native invocation and nominal transfer inspection does not prove spendable wallet balance or fee schedule. No canonical writes."]}
    path=args.output_dir/"summary.json";tmp=path.with_suffix(".tmp")
    with tmp.open("x") as f:json.dump(report,f,indent=2)
    os.replace(tmp,path)
    print(json.dumps({k:x for k,x in report.items() if k not in ("results","exceptionWitnesses")},indent=2))
    return 0 if report["allTransactionsAvailable"] else 1
if __name__=="__main__":raise SystemExit(main())
