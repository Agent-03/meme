#!/usr/bin/env python3
"""RUST.7CD-R1.3: chronological AMM holdout, frozen reported-rate model.
Plan is offline/read-only. Native audit is a separate explicit, bounded step.
No live quotes, orders, canonical changes, or model tuning.
"""
import argparse
import collections
import contextlib
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess
import time

HERE=Path(__file__).resolve().parent
FROZEN="709c00053963791f1b310593825d3d82e24d83ff"
MODEL_FILES=("rust7cd-final.py","rust7cd-repair.py","rust7d-exceptions.py",
             "rust7d-amounts.py","rust7d-reconcile.py","rust7a-audit.py")
HELPERS=("rust7cd-native.py","rust7cd-rpc.py","rust7m-rpc-probe.py","rust7m-native.py")
WINDOW=300000
LIMIT=200000
NATIVE_LIMIT=24
DIRECT_BUYS={"buy","buy_v2","buy_exact_quote_in","buy_exact_quote_in_v2"}
PHASE="RUST.7CD-R1.3"

def load(name):
    spec=importlib.util.spec_from_file_location(name,HERE/(name+".py"))
    mod=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

model=load("rust7cd-final")
a=model.a;d=model.d
rpc=load("rust7cd-rpc")
native=rpc.native

def digest(data):return hashlib.sha256(data).hexdigest()
def stable(v):return json.dumps(v,sort_keys=True,separators=(",",":"),allow_nan=False).encode()
def freeze():
    hashes={}
    for name in MODEL_FILES+HELPERS:
        actual=(HERE/name).read_bytes()
        original=subprocess.check_output(["git","show",FROZEN+":scripts/"+name],cwd=HERE.parent)
        if actual!=original:raise ValueError("frozen dependency changed: "+name)
        hashes[name]=digest(actual)
    return {"commit":FROZEN,"dependencies":hashes,"modelSha256":digest(stable({k:hashes[k] for k in MODEL_FILES})),
            "holdoutScriptSha256":digest(Path(__file__).read_bytes())}

def read_json(path):
    if not path.is_file() or path.is_symlink():raise ValueError("missing or unsafe artifact: "+str(path))
    return json.loads(path.read_text())

def write_json(path,v):
    with path.open("x") as f:json.dump(v,f,indent=2,allow_nan=False)

def checkpoint(db,cursor):
    row=db.execute("SELECT sha256 FROM live.location WHERE id=?",(cursor,)).fetchone()
    if row is None:row=db.execute("SELECT sha256 FROM legacy.receipts WHERE id=?",(cursor,)).fetchone()
    if row is None:raise ValueError("checkpoint hash unavailable")
    return row[0]

@contextlib.contextmanager
def readonly(directory):
    with contextlib.closing(sqlite3.connect(a.uri(directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(directory/"meme-rust-v1.sqlite"),))
        db.execute("PRAGMA query_only=ON");db.execute("BEGIN")
        yield db
        db.rollback()

def baseline(db,research,regression):
    _,s=a.read_report(research)
    v=read_json(regression)
    if v.get("phase")!="RUST.7CD-R1.2" or v.get("passed") is not True or v.get("historicalRegressionPassed") is not True or v.get("nativeVerification",{}).get("nativeExceptionsPassed") is not True:
        raise ValueError("accepted R1.2 regression required")
    keys=("projectionCursor","canonicalRowid","checkpointHash","asOfMs")
    if any(v.get(k)!=s.get(k) for k in keys) or s.get("phase")!="RUST.7A-C" or checkpoint(db,s["projectionCursor"])!=s["checkpointHash"]:
        raise ValueError("original snapshot mismatch")
    counts=v.get("counts",{})
    if any(counts.get(k)!=n for k,n in (("EXACT_INPUT:total",8203),("EXACT_INPUT:EXACT",8203),("STANDARD_PAYMENT:total",7284),("STANDARD_PAYMENT:EXACT",7284))) or v.get("exceptions")!=[]:
        raise ValueError("accepted historical population mismatch")
    rows=db.execute("""SELECT e.signature,t.slot FROM trade t JOIN event e ON t.key=e.key
      WHERE t.price_kind=? AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=? LIMIT 15488""",
      (a.AMM,s["asOfMs"]-WINDOW,s["asOfMs"],s["asOfMs"],s["canonicalRowid"],s["projectionCursor"])).fetchall()
    if len(rows)!=15487:raise ValueError("original population changed")
    if any(not isinstance(sig,str) or len(native.decode(sig))!=64 for sig,_ in rows):raise ValueError("invalid development signature")
    return {k:s[k] for k in keys},set(sig for sig,_ in rows),max(slot for _,slot in rows)

def bounds(db,old):
    cursor=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
    rid=db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]
    end=db.execute("SELECT max(received) FROM trade WHERE receipt_id<=? AND rowid<=?",(cursor,rid)).fetchone()[0]
    if end is None or end-WINDOW<old["asOfMs"] or cursor<=old["projectionCursor"] or rid<=old["canonicalRowid"]:
        raise ValueError("need a complete later five-minute window; no new snapshot substituted")
    return {"projectionCursor":cursor,"canonicalRowid":rid,"checkpointHash":checkpoint(db,cursor),"asOfMs":end,
            "startExclusiveMs":end-WINDOW}

