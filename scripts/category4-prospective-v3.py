#!/usr/bin/env python3
"""C.2 prospective reserve qualification after projection correction. Preserve C.1."""
import argparse
import bisect
import collections
import importlib.util
import json
from pathlib import Path
import subprocess

HERE=Path(__file__).resolve().parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,HERE/file)
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod);return mod
nr=load("native_replay","category4-native-replay.py")
ledger=load("ledger","category4-simulation-ledger.py")
r=nr.r;m=nr.m;h=nr.h;ev=nr.ev
native=load('settlement_v2','category4-settlement-v3.py')
nr.native=native # process-local; old scripts remain byte-for-byte frozen
model=load('model_v2','category4-model-v2.py')
MIN_ACTIVE=50;MIN_POOLS=20;MIN_DISCRIMINATING=10
RPC_CAP=512
TARGET_CAP=2048
SPAN=500000
DEV_RECEIPT=14254728
DEV_SLOT=476621421
AFTER=THROUGH=DEVELOPMENT_SLOT=0
def fingerprint(args):
    # Bind every tracked research script and Rust source/schema, as well as
    # the exact two archive extractor binaries used for qualification.
    root=HERE.parent
    paths=subprocess.check_output(["git","ls-files","scripts","rust","Cargo.toml","Cargo.lock"],cwd=root,text=True).splitlines()
    hashes={p:h.digest((root/p).read_bytes()) for p in paths if p.endswith((".py",".rs",".json",".toml",".lock"))}
    hashes["extractor:holdout"]=h.digest(args.binary.read_bytes())
    hashes["extractor:native"]=h.digest(args.native_binary.read_bytes())
    return {"legacyModelSha256":nr.freeze(),"sourceAndBinarySha256":h.digest(h.stable(hashes))}
def reproduce_development(root):
    swap=root/"swap-simulation-rpc-fixed-20261202-032745.json"
    rt=root/"roundtrip-20261202-033054.json"
    sol=root/"swap-simulation-corrected-20261202-032332.json"
    path=root/"simulation-ledger-20261202-033511.json"
    _,cases=ledger.source(swap,rt,sol)
    v=h.read_json(path)
    if v["phase"]!="RUST.4-FULL-B.5" or v["sourceRoundtripSha256"]!=h.digest(rt.read_bytes()) or v["priorRoundTripsReproduced"]!=2 or len(v["results"])!=2:raise ValueError("wrong B.5 development evidence")
    for (w,t,size),entry in zip(cases,v["results"]):
        if entry["template"]!=t or entry["sizeTokens"]!=size or entry["pool"]!=w["pool"]:raise ValueError("development template mismatch")
        k=t["roles"];keys=list(k.values())+([ledger.m.FEE] if ledger.m.FEE not in k.values() else [])
        pre,setup,missing=ledger.capture(t,entry["rawPreAccounts"],keys,w["slot"])
        adjusted,setup,fund,pl=ledger.prepare(t,pre,setup,size)
        _,ix=ledger.message(t,setup,pl)
        actual=ledger.verify(t,adjusted,entry["rawSimulation"],pl,ix,fund,missing)
        if h.stable(pl)!=h.stable(entry["prediction"]) or h.stable(actual)!=h.stable(entry["verification"]) or actual["status"]!="MATCHED_SWAP_AND_LAMPORT_LEDGER":raise ValueError("B.5 evidence not reproduced")
    old=h.read_json(root/"native-replay-corrected-20261202-030158.json")
    if old["phase"]!="RUST.4-FULL-A.3R" or old["counts"]["eligible:ACTIVE"]!=137 or old["counts"]["exact:ACTIVE"]!=136:raise ValueError("original mismatch missing")
    return {"nativeLedgerCasesReproduced":2,"developmentLedgerSha256":h.digest(path.read_bytes()),
            "developmentReplaySha256":h.digest((root/"native-replay-corrected-20261202-030158.json").read_bytes()),
            "unresolvedDevelopmentIntervals":1,"developmentHoldoutPassed":False}
