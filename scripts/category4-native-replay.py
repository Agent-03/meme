#!/usr/bin/env python3
"""Category 4 A.3 — native-scoped retrospective reserve replay; not a new holdout."""
import argparse
import bisect
import collections
import hashlib
import importlib.util
import json
import subprocess
from pathlib import Path

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location("replay",HERE/"rust7i-counter-replay.py")
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
m=r.m;h=r.h
PARENT="2db39babb843643a3e7293903e7859456230f727"
DEVELOPMENT_SLOT=476345167
AFTER=12173353
THROUGH=AFTER+500000
MIN_ACTIVE=50
MIN_POOLS=20
MIN_DISCRIMINATING=10

def freeze():
    # Include transitive model dependencies as they existed before holdout implementation.
    paths=[p for p in subprocess.check_output(["git","ls-tree","-r","--name-only",PARENT,"scripts"],cwd=HERE.parent,text=True).splitlines() if p.endswith(".py") and not Path(p).name.startswith("test-")]
    hashes={}
    for path in paths:
        if not path.startswith("scripts/rust7"):continue
        data=(HERE.parent/path).read_bytes()
        if data!=subprocess.check_output(["git","show",PARENT+":"+path],cwd=HERE.parent):raise ValueError("changed frozen dependency "+path)
        hashes[path]=h.digest(data)
    return h.digest(h.stable(hashes))

def continuity(p,c,s):
    t0,t1=p["at"],c["at"];l,u=p["receipt"],c["receipt"]
    if t0>=t1:return "RECEIVE_ORDER"
    if any(l<=x["receipt"]<=u or t0<=x["at"]<=t1 for x in s["markerTimeline"]):return "MARKER_BOUNDARY"
    if any(t0<b and a<t1 for a,b in s["silence"]):return "RETAINED_FEED_SILENCE"
    if t0<s["firstWssReceiveMs"] or t1>s["lastWssReceiveMs"]:return "TIMING_REFERENCE_EDGE"
    return None

def attributed_roles(e,receipts):
    expected=r.ROLES.get(e["fields"]["bucket"])
    if expected is None:return False
    good=False
    for rid in e["receiptIds"]:
        z=receipts[rid];logs=r.scope.log_scopes(z.get("scopeLogs"))
        if logs is None:continue
        sweeps=[x["payload"] for x in z["report"]["events"] if x["name"]=="SweepPoolFeeEvent"]
        if collections.Counter(p for p,_ in logs)!=collections.Counter(sweeps):return False
        roles={role for p,role in logs if p==e["payload"]}
        if roles!={expected}:return False
        good=True
    return good

def read_stream(path,db,plan):
    raw=[];fee=[];lp=[];summary=None;seen=set();last=AFTER;digest=hashlib.sha256()
    for line in path.open("rb"):
        digest.update(line)
        if len(line)>8_000_000 or summary is not None:raise ValueError("invalid holdout stream")
        z=json.loads(line);typ=z["type"]
        if typ=="SUMMARY":summary=z;continue
        rid=z["receiptId"]
        if typ not in ("POOL_WITNESS","FEE_EVENTS","LP_EVENTS") or not AFTER<rid<=THROUGH or rid<last or (rid,typ) in seen or h.checkpoint(db,rid)!=z["receiptHash"]:raise ValueError("receipt provenance")
        seen.add((rid,typ));last=rid
        if typ=="POOL_WITNESS":raw.append(z)
        else:
            for e in z["report"]["events"]:
                if e["program"]!="pumpswap" or e["schemaBlob"]!=m.BLOB:raise ValueError("wrong schema")
            (fee if typ=="FEE_EVENTS" else lp).append(z)
    if summary is None or any(summary.get(k)!=v for k,v in {"phase":"RUST.7I.1C.4","afterExclusive":AFTER,"throughInclusive":THROUGH,"checkpointHash":plan["checkpointHash"],"receiptsScanned":500000}.items()):raise ValueError("wrong summary")
    if len(raw)!=sum(summary["poolWitnessStatuses"].values()) or len(lp)!=summary["lpReportRows"] or collections.Counter(e["name"] for z in fee for e in z["report"]["events"])!=summary["feeEventOccurrencesByReceipt"]:raise ValueError("population mismatch")
    for x in summary["markerTimeline"]:
        if not AFTER<x["receipt"]<=THROUGH or h.checkpoint(db,x["receipt"])!=x["receiptHash"]:raise ValueError("marker provenance")
    return raw,fee,lp,summary,digest.hexdigest()