def cohort(w):
    f=w["fields"]
    return (w["kind"],w["quoteSymbol"],"DEFAULT_CREATOR" if f.get("coin_creator")==d.ZERO else "OTHER_CREATOR" if f.get("coin_creator") else "UNKNOWN_CREATOR",
            "CASHBACK_POSITIVE" if (d.raw(f,"cashback_fee_basis_points") or 0)>0 else "CASHBACK_ZERO" if d.raw(f,"cashback_fee_basis_points")==0 else "CASHBACK_UNKNOWN",
            str(f.get("ix_name") or "UNSPECIFIED"))

def coverage(rows):
    dimensions=[set() for _ in range(4)]
    for w in rows:
        for i,x in enumerate(cohort(w)[:4]):dimensions[i].add(x)
    required=({"EXACT_INPUT","STANDARD_BUY","SELL"},{"SOL","USDC"},{"DEFAULT_CREATOR","OTHER_CREATOR"},{"CASHBACK_POSITIVE","CASHBACK_ZERO"})
    names=("tradeKinds","quotes","creators","cashback")
    return {name:{"observed":sorted(g),"missing":sorted(r-g)} for name,g,r in zip(names,dimensions,required)}

def covered(c):return all(not v["missing"] for v in c.values())

def evaluate(w):
    f=w["fields"];r=tuple(map(int,w["reserveState"])) if w["reserveState"] is not None else None
    b=int(w["baseRaw"]);q=int(w["eventQuoteRaw"])
    v=model.calculate(f,r,b,q,w["side"]) if r is not None else None
    exact=w["kind"]=="EXACT_INPUT"
    return v,{"modelAvailable":v is not None,
      "amountExact":v is not None and v["target"] is not None and v["prediction"]==v["target"],
      "fourFeesExact":v is not None and v["fees"]==model.observed_fields(f),
      "netOrGrossExact":v is not None and v["gross"]==(d.raw(f,"user_quote_amount_in") if exact else q)}

def sample(rows):
    # Selection uses cohort/mint/signature only, never model residuals or native availability.
    eligible=[w for w in rows if w["nativeEventPayload"] and len(native.decode(w["signature"]))==64
              and (w["side"]=="sell" or w["fields"].get("ix_name") in DIRECT_BUYS)]
    selected=[];used=set();mints=set();seen=set()
    def features(w):
        return {(i,x) for i,x in enumerate(cohort(w))}
    def rank(w):
        return digest(("RUST.7CD.R1.3:"+w["signature"]+":"+w["eventKey"]).encode())
    def take(kind=None):
        candidates=[w for w in eligible if w["signature"] not in used and (kind is None or w["kind"]==kind)]
        if not candidates:return False
        w=min(candidates,key=lambda x:(-len(features(x)-seen),x["mint"] in mints,rank(x)))
        selected.append(w);used.add(w["signature"]);mints.add(w["mint"]);seen.update(features(w))
        return True
    for kind in ("EXACT_INPUT","STANDARD_BUY","SELL"):
        for _ in range(2):take(kind)
    while len(selected)<NATIVE_LIMIT and take():pass
    return selected