def make_plan(args):
    if args.root.exists():raise ValueError("new qualification directory required")
    dev=reproduce_development(args.development)
    frozen=fingerprint(args)
    with h.readonly(args.directory) as db:
        after=db.execute("SELECT coalesce(max(id),0) FROM live.location").fetchone()[0]
        cursor=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
        if after<max(DEV_RECEIPT,cursor):raise ValueError("archive high water unavailable")
        slot=db.execute("SELECT coalesce(max(slot),0) FROM vault_history WHERE receipt_id<=?",(cursor,)).fetchone()[0]
        plan={"phase":"RUST.4-FULL-C.7-PLAN","afterExclusive":after,"throughInclusive":after+SPAN,
              "afterHash":h.checkpoint(db,after),"minimumExclusiveSlot":max(DEV_SLOT,slot),
              "projectionCursorAtFreeze":cursor,"frozenArtifacts":frozen,"development":dev,
              "minimumActiveIntervals":MIN_ACTIVE,"minimumPools":MIN_POOLS,"minimumPhaseWitnesses":MIN_DISCRIMINATING,
              "maximumRpcRequests":RPC_CAP,"eligibility":"FROZEN_REPORTED_RATE_MODEL_NATIVE_SCOPED_SETTLEMENTS",
              "excludedLayouts":["DepositEvent or WithdrawEvent with exact pinned prefix plus eight zero bytes; exact native parent/arguments/LP operation/scoped transfers required for writable-scope exclusion; affected intervals excluded"],
              "maximumNativeTargets":TARGET_CAP,
              "limitations":["Prospective receipt cohort, later witness slots; not proof of complete collection.",
                             "Native swap and ledger development evidence is not independent swap qualification.",
                             "Historical model still uses event-reported rates; current fee schedule and deployed binary qualification separate."]}
    args.root.mkdir(parents=True,exist_ok=False)
    h.write_json(args.root/"plan.json",plan)
    print(json.dumps(plan|{"planPath":str(args.root/"plan.json")},indent=2))
def read_stream(path,db,plan):
    # Reuse the original strict receipt/provenance/population parser with
    # only the new planned range, in this process; original files unchanged.
    nr.AFTER=AFTER;nr.THROUGH=THROUGH
    return nr.read_stream(path,db,plan)