spec=importlib.util.spec_from_file_location("settlement",HERE/"category4-native-settlement.py")
native=importlib.util.module_from_spec(spec);spec.loader.exec_module(native)
ev=native.a
NATIVE_MANIFEST="9ef974b5d83488722a4b45582387ff228888586e52047cd7a7f96da9deb9508b"
SCOPE_HASH="ca3a7444aa2fb71e70e00d987f16e927496600a791e59cf059737ab9f4f1efe7"
# Only these known event kinds can be narrowed. Never release configuration,
# boost, unknown payload, or malformed native evidence based on account scope.
PAYOUTS={"ClaimCashbackEvent","CollectCoinCreatorFeeEvent"}
ALLOWED_IX=set(native.IX)|{k for k in native.n.IX}
def inspect_transaction(tx):
    seq=native.n.flatten(tx)
    if seq is None:return None,[],False
    rows=[];safe=True
    for i,x in enumerate(seq):
        if x["ix"].get("programId")!=native.n.AMM:continue
        b=x["payload"]
        if b.startswith(native.n.CPI):
            parsed=native.prefix(b[8:])
            if parsed is None:continue
            name,f,tail=parsed
            link=native.parent_scope(seq,i)
            parent=link[0] if link else None
            pb=parent["payload"] if parent else b""
            ix=native.IX.get(pb[:8])
            acc=parent["ix"].get("accounts") if parent else None
            shape={"parentInstruction":ix,"parentDiscriminator":pb[:8].hex(),"parentBytes":len(pb),
                   "parentAccounts":len(acc) if isinstance(acc,list) else None}
            match=(parent is not None and parent["ix"].get("programId")==native.n.AMM and ix in native.INSTRUCTIONS
                   and native.INSTRUCTIONS[ix][0]==name)
            if match and name in native.LP:
                match=isinstance(acc,list) and len(acc)>=11 and [acc[j] for j in (0,2,6,7,8)]==[f[k] for k in ("pool","user","user_base_token_account","user_quote_token_account","user_pool_token_account")]
            elif match and name=="ClaimCashbackEvent":
                match=isinstance(acc,list) and len(acc)>=5 and acc[0]==f["user"]
            elif match and name=="CollectCoinCreatorFeeEvent":
                match=isinstance(acc,list) and len(acc)>=6 and [acc[j] for j in (2,4,5)]==[f[k] for k in ("coin_creator","coin_creator_vault_ata","coin_creator_token_account")]
            rows.append({"name":name,"payload":b[8:].hex(),"knownParentAndEventIdentity":bool(match),"tail":tail.hex(),**shape})
        elif b[:8] not in ALLOWED_IX:
            safe=False
    return seq,rows,safe

def scope_for(tx,expected,settlement,identities):
    ws=ev.writable_accounts(tx)
    seq,rows,safe=inspect_transaction(tx)
    if ws is None or seq is None:return None,rows,{}
    candidate=native.evaluate(tx,expected,identities)
    # Frozen A.2 result must reproduce; never replace its endpoint checks.
    if h.stable(candidate)!=h.stable(settlement):return None,rows,{"reproductionMismatch":1}
    corrected=native.evaluate(tx,expected,identities,correct_lp_layout=True)
    observed=collections.Counter(x["payload"] for x in rows if x["knownParentAndEventIdentity"])
    result={"writable":ws,"payloads":observed,"knownAmmInstructionsOnly":safe}
    # Explain all failures, separately from the narrower scope question.
    failures=collections.Counter()
    failures["legacyTransaction:"+candidate["status"]]+=1
    failures["correctedTransaction:"+corrected["status"]]+=1
    for e in corrected.get("events",[]):
        name=e.get("event","UNKNOWN")
        failures[name+":"+e["status"]]+=1
        for k in ("argumentsAndRoleExact","scopedTransfersExact","lpInstructionExact","poolVaultAddressBound"):
            if e.get(k) is False:failures[name+":"+k+":FALSE"]+=1
    for e in corrected.get("tokenEndpoints",[]):
        failures["endpoint:"+("MISSING_OR_IDENTITY_MISMATCH" if e["actualDelta"] is None else "EXACT" if e["actualDelta"]==e["predictedDelta"] else "NONZERO_RESIDUAL")]+=1
    # Corrected diagnostics never override the native scope decision or historical A.2 result.
    return result,rows,dict(failures)