def population(db,old,excluded,maxslot,b):
    if b["startExclusiveMs"]!=b["asOfMs"]-WINDOW or b["startExclusiveMs"]<old["asOfMs"] or checkpoint(db,b["projectionCursor"])!=b["checkpointHash"]:
        raise ValueError("holdout boundary invalid")
    if db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]<b["projectionCursor"]:
        raise ValueError("holdout projection unavailable")
    rows=[];failures=[];counts=collections.Counter();groups=collections.defaultdict(collections.Counter)
    excluded_counts=collections.Counter();membership=hashlib.sha256();scanned=0
    for row in db.execute("""SELECT t.key,e.signature,t.slot,t.receipt_id,t.mint,t.pair,t.quote_symbol,t.side,t.base_raw,t.quote_raw,t.chain_at,t.received,t.rowid,e.body
      FROM trade t JOIN event e ON t.key=e.key WHERE t.price_kind=? AND t.chain_at>? AND t.chain_at<=? AND t.received<=? AND t.rowid<=? AND t.receipt_id<=?
      ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT ?""",
      (a.AMM,b["startExclusiveMs"],b["asOfMs"],b["asOfMs"],b["canonicalRowid"],b["projectionCursor"],LIMIT+1)):
        scanned+=1
        if scanned>LIMIT:raise ValueError("holdout row budget exceeded")
        key,sig,slot,receipt,mint,pair,quote,side,base,q,chain,received,rid,body=row
        if sig in excluded:excluded_counts["developmentSignature"]+=1;continue
        if slot<=maxslot or rid<=old["canonicalRowid"] or receipt<=old["projectionCursor"]:
            excluded_counts["notStrictlyLater"]+=1;continue
        if side not in ("buy","sell"):raise ValueError("invalid side")
        e=json.loads(body);f=e["fields"];st=a.state(f,a.AMM,side,int(base),int(q))
        kind="EXACT_INPUT" if side=="buy" and f.get("ix_name") in model.m.EXACT else "STANDARD_BUY" if side=="buy" else "SELL"
        w={"eventKey":key,"signature":sig,"slot":slot,"receiptId":receipt,"mint":mint,"pair":pair,"quoteSymbol":quote,"side":side,
           "baseRaw":base,"eventQuoteRaw":q,"chainAtMs":chain,"receivedAtMs":received,"kind":kind,
           "nativeEventPayload":e.get("payload"),"fields":f,"reserveState":list(map(str,st[0])) if st else None}
        membership.update(stable(w)+b"\n")
        result,checks=evaluate(w)
        # A successful mathematical row must pass all amount and fee checks.
        ok=all(checks.values());counts[kind+":total"]+=1;counts[kind+":passed"]+=int(ok)
        counts["total"]+=1;counts["passed"]+=int(ok)
        g=groups[cohort(w)];g["total"]+=1;g["passed"]+=int(ok)
        for k,v in checks.items():counts[k+":passed"]+=int(v);g[k+":passed"]+=int(v)
        if not ok:failures.append({"witness":w,"checks":checks,"prediction":result})
        rows.append(w)
    checks={"minimumPopulation":counts["total"]>=1000,"minimumEachTradeKind":all(counts[k+":total"]>=30 for k in ("EXACT_INPUT","STANDARD_BUY","SELL")),
            "allAmountsAndFourFeesExact":counts["total"]>0 and counts["total"]==counts["passed"],
            "strictlyDisjoint":bool(rows) and all(w["signature"] not in excluded and w["slot"]>maxslot for w in rows)}
    selected=sample(rows)
    cov=coverage(rows);scov=coverage(selected)
    report={"phase":PHASE,"snapshot":b,"original":old,"originalDistinctSignatures":len(excluded),"originalMaxSlot":maxslot,
        "rowsScanned":scanned,"excluded":dict(excluded_counts),"counts":dict(counts),"checks":checks,"populationPassed":all(checks.values()),
        "populationCoverage":cov,"populationCoveragePassed":covered(cov),
        "cohorts":[{"cohort":list(k),"counts":dict(v)} for k,v in sorted(groups.items())],
        "membershipSha256":membership.hexdigest(),"exceptionCount":len(failures),"exceptions":failures,
        "nativeSelected":len(selected),"nativeSampleCoverage":scov,"nativeSampleCoveragePassed":covered(scov),
        "nativeSampleKindCounts":dict(collections.Counter(w["kind"] for w in selected)),
        "nativeSelectedDistinctMints":len({w["mint"] for w in selected}),
        "holdoutVerified":False,"feeScheduleVerified":False,"executionReady":False,"coverageComplete":False}
    return report,selected

