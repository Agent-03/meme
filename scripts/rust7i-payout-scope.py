#!/usr/bin/env python3
"""RUST.7I.1C.4S — retrospective payout scope diagnostic, no model change or acceptance."""
import argparse
import base64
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

def payout_scopes(logs,disc,label,role_name):
    """Preserve multiplicity; no attribution from a sibling or failed ancestor."""
    if not isinstance(logs,list):return None
    stack=[];out=[]
    for line in logs:
        if not isinstance(line,str) or "log truncated" in line.lower():return None
        match=r.scope.INVOKE.fullmatch(line)
        if match:
            program,depth=match.groups()
            if int(depth)!=len(stack)+1 or len(stack)>=64:return None
            stack.append({"program":program,"labels":[],"payloads":[],"children":[]})
            continue
        match=r.scope.END.fullmatch(line)
        if match:
            program,status=match.groups()
            if not stack or stack[-1]["program"]!=program or status!="success":return None
            f=stack.pop();local=f["children"]
            if f["program"]==r.scope.n.AMM:
                role=role_name if f["labels"]==[label] else None
                local.extend((p,role) for p in f["payloads"])
            if stack:stack[-1]["children"].extend(local)
            else:out.extend(local)
            continue
        if not stack or stack[-1]["program"]!=r.scope.n.AMM:continue
        if line.startswith("Program log: Instruction: "):stack[-1]["labels"].append(line[len("Program log: Instruction: "):])
        elif line.startswith("Program data: "):
            try:b=base64.b64decode(line[len("Program data: "):],validate=True)
            except ValueError:return None
            if b.startswith(disc):stack[-1]["payloads"].append(b.hex())
    return out if not stack else None

# Pinned IDL account-scope hypothesis only. Does not establish deployed semantics.
PAYOUTS={"ClaimCashbackEvent":("ClaimCashback","e2d6f62107f293e5"),
         "CollectCoinCreatorFeeEvent":("CollectCoinCreatorFee","e8f5c2eeeada3a59")}
ARCHIVE_SHA="5a93c6ebc183f0ab9e2eef00d392794e44b0620f1deb1af89266d52008e23d18"
MODEL_SHA="c5ebc095f745221512e865a6b914e0ebff159e5b3332a4adf8bc776068986aaf"
CHECKPOINT="41a94c819b61ec13c738ed0f2ec10fbf245106f5aae7749e8bdd6c38fe5f9e13"
def payout_attributed(e,receipts):
    name=e["name"]
    if name not in PAYOUTS:return False
    label,disc=PAYOUTS[name];good=False
    for rid in e["receiptIds"]:
        z=receipts[rid];logs=payout_scopes(z.get("scopeLogs"),bytes.fromhex(disc),label,name)
        if logs is None:continue
        expected=collections.Counter(x["payload"] for x in z["report"]["events"] if x["name"]==name)
        if collections.Counter(p for p,_ in logs)!=expected:return False
        if {role for p,role in logs if p==e["payload"]}!={name}:return False
        good=True
    return good