def load_native(args,identities):
    root=args.scope_report.parent
    if ev.digest(args.scope_report.read_bytes())!=SCOPE_HASH:raise ValueError("scope report changed")
    scope_report=json.loads(args.scope_report.read_text())
    if ev.digest(args.settlement.read_bytes())!="54b5a0ddcef0d05b6df18c0ffe9efe27e9ac07982f0e3116febbe322225a2380":raise ValueError("settlement report changed")
    report=json.loads(args.settlement.read_text())
    manifest=json.loads((root/"manifest.json").read_text())
    if ev.digest(h.stable(manifest))!=NATIVE_MANIFEST or report["manifestSha256"]!=NATIVE_MANIFEST or report["scopeReportSha256"]!=SCOPE_HASH or report["transactionCounts"]!={"UNRECONCILED":75,"NATIVE_SETTLEMENT_CANDIDATE":17}:raise ValueError("wrong native settlement evidence")
    prior={x["signature"]:x for x in report["results"]}
    if len(prior)!=92 or set(prior)!={t["signature"] for t in manifest["targets"]}:raise ValueError("wrong target set")
    retained=collections.defaultdict(list);summary=None
    with h.readonly(args.directory) as db:
        with (root/"archive-transactions.jsonl").open() as f:
            for line in f:
                z=json.loads(line)
                if summary is not None:raise ValueError("trailing archive rows")
                if z["type"]=="SUMMARY":summary=z;continue
                if not AFTER<z["receiptId"]<=THROUGH or h.checkpoint(db,z["receiptId"])!=z["receiptHash"]:raise ValueError("archive provenance mismatch")
                retained[z["signature"]].append(z["transaction"])
    if summary is None or summary["checkpointHash"]!=ev.HASH or summary["receiptsScanned"]!=500000:raise ValueError("wrong transaction archive")
    scopes={};shapes=collections.Counter();failures=collections.Counter();tx_counts=collections.Counter()
    for t in manifest["targets"]:
        sig=t["signature"];slot=t["slot"];old=prior[sig];expected=collections.Counter(old["expectedPayloadCounts"])
        if old["slot"]!=slot:raise ValueError("slot mismatch")
        cache=ev.rpc.cache_read(root/"transactions"/(sig+".json"),sig,slot)
        txs=retained[sig]+([cache["transaction"]] if cache else [])
        ws=set(scope_report["nativeScope"][sig]["writableAccounts"])
        txs=[tx for tx in txs if ev.rpc.identity(tx,sig,slot) and ev.writable_accounts(tx)==ws]
        if not txs:raise ValueError("native evidence unavailable")
        out=[scope_for(tx,expected,old["result"],identities) for tx in txs]
        if any(x!=out[0] for x in out) or out[0][0] is None:
            tx_counts["UNRESOLVED_NATIVE_SCOPE"]+=1
            failures["reproductionMismatch"]+=int(any(x[2].get("reproductionMismatch") for x in out))
            continue
        scoped,rows,diag=out[0];failures.update(diag)
        tx_counts["KNOWN_AMM_INSTRUCTIONS_ONLY" if scoped["knownAmmInstructionsOnly"] else "OTHER_AMM_INSTRUCTION"]+=1
        for row in rows:
            k=(row["name"],row["parentInstruction"] or "UNKNOWN",row["parentDiscriminator"],row["parentBytes"],row["parentAccounts"],row["knownParentAndEventIdentity"])
            shapes[k]+=1
        scopes[(sig,slot)]=scoped
    return scopes,{"transactionCounts":dict(tx_counts),"eventAndEndpointDiagnostics":dict(failures),
                   "parentShapes":[{"event":k[0],"instruction":k[1],"discriminator":k[2],"instructionBytes":k[3],"accounts":k[4],"knownParentAndEventIdentity":k[5],"count":v} for k,v in sorted(shapes.items(),key=lambda x:str(x[0]))]}

