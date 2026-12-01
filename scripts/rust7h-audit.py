#!/usr/bin/env python3
"""RUST.7H independent native event, pool identity, liquidity and valuation audit."""
import argparse
import collections
import contextlib
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import sqlite3
import subprocess
import time
import urllib.parse
import urllib.request

spec=importlib.util.spec_from_file_location("deterioration",Path(__file__).with_name("rust7g-audit.py"))
g=importlib.util.module_from_spec(spec);spec.loader.exec_module(g);p=g.p;a=g.a
PUMP="6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
AMM="pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
ZERO="11111111111111111111111111111111"
SOL="So11111111111111111111111111111111111111112"
USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
ALPHABET="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
FIELD=2**255-19
D=-121665*pow(121666,-1,FIELD)%FIELD
KINDS=("NATIVE_COMPLETE_EVENT","NATIVE_MIGRATION_EVENT","CANONICAL_POOL_EVENT")
def decode(s):
    n=0
    for c in s:n=n*58+ALPHABET.index(c)
    b=b"\0"*(len(s)-len(s.lstrip("1")))+n.to_bytes((n.bit_length()+7)//8,"big")
    if len(b)!=32:raise ValueError("invalid pubkey")
    return b
def encode(b):
    n=int.from_bytes(b,"big");s=""
    while n:n,r=divmod(n,58);s=ALPHABET[r]+s
    return "1"*(len(b)-len(b.lstrip(b"\0")))+s
def off_curve(b):
    y=int.from_bytes(b,"little")&((1<<255)-1);y%=FIELD
    den=(D*y*y+1)%FIELD
    if den==0:return True
    x2=(y*y-1)*pow(den,-1,FIELD)%FIELD
    return pow(x2,(FIELD-1)//2,FIELD) not in (0,1)
def pda(program,*seeds):
    for bump in range(255,-1,-1):
        b=hashlib.sha256(b"".join(seeds)+bytes([bump])+decode(program)+b"ProgramDerivedAddress").digest()
        if off_curve(b):return encode(b)
    raise ValueError("no PDA")
def curve(m):return pda(PUMP,b"bonding-curve",decode(m))
def pool(m,q):
    owner=pda(PUMP,b"pool-authority",decode(m))
    return pda(AMM,b"pool",b"\0\0",decode(owner),decode(m),decode(SOL if q==ZERO else q))
def symbol(q):return "SOL" if q in (ZERO,SOL) else "USDC" if q==USDC else None
def raw(f,k):
    try:return a.raw(f,k)
    except (ValueError,TypeError,KeyError):return None
def fields(e):return e["fields"]
def link(x,y):
    return x["slot"]<y["slot"] and x["chainAtMs"]<=y["chainAtMs"] and x["receiptId"]<=y["receiptId"] and x["receivedAtMs"]<=y["receivedAtMs"]
def same_quote(x,y):return symbol(fields(x).get("quote_mint"))==symbol(fields(y).get("quote_mint"))
def valid(e,m):
    f=fields(e);q=f.get("quote_mint")
    if not symbol(q):return False
    if e["kind"]==KINDS[2]:
        return f.get("base_mint")==m and f.get("pool")==pool(m,q) and f.get("base_mint_decimals")==6 and f.get("quote_mint_decimals")== (9 if symbol(q)=="SOL" else 6)
    return f.get("mint")==m and f.get("bonding_curve")==curve(m) and (e["kind"]!=KINDS[1] or f.get("pool")==pool(m,q))
def evidence(db,v):
    rows=db.execute("""SELECT e.key,e.signature,e.slot,e.receipt_id,e.chain_at,e.received,CASE e.name WHEN 'CompleteEvent' THEN 'NATIVE_COMPLETE_EVENT' WHEN 'CompletePumpAmmMigrationEvent' THEN 'NATIVE_MIGRATION_EVENT' ELSE 'CANONICAL_POOL_EVENT' END,e.body FROM event e WHERE name IN ('CompleteEvent','CompletePumpAmmMigrationEvent','CreatePoolEvent') AND (CASE WHEN name='CreatePoolEvent' THEN json_extract(body,'$.fields.base_mint') ELSE json_extract(body,'$.fields.mint') END)=? AND e.receipt_id<=? AND e.received<=? AND e.chain_at<=? AND ((e.program='pumpfun' AND e.name IN ('CompleteEvent','CompletePumpAmmMigrationEvent') AND e.state='LIFECYCLE') OR (e.program='pumpswap' AND e.name='CreatePoolEvent' AND e.state='POOL')) ORDER BY e.chain_at,e.slot,e.receipt_id,e.key LIMIT 65""",(v["mint"],v["projectionCursor"],v["asOfMs"],v["asOfMs"])).fetchall()
    if len(rows)>64:raise ValueError("lifecycle budget")
    return [dict(zip(("eventKey","signature","slot","receiptId","chainAtMs","receivedAtMs","kind","fields"),(*r[:-1],json.loads(r[-1])["fields"]))) for r in rows]
def trades(db,v,anchor,pair,kind,q):
    rows=db.execute("""SELECT t.key,t.slot,t.receipt_id,t.chain_at,t.received,e.body FROM trade t JOIN event e ON e.key=t.key
       WHERE t.mint=? AND t.pair=? AND t.price_kind=? AND t.quote_symbol=? AND t.chain_at>=? AND t.chain_at<=? AND t.received<=? AND t.receipt_id<=? AND t.rowid<=?
       ORDER BY t.chain_at,t.slot,t.receipt_id,t.ordinal,t.key LIMIT 20001""",(v["mint"],pair,kind,q,anchor["chainAtMs"]-300000,min(v["asOfMs"],anchor["chainAtMs"]+300000),v["asOfMs"],v["projectionCursor"],v["canonicalRowid"])).fetchall()
    if len(rows)>20000:raise ValueError("trade budget")
    result=[]
    for r in rows:
        state=p.state(json.loads(r[-1])["fields"],kind)
        result.append(dict(zip(("eventKey","slot","receiptId","chainAtMs","receivedAtMs","reserves"),(*r[:-1],dict(zip(("effectiveBaseRaw","effectiveQuoteRaw","realBaseRaw","quoteBoundRaw"),map(str,state))) if state else None))))
    return result
def mark(o):
    r=o["reserves"]
    return int(r["effectiveQuoteRaw"])/int(r["effectiveBaseRaw"]) if r else None
def bound(o):return int(o["reserves"]["quoteBoundRaw"])
def horizon(rows,e,at,initial,h):
    end=e["chainAtMs"]+h
    z=[r for r in rows if link(e,r) and r["chainAtMs"]<=end]
    valid_rows=[r for r in z if r["reserves"]]
    q=[bound(r) for r in valid_rows];marks=[mark(r) for r in valid_rows]
    returns=[math.log(mark(y)/mark(x)) for x,y in zip(z,z[1:]) if x["reserves"] and y["reserves"] and link(x,y)]
    endpoint=z[-1] if z and at>=end and z[-1]["chainAtMs"]>=end-5000 and z[-1]["reserves"] else None
    return {"horizonMs":h,"observations":len(z),"missingReserveObservations":len(z)-len(valid_rows),
      "minimumObservedQuoteBoundRaw":str(min(q)) if q else None,"maximumObservedQuoteBoundRaw":str(max(q)) if q else None,
      "minEffectiveMarkRaw":min(marks) if marks else None,"maxEffectiveMarkRaw":max(marks) if marks else None,
      "strictSlotReturnCount":len(returns),"logReturnRms":math.sqrt(math.fsum(x*x for x in returns)/len(returns)) if returns else None,
      "endpoint":endpoint,"quoteRetentionBps":str(bound(endpoint)*10000//initial) if endpoint and initial else None,
      "outcome":"HORIZON_NOT_ELAPSED" if at<end else "OBSERVED_ENDPOINT" if endpoint else "CENSORED_NO_NEAR_ENDPOINT"}
def equal(x,y):
    if isinstance(x,float) and isinstance(y,(float,int)) and not isinstance(y,bool):return math.isclose(x,y,rel_tol=1e-10,abs_tol=1e-12)
    if isinstance(x,dict) and isinstance(y,dict):return x.keys()==y.keys() and all(equal(x[k],y[k]) for k in x)
    if isinstance(x,list) and isinstance(y,list):return len(x)==len(y) and all(equal(i,j) for i,j in zip(x,y))
    return type(x)==type(y) and x==y
def expected(db,v):
    all_e=evidence(db,v);es=[e for e in all_e if valid(e,v["mint"])]
    buckets=[[e for e in es if e["kind"]==k] for k in KINDS]
    c,m,pool_e=[z[0] if len(z)==1 else None for z in buckets]
    invalid=len(all_e)-len(es);ambiguous=any(len(z)>1 for z in buckets)
    same_pool=bool(m and pool_e and fields(m)["pool"]==fields(pool_e)["pool"] and same_quote(m,pool_e))
    linked=bool(same_pool and m["slot"]==pool_e["slot"] and m["signature"]==pool_e["signature"])
    conflict=bool(invalid or ambiguous or (m and pool_e and not same_pool) or (c and m and not same_quote(c,m)) or (c and pool_e and not same_quote(c,pool_e)))
    facts=db.execute("SELECT id,source_cursor,evidence_kind,complete_slot,pool_count FROM lifecycle_history WHERE mint=? AND source_cursor<=? AND recorded_at_ms<=? ORDER BY id DESC LIMIT 1",(v["mint"],v["projectionCursor"],v["asOfMs"])).fetchone()
    facts=dict(zip(("historyId","sourceCursor","kind","completeSlotHint","poolCount"),facts)) if facts else None
    anchor=None if conflict else m or pool_e
    initial=None;amounts=None
    if not conflict and pool_e and (not m or linked):
        b=raw(fields(pool_e),"pool_base_amount");q=raw(fields(pool_e),"pool_quote_amount")
        if b and q:initial={"baseRaw":str(b),"quoteRaw":str(q),"source":"NATIVE_CREATE_POOL_EVENT"}
    pre=post=vault=valuation=jump=q_symbol=None;windows=[]
    if anchor:
        q=fields(anchor)["quote_mint"];q_symbol=symbol(q);pair=fields(anchor)["pool"]
        pre_anchor=c if c and same_quote(c,anchor) and link(c,anchor) else anchor
        z=trades(db,v,pre_anchor,curve(v["mint"]),a.CURVE,q_symbol)
        pre=next((r for r in reversed(z) if link(r,pre_anchor)),None)
        z=trades(db,v,anchor,pair,a.AMM,q_symbol)
        post=next((r for r in z if link(anchor,r)),None)
        windows=[horizon(z,anchor,v["asOfMs"],int(initial["quoteRaw"]) if initial else None,h) for h in (15000,60000,300000)]
        w=db.execute("""SELECT receipt_id,slot,received,base_raw,quote_raw FROM vault_history WHERE mint=? AND pool=? AND quote IN (?,?) AND slot>? AND receipt_id>=? AND receipt_id<=? AND received>=? AND received<=? ORDER BY slot,receipt_id LIMIT 1""",
          (v["mint"],pair,q,(SOL if q==ZERO else ZERO) if q_symbol=="SOL" else q,anchor["slot"],anchor["receiptId"],v["projectionCursor"],anchor["receivedAtMs"],min(v["asOfMs"],anchor["receivedAtMs"]+300000))).fetchone()
        if w:vault=dict(zip(("receiptId","slot","receivedAtMs","baseRaw","quoteRaw"),w))
        if pre and post and mark(pre) is not None and mark(post) is not None:
            jump=(mark(post)/mark(pre)-1)*100
            launches=db.execute("""SELECT DISTINCT e.key,e.receipt_id,e.slot,e.received,e.body FROM lifecycle_history h JOIN event e ON e.key=h.evidence_event_key WHERE h.mint=? AND h.evidence_kind='NATIVE_CREATE_EVENT' AND e.program='pumpfun' AND e.name='CreateEvent' AND e.state='IDENTITY' AND h.source_cursor<=? AND e.receipt_id<=? AND e.received<=? AND e.chain_at<=? ORDER BY e.slot,e.receipt_id,e.key LIMIT 2""",(v["mint"],v["projectionCursor"],v["projectionCursor"],v["asOfMs"],v["asOfMs"])).fetchall()
            if len(launches)==1:
                key,receipt,slot,received,body=launches[0];f=json.loads(body)["fields"];supply=raw(f,"token_total_supply")
                if f.get("mint")==v["mint"] and slot<pre["slot"] and receipt<=pre["receiptId"] and received<=pre["receivedAtMs"] and supply:
                    scale=10**(9 if q_symbol=="SOL" else 6)
                    valuation={"launchEventKey":key,"launchSupplyRaw":str(supply),"quoteSymbol":q_symbol,"priorLaunchSupplyFdvQuote":mark(pre)*supply/scale,
                      "laterLaunchSupplyFdvQuote":mark(post)*supply/scale,"basis":"FIXED_NATIVE_LAUNCH_SUPPLY_NOT_CURRENT_CIRCULATING_MARKET_CAP"}
    if linked and not conflict and initial:
        b=raw(fields(m),"mint_amount");q=raw(fields(m),"sol_amount")
        amounts={"baseAmountMatches":b==int(initial["baseRaw"]) if b is not None else None,
                 "legacySolAmountMatches":q==int(initial["quoteRaw"]) if q is not None and q_symbol=="SOL" else None}
    status=("CONFLICT_OR_AMBIGUOUS" if conflict else "NATIVE_MIGRATION_AND_POOL_LINKED" if linked else "NATIVE_MIGRATION_OBSERVED" if m
      else "CANONICAL_POOL_CREATION_OBSERVED" if pool_e else "NATIVE_COMPLETION_OBSERVED" if c else "ACCOUNT_OR_BASELINE_HINT_ONLY" if facts and (facts["completeSlotHint"] is not None or facts["poolCount"]>0) else "NO_MIGRATION_EVIDENCE")
    return {"rules":"RUST.7H_NATIVE_V1","status":status,"invalidWitnesses":invalid,"acceptedWitnesses":es,"accountOrBaselineFacts":facts,
      "completion":c,"migration":m,"poolCreation":pool_e,"sameTransactionPoolLink":linked and not conflict,
      "completionToMigrationMs":m["chainAtMs"]-c["chainAtMs"] if c and m and not conflict and same_quote(c,m) and link(c,m) else None,
      "quoteSymbol":q_symbol,"initialReportedPoolReserves":initial,"migrationAmountComparison":amounts,"firstVerifiedVaultObservation":vault,
      "lastStrictlyPriorCurveTrade":pre,"firstStrictlyLaterAmmTrade":post,"observedEffectiveMarkChangePct":jump,"launchSupplyValuation":valuation,
      "postMigrationWindows":windows,"coverageComplete":False,"executionReady":False,"orderingVerified":False,"spendableQuoteVerified":False,
      "markComparisonBasis":"CURVE_REPORTED_POST_VS_AMM_REPORTED_PRE_EFFECTIVE_RAW","quoteRetentionBasis":"RAW_AMM_VAULT_BOUND_NOT_EXECUTABLE_LIQUIDITY"}
def verify(db,v,errors,metrics):
    g.verify(db,v,errors,metrics)
    w=expected(db,v);z=v.get("migration",{})
    for k,val in w.items():
        if k not in z or not equal(val,z[k]):errors["migration:"+k]+=1
    if set(z)!=set(w):errors["migration:fieldSet"]+=1
    metrics["migrationTokensCompared"]+=1;metrics["status:"+w["status"]]+=1
    for k in ("completion","migration","poolCreation","initialReportedPoolReserves","firstVerifiedVaultObservation","observedEffectiveMarkChangePct","launchSupplyValuation"):
        metrics[k+"Observed"]+=int(w[k] is not None)
    metrics["sameTransactionLinks"]+=int(w["sameTransactionPoolLink"])
    if w["migrationAmountComparison"]:
        for k,b in w["migrationAmountComparison"].items():metrics[k+":"+str(b)]+=1
    for x in w["postMigrationWindows"]:
        metrics["migrationWindowsCompared"]+=1;metrics["windowOutcome:"+x["outcome"]]+=1
        metrics["retentionMeasurements"]+=int(x["quoteRetentionBps"] is not None)
        metrics["volatilityMeasurements"]+=int(x["logReturnRms"] is not None)
def select(db,at,n):
    # Prioritize elapsed migration windows, then recent native events, then controls.
    rows=db.execute("""SELECT (CASE WHEN name='CreatePoolEvent' THEN json_extract(body,'$.fields.base_mint') ELSE json_extract(body,'$.fields.mint') END) AS mint,max(e.chain_at) AS t FROM event e
      WHERE name IN ('CompleteEvent','CompletePumpAmmMigrationEvent','CreatePoolEvent') AND ((e.name='CompletePumpAmmMigrationEvent' AND e.program='pumpfun' AND e.state='LIFECYCLE') OR (e.name='CreatePoolEvent' AND e.program='pumpswap' AND e.state='POOL')) AND e.chain_at BETWEEN ? AND ? AND e.received<=?
      GROUP BY mint HAVING mint IS NOT NULL ORDER BY CASE WHEN max(e.chain_at)<=? THEN 0 ELSE 1 END,t DESC,mint LIMIT ?""",(at-3600000,at,at,at-300000,max(1,n-2))).fetchall()
    keys=[r[0] for r in rows]
    controls=g.select(db,at,n*2)
    for mint in controls:
        if mint not in keys and len(keys)<n:keys.append(mint)
    return keys
def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    ap.add_argument("--research",type=Path);ap.add_argument("--as-of-ms",type=int);ap.add_argument("--tokens",type=int,default=12);ap.add_argument("--output",type=Path,required=True)
    args=ap.parse_args()
    if not 3<=args.tokens<=24 or args.output.exists() or args.output.resolve().is_relative_to(args.directory.resolve()):ap.error("unsafe output or sample")
    if args.research is not None and args.as_of_ms is not None:ap.error("choose one historical anchor")
    historical=args.research is not None or args.as_of_ms is not None;errors=collections.Counter();metrics=collections.Counter();responses=[];failures=[];started=time.monotonic()
    with contextlib.closing(sqlite3.connect(a.uri(args.directory/"meme-token-v1.sqlite"),uri=True,timeout=5)) as db:
        db.execute("ATTACH DATABASE ? AS live",(a.uri(args.directory/"meme-live-locator-v1.sqlite"),))
        db.execute("ATTACH DATABASE ? AS legacy",(a.uri(args.directory/"meme-rust-v1.sqlite"),));db.execute("PRAGMA query_only=ON")
        at=args.as_of_ms if args.as_of_ms is not None else a.read_report(args.research)[1]["asOfMs"] if args.research is not None else time.time_ns()//1000000
        keys=select(db,at,args.tokens)
        for mint in keys:
            try:
                if historical:
                    exe=Path(__file__).resolve().parent.parent/"target/release/meme-liquidity-history"
                    v=json.loads(subprocess.check_output([str(exe),str(args.directory),str(at),mint],timeout=30))
                else:
                    with urllib.request.urlopen("http://127.0.0.1:8788/api/mi/liquidity?"+urllib.parse.urlencode({"mint":mint}),timeout=15) as res:v=json.load(res)
                if v["mint"]!=mint or v["retrospective"] is not historical or (historical and v["asOfMs"]!=at):errors["snapshotIdentity"]+=1
                db.execute("BEGIN")
                try:verify(db,v,errors,metrics)
                finally:db.rollback()
                responses.append(v)
            except Exception as e:errors["queryOrAuditFailure"]+=1;failures.append({"mint":mint,"error":str(e)[:300]})
    checks={"allRequestedTokensCompared":len(keys)==len(responses)==args.tokens,"nativeCompletionObserved":metrics["completionObserved"]>0,
      "nativeMigrationObserved":metrics["migrationObserved"]>0,"sameTransactionPoolLinkObserved":metrics["sameTransactionLinks"]>0,
      "initialPoolReservesObserved":metrics["initialReportedPoolReservesObserved"]>0,"prePostMarkObserved":metrics["observedEffectiveMarkChangePctObserved"]>0,
      "postMigrationWindowObserved":metrics["migrationWindowsCompared"]>0,"volatilityObserved":metrics["volatilityMeasurements"]>0,
      "retentionEndpointObserved":metrics["retentionMeasurements"]>0}
    parity=not errors and len(responses)>0
    out={"phase":"RUST.7H-AUDIT","scope":"RETROSPECTIVE_CANONICAL_SNAPSHOT" if historical else "LIVE_CANONICAL_SNAPSHOT",
      "passed":parity and all(checks.values()),"parityPassed":parity,"coverageChecks":checks,"tokensRequested":args.tokens,"tokensSelected":len(keys),
      "tokensCompared":len(responses),"metrics":dict(metrics),"mismatchCounts":dict(errors),"failureExamples":failures,
      "elapsedSeconds":time.monotonic()-started,"coverageComplete":False,"executionReady":False,
      "limitations":["Native event linkage and PDA independently recomputed; amounts are event-reported, not independent initial vault proof.",
      "Account observations do not establish migration time. Legacy sol_amount only compared for SOL. Amount differences are reported, not silently reconciled.",
      "Trade marks compare curve post-event to AMM pre-event; same-slot order is excluded. Launch-supply FDV is not circulating market cap.",
      "Retention is observed raw quote bound relative to reported initial quote, not proof of executable liquidity or withdrawal attribution.",
      "Historical as-of uses current projection; incomplete observation horizons remain censored."],"responses":responses}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    with args.output.open("x") as f:json.dump(out,f,indent=2,allow_nan=False)
    print(json.dumps({k:v for k,v in out.items() if k!="responses"},indent=2))
    return 0 if out["passed"] else 1
if __name__=="__main__":raise SystemExit(main())