def payout_may_touch(e,pool,identity):
    """Conservative candidate based on pinned account lists, not actual writable sets.
    Missing or varying vault identities block; retain matching creator even if external vault.
    """
    f=e["fields"]
    if not identity or len(identity)!=1:return True
    base,quote,creator=next(iter(identity))
    if not all(isinstance(v,str) and v for v in (base,quote,creator)):return True
    if e["name"]=="ClaimCashbackEvent":
        # IDL documents that recipient token account is owned by user.
        user=f.get("user")
        return not isinstance(user,str) or not user or user in (pool,base,quote,creator)
    if e["name"]=="CollectCoinCreatorFeeEvent":
        fields=[f.get(k) for k in ("coin_creator","coin_creator_vault_ata","coin_creator_token_account")]
        return not all(isinstance(v,str) and v for v in fields) or bool(set(fields)&{pool,base,quote,creator})
    return True


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--directory",type=Path,default=Path("/srv/meme-radar/data/rust3"))
    p.add_argument("--output",type=Path,required=True);p.add_argument("--archive",type=Path,required=True)
    p.add_argument("--prior",type=Path,required=True)
    a=p.parse_args()
    if a.output.exists() or a.output.resolve().is_relative_to(a.directory.resolve()):p.error("unsafe output")
    if a.archive.is_symlink() or not a.archive.is_file():p.error("unsafe archive")
    prior=h.read_json(a.prior);plan=prior["plan"];model=freeze()
    expected={"afterExclusive":AFTER,"throughInclusive":THROUGH,"checkpointHash":CHECKPOINT,"canonicalRowid":1589850,"modelSha256":MODEL_SHA}
    if prior.get("phase")!="RUST.7I.1C.4" or prior.get("conditionalHoldoutPassed") is not False or plan!=expected or model!=MODEL_SHA or prior.get("archiveSha256")!=ARCHIVE_SHA:
        raise ValueError("wrong frozen holdout")
    if prior["counts"].get("neighborPairs")!=2698 or prior["counts"].get("excluded:UNSUPPORTED_FEE_LP_OR_GLOBAL_ACTIVITY")!=2680 or prior["counts"].get("exact:ACTIVE")!=4:raise ValueError("wrong original population")
    prior_keys={(v["previousReceipt"],v["currentReceipt"]):v["reason"] for v in prior["excluded"]}
    old_eligible={(v["previous"]["receipt"],v["current"]["receipt"]):v for v in prior["intervals"]}
    if len(prior_keys)!=2694 or len(old_eligible)!=4 or prior_keys.keys()&old_eligible.keys():raise ValueError("wrong original membership")
    observed_keys=set();global_types=collections.Counter();payout_types=collections.Counter();scope_counts=collections.Counter()
    identities=collections.defaultdict(set);scoped_payouts=[];global_evidence=[]
    pools=collections.defaultdict(list);market=collections.defaultdict(list);fees=collections.defaultdict(list)
    blocked=collections.defaultdict(list);global_unknown=[];counts=collections.Counter();cohorts=collections.defaultdict(collections.Counter)
    details=[];excluded=[];active_pools=set();sweep_roles=collections.Counter();phase=collections.Counter()
    with h.readonly(a.directory) as db:
        if h.checkpoint(db,THROUGH)!=plan["checkpointHash"]:raise ValueError("checkpoint changed")
        raw,receipts,lp,summary,digest=read_stream(a.archive,db,plan)
        if digest!=ARCHIVE_SHA:raise ValueError("archive digest mismatch")
        for z in raw:
            w,status=m.snapshot(z,db);counts["witness:"+status]+=1
            if w is None:continue
            if w["slot"]<=DEVELOPMENT_SLOT:counts["developmentSlotWitnessExcluded"]+=1;continue
            pools[w["pool"]].append(w|{"at":z["witness"]["receivedAtMs"]})
            a0=z["witness"];identities[w["pool"]].add((a0.get("baseVault"),a0.get("quoteVault"),w["coinCreator"]))
        events,bad,dedup=m.deduplicate(receipts);by_id={z["receiptId"]:z for z in receipts}
        for z in bad+lp:
            slot=m.slot_number(z["slot"])
            if z["report"]["rejected"]:
                global_unknown.append(slot);global_types["REJECTED_PAYLOAD"]+=1;global_evidence.append((slot,"REJECTED_PAYLOAD"))
            for e in z["report"]["events"]:
                pool=e["fields"].get("pool")
                if pool:blocked[pool].append(slot)
                else:
                    global_unknown.append(slot);global_types["AMBIGUOUS_OR_LP:"+e["name"]]+=1;global_evidence.append((slot,"AMBIGUOUS_OR_LP:"+e["name"]))
        for e in events:
            f=e["fields"];pool=f.get("pool");slot=e["slot"]
            if not pool:
                if payout_attributed(e,by_id):
                    scoped_payouts.append(e);payout_types[e["name"]]+=1
                else:
                    global_unknown.append(slot);global_types[e["name"]]+=1;global_evidence.append((slot,e["name"]))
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
            if not pool:
                global_unknown.append(slot);global_types["PROJECTED:"+name]+=1;global_evidence.append((slot,"PROJECTED:"+name));continue
            if pool not in pools:continue
            t=(mint,pair,quote,side,b,q) if rid is not None and rid<=plan["canonicalRowid"] and AFTER<er<=THROUGH and AFTER<tr<=THROUGH and kind==r.r.a.AMM else None
            market[pool].append((slot,r.trade_step(name,slot,k,f,t)))
    for pool,ss in pools.items():
        payout_block=[e["slot"] for e in scoped_payouts if payout_may_touch(e,pool,identities[pool])]
        ss.sort(key=lambda w:w["receipt"]);rows=sorted(market[pool]+fees[pool],key=lambda x:x[0]);slots=[s for s,_ in rows]
        for p,c in zip(ss,ss[1:]):
            counts["neighborPairs"]+=1
            pair=(p["receipt"],c["receipt"])
            if pair in observed_keys or (pair not in prior_keys and pair not in old_eligible):raise ValueError("new or duplicate pair")
            observed_keys.add(pair)
            reason=None;steps=[]
            if p["slot"]>=c["slot"] or any(p[k]!=c[k] for k in ("mint","quote","coinCreator")):reason="ORDER_OR_IDENTITY"
            else:reason=continuity(p,c,summary)
            if reason is None:
                z=rows[bisect.bisect_left(slots,p["slot"]):bisect.bisect_right(slots,c["slot"])]
                def inside(s):return s is None or p["slot"]<=s<=c["slot"]
                original_global=any(inside(s) for s in global_unknown) or any(inside(e["slot"]) for e in scoped_payouts)
                scoped_global=any(inside(s) for s in global_unknown)
                pool_block=any(inside(s) for s in blocked[pool])
                payout_touches=any(inside(s) for s in payout_block)
                if original_global:scope_counts["intervalsWithOriginalGlobalBlock"]+=1
                if scoped_global:
                    scope_counts["intervalsWithRemainingGlobalBlock"]+=1
                    for name in {name for s,name in global_evidence if inside(s)}:scope_counts["remainingGlobal:"+name]+=1
                if pool_block:scope_counts["intervalsWithPoolBlock"]+=1
                if payout_touches:scope_counts["intervalsWithScopedPayoutBlock"]+=1
                if original_global and not scoped_global and not pool_block and not payout_touches:scope_counts["intervalsReleasedByPayoutHypothesis"]+=1
                if scoped_global or pool_block or payout_touches:reason="UNSUPPORTED_FEE_LP_OR_GLOBAL_ACTIVITY"
                elif any(s in (p["slot"],c["slot"]) for s,_ in z):reason="BOUNDARY_SLOT"
                elif any(v is None for _,v in z):reason="UNSUPPORTED_MARKET_ACTIVITY"
                elif len({s for s,_ in z})!=len(z):reason="SAME_SLOT_ORDER"
                else:
                    steps=[v for _,v in z]
                    if any(v["mint"]!=p["mint"] or (v["kind"]=="TRADE" and (v["quoteSymbol"]!=r.QUOTES.get(p["quote"]) or v["creatorIdentity"]!=p["coinCreator"])) or (v["kind"]=="SWEEP" and v["quoteMint"]!=p["quote"]) for v in steps):reason="ACTIVITY_IDENTITY"
            if reason:
                if pair in old_eligible:raise ValueError("old eligible pair excluded")
                counts["excluded:"+reason]+=1;excluded.append({"pool":pool,"previousReceipt":p["receipt"],"currentReceipt":c["receipt"],"reason":reason,"priorReason":prior_keys[pair]});continue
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
            if pair in old_eligible and old_eligible[pair]!=row:raise ValueError("prior eligible result changed")
            if pair in prior_keys:
                if prior_keys[pair]!="UNSUPPORTED_FEE_LP_OR_GLOBAL_ACTIVITY":raise ValueError("unrelated eligibility changed")
                scope_counts["newEligible:"+activity]+=1;scope_counts["newExact:"+activity]+=int(exact)
            details.append(row)
    if observed_keys!=prior_keys.keys()|old_eligible.keys():raise ValueError("original population changed")
    checks={"minimumActiveIntervals":counts["eligible:ACTIVE"]>=MIN_ACTIVE,"minimumActivePools":len(active_pools)>=MIN_POOLS,
            "allEligibleActiveExact":counts["eligible:ACTIVE"]>0 and counts["eligible:ACTIVE"]==counts["exact:ACTIVE"],
            "allControlsExact":counts["eligible:CONTROL"]==counts["exact:CONTROL"],
            "creatorPhase":phase["creatorDiscriminating"]>=MIN_DISCRIMINATING and phase["creatorDiscriminating"]==phase["creatorExact"],
            "offsetPhase":phase["offsetDiscriminating"]>=MIN_DISCRIMINATING and phase["offsetDiscriminating"]==phase["offsetExact"],
            "bothSweepRoles":all(sweep_roles[k]>0 for k in ("PROTOCOL","CREATOR")),
            "allVaultWitnessesMatched":counts["witness:MATCHED"]==len(raw) and bool(raw),
            "noRejectedTargetPayloads":summary["rejectedTargetPayloads"]==0,
            "modelUnchanged":freeze()==model}
    out={"phase":"RUST.7I.1C.4S","plan":plan,"archiveSha256":digest,"counts":dict(counts),"deduplication":dedup,
         "originalHoldoutPassed":False,"originalReportSha256":h.digest(a.prior.read_bytes()),
         "remainingGlobalBlockEvents":dict(global_types),"candidateScopedPayouts":dict(payout_types),"scopeDiagnostics":dict(scope_counts),
         "activePools":len(active_pools),"positiveSweepRoles":dict(sweep_roles),"phaseDiagnostics":dict(phase),
         "cohorts":[{"quote":k[0],"activity":k[1],**v} for k,v in sorted(cohorts.items())],
         "checks":checks,"revisedEligibilityCandidatePassed":all(checks.values()),"conditionalHoldoutPassed":False,"archiveSummary":summary,"excluded":excluded,"intervals":details,
         "feeLiabilitiesVerified":False,"spendableQuoteVerified":False,"bucketRoleVerified":False,"feeScheduleVerified":False,"coverageComplete":False,"executionReady":False,"rpcRequests":0,
         "limitations":["Retrospective eligibility diagnostic, NOT independent holdout; original failure and all formal flags remain unchanged.",
                        "Pinned IDL payout account lists and successful scoped logs support a narrower candidate scope; no full transaction writable-account or deployed semantics proof.",
                        "Creator collections block matching creator or either vault; cashback blocks matching user/pool/vault/creator; ambiguous/rejected/config events remain global.",
                        "Fixed later 500k receipt span and slots strictly beyond development; not guaranteed novel pools.",
                        "No observed marker or >5s WSS silence is a continuity screen, not complete chain coverage.",
                        "Unmodeled and ambiguous activity excluded before economic comparisons; unsupported quote/sell layouts can limit cohorts. All eligible outcomes retained.",
                        "Sweep attribution is independently checked against scoped logs, not native transfer or deployed-program verification.",
                        "Projection rowid frozen before scanning, not original causal knowledge. No model fitting, no orders."]}
    a.output.parent.mkdir(parents=True,exist_ok=True);h.write_json(a.output,out)
    print(json.dumps({k:v for k,v in out.items() if k not in ("intervals","excluded","archiveSummary")}|{"report":str(a.output)},indent=2))
    return 0
if __name__=="__main__":raise SystemExit(main())