def can_scope(scopes,sig,slot,payloads):
    z=scopes.get((sig,slot))
    return bool(z and z["knownAmmInstructionsOnly"] and payloads and all(z["payloads"][p]>=n for p,n in payloads.items()))
def rejects_can_scope(z,scopes,slot):
    rr=z["report"];unknown=rr.get("unknown",[])
    if z["type"]!="LP_EVENTS" or len(unknown)!=rr["rejected"] or not unknown:return False
    for u in unknown:
        raw=bytes.fromhex(u["payload"]);v=native.prefix(raw)
        if v is None or v[0]!="WithdrawEvent" or v[2]!=bytes(8) or u["reason"]!="TRAILING_BYTES":return False
    return can_scope(scopes,z.get("signature"),slot,collections.Counter(u["payload"] for u in unknown))

def may_touch(scope,ident):
    return scope is None or len(ident)!=1 or bool(scope["writable"]&set(next(iter(ident))))


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True);p.add_argument("--archive",type=Path,required=True)
    p.add_argument("--prior",type=Path,required=True)
    p.add_argument("--scope-report",type=Path,required=True)
    p.add_argument("--settlement",type=Path,required=True)
    a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    if ev.digest(a.prior.read_bytes())!=ev.PRIOR:raise ValueError("original holdout changed")
    prior=json.loads(a.prior.read_text());plan=prior["plan"];model=freeze()
    if plan["modelSha256"]!=model or plan["checkpointHash"]!=ev.HASH:raise ValueError("frozen plan changed")
    old={(x["previous"]["receipt"],x["current"]["receipt"]):x for x in prior["intervals"]}
    old_excluded={(x["previousReceipt"],x["currentReceipt"]):x["reason"] for x in prior["excluded"]}
    if len(old)!=4 or len(old_excluded)!=2694:raise ValueError("wrong original population")
    identities=collections.defaultdict(set);scoped_blocks=[];scope_counts=collections.Counter();seen=set()
    pools=collections.defaultdict(list);market=collections.defaultdict(list);fees=collections.defaultdict(list)
    blocked=collections.defaultdict(list);global_unknown=[];counts=collections.Counter();cohorts=collections.defaultdict(collections.Counter)
    details=[];excluded=[];active_pools=set();sweep_roles=collections.Counter();phase=collections.Counter()
    with h.readonly(a.directory) as db:
        if h.checkpoint(db,THROUGH)!=plan["checkpointHash"]:raise ValueError("checkpoint changed")
        raw,receipts,lp,summary,digest=read_stream(a.archive,db,plan)
        if digest!=ev.ARCHIVE:raise ValueError("archive changed")
        for z in raw:
            w,status=m.snapshot(z,db);counts["witness:"+status]+=1
            if w is None:continue
            if w["slot"]<=DEVELOPMENT_SLOT:counts["developmentSlotWitnessExcluded"]+=1;continue
            pools[w["pool"]].append(w|{"at":z["witness"]["receivedAtMs"]})
            a0=z["witness"];identities[w["pool"]].add((a0["pool"],a0["baseVault"],a0["quoteVault"]))
        scopes,native_diagnostics=load_native(a,identities)
        events,bad,dedup=m.deduplicate(receipts);by_id={z["receiptId"]:z for z in receipts}
        for z in bad+lp:
            slot=m.slot_number(z["slot"])
            if z["report"]["rejected"]:
                if rejects_can_scope(z,scopes,slot):
                    scoped_blocks.append((slot,scopes[(z["signature"],slot)]));scope_counts["rejectedLpReportsScoped"]+=1
                else:global_unknown.append(slot);scope_counts["rejectedReportsGlobal"]+=1
            for e in z["report"]["events"]:
                pool=e["fields"].get("pool")
                if pool:blocked[pool].append(slot)
                elif e["name"] in PAYOUTS and can_scope(scopes,z.get("signature"),slot,collections.Counter(x["payload"] for x in z["report"]["events"] if x["name"]==e["name"])):
                    scoped_blocks.append((slot,scopes[(z["signature"],slot)]));scope_counts["ambiguousPayoutsScoped"]+=1
                else:global_unknown.append(slot);scope_counts["otherGlobalEvents"]+=1
        for e in events:
            f=e["fields"];pool=f.get("pool");slot=e["slot"]
            if not pool:
                if e["name"] in PAYOUTS and can_scope(scopes,e["signature"],slot,collections.Counter({e["payload"]:1})):
                    scoped_blocks.append((slot,scopes[(e["signature"],slot)]));scope_counts["acceptedPayoutsScoped"]+=1
                else:global_unknown.append(slot);scope_counts["otherGlobalEvents"]+=1
                continue
            if e["name"]!="SweepPoolFeeEvent" or not attributed_roles(e,by_id):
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
            t=(mint,pair,quote,side,b,q) if rid is not None and rid<=plan["canonicalRowid"] and AFTER<er<=THROUGH and AFTER<tr<=THROUGH and kind==r.r.a.AMM else None
            market[pool].append((slot,r.trade_step(name,slot,k,f,t)))
    for pool,ss in pools.items():
        scoped_slots=[slot for slot,z in scoped_blocks if may_touch(z,identities[pool])]
        ss.sort(key=lambda w:w["receipt"]);rows=sorted(market[pool]+fees[pool],key=lambda x:x[0]);slots=[s for s,_ in rows]
        for p,c in zip(ss,ss[1:]):
            counts["neighborPairs"]+=1
            pair=(p["receipt"],c["receipt"])
            if pair in seen or (pair not in old and pair not in old_excluded):raise ValueError("unexpected population")
            seen.add(pair)
            reason=None;steps=[]
            if p["slot"]>=c["slot"] or any(p[k]!=c[k] for k in ("mint","quote","coinCreator")):reason="ORDER_OR_IDENTITY"
            else:reason=continuity(p,c,summary)
            if reason is None:
                z=rows[bisect.bisect_left(slots,p["slot"]):bisect.bisect_right(slots,c["slot"])]
                if any(s is None or p["slot"]<=s<=c["slot"] for s in blocked[pool]+global_unknown+scoped_slots):reason="UNSUPPORTED_FEE_LP_OR_GLOBAL_ACTIVITY"
                elif any(s in (p["slot"],c["slot"]) for s,_ in z):reason="BOUNDARY_SLOT"
                elif any(v is None for _,v in z):reason="UNSUPPORTED_MARKET_ACTIVITY"
                elif len({s for s,_ in z})!=len(z):reason="SAME_SLOT_ORDER"
                else:
                    steps=[v for _,v in z]
                    if any(v["mint"]!=p["mint"] or (v["kind"]=="TRADE" and (v["quoteSymbol"]!=r.QUOTES.get(p["quote"]) or v["creatorIdentity"]!=p["coinCreator"])) or (v["kind"]=="SWEEP" and v["quoteMint"]!=p["quote"]) for v in steps):reason="ACTIVITY_IDENTITY"
            if reason:
                if pair in old:raise ValueError("original eligible pair excluded")
                counts["excluded:"+reason]+=1;excluded.append({"pool":pool,"previousReceipt":p["receipt"],"currentReceipt":c["receipt"],"reason":reason,"priorReason":old_excluded[pair]});continue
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
            row={"pool":pool,"previous":p,"current":c,"steps":steps,"comparison":v,"exact":exact}
            if pair in old and row!=old[pair]:raise ValueError("original result changed")
            if pair in old_excluded:
                if old_excluded[pair]!="UNSUPPORTED_FEE_LP_OR_GLOBAL_ACTIVITY":raise ValueError("unrelated eligibility changed")
                scope_counts["newEligible:"+activity]+=1;scope_counts["newExact:"+activity]+=int(exact)
            details.append(row)
    if seen!=old.keys()|old_excluded.keys():raise ValueError("population changed")
    checks={"minimumActiveIntervals":counts["eligible:ACTIVE"]>=MIN_ACTIVE,"minimumActivePools":len(active_pools)>=MIN_POOLS,
            "allEligibleActiveExact":counts["eligible:ACTIVE"]>0 and counts["eligible:ACTIVE"]==counts["exact:ACTIVE"],
            "allControlsExact":counts["eligible:CONTROL"]==counts["exact:CONTROL"],
            "creatorPhase":phase["creatorDiscriminating"]>=MIN_DISCRIMINATING and phase["creatorDiscriminating"]==phase["creatorExact"],
            "offsetPhase":phase["offsetDiscriminating"]>=MIN_DISCRIMINATING and phase["offsetDiscriminating"]==phase["offsetExact"],
            "bothSweepRoles":all(sweep_roles[k]>0 for k in ("PROTOCOL","CREATOR")),
            "allVaultWitnessesMatched":counts["witness:MATCHED"]==len(raw) and bool(raw),
            "noRejectedTargetPayloads":summary["rejectedTargetPayloads"]==0 and sum(z["report"]["rejected"] for z in lp)==0,
            "modelUnchanged":freeze()==model}
    out={"phase":"RUST.4-FULL-A.3R","nativeDiagnostics":native_diagnostics,"scopeDiagnostics":dict(scope_counts),
         "scopeReportSha256":SCOPE_HASH,"settlementReportSha256":ev.digest(a.settlement.read_bytes()),"originalHoldoutPassed":False,"plan":plan,"archiveSha256":digest,"counts":dict(counts),"deduplication":dedup,
         "activePools":len(active_pools),"positiveSweepRoles":dict(sweep_roles),"phaseDiagnostics":dict(phase),
         "cohorts":[{"quote":k[0],"activity":k[1],**v} for k,v in sorted(cohorts.items())],
         "checks":checks,"retrospectiveCandidatePassed":all(checks.values()),"conditionalHoldoutPassed":False,"archiveSummary":summary,"excluded":excluded,"intervals":details,
         "feeLiabilitiesVerified":False,"spendableQuoteVerified":False,"bucketRoleVerified":False,"feeScheduleVerified":False,"coverageComplete":False,"executionReady":False,"rpcRequests":0,
         "limitations":["Retrospective native-scope diagnostic, not independent qualification; original holdout remains unchanged.",
                        "Legacy A.2 comparisons use canonical serialized equality; corrected LP 15-account diagnostics are separately counted. The no-rejected-payload gate includes LP reports.",
                        "Only matched native CPI payout and zero-tail withdrawal scopes may narrow unrelated pool blocks. Unknown/configuration AMM instructions retain global exclusion. This does not prove full transaction coverage.",
                        "Withdrawals affecting the pool remain excluded; opaque suffix is not interpreted. No model or threshold changes.",
                        "Fixed later 500k receipt span and slots strictly beyond development; not guaranteed novel pools.",
                        "No observed marker or >5s WSS silence is a continuity screen, not complete chain coverage.",
                        "Unmodeled and ambiguous activity excluded before economic comparisons; unsupported quote/sell layouts can limit cohorts. All eligible outcomes retained.",
                        "Sweep attribution is independently checked against scoped logs, not native transfer or deployed-program verification.",
                        "Projection rowid frozen before scanning, not original causal knowledge. No model fitting, no orders."]}
    a.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(a.output,out)
    print(json.dumps({k:v for k,v in out.items() if k not in ("intervals","excluded","archiveSummary")}|{"report":str(a.output)},indent=2))
    return 0
if __name__=="__main__":raise SystemExit(main())