def balance_delta(tx,account):
    keys=tx["transaction"]["message"]["accountKeys"]
    addresses=[k.get("pubkey") if isinstance(k,dict) else k for k in keys]
    if addresses.count(account)!=1:return None
    idx=addresses.index(account);meta=tx["meta"]
    pre=[b for b in meta.get("preTokenBalances",[]) if b.get("accountIndex")==idx]
    post=[b for b in meta.get("postTokenBalances",[]) if b.get("accountIndex")==idx]
    if len(pre)!=1 or len(post)!=1:return None
    p,q=pre[0],post[0]
    if not p.get("mint") or p.get("mint")!=q.get("mint") or p.get("owner")!=q.get("owner") or p.get("programId")!=q.get("programId"):return None
    try:
        before=int(p["uiTokenAmount"]["amount"]);after=int(q["uiTokenAmount"]["amount"])
        if not a.bounded(before,after) or p["uiTokenAmount"]["decimals"]!=q["uiTokenAmount"]["decimals"]:return None
    except (KeyError,TypeError,ValueError):return None
    return {"mint":p["mint"],"netDebitRaw":str(before-after)}

def inspect(w,tx):
    # Existing inspector expects the historical generic kind and predictions dictionary.
    z=native.inspect(w|{"kind":"EXACT_INPUT" if w["kind"]=="EXACT_INPUT" else "STANDARD_PAYMENT","predictions":{}},tx)
    if z["status"]!="SCOPED_NATIVE_INSTRUCTION":return {"passed":False,"inspection":z,"checks":{}}
    v,math=evaluate(w);f=w["fields"];b=int(w["baseRaw"]);q=int(w["eventQuoteRaw"]);buy=w["side"]=="buy"
    expected_names={"buy_exact_quote_in","buy_exact_quote_in_v2"} if w["kind"]=="EXACT_INPUT" else {"buy","buy_v2"} if buy else {"sell","sell_v2"}
    instr=z["instruction"]
    checks={"frozenMath":all(math.values()),"nativeInstruction":instr in expected_names and (not buy or instr==f.get("ix_name")),
       "nativeArgument":int(z["arg0Raw"])==(q if w["kind"]=="EXACT_INPUT" else b)}
    if v is None:return {"passed":False,"inspection":z,"checks":checks}
    limit=int(z["arg1Raw"])
    checks["nativeLimit"]=b>=limit if w["kind"]=="EXACT_INPUT" else v["payment"]<=limit if buy else v["payment"]>=limit
    checks["userBase"]=int(z["userBaseTransfers"]["nominalNetDebitRaw"])==(-b if buy else b)
    checks["poolBase"]=int(z["poolBaseTransfers"]["nominalNetDebitRaw"])==(b if buy else -b)
    checks["userPayment"]=int(z["userQuoteTransfers"]["nominalNetDebitRaw"])==(v["payment"] if buy else -v["payment"])
    names=("userBaseTransfers","userQuoteTransfers","poolBaseTransfers","poolQuoteTransfers")
    balances={}
    for name in names:
        t=z[name];delta=balance_delta(tx,t["account"]);balances[name]=delta
        checks[name+":parsed"]=t["unparsedTouchingInstructions"]==0 and bool(t["transfers"]) and all(x["type"]!="transferCheckedWithFee" and x["feeEvidence"] is None for x in t["transfers"])
        checks[name+":balance"]=delta is not None and delta["netDebitRaw"]==t["nominalNetDebitRaw"]
    checks["distinctAccounts"]=len({z[k]["account"] for k in names})==4
    checks["pairedMints"]=all(balances[k] is not None for k in names) and balances[names[0]]["mint"]==balances[names[2]]["mint"]==w["mint"] and balances[names[1]]["mint"]==balances[names[3]]["mint"] and balances[names[0]]["mint"]!=balances[names[1]]["mint"]
    pool_debit=int(z["poolQuoteTransfers"]["nominalNetDebitRaw"])
    if buy:
        credit=v["gross"]+v["fees"][0]
        if f.get("protocol_fee_recipient")==d.ZERO:
            buyback=d.raw(f,"buyback_fee")
            credit=credit+v["fees"][1]-buyback if instr.endswith("_v2") and buyback is not None and buyback<=v["fees"][1] else None
        checks["buyPoolRouting"]=credit is not None and pool_debit==-credit
    else:
        # No unvalidated universal sell-side pool fee-routing formula.
        checks["sellPoolDebit"]=pool_debit>0 and pool_debit>=v["payment"]
    return {"passed":all(checks.values()),"checks":checks,"inspection":z,"tokenBalanceDeltas":balances,
            "sellPoolFeeRoutingVerified":False,"spendableLiquidityVerified":False}