continuity=nr.continuity
def collect_native(args,plan,fee,lp,bad,identities):
    rows=[];expected=collections.defaultdict(collections.Counter)
    for z in fee+lp:
        report=z["report"]
        names={e["name"] for e in report["events"]}
        if report["rejected"] or z["type"]=="LP_EVENTS" or names&({"SweepPoolFeeEvent"}|nr.PAYOUTS):
            rows.append((z,"REJECTED_OR_SETTLEMENT" if report["rejected"] else "SETTLEMENT"))
        counts=collections.Counter(e["payload"] for e in report["events"] if e["name"] in native.NAMES)
        counts.update(x["payload"] for x in report.get("unknown",[]) if bytes.fromhex(x["payload"])[:8] in native.SCHEMAS)
        if z.get("signature"):expected[z["signature"]]|=counts
    for z in bad:rows.append((z,"AMBIGUOUS_FEE_RECEIPT"))
    if not rows:return {},{},{"targetSignatures":0,"rpcRequests":0}
    # The extractor accepts up to 512 signatures per fixed scan. A larger
    # population is an explicit blocker, not a cherry-picked subset.
    old_cap=ev.MAX_TARGETS
    try:
        ev.MAX_TARGETS=TARGET_CAP
        targets,unresolved=ev.signatures(rows)
    finally:ev.MAX_TARGETS=old_cap
    if not targets:return {},{},{"targetSignatures":0,"unresolvedIdentities":unresolved,"rpcRequests":0}
    manifest={"phase":"RUST.4-FULL-C.7-NATIVE","checkpointHash":plan["checkpointHash"],"targets":targets,"unresolvedIdentity":unresolved}
    # Reuse the archive-first bounded recovery implementation without
    # altering its historical constants on disk.
    from types import SimpleNamespace
    recovered={};retained=collections.defaultdict(list);caches={};requests=0;stopped=None
    saved=(ev.AFTER,ev.THROUGH,ev.HASH)
    try:
        ev.AFTER,ev.THROUGH,ev.HASH=AFTER,THROUGH,plan["checkpointHash"]
        for i in range(0,len(targets),512):
            batch=targets[i:i+512]
            ca=SimpleNamespace(output_dir=args.root/"native"/f"batch-{i//512:02d}",directory=args.directory,
                binary=args.native_binary,env=args.env,execute=args.execute and not stopped,max_requests=max(0,RPC_CAP-requests))
            sub=manifest|{"targets":batch}
            got,n,stop=ev.capture(ca,sub)
            requests+=n;stopped=stopped or stop;recovered.update(got)
            with (ca.output_dir/"archive-transactions.jsonl").open() as f:
                for line in f:
                    z=json.loads(line)
                    if z["type"]=="TRANSACTION":retained[z["signature"]].append(z["transaction"])
            for t in batch:caches[t["signature"]]=ca.output_dir/"transactions"/(t["signature"]+".json")
    finally:ev.AFTER,ev.THROUGH,ev.HASH=saved
    scopes={};settlements={};details=[]
    for target in targets:
        sig=target["signature"];slot=target["slot"]
        ws=recovered[sig].get("writableAccounts")
        if ws is None:continue
        cache=ev.rpc.cache_read(caches[sig],sig,slot)
        txs=retained[sig]+([cache["transaction"]] if cache else [])
        good=[]
        for tx in txs:
            if not ev.rpc.identity(tx,sig,slot) or ev.writable_accounts(tx)!=set(ws):continue
            seq,events,safe=nr.inspect_transaction(tx)
            if seq is None:continue
            scope={"writable":set(ws),"payloads":collections.Counter(x["payload"] for x in events if x["knownParentAndEventIdentity"]),"knownAmmInstructionsOnly":safe}
            result=native.evaluate(tx,expected[sig],identities,correct_lp_layout=True)
            good.append((scope,result))
        if not good or any(x!=good[0] for x in good):continue
        scope,result=good[0];scopes[sig,slot]=scope;settlements[sig,slot]=result
        details.append({"signature":sig,"slot":slot,"writable":sorted(scope["writable"]),"knownAmmInstructionsOnly":scope["knownAmmInstructionsOnly"],"settlement":result})
    return scopes,settlements,{"targetSignatures":len(targets),"unresolvedIdentities":unresolved,"resolvedNativeScopes":len(scopes),
         "rpcRequests":requests,"rpcStopped":stopped,"scopeCounts":dict(collections.Counter(x["status"] for x in recovered.values())),"settlements":details}
def scoped_payloads(scopes,sig,slot,payloads):
    # Complete, successful native transaction writable set is the proof
    # of disjointness. Unknown sibling instructions do not make readonly
    # pool/vault accounts writable. Keep all touched intervals excluded.
    scope=scopes.get((sig,slot))
    return bool(scope and payloads and all(scope["payloads"][p]>=n for p,n in payloads.items()))

def excluded_lp_verified(z,scopes,settlements,slot):
    """Predeclared unsupported layout, not an economic admission.
    Require every rejected occurrence to match native parent, pool/vault
    accounts and exact known-field settlement. Never infer tail semantics.
    """
    rr=z["report"];unknown=rr.get("unknown",[])
    if z["type"]!="LP_EVENTS" or not unknown or len(unknown)!=rr["rejected"]:return False
    sig=z.get("signature");scope=scopes.get((sig,slot));result=settlements.get((sig,slot))
    if not scope or not result or not result["archivePayloadMultiplicityExact"]:return False
    expected=collections.Counter(u["payload"] for u in unknown)
    if not scoped_payloads(scopes,sig,slot,expected):return False
    for u in unknown:
        parsed=native.prefix(bytes.fromhex(u["payload"]))
        if parsed is None or parsed[0] not in native.LP or parsed[2]!=bytes(8) or u["reason"]!="TRAILING_BYTES":return False
        matches=[e for e in result["events"] if e["payload"]==u["payload"]]
        if len(matches)!=expected[u["payload"]] or not all(e.get("status")=="SCOPED_SETTLEMENT_CANDIDATE" and e.get("argumentsAndRoleExact") is True and e.get("scopedTransfersExact") is True and e.get("lpInstructionExact") is True for e in matches):return False
    return True