def archive_capture(args,selected,snapshot):
    # One bounded scan, optional if the retained span or binary is unavailable.
    path=args.output_dir/"archive-transactions.jsonl";exe=HERE.parent/"target/release/meme-amm-witness"
    sigs={w["signature"]:w["slot"] for w in selected}
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-live-locator-v1.sqlite"),uri=True)) as db:
        first=db.execute("SELECT min(id) FROM location").fetchone()[0]
    if first is None or not selected:return {},"NO_LIVE_ARCHIVE"
    after=max(first-1,min(w["receiptId"] for w in selected)-1);through=snapshot["projectionCursor"]
    if not path.exists():
        if not exe.is_file() or not 0<through-after<=500000:return {},"SCAN_UNAVAILABLE_OR_OUTSIDE_BOUND"
        signature_file=args.output_dir/"signatures.json"
        if not signature_file.exists():write_json(signature_file,sorted(sigs))
        elif read_json(signature_file)!=sorted(sigs):raise ValueError("archive signature manifest changed")
        tmp=path.with_suffix(".tmp")
        with tmp.open("x") as f:subprocess.run([str(exe),str(args.directory),str(after),str(through),str(signature_file)],stdout=f,check=True)
        tmp.rename(path)
    found={};summary=None
    with path.open() as f:
        for line in f:
            r=json.loads(line)
            if summary is not None:raise ValueError("data after archive summary")
            if r["type"]=="SUMMARY":summary=r;continue
            sig=r["signature"]
            if r["type"]!="TRANSACTION" or sig not in sigs or sig in found or not rpc.identity(r["transaction"],sig,sigs[sig]) or not after<r["receiptId"]<=through:
                raise ValueError("archive witness invalid")
            found[sig]=r["transaction"]
    if summary is None or summary["receiptsScanned"]!=through-after or summary["signaturesRequested"]!=len(sigs) or summary["signaturesRecovered"]!=len(found):
        raise ValueError("incomplete archive scan")
    return found,"COMPLETE"

def native_run(args,selected,report):
    retained,archive_status=archive_capture(args,selected,report["snapshot"])
    cache=args.output_dir/"transactions"
    if cache.is_symlink():raise ValueError("unsafe cache")
    cache.mkdir(exist_ok=True)
    results=[];attempts=0;stopped=None;key=None
    # Explicit execution only. Record attempted signatures before request, never retry automatically.
    attempted_path=args.output_dir/"rpc-attempts.jsonl"
    attempted=set()
    if attempted_path.exists():
        if attempted_path.is_symlink():raise ValueError("unsafe attempts ledger")
        with attempted_path.open() as f:
            for line in f:attempted.add(json.loads(line)["signature"])
    for w in selected:
        sig=w["signature"];tx=retained.get(sig);source="ARCHIVE" if tx is not None else None
        path=cache/(sig+".json");status="NOT_ATTEMPTED"
        if tx is None:
            cached=rpc.cache_read(path,sig,w["slot"])
            if cached:tx=cached["transaction"];source="RPC_CACHE"
        if tx is None and args.execute and sig not in attempted and not stopped and len(attempted)<NATIVE_LIMIT:
            if key is None:key=rpc.rpc.env_key(args.env)
            with attempted_path.open("a") as f:
                f.write(json.dumps({"signature":sig,"slot":w["slot"]})+"\n");f.flush()
                import os
                os.fsync(f.fileno())
            attempted.add(sig);attempts+=1
            status,tx=rpc.rpc.fetch(key,sig,attempts)
            if status=="SUCCESS" and rpc.identity(tx,sig,w["slot"]):
                rpc.cache_write(path,tx,sig,w["slot"]);source="RPC"
            else:
                if status=="SUCCESS":status="IDENTITY_OR_SUCCESS_UNVERIFIED"
                tx=None
            if status in ("HTTP_429","HTTP_401","HTTP_403","RPC_ERROR_-32005"):stopped=status
            time.sleep(.25)
        if tx is not None:
            try:z=inspect(w,tx)
            except (ValueError,KeyError,TypeError,IndexError) as e:z={"passed":False,"status":"UNAVAILABLE_NATIVE_EVIDENCE","errorType":type(e).__name__}
        else:z={"passed":False,"status":"PREVIOUS_ATTEMPT_UNRESOLVED" if sig in attempted and status=="NOT_ATTEMPTED" else status}
        results.append({"signature":sig,"eventKey":w["eventKey"],"kind":w["kind"],"source":source,"result":z})
    kinds=collections.Counter(x["kind"] for x in results if x["result"]["passed"])
    native_pass=len(results)==NATIVE_LIMIT and all(x["result"]["passed"] for x in results) and all(kinds[k]>=2 for k in ("EXACT_INPUT","STANDARD_BUY","SELL"))
    return {"phase":PHASE,"snapshot":report["snapshot"],"membershipSha256":report["membershipSha256"],"archiveStatus":archive_status,
            "archiveRecovered":len(retained),"requestsAttemptedThisRun":attempts,"requestsAttemptedTotal":len(attempted),"requestLimit":NATIVE_LIMIT,"stoppedReason":stopped,
            "nativePassed":native_pass,"nativePassedByKind":dict(kinds),"nativeResults":results,
            "holdoutVerified":native_pass and report["populationPassed"] and report["populationCoveragePassed"] and report["nativeSampleCoveragePassed"],
            "feeScheduleVerified":False,"sellPoolFeeRoutingVerified":False,"executionReady":False,"coverageComplete":False,
            "limitations":["Reported rates, retrospective confirmed transactions, not prospective fee schedule.",
              "Direct swap native sample only; multi-hop event rows remain event-level research.",
              "Whole-transaction token balance deltas must match scoped nominal transfers; account lifecycle/transfer fee cases fail closed.",
              "Sell pool quote debit checked against net payment and balances, not a proven full fee allocation formula."]}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--research",type=Path,required=True);p.add_argument("--regression",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output-dir",type=Path,required=True);p.add_argument("--native",action="store_true")
    p.add_argument("--execute",action="store_true");p.add_argument("--env",type=Path,default=Path(".env"))
    args=p.parse_args()
    if args.execute and not args.native:p.error("--execute requires --native")
    if args.output_dir.is_symlink() or args.output_dir.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe output")
    if args.native!=args.output_dir.is_dir():p.error("plan requires new output directory; native requires existing plan")
    frozen=freeze()
    with readonly(args.directory) as db:
        old,excluded,maxslot=baseline(db,args.research,args.regression)
        prior=read_json(args.output_dir/"manifest.json") if args.native else None
        b=prior["snapshot"] if prior else bounds(db,old)
        report,selected=population(db,old,excluded,maxslot,b)
    manifest={"phase":PHASE,"snapshot":b,"original":old,"freeze":frozen,"regressionSha256":digest(args.regression.read_bytes()),
              "membershipSha256":report["membershipSha256"],"selected":selected}
    report["freeze"]=frozen
    if not args.native:
        args.output_dir.mkdir(parents=True,exist_ok=False)
        write_json(args.output_dir/"manifest.json",manifest)
        write_json(args.output_dir/"population.json",report)
        print(json.dumps({k:v for k,v in report.items() if k not in ("exceptions","cohorts")},indent=2))
        return 0 if report["populationPassed"] else 1
    if prior!=manifest:raise ValueError("frozen manifest, model or population changed")
    if not report["populationPassed"]:raise ValueError("event holdout failed; no native requests")
    if len(selected)!=NATIVE_LIMIT or any(report["nativeSampleKindCounts"].get(k,0)<2 for k in ("EXACT_INPUT","STANDARD_BUY","SELL")):
        raise ValueError("insufficient direct native sample; no RPC requests")
    result=native_run(args,selected,report)
    if freeze()!=frozen:raise ValueError("model changed during audit")
    write_json(args.output_dir/("native-"+str(time.time_ns())+".json"),result)
    print(json.dumps({k:v for k,v in result.items() if k!="nativeResults"}|{"nativeFailures":[{"signature":r["signature"],"kind":r["kind"],"checks":r["result"].get("checks"),"status":r["result"].get("status",r["result"].get("inspection",{}).get("status"))} for r in result["nativeResults"] if not r["result"]["passed"]]},indent=2))
    return 0 if result["holdoutVerified"] else 1

if __name__=="__main__":raise SystemExit(main())