def sweep_exact(event,settlements):
    # Require independently bound native role and token balance endpoints;
    # no inference of role from the reserve residual itself.
    result=settlements.get((event["signature"],event["slot"]))
    if result is None or not result["archivePayloadMultiplicityExact"]:return False
    matches=[x for x in result["events"] if x["payload"]==event["payload"]]
    return len(matches)==1 and all(x.get("event")=="SweepPoolFeeEvent" and x.get("poolSourceExact") is True and x.get("poolVaultAddressBound") is True and x.get("argumentsAndRoleExact") is True and x.get("scopedTransfersExact") is True for x in matches)
def run(args):
    global AFTER,THROUGH,DEVELOPMENT_SLOT
    plan=h.read_json(args.root/"plan.json")
    if plan["phase"]!="RUST.4-FULL-C.7-PLAN" or plan["frozenArtifacts"]!=fingerprint(args):raise ValueError("frozen plan or code changed")
    AFTER=plan["afterExclusive"];THROUGH=plan["throughInclusive"];DEVELOPMENT_SLOT=plan["minimumExclusiveSlot"]
    if (not getattr(args,"retrospective",False) and (AFTER<DEV_RECEIPT or DEVELOPMENT_SLOT<DEV_SLOT)) or THROUGH-AFTER!=SPAN:raise ValueError("invalid prospective boundary")
    output=args.root/"report.json";archive=args.root/"holdout.jsonl"
    if output.exists():raise ValueError("qualification report already exists; do not replace a failed cohort")
    with h.readonly(args.directory) as db:
        cursor=db.execute("SELECT cursor FROM checkpoint WHERE id=1").fetchone()[0]
        if h.checkpoint(db,AFTER)!=plan["afterHash"]:raise ValueError("frozen boundary changed")
        if cursor<THROUGH:
            print(json.dumps({"status":"COHORT_NOT_YET_AVAILABLE","projectionCursor":cursor,"requiredCursor":THROUGH,"remainingReceipts":THROUGH-cursor},indent=2));return 2
        plan=plan|{"checkpointHash":h.checkpoint(db,THROUGH),"canonicalRowid":db.execute("SELECT coalesce(max(rowid),0) FROM trade").fetchone()[0]}
    if not archive.exists():
        partial=archive.with_suffix(".partial")
        with partial.open("xb") as out:subprocess.run([str(args.binary.resolve()),str(args.directory),str(AFTER),str(THROUGH),plan["checkpointHash"]],stdout=out,check=True)
        partial.rename(archive)
    pools=collections.defaultdict(list);market=collections.defaultdict(list);fees=collections.defaultdict(list)
    blocked=collections.defaultdict(list);global_unknown=[];counts=collections.Counter();cohorts=collections.defaultdict(collections.Counter)
    details=[];excluded=[];active_pools=set();sweep_roles=collections.Counter();phase=collections.Counter()
    identities=collections.defaultdict(set)
    with h.readonly(args.directory) as db:
        if h.checkpoint(db,THROUGH)!=plan["checkpointHash"]:raise ValueError("checkpoint changed")
        raw,receipts,lp,summary,digest=read_stream(archive,db,plan)
        for z in raw:
            w,status=m.snapshot(z,db);counts["witness:"+status]+=1
            if w is None:continue
            if w["slot"]<=DEVELOPMENT_SLOT:counts["developmentSlotWitnessExcluded"]+=1;continue
            pools[w["pool"]].append(w|{"at":z["witness"]["receivedAtMs"]})
            a0=z["witness"];identities[w["pool"]].add((a0["pool"],a0["baseVault"],a0["quoteVault"]))
        events,bad,dedup=m.deduplicate(receipts);by_id={z["receiptId"]:z for z in receipts}
    scopes,settlements,recovery=collect_native(args,plan,receipts,lp,bad,identities)
    scoped_blocks=[];excluded_lp=[]
    with h.readonly(args.directory) as db:
        for z in bad+lp:
            slot=m.slot_number(z["slot"])
            if z["report"]["rejected"]:
                if excluded_lp_verified(z,scopes,settlements,slot):
                    scoped_blocks.append((slot,scopes[(z["signature"],slot)]));counts["scopedRejectedLpReports"]+=1
                    excluded_lp.append({"receipt":z["receiptId"],"signature":z["signature"],"slot":slot,"payloads":z["report"]["unknown"]})
                else:global_unknown.append(slot)
            for e in z["report"]["events"]:
                pool=e["fields"].get("pool")
                if pool:blocked[pool].append(slot)
                elif e["name"] in nr.PAYOUTS and scoped_payloads(scopes,z.get("signature"),slot,collections.Counter({e["payload"]:1})):
                    scoped_blocks.append((slot,scopes[(z["signature"],slot)]));counts["scopedAmbiguousPayouts"]+=1
                else:global_unknown.append(slot)
        for e in events:
            f=e["fields"];pool=f.get("pool");slot=e["slot"]
            if not pool:
                if e["name"] in nr.PAYOUTS and scoped_payloads(scopes,e["signature"],slot,collections.Counter({e["payload"]:1})):
                    scoped_blocks.append((slot,scopes[(e["signature"],slot)]));counts["scopedPayouts"]+=1
                else:global_unknown.append(slot)
                continue
            if e["name"]!="SweepPoolFeeEvent" or not sweep_exact(e,settlements):
                blocked[pool].append(slot);counts["unsupportedOrUnattributedFeeOccurrences"]+=1;continue
            fees[pool].append((slot,{"kind":"SWEEP","slot":slot,"key":e["signature"]+":"+str(e["ordinal"]),
                     "mint":f["base_mint"],"quoteMint":f["quote_mint"],"role":r.ROLES[f["bucket"]],"amount":m.u64(f["amount"])}))
            counts["attributedSweepOccurrences"]+=1
        slots=[w["slot"] for ss in pools.values() for w in ss]
        lo=min(slots,default=1);hi=max(slots,default=0)
        query="""SELECT e.name,e.slot,e.key,e.body,e.receipt_id,t.mint,t.pair,t.quote_symbol,t.side,t.base_raw,t.quote_raw,t.rowid,t.receipt_id,t.price_kind
                 FROM event e LEFT JOIN trade t ON t.key=e.key WHERE e.program='pumpswap' AND e.slot>=? AND e.slot<=? AND e.receipt_id<=?
                 ORDER BY e.slot,e.receipt_id,e.ordinal,e.key LIMIT ?"""
        for name,slot,k,body,er,mint,pair,quote,side,b,q,rid,tr,kind in db.execute(query,(lo,hi,THROUGH,500001)):
            counts["marketRows"]+=1
            if counts["marketRows"]>500000:raise ValueError("market row limit")
            f=json.loads(body)["fields"];pool=f.get("pool")
            if not pool:global_unknown.append(slot);continue
            if pool not in pools:continue
            t=(mint,pair,quote,side,b,q) if rid is not None and rid<=plan["canonicalRowid"] and not json.loads(body).get("admission",{}).get("retrospectiveRepair",False) and AFTER<er<=THROUGH and AFTER<tr<=THROUGH and kind==r.r.a.AMM else None
            admission=json.loads(body).get("admission",{})
            parent=admission.get("nativeParent") if admission.get("kind")=="SCOPED_SUCCESSFUL_TRANSACTION_SWAP_CPI" and not admission.get("retrospectiveRepair") else None
            market[pool].append((slot,model.trade_step(name,slot,k,f,t,parent)))
    for pool,ss in pools.items():
        local_scope=[slot for slot,z in scoped_blocks if nr.may_touch(z,identities[pool])]
        ss.sort(key=lambda w:w["receipt"]);rows=sorted(market[pool]+fees[pool],key=lambda x:x[0]);slots=[s for s,_ in rows]
        for p,c in zip(ss,ss[1:]):
            counts["neighborPairs"]+=1
            reason=None;steps=[]
            if p["slot"]>=c["slot"] or any(p[k]!=c[k] for k in ("mint","quote","coinCreator")):reason="ORDER_OR_IDENTITY"
            else:reason=continuity(p,c,summary)
            if reason is None:
                z=rows[bisect.bisect_left(slots,p["slot"]):bisect.bisect_right(slots,c["slot"])]
                if any(s is None or p["slot"]<=s<=c["slot"] for s in blocked[pool]+global_unknown+local_scope):reason="UNSUPPORTED_FEE_LP_OR_GLOBAL_ACTIVITY"
                elif any(s in (p["slot"],c["slot"]) for s,_ in z):reason="BOUNDARY_SLOT"
                elif any(v is None for _,v in z):reason="UNSUPPORTED_MARKET_ACTIVITY"
                elif len({s for s,_ in z})!=len(z):reason="SAME_SLOT_ORDER"
                else:
                    steps=[v for _,v in z]
                    if any(v["mint"]!=p["mint"] or (v["kind"]=="TRADE" and (v["quoteSymbol"]!=r.QUOTES.get(p["quote"]) or v["creatorIdentity"]!=p["coinCreator"])) or (v["kind"]=="SWEEP" and v["quoteMint"]!=p["quote"]) for v in steps):reason="ACTIVITY_IDENTITY"
            if reason:
                counts["excluded:"+reason]+=1;excluded.append({"pool":pool,"previousReceipt":p["receipt"],"currentReceipt":c["receipt"],"reason":reason});continue
            v=r.comparison(p,c,steps)
            activity="ACTIVE" if steps else "CONTROL"
            g=cohorts[(r.QUOTES.get(p["quote"],"OTHER"),activity)]
            exact=v["allEndpointsExact"] and v["allTradePreReservesExact"] and all(o["offsetPreExact"] and o["creatorPostExact"] for o in v["observations"])
            for n in (counts,g):
                n["eligible:"+activity]+=1;n["exact:"+activity]+=int(exact)
                n["tradeSteps"]+=sum(x["kind"]=="TRADE" for x in steps);n["sweepSteps"]+=sum(x["kind"]=="SWEEP" for x in steps)
            if steps:active_pools.add(pool)
            for s in steps:
                if s["kind"]=="SWEEP" and s["amount"]>0:sweep_roles[s["role"]]+=1
            for o in v["observations"]:
                for field,flag in (("creator","creatorPostExact"),("offset","offsetPreExact")):
                    if o[field+"PhaseDiscriminates"]:
                        phase[field+"Discriminating"]+=1;phase[field+"Exact"]+=int(o[flag])
            details.append({"pool":pool,"previous":p,"current":c,"steps":steps,"comparison":v,"exact":exact})
    rejected_lp=sum(z["report"]["rejected"] for z in lp)
    known_excluded_lp=sum(len(z["payloads"]) for z in excluded_lp)
    lp_exact=collections.Counter(e["event"] for result in settlements.values() if result["status"]=="NATIVE_SETTLEMENT_CANDIDATE" and result["archivePayloadMultiplicityExact"] for e in result["events"] if e.get("event") in native.LP and e.get("poolVaultAddressBound") is True and e.get("lpInstructionExact") is True and e.get("layoutFullyDecoded") is True)
    checks={"minimumActiveIntervals":counts["eligible:ACTIVE"]>=MIN_ACTIVE,"minimumActivePools":len(active_pools)>=MIN_POOLS,
            "allEligibleActiveExact":counts["eligible:ACTIVE"]>0 and counts["eligible:ACTIVE"]==counts["exact:ACTIVE"],
            "allControlsExact":counts["eligible:CONTROL"]==counts["exact:CONTROL"],
            "creatorPhase":phase["creatorDiscriminating"]>=MIN_DISCRIMINATING and phase["creatorDiscriminating"]==phase["creatorExact"],
            "offsetPhase":phase["offsetDiscriminating"]>=MIN_DISCRIMINATING and phase["offsetDiscriminating"]==phase["offsetExact"],
            "bothSweepRoles":all(sweep_roles[k]>0 for k in ("PROTOCOL","CREATOR")),
            "allVaultWitnessesMatched":counts["witness:MATCHED"]==len(raw) and bool(raw),
            "noUnresolvedTargetPayloads":summary["rejectedTargetPayloads"]==0 and rejected_lp==known_excluded_lp,
            "bothSupportedLpFlows":all(lp_exact[k]>0 for k in ("DepositEvent","WithdrawEvent")),
            "modelUnchanged":fingerprint(args)==plan["frozenArtifacts"],
            "allNativeTargetsScoped":not recovery.get("unresolvedIdentities") and recovery.get("resolvedNativeScopes",0)==recovery.get("targetSignatures",0),
            "nonemptyControls":counts["eligible:CONTROL"]>0,
            "stableVaultIdentities":all(len(v)==1 for v in identities.values())}
    out={"phase":"RUST.4-FULL-C.7","plan":plan,"archiveSha256":digest,"counts":dict(counts),"deduplication":dedup,
         "activePools":len(active_pools),"positiveSweepRoles":dict(sweep_roles),"phaseDiagnostics":dict(phase),
         "cohorts":[{"quote":k[0],"activity":k[1],**v} for k,v in sorted(cohorts.items())],
         "rawStrictNoRejectedTargetPayloads":summary["rejectedTargetPayloads"]==0 and rejected_lp==0,
         "explicitlyExcludedLpReports":excluded_lp,"supportedLpFlows":dict(lp_exact),"checks":checks,"retrospectiveDiagnostic":getattr(args,"retrospective",False),"prospectiveReserveGatePassed":not getattr(args,"retrospective",False) and all(checks.values()),"archiveSummary":summary,
         "nativeRecovery":recovery,"excluded":excluded,"intervals":details,
         **dict.fromkeys(ev.FLAGS,False),"limitations":["Original C.1 and development reports preserved; C.1J separately tests repaired history.",
          "No rejected LP payload admitted as an economic event. Disjoint complete native writable scope permits exclusion of only touched pools, not blanket admission. Full-layout LP gate unchanged.",
          "Sweep requires matched native role, historical vault binding, complete native pool-source transfer enumeration, exact source endpoint and replay evidence; recipient ledger is separate.",
          "Reported-rate reserve model; independent current quote simulations, full fee/rent schedules, deployed programs and integration gates remain separate."]}
    h.write_json(output,out)
    print(json.dumps({k:v for k,v in out.items() if k not in ("intervals","excluded","archiveSummary","nativeRecovery")}|
      {"nativeRecovery":{k:v for k,v in recovery.items() if k!="settlements"},"report":str(output)},indent=2))
    return 0 if out["prospectiveReserveGatePassed"] else 1
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode",choices=("freeze","run"));p.add_argument("--root",type=Path,required=True)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--development",type=Path,required=True);p.add_argument("--binary",type=Path,default=HERE.parent/"target/release/meme-fee-holdout")
    p.add_argument("--native-binary",type=Path,default=HERE.parent/"target/release/meme-category4-evidence")
    p.add_argument("--env",type=Path,default=Path(".env"));p.add_argument("--execute",action="store_true")
    args=p.parse_args()
    if args.root.is_symlink() or args.root.resolve().is_relative_to(args.directory.resolve()):p.error("unsafe research directory")
    if args.mode=="freeze":
        if args.execute:p.error("freeze is offline")
        make_plan(args);return 0
    return run(args)
if __name__=="__main__":raise SystemExit(main())
